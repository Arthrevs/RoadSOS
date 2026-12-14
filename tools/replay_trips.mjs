#!/usr/bin/env node
/**
 * Replays exported trip logs (roadsos-trip/1 JSON from the /log screen)
 * through the app's crash rule and reports would-alert rates.
 *
 *   node tools/replay_trips.mjs trips/*.json
 *   node tools/replay_trips.mjs trips/*.json --set gThreshold=4 --set speedFromKmh=30
 *   node tools/replay_trips.mjs trips/*.json --split
 *
 * Every trip on real roads is a non-crash, so each would-alert is a false
 * alarm. --split tunes nothing itself: it reports the earlier half of trips
 * (use those to choose thresholds) and the later half (report those) apart.
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { diagnoseTrip, groupResults, replayTrip, splitTrips } from '../frontend/src/utils/tripReplay.js';

const args = process.argv.slice(2);
const overrides = {};
const files = [];
let split = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--set') {
    const [k, v] = (args[++i] || '').split('=');
    overrides[k] = Number(v);
  } else if (args[i] === '--split') {
    split = true;
  } else {
    files.push(args[i]);
  }
}
if (!files.length) {
  console.error('usage: node tools/replay_trips.mjs <trip.json ...> [--set key=value] [--split]');
  process.exit(1);
}

const fmt = (n, d = 1) => (n == null || !Number.isFinite(n) ? '-' : n.toFixed(d));
const docs = files.map((p) => ({ ...JSON.parse(readFileSync(p, 'utf8')), file: basename(p) }));

function report(title, set) {
  const rows = set.map((doc) => ({ file: doc.file, ...replayTrip(doc, overrides) }));
  console.log(`\n== ${title}`);
  console.log('file | vehicle | phone | km | night km | hours | sensed | peak g | would-alert');
  for (const r of rows) {
    console.log([r.file, r.trip.vehicle, r.trip.placement, fmt(r.km), fmt(r.nightKm), fmt(r.hours, 2),
      `${Math.round(r.covered * 100)}%`, fmt(r.peakG), r.hits.length].join(' | '));
  }
  console.log('\nfile | fixes | rejected | last fix at s | longest GPS gap s | max km/h | motion Hz | distinct stamps');
  for (const doc of set) {
    const d = diagnoseTrip(doc);
    console.log([doc.file, d.fixes, d.rejectedFixes, fmt(d.lastFixAfterS, 0), fmt(d.longestGapS, 0), fmt(d.maxKmh),
      fmt(d.motionHz, 0), d.distinctStampRatio == null ? '-' : `${Math.round(d.distinctStampRatio * 100)}%`].join(' | '));
    for (const e of d.events) console.log(`    ${new Date(e.t).toISOString()} ${e.type}: ${e.detail}`);
  }
  console.log('\ngroup | trips | km | night km | hours | would-alert | per 100 km | per hour');
  for (const [k, g] of groupResults(rows)) {
    console.log([k, g.trips, fmt(g.km), fmt(g.nightKm), fmt(g.hours, 2), g.hits, fmt(g.per100km, 2), fmt(g.perHour, 2)].join(' | '));
  }
}

console.log(Object.keys(overrides).length ? `Overrides: ${JSON.stringify(overrides)}` : 'Thresholds: app defaults');
if (split) {
  const { tune, report: held } = splitTrips(docs);
  report('Tuning trips (choose thresholds here)', tune);
  report('Held-out trips (report these)', held);
} else {
  report('All trips', docs);
}
