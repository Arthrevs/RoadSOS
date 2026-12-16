/**
 * Driving route lookup for a tapped map marker or location.
 *
 * Order:
 *   1. Backend /route (Ola Maps proxy, API key stays server-side).
 *   2. Keyless public OSRM if the backend is asleep, unreachable, or has no
 *      Ola key configured.
 *
 * Returns a normalized route with [[lat, lon], ...] positions, or null when
 * no road route could be retrieved. Never fabricates a straight-line route:
 * a caller should show "unavailable" instead of a misleading line.
 */
import { API_BASE } from './overpass';

const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving';
const DEFAULT_TIMEOUT_MS = 8000;

function validCoord(point) {
  return (
    point &&
    Number.isFinite(Number(point.lat)) &&
    Number.isFinite(Number(point.lon))
  );
}

function toFiniteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function normalizePolyline(raw) {
  if (!Array.isArray(raw)) return null;
  const coords = [];
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const lat = Number(pair[0]);
    const lon = Number(pair[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    coords.push([lat, lon]);
  }
  return coords.length >= 2 ? coords : null;
}

function makeTimeoutSignal(parentSignal, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const onAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort();
    else parentSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onAbort);
    },
  };
}

async function fetchBackendRoute(origin, destination, parentSignal, timeoutMs) {
  const { signal, cleanup } = makeTimeoutSignal(parentSignal, timeoutMs);
  try {
    const params = new URLSearchParams({
      origin_lat: origin.lat,
      origin_lon: origin.lon,
      dest_lat: destination.lat,
      dest_lon: destination.lon,
    });
    const res = await fetch(`${API_BASE}/route?${params}`, { signal });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.status !== 'ok') return null;
    const polyline = normalizePolyline(data.polyline);
    if (!polyline) return null;
    return {
      polyline,
      distance_m: toFiniteNumber(data.distance_m),
      duration_s: toFiniteNumber(data.duration_s),
      source: data.source || 'Ola Maps',
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function fetchOsrmRoute(origin, destination, parentSignal, timeoutMs) {
  const { signal, cleanup } = makeTimeoutSignal(parentSignal, timeoutMs);
  try {
    const url =
      `${OSRM_URL}/${origin.lon},${origin.lat};${destination.lon},${destination.lat}` +
      '?overview=full&geometries=geojson';
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const data = await res.json();
    const route = data?.routes?.[0];
    const lngLat = route?.geometry?.coordinates;
    if (!Array.isArray(lngLat) || lngLat.length < 2) return null;
    const polyline = normalizePolyline(
      lngLat.map((pair) =>
        Array.isArray(pair) && pair.length >= 2 ? [pair[1], pair[0]] : null,
      ),
    );
    if (!polyline) return null;
    return {
      polyline,
      distance_m: toFiniteNumber(route.distance),
      duration_s: toFiniteNumber(route.duration),
      source: 'OSRM',
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export async function fetchDrivingRoute(origin, destination, opts = {}) {
  if (!validCoord(origin) || !validCoord(destination)) return null;
  if (opts.signal?.aborted) return null;

  const start = {
    lat: Number(origin.lat),
    lon: Number(origin.lon),
  };
  const end = {
    lat: Number(destination.lat),
    lon: Number(destination.lon),
  };

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const osrmTimeoutMs = opts.osrmTimeoutMs ?? timeoutMs;

  const backendRoute = await fetchBackendRoute(
    start,
    end,
    opts.signal,
    timeoutMs,
  );
  if (backendRoute) return backendRoute;
  if (opts.signal?.aborted) return null;

  return fetchOsrmRoute(start, end, opts.signal, osrmTimeoutMs);
}
