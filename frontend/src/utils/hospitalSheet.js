/**
 * The hospital call sheet: a CSV the team fills in by phoning hospitals,
 * converted into data/hospital_capability.json. Answers are yes / no /
 * unsure; unsure (or blank) stays null and is never treated as yes.
 * Shared by tools/hospital_call_list.mjs and tools/hospital_sheet_to_json.mjs.
 */

export const CAPABILITY_FIELDS = [
  'emergency_24x7',
  'ct_24x7',
  'general_surgeon_24x7',
  'neurosurgeon_on_call',
  'orthopaedic_24x7',
  'xray_24x7',
  'icu',
  'blood_bank',
];

export const SHEET_COLUMNS = [
  'id', 'name', 'phone', 'lat', 'lon', 'type', 'source',
  ...CAPABILITY_FIELDS,
  'verified_on', 'verified_by', 'spoke_to', 'notes',
];

function quote(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows, columns = SHEET_COLUMNS) {
  return [columns.join(','), ...rows.map((r) => columns.map((c) => quote(r[c])).join(','))].join('\n') + '\n';
}

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v !== '')) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function parseAnswer(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (['yes', 'y', 'true', '1', 'haan', 'ha', 'हाँ'].includes(v)) return true;
  if (['no', 'n', 'false', '0', 'nahi', 'नहीं'].includes(v)) return false;
  return null;
}

/**
 * Sheet rows to capability records. Rows nobody has called yet (no
 * verified_on) are skipped; rows with problems are reported, not guessed.
 */
export function sheetToHospitals(rows) {
  const hospitals = [];
  const problems = [];
  const seen = new Set();
  rows.forEach((r, i) => {
    const line = i + 2;
    if (!r.verified_on) return;
    const lat = Number(r.lat);
    const lon = Number(r.lon);
    if (!r.id || !r.name) { problems.push(`line ${line}: id and name are required`); return; }
    if (seen.has(r.id)) { problems.push(`line ${line}: duplicate id ${r.id}`); return; }
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      problems.push(`line ${line}: bad coordinates for ${r.name}`);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.verified_on)) {
      problems.push(`line ${line}: verified_on must be YYYY-MM-DD for ${r.name}`);
      return;
    }
    seen.add(r.id);
    const h = { id: r.id, name: r.name, lat, lon, phone: r.phone || null };
    for (const f of CAPABILITY_FIELDS) h[f] = parseAnswer(r[f]);
    h.verified_on = r.verified_on;
    h.verified_by = r.verified_by || null;
    h.source = r.spoke_to ? `phone call: ${r.spoke_to}` : 'phone call';
    if (r.notes) h.notes = r.notes;
    hospitals.push(h);
  });
  return { hospitals, problems };
}

/** OpenStreetMap hospitals (Overpass JSON) to blank call-sheet rows, nearest first. */
export function osmToRows(elements, origin) {
  const rows = [];
  for (const e of elements || []) {
    const tags = e.tags || {};
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    const name = tags.name || tags['name:en'];
    if (!name || lat == null || lon == null) continue;
    rows.push({
      id: `osm-${e.type}-${e.id}`,
      name,
      phone: tags.phone || tags['contact:phone'] || tags['emergency:phone'] || '',
      lat: Number(lat).toFixed(6),
      lon: Number(lon).toFixed(6),
      type: [tags.healthcare, tags['healthcare:speciality'], tags.operator_type || tags['operator:type']].filter(Boolean).join(' / '),
      source: 'openstreetmap',
      _d: origin ? (lat - origin.lat) ** 2 + ((lon - origin.lon) * Math.cos((origin.lat * Math.PI) / 180)) ** 2 : 0,
    });
  }
  return rows.sort((a, b) => a._d - b._d).map(({ _d, ...r }) => r);
}
