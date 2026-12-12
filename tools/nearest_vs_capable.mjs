#!/usr/bin/env node
/**
 * How often is the nearest hospital one that cannot treat a serious crash
 * injury? Points are sampled along the routes of exported trips, so the
 * answer is for roads the team actually travelled.
 *
 *   node tools/nearest_vs_capable.mjs --hospitals frontend/src/data/hospital_capability.json \
 *        --profile major --every-km 1 trips/*.json
 *
 * Distances are straight-line km; road distance is longer, so treat the
 * extra-distance figures as lower bounds.
 */

import { readFileSync } from 'node:fs';
import { nearestVsCapable, statusFor } from '../frontend/src/utils/hospitalCapability.js';
import { sampleTrack } from '../frontend/src/utils/tripReplay.js';

const args = process.argv.slice(2);
let hospitalsPath = null;
let profile = 'major';
let everyKm = 1;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--hospitals') hospitalsPath = args[++i];
  else if (args[i] === '--profile') profile = args[++i];
  else if (args[i] === '--every-km') everyKm = Number(args[++i]);
  else files.push(args[i]);
}
if (!hospitalsPath || !files.length) {
  console.error('usage: node tools/nearest_vs_capable.mjs --hospitals <capability.json> [--profile major] [--every-km 1] <trip.json ...>');
  process.exit(1);
}

const data = JSON.parse(readFileSync(hospitalsPath, 'utf8'));
if (!data.profiles?.[profile]) {
  console.error(`Unknown profile "${profile}". Profiles in file: ${Object.keys(data.profiles || {}).join(', ')}`);
  process.exit(1);
}

const statuses = { can_treat: 0, cannot_treat: 0, unknown: 0 };
for (const h of data.hospitals || []) statuses[statusFor(h, profile, data).status] += 1;
console.log(`Profile "${profile}" needs: ${data.profiles[profile].join(', ')}`);
console.log(`Hospitals on record: ${data.hospitals.length} (can treat ${statuses.can_treat}, cannot ${statuses.cannot_treat}, unconfirmed ${statuses.unknown})`);
if (!data.profiles_reviewed_by) console.log('WARNING: profiles not yet reviewed by a doctor (profiles_reviewed_by is empty).');

const points = files.flatMap((p) => sampleTrack(JSON.parse(readFileSync(p, 'utf8')), everyKm));
const results = points.map((pt) => nearestVsCapable(pt, profile, data)).filter((r) => r.nearest);
const wrong = results.filter((r) => !r.nearestCanTreat);
const none = results.filter((r) => !r.nearestCapable);
const extra = results
  .filter((r) => r.nearestCapable && !r.nearestCanTreat)
  .map((r) => r.nearestCapable.km - r.nearest.km)
  .sort((a, b) => a - b);
const median = extra.length ? extra[Math.floor(extra.length / 2)] : null;

console.log(`\nRoute points: ${results.length} (every ${everyKm} km)`);
if (!results.length) process.exit(0);
console.log(`Nearest hospital cannot treat (or is unconfirmed): ${wrong.length} of ${results.length} (${((wrong.length / results.length) * 100).toFixed(1)}%)`);
console.log(`No hospital on record can treat: ${none.length} points`);
if (median != null) {
  console.log(`Extra straight-line distance to one that can: median ${median.toFixed(1)} km, max ${extra[extra.length - 1].toFixed(1)} km`);
}
