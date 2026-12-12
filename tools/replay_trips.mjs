#!/usr/bin/env node
/**
 * Replays exported trip logs (roadsos-trip/1 JSON from the /log screen)
 * through the app's crash rule and reports would-alert rates.
 *
 *   node tools/replay_trips.mjs trips/*.json
 *   node tools/replay_trips.mjs trips/*.json --set gThreshold=4 --set speedFromKmh=30
 *
 * Every trip on real roads is a non-crash, so each would-alert is a false
 * alarm. Tune thresholds on one set of trips and report on a different set.
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createCrashDetector, gForceOf } from '../frontend/src/utils/crashDetector.js';
import { distanceStepM } from '../frontend/src/utils/tripMath.js';

function floats(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

// Solar elevation in degrees (NOAA approximation), used to label night.
function sunElevation(t, lat, lon) {
  const d = new Date(t);
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  const day = (t - start) / 86_400_000;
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

function replay(doc, overrides) {
  const events = [];
  for (const c of doc.chunks) {
    const a = floats(c.accel);
    for (let i = 0; i < a.length; i += 4) events.push({ kind: 'a', at: c.t0 + a[i], g: gForceOf(a[i + 1], a[i + 2], a[i + 3]) });
    for (const f of c.gps) events.push({ kind: 'g', at: f.rx ?? f.t, f });
  }
  events.sort((x, y) => x.at - y.at);

  const det = createCrashDetector(overrides);
  const hits = [];
  let prev = null;
  let km = 0;
  let nightKm = 0;
  let peakG = 0;
  for (const e of events) {
    if (e.kind === 'a') {
      peakG = Math.max(peakG, e.g);
      const h = det.onAccel(e.g, e.at);
      if (h) hits.push(h);
      continue;
    }
    const f = { ...e.f, t: e.f.t };
    const step = distanceStepM(prev, f) / 1000;
    km += step;
    if (step > 0 && sunElevation(f.t, f.lat, f.lon) < -6) nightKm += step;
    prev = f;
    if (f.speed != null) {
      const h = det.onGps(f.speed * 3.6, f.t, e.at);
      if (h) hits.push(h);
    }
  }
  const { trip } = doc;
  const hours = ((trip.endedAt || trip.lastSavedAt || trip.startedAt) - trip.startedAt) / 3_600_000;
  const covered = hours > 0 ? 1 - (trip.gapMs || 0) / (hours * 3_600_000) : 1;
  return { trip, km, nightKm, hours, covered, peakG, hits };
}

const args = process.argv.slice(2);
const overrides = {};
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--set') {
    const [k, v] = args[++i].split('=');
    overrides[k] = Number(v);
  } else files.push(args[i]);
}
if (!files.length) {
  console.error('usage: node tools/replay_trips.mjs <trip.json ...> [--set key=value]');
  process.exit(1);
}

const rows = files.map((p) => ({ file: basename(p), ...replay(JSON.parse(readFileSync(p, 'utf8')), overrides) }));
const fmt = (n, d = 1) => (n == null || !Number.isFinite(n) ? '-' : n.toFixed(d));

console.log(Object.keys(overrides).length ? `Overrides: ${JSON.stringify(overrides)}` : 'Thresholds: app defaults');
console.log('file | vehicle | phone | km | night km | hours | sensed | peak g | would-alert');
for (const r of rows) {
  console.log([r.file, r.trip.vehicle, r.trip.placement, fmt(r.km), fmt(r.nightKm), fmt(r.hours, 2),
    `${Math.round(r.covered * 100)}%`, fmt(r.peakG), r.hits.length].join(' | '));
}

const groups = new Map();
for (const r of rows) {
  for (const key of ['all', `vehicle:${r.trip.vehicle}`, `phone:${r.trip.placement}`, `rain:${r.trip.rain ? 'yes' : 'no'}`]) {
    const g = groups.get(key) || { km: 0, nightKm: 0, hours: 0, hits: 0, trips: 0 };
    g.km += r.km; g.nightKm += r.nightKm; g.hours += r.hours; g.hits += r.hits.length; g.trips += 1;
    groups.set(key, g);
  }
}
console.log('\ngroup | trips | km | night km | hours | would-alert | per 100 km | per hour');
for (const [k, g] of groups) {
  console.log([k, g.trips, fmt(g.km), fmt(g.nightKm), fmt(g.hours, 2), g.hits,
    fmt(g.km ? (g.hits / g.km) * 100 : null, 2), fmt(g.hours ? g.hits / g.hours : null, 2)].join(' | '));
}
