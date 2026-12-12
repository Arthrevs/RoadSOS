#!/usr/bin/env node
/**
 * Builds a call sheet of hospitals near a point from OpenStreetMap, nearest
 * first, with blank capability columns to fill in by phone.
 *
 *   node tools/hospital_call_list.mjs --near 20.2961,85.8245 --km 40 > hospitals_to_call.csv
 *
 * Open the CSV in Excel or Google Sheets, follow docs/HOSPITAL_CALL_SCRIPT.md,
 * then run tools/hospital_sheet_to_json.mjs on the filled sheet.
 * OpenStreetMap misses some hospitals and many phone numbers; add rows by hand
 * (any unique id, e.g. manual-1).
 */

import { readFileSync } from 'node:fs';
import { osmToRows, toCsv } from '../frontend/src/utils/hospitalSheet.js';
import { haversineKm } from '../frontend/src/utils/hospitalCapability.js';

const args = process.argv.slice(2);
let near = null;
let km = 30;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--near') near = args[++i];
  else if (args[i] === '--km') km = Number(args[++i]);
}
const [lat, lon] = (near || '').split(',').map(Number);
if (!Number.isFinite(lat) || !Number.isFinite(lon) || !(km > 0)) {
  console.error('usage: node tools/hospital_call_list.mjs --near <lat,lon> [--km 30] > sheet.csv');
  process.exit(1);
}

const radius = Math.round(km * 1000);
const query = `[out:json][timeout:60];
(
  nwr["amenity"="hospital"](around:${radius},${lat},${lon});
  nwr["healthcare"="hospital"](around:${radius},${lat},${lon});
);
out center tags;`;

// Public Overpass servers are often busy and sometimes answer with an error
// page; try each twice and accept only a JSON reply.
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
let elements = null;
let lastError = '';
for (const url of [...SERVERS, ...SERVERS]) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'roadsos-hospital-call-list' },
      body: `data=${encodeURIComponent(query)}`,
    });
    const text = await res.text();
    if (res.ok && text.trimStart().startsWith('{')) {
      elements = JSON.parse(text).elements;
      break;
    }
    lastError = `HTTP ${res.status}`;
  } catch (e) {
    lastError = e.message;
  }
  await new Promise((r) => setTimeout(r, 3000));
}
if (!elements) {
  console.error(`OpenStreetMap query failed (${lastError}). Using only the hospitals bundled with the app;`);
  console.error('add the rest by hand from Google Maps (any unique id, e.g. manual-1).');
  elements = [];
}

// Hospitals bundled with the app, which often have a checked switchboard number.
const bundledPath = new URL('../frontend/src/data/bundled_facilities.json', import.meta.url);
const bundled = JSON.parse(readFileSync(bundledPath, 'utf8'))
  .filter((f) => f.category === 'hospital' && haversineKm(lat, lon, f.lat, f.lon) <= km)
  .map((f) => ({ type: 'bundled', id: f.id, lat: f.lat, lon: f.lon, tags: { name: f.name, phone: f.phone || '' } }));
const seen = new Set();
const rows = osmToRows([...elements, ...bundled], { lat, lon })
  .map((r) => (r.id.startsWith('osm-bundled-') ? { ...r, id: r.id.replace('osm-bundled-', ''), source: 'roadsos-bundled' } : r))
  .filter((r) => !seen.has(r.id) && seen.add(r.id));
process.stdout.write(toCsv(rows));
console.error(`${rows.length} hospitals within ${km} km. ${rows.filter((r) => !r.phone).length} have no phone number in OpenStreetMap.`);
