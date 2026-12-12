/**
 * Doctor-checked hospital capability: can this hospital actually treat a
 * given crash injury? Data lives in data/hospital_capability.json, filled in
 * by phone calls and reviewed by a doctor. Each field is true, false, or
 * null when nobody could confirm it, and null is never treated as yes.
 */

import capabilityData from '../data/hospital_capability.json' with { type: 'json' };

export const STATUS = Object.freeze({ CAN: 'can_treat', CANNOT: 'cannot_treat', UNKNOWN: 'unknown' });

// A search result and a checked record within this distance are the same place.
const MATCH_RADIUS_KM = 0.3;
// Checked hospitals missing from search results are added if this close.
const INJECT_RADIUS_KM = 50;

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** can_treat only if every required field is true; any false means cannot. */
export function statusFor(hospital, profile, data = capabilityData) {
  const required = data.profiles?.[profile] || [];
  if (!hospital || required.length === 0) return { status: STATUS.UNKNOWN, missing: [], unconfirmed: required };
  const missing = required.filter((f) => hospital[f] === false);
  const unconfirmed = required.filter((f) => hospital[f] !== true && hospital[f] !== false);
  if (missing.length) return { status: STATUS.CANNOT, missing, unconfirmed };
  if (unconfirmed.length) return { status: STATUS.UNKNOWN, missing, unconfirmed };
  return { status: STATUS.CAN, missing, unconfirmed };
}

function normaliseName(name) {
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function findRecord(contact, data = capabilityData) {
  if (typeof contact?.lat !== 'number' || typeof contact?.lon !== 'number') return null;
  let best = null;
  for (const h of data.hospitals || []) {
    const d = haversineKm(contact.lat, contact.lon, h.lat, h.lon);
    const sameName = normaliseName(h.name) && normaliseName(h.name) === normaliseName(contact.name);
    if ((d <= MATCH_RADIUS_KM || (sameName && d <= 2)) && (!best || d < best.d)) best = { d, h };
  }
  return best?.h || null;
}

/**
 * Attaches `capability` to hospital contacts that have a checked record and
 * adds nearby checked hospitals the search did not return.
 */
export function annotateContacts(contacts, location, profile = 'major', data = capabilityData) {
  const used = new Set();
  const out = (contacts || []).map((c) => {
    if ((c.category || '').toLowerCase() !== 'hospital') return c;
    const record = findRecord(c, data);
    if (!record) return c;
    used.add(record.id);
    return { ...c, capability: { ...statusFor(record, profile, data), verifiedOn: record.verified_on || null, recordId: record.id } };
  });

  if (typeof location?.lat === 'number' && typeof location?.lon === 'number') {
    for (const h of data.hospitals || []) {
      if (used.has(h.id)) continue;
      const distance = haversineKm(location.lat, location.lon, h.lat, h.lon);
      if (distance > INJECT_RADIUS_KM) continue;
      out.push({
        id: `checked-${h.id}`,
        name: h.name,
        category: 'hospital',
        lat: h.lat,
        lon: h.lon,
        phone: h.phone || null,
        distance,
        source: 'checked',
        capability: { ...statusFor(h, profile, data), verifiedOn: h.verified_on || null, recordId: h.id },
      });
    }
  }
  return out;
}

const RANK = { [STATUS.CAN]: 0, [STATUS.UNKNOWN]: 1, [STATUS.CANNOT]: 2 };

/**
 * For an injured person, reorders only the hospital entries: those that can
 * treat come first, then unconfirmed, then those that cannot, each by
 * distance. Every other contact keeps its place from triage.
 */
export function orderHospitalsByCapability(contacts) {
  const slots = [];
  const hospitals = [];
  contacts.forEach((c, i) => {
    if ((c.category || '').toLowerCase() === 'hospital') {
      slots.push(i);
      hospitals.push(c);
    }
  });
  const rank = (c) => RANK[c.capability?.status ?? STATUS.UNKNOWN];
  hospitals.sort((a, b) => rank(a) - rank(b) || (a.distance ?? 9999) - (b.distance ?? 9999));
  const out = contacts.slice();
  slots.forEach((slot, k) => { out[slot] = hospitals[k]; });
  return out;
}

/**
 * From one point: the nearest hospital on record, and the nearest one that
 * can treat the injury. Distances are straight-line km.
 */
export function nearestVsCapable(point, profile, data = capabilityData) {
  let nearest = null;
  let nearestCapable = null;
  for (const h of data.hospitals || []) {
    const d = haversineKm(point.lat, point.lon, h.lat, h.lon);
    if (!nearest || d < nearest.d) nearest = { d, h };
    if (statusFor(h, profile, data).status === STATUS.CAN && (!nearestCapable || d < nearestCapable.d)) {
      nearestCapable = { d, h };
    }
  }
  return {
    nearest: nearest && { id: nearest.h.id, name: nearest.h.name, km: nearest.d },
    nearestCapable: nearestCapable && { id: nearestCapable.h.id, name: nearestCapable.h.name, km: nearestCapable.d },
    nearestCanTreat: !!nearest && !!nearestCapable && nearest.h.id === nearestCapable.h.id,
  };
}
