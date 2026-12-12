/**
 * Pure helpers for the trip logger: distance, night flag, sample encoding and
 * per-trip summaries. Kept free of browser APIs so Vitest and Node can use them.
 */

// Fixes worse than this are too noisy to add to distance (they zig-zag).
export const MAX_DISTANCE_ACCURACY_M = 50;
// A jump implying more than this speed between fixes is a GPS glitch.
export const MAX_PLAUSIBLE_KMH = 160;

export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Metres to add for the step prev → fix, or 0 when either fix is unreliable. */
export function distanceStepM(prev, fix) {
  if (!prev || !fix) return 0;
  if (prev.accuracy > MAX_DISTANCE_ACCURACY_M || fix.accuracy > MAX_DISTANCE_ACCURACY_M) return 0;
  const dt = (fix.t - prev.t) / 1000;
  if (dt <= 0) return 0;
  const d = haversineM(prev.lat, prev.lon, fix.lat, fix.lon);
  if ((d / dt) * 3.6 > MAX_PLAUSIBLE_KMH) return 0;
  return d;
}

/**
 * Rough night flag from local clock time (19:00 to 06:00). It is only a label
 * for the live screen; the replay script recomputes night from sun position.
 */
export function isNightLocal(t) {
  const h = new Date(t).getHours();
  return h >= 19 || h < 6;
}

export function floatsToBase64(floats) {
  const bytes = new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function base64ToFloats(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

/** Totals across trips; false alarms are normalised per 100 km and per hour. */
export function summarizeTrips(trips) {
  const total = { trips: 0, km: 0, hours: 0, triggers: 0 };
  for (const trip of trips) {
    total.trips += 1;
    total.km += (trip.distanceM || 0) / 1000;
    total.hours += Math.max(0, (trip.endedAt || trip.startedAt) - trip.startedAt) / 3_600_000;
    total.triggers += trip.triggerCount || 0;
  }
  total.per100km = total.km > 0 ? (total.triggers / total.km) * 100 : null;
  total.perHour = total.hours > 0 ? total.triggers / total.hours : null;
  return total;
}
