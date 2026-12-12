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
