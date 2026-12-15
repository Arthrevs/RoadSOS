import { describe, it, expect } from 'vitest';
import {
  base64ToFloats,
  distanceStepM,
  floatsToBase64,
  haversineM,
  summarizeTrips,
} from '../tripMath';

describe('distanceStepM', () => {
  const a = { t: 0, lat: 12.97, lon: 77.59, accuracy: 10 };

  it('adds the distance between two good fixes', () => {
    const b = { t: 10_000, lat: 12.971, lon: 77.59, accuracy: 10 };
    expect(distanceStepM(a, b)).toBeCloseTo(haversineM(12.97, 77.59, 12.971, 77.59), 3);
    expect(distanceStepM(a, b)).toBeGreaterThan(100);
  });

  it('skips fixes that are too inaccurate', () => {
    const b = { t: 10_000, lat: 12.971, lon: 77.59, accuracy: 200 };
    expect(distanceStepM(a, b)).toBe(0);
  });

  it('skips impossible jumps', () => {
    const b = { t: 1_000, lat: 13.0, lon: 77.59, accuracy: 10 };
    expect(distanceStepM(a, b)).toBe(0);
  });

  it('handles the first fix', () => {
    expect(distanceStepM(null, a)).toBe(0);
  });

  it('does not accumulate GPS drift while both fixes report zero speed', () => {
    // One hour of alternating ±10 m jitter with a true speed of zero: this
    // previously added 36 km to the trip and destroyed the per-100-km rate.
    let km = 0;
    let prev = { t: 0, lat: 12.97, lon: 77.59, accuracy: 10, speed: 0 };
    for (let i = 1; i <= 3_600; i += 1) {
      const jitter = (i % 2 === 0 ? 1 : -1) * 10 / 111_000;
      const fix = { t: i * 1000, lat: 12.97 + jitter, lon: 77.59, accuracy: 10, speed: 0 };
      km += distanceStepM(prev, fix);
      prev = fix;
    }
    expect(km).toBe(0);
  });

  it('still measures distance when the reported speed is real', () => {
    const p = { t: 0, lat: 12.97, lon: 77.59, accuracy: 10, speed: 16.7 };
    const n = { t: 10_000, lat: 12.971, lon: 77.59, accuracy: 10, speed: 16.7 };
    expect(distanceStepM(p, n)).toBeGreaterThan(100);
  });
});

describe('sample encoding', () => {
  it('round-trips float32 samples through base64', () => {
    const floats = new Float32Array([12.5, -9.81, 0.25, 3.5]);
    expect(Array.from(base64ToFloats(floatsToBase64(floats)))).toEqual(Array.from(floats));
  });
});

describe('summarizeTrips', () => {
  it('normalises would-alert counts per 100 km and per hour', () => {
    const s = summarizeTrips([
      { startedAt: 0, endedAt: 3_600_000, distanceM: 50_000, triggerCount: 1 },
      { startedAt: 0, endedAt: 3_600_000, distanceM: 50_000, triggerCount: 0 },
    ]);
    expect(s.km).toBe(100);
    expect(s.hours).toBe(2);
    expect(s.per100km).toBe(1);
    expect(s.perHour).toBe(0.5);
  });

  it('returns null rates when nothing was logged', () => {
    expect(summarizeTrips([]).per100km).toBeNull();
  });
});
