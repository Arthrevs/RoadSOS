import { useCallback, useEffect, useRef, useState } from 'react';
import { createCrashDetector, gForceOf } from '../utils/crashDetector';
import { base64ToFloats, distanceStepM } from '../utils/tripMath';
import { NativeTripLogger, serviceOptions } from '../utils/nativeTripLogger';
import { getEmergencyContacts, getMedicalId } from '../utils/medicalId';
import { saveChunk, saveTrip } from '../utils/tripStore';
import { holdScreenAwake } from '../utils/wakeLock';

const FLUSH_EVERY_MS = 10_000;
// A pause longer than this between motion events means sensing stopped
// (screen off, app switched, OS throttling) and that time was not covered.
const SENSOR_GAP_MS = 2_000;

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

  const tripRef = useRef(null);
  const detectorRef = useRef(null);
  const bufRef = useRef({ accel: [], gps: [], t0: 0, seq: 0 });
  const lastFixRef = useRef(null);
  const lastSampleRef = useRef(null);
  const statsRef = useRef(null);
  const cleanupRef = useRef([]);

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
        if (e.f.speed != null) recordTrigger(detectorRef.current.onGps(fix.speedKmh, fix.t, e.at));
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
      recordTrigger(detectorRef.current.onAccel(g, e.at));
    }
    if (chunk.droppedSamples) s.droppedSamples = chunk.droppedSamples;
    // Data arrives in 10 s batches, so the rate comes from the batch itself.
    if (raw.length >= 8) {
      const spanS = (raw[raw.length - 4] - raw[0]) / 1000;
      if (spanS > 0) s.nativeHz = (raw.length / 4 - 1) / spanS;
    }
  }, [recordTrigger]);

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
      t0: buf.t0,
      accel: new Float32Array(buf.accel),
      gps: buf.gps,
    };
    bufRef.current = { accel: [], gps: [], t0: Date.now(), seq: buf.seq + 1 };
    const s = statsRef.current;
    const updated = {
      ...t,
      distanceM: s.distanceM,
      samples: s.samples,
      gapMs: s.gapMs,
      droppedSamples: s.droppedSamples || 0,
      triggerCount: t.triggers.length,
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
    detectorRef.current = createCrashDetector();
    bufRef.current = { accel: [], gps: [], t0: now, seq };
    lastFixRef.current = null;
    lastSampleRef.current = null;
    statsRef.current = {
      distanceM: tripObj.distanceM || 0,
      samples: tripObj.samples || 0,
      gapMs: tripObj.gapMs || 0,
      droppedSamples: tripObj.droppedSamples || 0,
      peakG: 0,
      hz: 0,
      hzCount: 0,
      hzStart: now,
    };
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
      recordTrigger(detectorRef.current.onAccel(g, t));
    };

    const onFix = (pos) => {
      const { latitude, longitude, speed, accuracy } = pos.coords;
      const rx = Date.now();
      const fix = {
        t: pos.timestamp,
        rx,
        lat: latitude,
        lon: longitude,
        speed,
        accuracy,
        speedKmh: speed != null ? speed * 3.6 : null,
      };
      statsRef.current.distanceM += distanceStepM(lastFixRef.current, fix);
      lastFixRef.current = fix;
      bufRef.current.gps.push({ t: fix.t, rx, lat: fix.lat, lon: fix.lon, speed, accuracy });
      // Same guard as useLocation: no speed reading means no velocity check.
      if (speed != null) recordTrigger(detectorRef.current.onGps(fix.speedKmh, fix.t, rx));
    };

    const listeners = [];
    if (!NativeTripLogger) {
      window.addEventListener('devicemotion', onMotion);
      const watchId = navigator.geolocation.watchPosition(
        onFix,
        () => {},
        { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 },
      );
      listeners.push(
        () => window.removeEventListener('devicemotion', onMotion),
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
      s.hz = NativeTripLogger
        ? s.nativeHz ?? 0
        : s.hzCount / Math.max(1, (nowT - s.hzStart) / 1000);
      s.hzCount = 0;
      s.hzStart = nowT;
      const t = tripRef.current;
      const elapsedMs = nowT - t.startedAt;
      setLive({
        elapsedMs,
        km: s.distanceM / 1000,
        speedKmh: lastFixRef.current?.speedKmh ?? null,
        accuracy: lastFixRef.current?.accuracy ?? null,
        hz: s.hz,
        peakG: s.peakG,
        triggers: t.triggers,
        coverage: elapsedMs > 0 ? Math.max(0, 1 - s.gapMs / elapsedMs) : 1,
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
    const serviceRunning = NativeTripLogger
      ? await NativeTripLogger.status().then((s) => s.running).catch(() => false)
      : false;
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
    await saveTrip({ ...saved, endedAt: saved.lastSavedAt || saved.startedAt, closedAfterInterruption: true });
  }, []);

  const start = useCallback(async (meta) => {
    setError(null);
    if (NativeTripLogger) {
      try {
        await NativeTripLogger.start(serviceOptions(meta, getEmergencyContacts(), getMedicalId().name));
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
  }, [flush, ingestNative]);

  useEffect(() => () => cleanupRef.current.forEach((fn) => fn()), []);

  return { trip, live, screenAwake, error, start, stop, mark, resume, finishSaved };
}
