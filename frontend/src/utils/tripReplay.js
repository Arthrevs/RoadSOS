/**
 * Offline analysis of exported trips (roadsos-trip/1). Shared by
 * tools/replay_trips.mjs and tools/nearest_vs_capable.mjs, and kept here so
 * Vitest covers it. Works in Node and the browser.
 */

import { createCrashDetector, gForceOf } from './crashDetector.js';
import { base64ToFloats, distanceStepM, haversineM } from './tripMath.js';

// Civil twilight: the sun this far below the horizon counts as night.
const NIGHT_SUN_ELEVATION_DEG = -6;

/** Solar elevation in degrees (NOAA approximation, within about 1°). */
export function sunElevation(t, lat, lon) {
  const d = new Date(t);
  const day = (t - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86_400_000;
  const g = ((2 * Math.PI) / 365) * (day - 1);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
    - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  const ha = ((minutes + eqt + 4 * lon) / 4 - 180) * (Math.PI / 180);
  const latR = (lat * Math.PI) / 180;
  const cosZ = Math.sin(latR) * Math.sin(decl) + Math.cos(latR) * Math.cos(decl) * Math.cos(ha);
  return 90 - (Math.acos(Math.min(1, Math.max(-1, cosZ))) * 180) / Math.PI;
}

export function isNightAt(t, lat, lon) {
  return sunElevation(t, lat, lon) < NIGHT_SUN_ELEVATION_DEG;
}

/** All motion samples and GPS fixes of a trip, merged in arrival order. */
export function tripEvents(doc) {
  const events = [];
  for (const c of doc.chunks || []) {
    const a = base64ToFloats(c.accel || '');
    for (let i = 0; i + 3 < a.length; i += 4) {
      events.push({ kind: 'a', at: c.t0 + a[i], g: gForceOf(a[i + 1], a[i + 2], a[i + 3]) });
    }
    for (const f of c.gps || []) events.push({ kind: 'g', at: f.rx ?? f.t, f });
  }
  return events.sort((x, y) => x.at - y.at);
}

/**
 * Runs the app's crash rule over a whole trip.
 *
 * `alerts` are events the app would have texted someone about; `candidates`
 * are speed collapses with no impact evidence, i.e. what the older speed-only
 * rule would have escalated. Reporting both is the point of the field study.
 */
export function replayTrip(doc, overrides = {}) {
  const det = createCrashDetector(overrides);
  const hits = [];
  let prev = null;
  let km = 0;
  let nightKm = 0;
  let peakG = 0;
  let lastRuleT = null;
  let lastAt = null;
  for (const e of tripEvents(doc)) {
    lastAt = e.at;
    if (e.kind === 'a') {
      if (e.g > peakG) peakG = e.g;
      const h = det.onAccel(e.g, e.at);
      if (h) hits.push(h);
      continue;
    }
    const f = e.f;
    const step = distanceStepM(prev, f) / 1000;
    km += step;
    if (step > 0 && isNightAt(f.t, f.lat, f.lon)) nightKm += step;
    prev = f;

    // Native fixes carry a monotonic stamp; fall back to the GPS time.
    const ruleT = f.mt != null ? f.mt : f.t;
    const accurate = f.accuracy == null || f.accuracy <= 50;
    if (f.speed != null && accurate && (lastRuleT == null || ruleT > lastRuleT)) {
      lastRuleT = ruleT;
      const h = det.onGps(f.speed * 3.6, ruleT, e.at);
      if (h) hits.push(h);
    }
    const expired = det.poll(e.at);
    if (expired) hits.push(expired);
  }
  // A candidate created on the last fix still needs to be flushed.
  if (lastAt != null) {
    const expired = det.poll(lastAt + 5_000);
    if (expired) hits.push(expired);
  }

  const alerts = hits.filter((h) => h.kind !== 'candidate');
  const candidates = hits.filter((h) => h.kind === 'candidate');

  const trip = doc.trip || {};
  const end = trip.endedAt || trip.lastSavedAt || trip.startedAt;
  const hours = Math.max(0, end - trip.startedAt) / 3_600_000;
  const covered = hours > 0 ? Math.max(0, 1 - (trip.gapMs || 0) / (hours * 3_600_000)) : 1;
  return { trip, km, nightKm, hours, covered, peakG, hits, alerts, candidates };
}

/** Totals overall and by vehicle, phone position and rain. */
export function groupResults(rows) {
  const groups = new Map();
  for (const r of rows) {
    const keys = ['all', `vehicle:${r.trip.vehicle}`, `phone:${r.trip.placement}`, `rain:${r.trip.rain ? 'yes' : 'no'}`];
    for (const key of keys) {
      const g = groups.get(key) || {
        trips: 0,
        km: 0,
        nightKm: 0,
        hours: 0,
        hits: 0,
        alerts: 0,
        candidates: 0,
      };
      g.trips += 1;
      g.km += r.km;
      g.nightKm += r.nightKm;
      g.hours += r.hours;
      // `hits` stays the alert count so old reports keep their meaning.
      g.hits += r.alerts.length;
      g.alerts += r.alerts.length;
      g.candidates += r.candidates.length;
      groups.set(key, g);
    }
  }
  for (const g of groups.values()) {
    g.per100km = g.km > 0 ? (g.alerts / g.km) * 100 : null;
    g.candidatesPer100km = g.km > 0 ? (g.candidates / g.km) * 100 : null;
    g.perHour = g.hours > 0 ? g.alerts / g.hours : null;
  }
  return groups;
}

/**
 * Splits trips by start time into a tuning half and a held-out half, so
 * thresholds chosen on one are reported on trips they never saw.
 */
export function splitTrips(docs) {
  const sorted = docs.slice().sort((a, b) => a.trip.startedAt - b.trip.startedAt);
  const cut = Math.ceil(sorted.length / 2);
  return { tune: sorted.slice(0, cut), report: sorted.slice(cut) };
}

/** Points along the GPS track roughly every `everyKm`, from accurate fixes only. */
export function sampleTrack(doc, everyKm = 1) {
  const points = [];
  let prev = null;
  let since = everyKm * 1000;
  for (const e of tripEvents(doc)) {
    if (e.kind !== 'g') continue;
    const f = e.f;
    if (f.accuracy == null || f.accuracy > 50) continue;
    const step = distanceStepM(prev, f);
    // A zero step for a fix that did move is an impossible jump: skip it.
    if (prev && step === 0 && haversineM(prev.lat, prev.lon, f.lat, f.lon) > 0) continue;
    since += step;
    prev = f;
    if (since >= everyKm * 1000) {
      points.push({ lat: f.lat, lon: f.lon, t: f.t });
      since = 0;
    }
  }
  return points;
}
