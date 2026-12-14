import { useCallback, useEffect, useRef, useState } from 'react';
import { createCrashDetector, gForceOf } from '../utils/crashDetector';
import { createTripFeed, fixUsable } from '../utils/tripFeed';
import { base64ToFloats, distanceStepM } from '../utils/tripMath';
import { NativeTripLogger, serviceOptions } from '../utils/nativeTripLogger';
import { getEmergencyContacts, getMedicalId } from '../utils/medicalId';
import { saveChunk, saveTrip } from '../utils/tripStore';
import { holdScreenAwake } from '../utils/wakeLock';

const FLUSH_EVERY_MS = 10_000;
// A pause longer than this between motion events means sensing stopped
// (screen off, app switched, OS throttling) and that time was not covered.
const SENSOR_GAP_MS = 2_000;
// A trip whose fixes are mostly worse than this is not usable for the study.
// Speed and crash detection use the stricter gate in tripFeed.js.
const MAX_USABLE_ACCURACY_M = 50;
// A speed older than this is not the current speed. The APK hands data over in
// 10 s batches, so its limit has to be longer than one batch.
const STALE_FIX_MS = NativeTripLogger ? 15_000 : 10_000;
// Browser only: restart a location watch that has been silent this long.
const WATCH_SILENT_MS = 60_000;
const MAX_EVENTS = 500;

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
    if (fix.accuracy > MAX_USABLE_ACCURACY_M) stats.accOver50 += 1;
  }
}

/**
 * A trip is only usable for the false-alarm study if the GPS was good enough
 * for long enough. Indoors at ±156 m the distance and speed are fiction.
 */
function tripUsable(stats) {
  if (!stats || stats.fixCount === 0) return false;
  const med = median(stats.accValues);
  if (med != null && med > MAX_USABLE_ACCURACY_M) return false;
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
  const feedRef = useRef(null);
  const bufRef = useRef({ accel: [], gps: [], t0: null, mt0: null, seq: 0 });
  const lastFixRef = useRef(null);
  const lastSampleRef = useRef(null);
  const statsRef = useRef(null);
  const cleanupRef = useRef([]);

  const recordTriggers = useCallback((hits) => {
    const t = tripRef.current;
    if (!hits.length || !t) return;
    const fix = lastFixRef.current;
    const speedKmh = fix && fixUsable(fix) ? fix.speedKmh : null;
    t.triggers = [
      ...t.triggers,
      ...hits.map((hit) => ({ ...hit, lat: fix?.lat ?? null, lon: fix?.lon ?? null, speedKmh })),
    ];
  }, []);

  // Diagnostics (GPS lost, screen off, ...) are saved with the trip.
  const noteEvents = useCallback((list) => {
    const t = tripRef.current;
    if (!list?.length || !t) return;
    t.events = [...(t.events || []), ...list].slice(-MAX_EVENTS);
  }, []);

  // Stores one motion sample. Offsets come from the monotonic clock, so two
  // samples never share a time just because they were delivered together.
  const bufferSample = (wall, mono, x, y, z) => {
    const buf = bufRef.current;
    if (buf.t0 == null) {
      buf.t0 = wall;
      buf.mt0 = mono;
    }
    buf.accel.push(mono != null && buf.mt0 != null ? mono - buf.mt0 : wall - buf.t0, x, y, z);
  };

  // Native path: the background service hands over everything recorded since
  // the last call. Events are replayed in time order so the detector sees
  // them as it would have live.
  const ingestNative = useCallback((chunk) => {
    if (!chunk || chunk.t0 == null) return;
    const s = statsRef.current;
    const raw = chunk.accel ? base64ToFloats(chunk.accel) : new Float32Array(0);
    const events = [];
    for (let i = 0; i < raw.length; i += 4) events.push({ at: chunk.t0 + raw[i], i });
    for (const f of chunk.gps || []) events.push({ at: f.rx ?? f.t, f });
    noteEvents(chunk.events);
    events.sort((a, b) => a.at - b.at);

    for (const e of events) {
      if (e.f) {
        const fix = { ...e.f, speedKmh: e.f.speed != null ? e.f.speed * 3.6 : null };
        s.distanceM += distanceStepM(lastFixRef.current, fix);
        lastFixRef.current = fix;
        bufRef.current.gps.push(e.f);
        noteFix(s, fix);
        recordTriggers(feedRef.current.fix(e.f, { wall: e.at, mono: e.f.rxm }));
        continue;
      }
      const [x, y, z] = [raw[e.i + 1], raw[e.i + 2], raw[e.i + 3]];
      if (lastSampleRef.current !== null && e.at - lastSampleRef.current > SENSOR_GAP_MS) {
        s.gapMs += e.at - lastSampleRef.current;
      }
      lastSampleRef.current = e.at;
      const mono = chunk.mt0 != null ? chunk.mt0 + raw[e.i] : undefined;
      bufferSample(e.at, mono, x, y, z);
      s.samples += 1;
      s.hzCount += 1;
      const g = gForceOf(x, y, z);
      if (g > s.peakG) s.peakG = g;
      s.currentG = g;
      recordTriggers(feedRef.current.accel(g, { wall: e.at, mono }));
    }
    // Candidates expire against the data's own clock: an impact may still be
    // waiting in the next batch, so the wall clock must not expire them.
    const last = events[events.length - 1];
    if (last) {
      const mono = last.f ? last.f.rxm : chunk.mt0 != null ? chunk.mt0 + raw[last.i] : undefined;
      recordTriggers(feedRef.current.poll({ wall: last.at, mono }));
    }
    if (chunk.droppedSamples) s.droppedSamples = chunk.droppedSamples;
    // Data arrives in 10 s batches, so the rate comes from the batch itself.
    if (raw.length >= 8) {
      const spanS = (raw[raw.length - 4] - raw[0]) / 1000;
      if (spanS > 0) s.nativeHz = (raw.length / 4 - 1) / spanS;
    }
  }, [recordTriggers, noteEvents]);

  const flush = useCallback(async () => {
    const t = tripRef.current;
    if (!t) return;
    if (NativeTripLogger && !t.endedAt) {
      try {
        ingestNative(await NativeTripLogger.drain());
      } catch {
        // Service not ready yet; the next flush picks the data up.
      }
    }
    const buf = bufRef.current;
    const chunk = {
      tripId: t.id,
      seq: buf.seq,
      t0: buf.t0 ?? Date.now(),
      mt0: buf.mt0,
      accel: new Float32Array(buf.accel),
      gps: buf.gps,
    };
    bufRef.current = { accel: [], gps: [], t0: null, mt0: null, seq: buf.seq + 1 };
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
  }, [ingestNative]);

  // Wires sensors (browser) and timers to a trip, new or resumed. In the APK
  // the background service does the sensing and the timers drain it.
  const openSession = useCallback((tripObj, seq) => {
    const now = Date.now();
    tripRef.current = tripObj;
    feedRef.current = createTripFeed(createCrashDetector());
    bufRef.current = { accel: [], gps: [], t0: null, mt0: null, seq };
    lastFixRef.current = null;
    lastSampleRef.current = null;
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
    setTrip(tripObj);

    const onMotion = (event) => {
      const acc = event.accelerationIncludingGravity;
      if (!acc || acc.x == null) return;
      const t = Date.now();
      // When the reading was dispatched, on the monotonic clock.
      const mono = event.timeStamp || performance.now();
      const s = statsRef.current;
      if (lastSampleRef.current !== null && t - lastSampleRef.current > SENSOR_GAP_MS) {
        s.gapMs += t - lastSampleRef.current;
      }
      lastSampleRef.current = t;
      bufferSample(t, mono, acc.x, acc.y, acc.z);
      s.samples += 1;
      s.hzCount += 1;
      const g = gForceOf(acc.x, acc.y, acc.z);
      if (g > s.peakG) s.peakG = g;
      s.currentG = g;
      recordTriggers(feedRef.current.accel(g, { wall: t, mono }));
    };

    const onFix = (pos) => {
      const { latitude, longitude, speed, accuracy } = pos.coords;
      const rx = Date.now();
      const rxm = performance.now();
      const fix = {
        t: pos.timestamp,
        rx,
        rxm,
        lat: latitude,
        lon: longitude,
        speed,
        accuracy,
        speedKmh: speed != null ? speed * 3.6 : null,
      };
      statsRef.current.distanceM += distanceStepM(lastFixRef.current, fix);
      lastFixRef.current = fix;
      bufRef.current.gps.push({ t: fix.t, rx, rxm, lat: fix.lat, lon: fix.lon, speed, accuracy });
      noteFix(statsRef.current, fix);
      recordTriggers(feedRef.current.fix(fix, { wall: rx, mono: rxm }));
    };

    const listeners = [];
    if (!NativeTripLogger) {
      window.addEventListener('devicemotion', onMotion);
      let watchId = null;
      let heardAt = performance.now();
      const watch = () => {
        watchId = navigator.geolocation.watchPosition(
          (pos) => {
            heardAt = performance.now();
            onFix(pos);
          },
          (err) => noteEvents([{ t: Date.now(), type: 'watch_error', detail: `${err.code} ${err.message}` }]),
          { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 },
        );
      };
      watch();
      const restartTimer = setInterval(() => {
        const silent = performance.now() - heardAt;
        if (silent < WATCH_SILENT_MS) return;
        noteEvents([{ t: Date.now(), type: 'gps_restart', detail: `silent ${Math.round(silent / 1000)} s` }]);
        navigator.geolocation.clearWatch(watchId);
        heardAt = performance.now();
        watch();
      }, 10_000);
      const onVisibility = () => noteEvents([{ t: Date.now(), type: 'visibility', detail: document.visibilityState }]);
      document.addEventListener('visibilitychange', onVisibility);
      listeners.push(
        () => window.removeEventListener('devicemotion', onMotion),
        () => document.removeEventListener('visibilitychange', onVisibility),
        () => clearInterval(restartTimer),
        () => navigator.geolocation.clearWatch(watchId),
      );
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
      // In the APK data arrives in batches and ingestNative does this instead.
      if (!NativeTripLogger) {
        recordTriggers(feedRef.current.poll({ wall: nowT, mono: performance.now() }));
      }
      s.hz = NativeTripLogger
        ? s.nativeHz ?? 0
        : s.hzCount / Math.max(1, (nowT - s.hzStart) / 1000);
      s.hzCount = 0;
      s.hzStart = nowT;
      const t = tripRef.current;
      const elapsedMs = nowT - t.startedAt;
      const lastFix = lastFixRef.current;
      const fixAgeMs = lastFix ? nowT - (lastFix.rx ?? lastFix.t) : null;
      const gpsLost = fixAgeMs != null && fixAgeMs > STALE_FIX_MS;
      const speedTrusted = !!lastFix && fixUsable(lastFix) && !gpsLost;
      setLive({
        elapsedMs,
        km: s.distanceM / 1000,
        speedKmh: speedTrusted ? lastFix?.speedKmh ?? null : null,
        speedUnreliable: !!lastFix && !speedTrusted,
        gpsLostMs: gpsLost ? fixAgeMs : null,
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
  }, [flush, recordTriggers, noteEvents]);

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
        await NativeTripLogger.start(serviceOptions(saved, getEmergencyContacts(), getMedicalId().name));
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
    await saveTrip(tripObj);
    openSession(tripObj, saved.nextSeq ?? 0);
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
        await NativeTripLogger.start(serviceOptions(meta, getEmergencyContacts(), getMedicalId().name));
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
    await saveTrip(newTrip);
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
      try {
        ingestNative(await NativeTripLogger.stop());
      } catch {
        // The service may already be gone; keep what was saved.
      }
    }
    if (tripRef.current) {
      recordTriggers(feedRef.current.flush());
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
  }, [flush, ingestNative, recordTriggers]);

  useEffect(() => () => cleanupRef.current.forEach((fn) => fn()), []);

  return { trip, live, screenAwake, error, serviceAlerts, start, stop, mark, resume, finishSaved };
}
