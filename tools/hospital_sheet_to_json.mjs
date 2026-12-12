#!/usr/bin/env node
/**
 * Turns a filled call sheet into frontend/src/data/hospital_capability.json.
 * Only rows with verified_on are included; problems are listed and the file
 * is not written until they are fixed.
 *
 *   node tools/hospital_sheet_to_json.mjs hospitals_called.csv [--district "Khordha"] [--out file.json]
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCsv, sheetToHospitals } from '../frontend/src/utils/hospitalSheet.js';
import { statusFor } from '../frontend/src/utils/hospitalCapability.js';

const args = process.argv.slice(2);
const flagValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const csvPath = args.find((a, i) => !a.startsWith('--') && !['--district', '--out'].includes(args[i - 1]));
const district = flagValue('--district');
if (!csvPath) {
  console.error('usage: node tools/hospital_sheet_to_json.mjs <sheet.csv> [--district name]');
  process.exit(1);
}

const appPath = fileURLToPath(new URL('../frontend/src/data/hospital_capability.json', import.meta.url));
const outPath = flagValue('--out') || appPath;
const data = JSON.parse(readFileSync(appPath, 'utf8'));
const { hospitals, problems } = sheetToHospitals(parseCsv(readFileSync(csvPath, 'utf8')));

if (problems.length) {
  console.error(`Not written. Fix these rows first:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

data.hospitals = hospitals;
if (district) data.district = district;
writeFileSync(outPath, `${JSON.stringify(data, null, 2)}\n`);

console.log(`Wrote ${hospitals.length} checked hospitals to ${outPath}`);
for (const profile of Object.keys(data.profiles)) {
  const counts = { can_treat: 0, cannot_treat: 0, unknown: 0 };
  for (const h of hospitals) counts[statusFor(h, profile, data).status] += 1;
  console.log(`  ${profile}: can treat ${counts.can_treat}, cannot ${counts.cannot_treat}, unconfirmed ${counts.unknown}`);
}
if (!data.profiles_reviewed_by) {
  console.log('Reminder: set profiles_reviewed_by once a doctor has reviewed the injury profiles (docs/DOCTOR_REVIEW.md).');
}
