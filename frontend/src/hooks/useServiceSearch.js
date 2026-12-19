import { useEffect, useState } from 'react';
import { haversineM } from '../utils/tripMath';

export const SEARCH_INTERVAL_MS = 15_000;
export const SEARCH_DISTANCE_M = 200;

// Limit only directory requests. The location and crash hooks still receive every fix.
export function searchDelay(previous, next, now) {
  if (!previous) return 0;
  const forced = next.refresh !== previous.refresh || next.manual !== previous.manual ||
    (next.manual && (next.lat !== previous.lat || next.lon !== previous.lon));
  if (!forced && haversineM(previous.lat, previous.lon, next.lat, next.lon) < SEARCH_DISTANCE_M) {
    return null;
  }
  return Math.max(0, previous.startedAt + SEARCH_INTERVAL_MS - now);
}

export function useServiceSearch(location, loading) {
  const [query, setQuery] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const lat = location?.lat;
  const lon = location?.lon;
  const manual = location?.source === 'manual';

  useEffect(() => {
    if (lat == null || lon == null || loading) return;
    const next = { lat, lon, manual, refresh };
    const delay = searchDelay(query, next, Date.now());
    if (delay === null) return;
    // Replacing a pending fix retains the original deadline, even in a moving vehicle.
    const timer = setTimeout(() => setQuery({ ...next, startedAt: Date.now() }), delay);
    return () => clearTimeout(timer);
  }, [lat, lon, manual, refresh, loading, query]);

  return [query, () => setRefresh(n => n + 1)];
}
