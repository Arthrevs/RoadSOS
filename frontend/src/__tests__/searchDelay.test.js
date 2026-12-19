import { expect, it } from 'vitest';
import { searchDelay } from '../hooks/useServiceSearch';

const fix = { lat: 27, lon: 95, refresh: 0, manual: false, startedAt: 1000 };

it('starts once immediately, then ignores stationary fixes and jitter indefinitely', () => {
  expect(searchDelay(null, fix, 1000)).toBe(0);
  expect(searchDelay(fix, { ...fix, lat: 27.0017 }, 70000)).toBeNull();
});

it('keeps a fixed deadline for movement, manual refresh and pinned locations', () => {
  const moved = { ...fix, lat: 27.002 };
  expect(searchDelay(fix, moved, 3000)).toBe(13000);
  expect(searchDelay(fix, { ...moved, lat: 27.006 }, 15000)).toBe(1000);
  expect(searchDelay(fix, moved, 16000)).toBe(0);
  expect(searchDelay(fix, { ...fix, refresh: 1 }, 4000)).toBe(12000);
  expect(searchDelay(fix, { ...fix, manual: true }, 16000)).toBe(0);
});
