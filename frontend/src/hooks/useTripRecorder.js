import { watchGps } from '../utils/watchGps';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createCrashDetector, gForceOf, fixUsableForRule } from '../utils/crashDetector';
import { base64ToFloats, distanceStepM } from '../utils/tripMath';
import { NativeTripLogger, serviceOptions } from '../utils/nativeTripLogger';
import { getEmergencyContacts, getMedicalId } from '../utils/medicalId';
import { saveChunk, saveTrip, loadChunks } from '../utils/tripStore';
import { holdScreenAwake } from '../utils/wakeLock';

const FLUSH_EVERY_MS = 10_000;
// A pause longer than this between motion events means sensing stopped
// (screen off, app switched, OS throttling) and that time was not covered.
const SENSOR_GAP_MS = 2_000;
// Maintain the exported pctFixesOver50m statistic independently of crash detection.
const QUALITY_ACCURACY_M = 50;

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Records per-trip data-quality counters used to mark a trip usable or not. */
function noteFix(stats, fix) {
  if (!stats || !fix) return;
  stats.fixCount += 1;
  if (fix.accuracy != null) {
    // Bounded: accuracy values are only used for the quality summary.
    if (stats.accValues.length < 5_000) stats.accValues.push(fix.accuracy);
    if (fix.accuracy > QUALITY_ACCURACY_M) stats.accOver50 += 1;
  }
}

/**
 * A trip is only usable for the false-alarm study if the GPS was good enough
 * for long enough. Indoors at ±156 m the distance and speed are fiction.
 */
function tripUsable(stats) {
  if (!stats || stats.fixCount === 0) return false;
  const med = median(stats.accValues);
  if (med != null && med > QUALITY_ACCURACY_M) return false;
  return stats.accOver50 / stats.fixCount <= 0.5;
}

async function ensureMotionPermission() {
  if (typeof DeviceMotionEvent === 'undefined') return 'unsupported';
  if (typeof DeviceMotionEvent.requestPermission !== 'function') return 'granted';
  try {
    return await DeviceMotionEvent.requestPermission();
  } catch {
    return 'denied';
  }
}

/**
 * Record-only crash detection for real-road testing. It logs raw motion and
 * GPS, runs the app's crash rule silently and counts the times it would have
 * alerted, without raising any alarm or sending anything.
 */
export function useTripRecorder() {
  const [trip, setTrip] = useState(null);
  const [live, setLive] = useState(null);
  const [screenAwake, setScreenAwake] = useState(false);
  const [error, setError] = useState(null);
  // What the background service actually reports, so the banner cannot lie.
  const [serviceAlerts, setServiceAlerts] = useState(null);

  const tripRef = useRef(null);
  const detectorRef = useRef(null);
  const bufRef = useRef({ accel: [], gps: [], t0: 0, seq: 0 });
  const lastFixRef = useRef(null);
  const lastSampleRef = useRef(null);
  const lastRuleTRef = useRef(null);
  const statsRef = useRef(null);
  const cleanupRef = useRef([]);
  const flushingRef = useRef(null);

  const recordTrigger = useCallback((hit) => {
    const t = tripRef.current;
    if (!hit || !t) return;
    const fix = lastFixRef.current;
    t.triggers = [
      ...t.triggers,
      { ...hit, lat: fix?.lat ?? null, lon: fix?.lon ?? null, speedKmh: fix?.speedKmh ?? null },
    ];
  }, []);

  // Native path: the background service hands over everything recorded since
  // the last call. Events are replayed in time order so the detector sees
  // them as it would have live.
  const ingestNative = useCallback((chunk) => {
    if (!chunk || chunk.t0 == null) return;
    const s = statsRef.current;
    const buf = bufRef.current;
    const raw = chunk.accel ? base64ToFloats(chunk.accel) : new Float32Array(0);
    const events = [];
    for (let i = 0; i < raw.length; i += 4) events.push({ at: chunk.t0 + raw[i], i });
    for (const f of chunk.gps || []) events.push({ at: f.rx ?? f.t, f });
    events.sort((a, b) => a.at - b.at);

    for (const e of events) {
      if (e.f) {
        const fix = { ...e.f, speedKmh: e.f.speed != null ? e.f.speed * 3.6 : null };
        s.distanceM += distanceStepM(lastFixRef.current, fix);
        lastFixRef.current = fix;
        buf.gps.push(e.f);
        noteFix(s, fix);
        // Native fixes carry a monotonic stamp (mt). Prefer it: a wall-clock
        // jump must not be able to fake a 2.5 s collapse.
        const ruleT = e.f.mt != null ? e.f.mt : fix.t;
        if (e.f.speed != null && fixUsableForRule(fix) && (lastRuleTRef.current == null || ruleT > lastRuleTRef.current)) {
          lastRuleTRef.current = ruleT;
          recordTrigger(detectorRef.current.onGps(fix.speedKmh, ruleT, e.at));
        }
        continue;
      }
      const [x, y, z] = [raw[e.i + 1], raw[e.i + 2], raw[e.i + 3]];
      if (lastSampleRef.current !== null && e.at - lastSampleRef.current > SENSOR_GAP_MS) {
        s.gapMs += e.at - lastSampleRef.current;
      }
      lastSampleRef.current = e.at;
      buf.accel.push(e.at - buf.t0, x, y, z);
      s.samples += 1;
      s.hzCount += 1;
      const g = gForceOf(x, y, z);
      if (g > s.peakG) s.peakG = g;
      s.currentG = g;
      recordTrigger(detectorRef.current.onAccel(g, e.at));
    }
    // A hard-braking candidate expires by the time of the data, never by the
    // clock: the impact that confirms it may be in the next batch.
    if (events.length) recordTrigger(detectorRef.current.poll(events[events.length - 1].at));
    if (chunk.droppedSamples) s.droppedSamples = chunk.droppedSamples;
    // Data arrives in 10 s batches, so the rate comes from the batch itself.
    if (raw.length >= 8) {
      const spanS = (raw[raw.length - 4] - raw[0]) / 1000;
      if (spanS > 0) s.nativeHz = (raw.length / 4 - 1) / spanS;
    }
  }, [recordTrigger]);

  // Saves what has been recorded since the last call as one chunk.
  const saveBuffered = useCallback(async () => {
    const t = tripRef.current;
    const buf = bufRef.current;
    const chunk = {
      tripId: t.id,
      seq: buf.seq,
      t0: buf.t0,
      accel: new Float32Array(buf.accel),
      gps: buf.gps,
    };
    bufRef.current = { accel: [], gps: [], t0: Date.now(), seq: buf.seq + 1 };
    const s = statsRef.current;
    // Candidates are recorded as evidence but must never be counted as alerts.
    const alertCount = t.triggers.filter((x) => x.kind !== 'candidate').length;
    const updated = {
      ...t,
      distanceM: s.distanceM,
      samples: s.samples,
      gapMs: s.gapMs,
      droppedSamples: s.droppedSamples || 0,
      triggerCount: t.triggers.length,
      alertCount,
      candidateCount: t.triggers.length - alertCount,
      fixCount: s.fixCount,
      medianAccuracyM: median(s.accValues),
      pctFixesOver50m: s.fixCount ? (s.accOver50 / s.fixCount) * 100 : null,
      usable: tripUsable(s),
      nextSeq: buf.seq + 1,
      lastSavedAt: Date.now(),
    };
    tripRef.current = updated;
    try {
      if (chunk.accel.length || chunk.gps.length) await saveChunk(chunk);
      await saveTrip(updated);
    } catch (e) {
      setError(`Could not save: ${e?.message || e}`);
    }
  }, []);

  const flush = useCallback(() => {
    // Reading a long screen-off stretch takes many calls; never interleave two.
    flushingRef.current ??= (async () => {
      let more = !!tripRef.current;
      while (more) {
        more = false;
        if (NativeTripLogger && !tripRef.current.endedAt) {
          try {
            const block = await NativeTripLogger.drain();
            ingestNative(block);
            more = !!block?.more;
          } catch {
            // Service not ready yet; the next flush picks the data up.
          }
        }
        await saveBuffered();
      }
    })().finally(() => { flushingRef.current = null; });
    return flushingRef.current;
  }, [ingestNative, saveBuffered]);

  // Wires sensors (browser) and timers to a trip, new or resumed. In the APK
  // the background service does the sensing and the timers drain it.
  const openSession = useCallback((tripObj, seq, earlier = []) => {
    const now = Date.now();
    tripRef.current = tripObj;
    detectorRef.current = createCrashDetector();
    bufRef.current = { accel: [], gps: [], t0: now, seq };
    lastFixRef.current = null;
    lastSampleRef.current = null;
    lastRuleTRef.current = null;
    statsRef.current = {
      distanceM: tripObj.distanceM || 0,
      samples: tripObj.samples || 0,
      gapMs: tripObj.gapMs || 0,
      droppedSamples: tripObj.droppedSamples || 0,
      peakG: 0,
      currentG: null,
      hz: 0,
      hzCount: 0,
      hzStart: now,
      fixCount: 0,
      accOver50: 0,
      accValues: [],
    };
    // GPS quality covers the whole trip, including what was saved before a resume.
    for (const chunk of earlier) for (const fix of chunk.gps || []) noteFix(statsRef.current, fix);
    setTrip(tripObj);

    const onMotion = (event) => {
      const acc = event.accelerationIncludingGravity;
      if (!acc || acc.x == null) return;
      const t = Date.now();
      const s = statsRef.current;
      const buf = bufRef.current;
      if (lastSampleRef.current !== null && t - lastSampleRef.current > SENSOR_GAP_MS) {
        s.gapMs += t - lastSampleRef.current;
      }
      lastSampleRef.current = t;
      buf.accel.push(t - buf.t0, acc.x, acc.y, acc.z);
      s.samples += 1;
      s.hzCount += 1;
      const g = gForceOf(acc.x, acc.y, acc.z);
      if (g > s.peakG) s.peakG = g;
      s.currentG = g;
      recordTrigger(detectorRef.current.onAccel(g, t));
    };

    const onFix = (pos, fresh) => {
      const { latitude, longitude, speed, accuracy } = pos.coords;
      const rx = Date.now();
      const fix = {
        t: pos.timestamp,
        ruleEligible: fresh,
        rx,
        lat: latitude,
        lon: longitude,
        speed,
        accuracy,
        speedKmh: speed != null ? speed * 3.6 : null,
      };
      statsRef.current.distanceM += distanceStepM(lastFixRef.current, fix);
      lastFixRef.current = fix;
      bufRef.current.gps.push({ t: fix.t, ruleEligible: fix.ruleEligible, rx, lat: fix.lat, lon: fix.lon, speed, accuracy });
      noteFix(statsRef.current, fix);
      // No speed reading means no velocity check; a low-accuracy fix is too
      // noisy to decide whether someone crashed.
      if (
        speed != null &&
        fixUsableForRule(fix) &&
        (lastRuleTRef.current == null || fix.t > lastRuleTRef.current)
      ) {
        lastRuleTRef.current = fix.t;
        recordTrigger(detectorRef.current.onGps(fix.speedKmh, fix.t, rx));
      }
    };

    const listeners = [];
    if (!NativeTripLogger) {
      window.addEventListener('devicemotion', onMotion);
      const stopWatching = watchGps(onFix, err => {
        if (err.code === 1) setError('GPS permission was denied. Trip detection is unavailable.');
      }, { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 });
      listeners.push(() => window.removeEventListener('devicemotion', onMotion), stopWatching);
    }
    // In the APK the service keeps sensing with the screen off, so the screen
    // lock is not needed there.
    const releaseWake = NativeTripLogger ? () => {} : holdScreenAwake(setScreenAwake);
    if (NativeTripLogger) setScreenAwake(true);
    const flushTimer = setInterval(flush, FLUSH_EVERY_MS);
    const uiTimer = setInterval(() => {
      const s = statsRef.current;
      const nowT = Date.now();
      // A hard-braking candidate expires on time, not on the next GPS fix, so
      // ask the detector here or the event would be lost.
      // The Android app gets data in batches and expires candidates there.
      if (!NativeTripLogger) recordTrigger(detectorRef.current.poll(nowT));
      s.hz = NativeTripLogger
        ? s.nativeHz ?? 0
        : s.hzCount / Math.max(1, (nowT - s.hzStart) / 1000);
      s.hzCount = 0;
      s.hzStart = nowT;
      const t = tripRef.current;
      const elapsedMs = nowT - t.startedAt;
      const lastFix = lastFixRef.current;
      const speedTrusted = lastFix && fixUsableForRule(lastFix) && nowT - (lastFix.rx ?? lastFix.t) < 30_000;
      setLive({
        elapsedMs,
        km: s.distanceM / 1000,
        speedKmh: speedTrusted ? lastFix?.speedKmh ?? null : null,
        speedUnreliable: !!lastFix && !speedTrusted,
        accuracy: lastFix?.accuracy ?? null,
        hz: s.hz,
        peakG: s.peakG,
        currentG: s.currentG,
        triggers: t.triggers,
        fixCount: s.fixCount,
        // No samples is not coverage — it is missing data.
        coverage: s.samples === 0 || elapsedMs <= 0 ? null : Math.max(0, 1 - s.gapMs / elapsedMs),
      });
    }, 1_000);

    cleanupRef.current = [
      ...listeners,
      releaseWake,
      () => clearInterval(flushTimer),
      () => clearInterval(uiTimer),
    ];
  }, [flush, recordTrigger]);

  /**
   * Picks an unfinished trip back up after the page or app was closed. Time
   * the browser was away counts as not sensed; in the APK the service may
   * have kept recording, and that data is drained on the next flush.
   */
  const resume = useCallback(async (saved) => {
    setError(null);
    if (tripRef.current) return;
    const status = NativeTripLogger
      ? await NativeTripLogger.status().catch(() => null)
      : null;
    const serviceRunning = !!status?.running;
    if (status) setServiceAlerts(!!status.alerts);
    if (!NativeTripLogger && (await ensureMotionPermission()) !== 'granted') {
      setError('Motion sensor permission is needed to log a trip.');
      return;
    }
    if (NativeTripLogger && !serviceRunning) {
      try {
        if(saved.realAlerts){
          const r=await NativeTripLogger.readiness();
          if(!r.gps || !r.location || !r.motion || !r.notifications || !r.sms || !r.sim || !r.service || !getEmergencyContacts().length){
            setError('Check protected trip permissions and contacts before resuming.');return;
          }
        }
        const options = serviceOptions(saved, getEmergencyContacts(), getMedicalId().name);
        if (saved.realAlerts && !options.alerts) {
          setError('Restore an emergency contact before resuming with alerts.');
          return;
        }
        await NativeTripLogger.start(options);
      } catch (e) {
        setError(e?.message || 'Could not restart background logging.');
        return;
      }
    }
    const lastSeen = saved.lastSavedAt || saved.startedAt;
    const away = serviceRunning ? 0 : Math.max(0, Date.now() - lastSeen);
    const tripObj = {
      ...saved,
      endedAt: null,
      triggers: saved.triggers || [],
      marks: saved.marks || [],
      gapMs: (saved.gapMs || 0) + away,
      resumes: [...(saved.resumes || []), { at: Date.now(), awayMs: away }],
    };
    const earlier = await loadChunks(saved.id).catch(() => []);
    await saveTrip(tripObj);
    openSession(tripObj, saved.nextSeq ?? 0, earlier);
  }, [openSession]);

  /** Closes a trip that cannot be resumed, keeping the data saved so far. */
  const finishSaved = useCallback(async (saved) => {
    // Ending an interrupted trip must also end the service, or it keeps
    // sensing and watching for crashes with nothing on screen to show it.
    if (NativeTripLogger) {
      try {
        await NativeTripLogger.stop();
      } catch {
        // Service already gone; still mark the trip closed.
      }
    }
    await saveTrip({ ...saved, endedAt: saved.lastSavedAt || saved.startedAt, closedAfterInterruption: true });
  }, []);

  const start = useCallback(async (meta) => {
    setError(null);
    if (NativeTripLogger) {
      try {
        const options = serviceOptions(meta, getEmergencyContacts(), getMedicalId().name);
        if (meta.realAlerts && !options.alerts) {
          setError('Save an emergency contact before enabling alerts.');
          return;
        }
        await NativeTripLogger.start(options);
        const st = await NativeTripLogger.status().catch(() => null);
        if (st) setServiceAlerts(!!st.alerts);
      } catch (e) {
        setError(e?.message || 'Could not start background logging.');
        return;
      }
    } else {
      const motion = await ensureMotionPermission();
      if (motion !== 'granted') {
        setError('Motion sensor permission is needed to log a trip.');
        return;
      }
      if (!navigator.geolocation) {
        setError('This device has no GPS access in the browser.');
        return;
      }
    }

    const startedAt = Date.now();
    const newTrip = {
      id: `trip-${startedAt}`,
      startedAt,
      endedAt: null,
      ...meta,
      triggers: [],
      marks: [],
      distanceM: 0,
      samples: 0,
      gapMs: 0,
      triggerCount: 0,
      userAgent: navigator.userAgent,
    };
    try {
      await saveTrip(newTrip);
    } catch {
      if (NativeTripLogger) await NativeTripLogger.stop().catch(() => {});
      setError('Trip storage failed. Recording was not started.');
      return;
    }
    openSession(newTrip, 0);
  }, [openSession]);

  const mark = useCallback((label) => {
    const t = tripRef.current;
    if (!t) return;
    const fix = lastFixRef.current;
    t.marks = [...t.marks, { t: Date.now(), label, lat: fix?.lat ?? null, lon: fix?.lon ?? null }];
  }, []);

  const stop = useCallback(async () => {
    cleanupRef.current.forEach((fn) => fn());
    cleanupRef.current = [];
    if (NativeTripLogger) {
      // Stopping hands over one last block, so read any earlier ones first.
      await flush();
      try {
        ingestNative(await NativeTripLogger.stop());
      } catch {
        // The service may already be gone; keep what was saved.
      }
    }
    if (tripRef.current) {
      // No more data is coming, so a waiting candidate is settled now.
      recordTrigger(detectorRef.current.poll(Number.MAX_SAFE_INTEGER));
      // Time since the last motion event also counts as uncovered.
      const s = statsRef.current;
      if (lastSampleRef.current !== null && Date.now() - lastSampleRef.current > SENSOR_GAP_MS) {
        s.gapMs += Date.now() - lastSampleRef.current;
      }
      tripRef.current = { ...tripRef.current, endedAt: Date.now() };
      await flush();
    }
    tripRef.current = null;
    setTrip(null);
    setLive(null);
    setServiceAlerts(null);
  }, [flush, ingestNative, recordTrigger]);

  useEffect(() => () => cleanupRef.current.forEach((fn) => fn()), []);

  return { trip, live, screenAwake, error, serviceAlerts, start, stop, mark, resume, finishSaved };
}
