import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createCrashDetector, DEFAULT_CONFIG, gForceOf } from '../crashDetector';

// Feeds a 1 Hz GPS speed series starting at t0 and returns every trigger.
function runGps(det, speeds, t0 = 0, stepMs = 1000) {
  const hits = [];
  speeds.forEach((v, i) => {
    const hit = det.onGps(v, t0 + i * stepMs);
    if (hit) hits.push(hit);
  });
  return hits;
}

describe('crash detector matches the live app', () => {
  it('uses the same thresholds as hooks/useLocation.js', () => {
    const src = readFileSync(new URL('../../hooks/useLocation.js', import.meta.url), 'utf8');
    const read = (name) => {
      const m = src.match(new RegExp(`const ${name}\\s*=\\s*([\\d_.]+)`));
      return Number(m[1].replace(/_/g, ''));
    };
    expect(DEFAULT_CONFIG).toEqual({
      velocityWindowMs: read('VELOCITY_WINDOW_MS'),
      speedFromKmh: read('CRASH_SPEED_FROM_KMH'),
      speedToKmh: read('CRASH_SPEED_TO_KMH'),
      dropMaxMs: read('CRASH_DROP_MAX_MS'),
      minSustainedSamples: read('MIN_SUSTAINED_SAMPLES'),
      gThreshold: read('CRASH_G_THRESHOLD'),
      accelConfirmMs: read('ACCEL_CONFIRM_MS'),
      cooldownMs: read('CRASH_COOLDOWN_MS'),
    });
  });
});

describe('GPS velocity collapse', () => {
  it('fires on a sudden stop from sustained highway speed', () => {
    const hits = runGps(createCrashDetector(), [60, 60, 60, 2]);
    expect(hits).toHaveLength(1);
    expect(hits[0].trigger).toBe('gps_velocity');
  });

  it('ignores a gradual stop', () => {
    expect(runGps(createCrashDetector(), [60, 60, 45, 30, 15, 4, 0])).toHaveLength(0);
  });

  it('ignores slow city riding that stops', () => {
    expect(runGps(createCrashDetector(), [30, 30, 30, 0])).toHaveLength(0);
  });

  it('needs more than one fast fix', () => {
    expect(runGps(createCrashDetector(), [10, 60, 2])).toHaveLength(0);
  });
});

describe('accelerometer confirmation', () => {
  it('never fires on a spike alone', () => {
    const det = createCrashDetector();
    expect(det.onAccel(8, 1000)).toBeNull();
  });

  it('upgrades to gps+accel when a spike precedes the stop', () => {
    const det = createCrashDetector();
    det.onGps(60, 0);
    det.onGps(60, 1000);
    det.onAccel(5, 2500);
    expect(det.onGps(2, 3000)).toMatchObject({ t: 3000, trigger: 'gps+accel' });
  });

  it('a spike after the stop does not raise a second alert inside the cooldown', () => {
    const det = createCrashDetector();
    expect(runGps(det, [60, 60, 2])).toHaveLength(1);
    expect(det.onAccel(5, 3000)).toBeNull();
  });
});

describe('cooldown', () => {
  it('allows a second alert once the cooldown has passed', () => {
    const det = createCrashDetector();
    const first = runGps(det, [60, 60, 2], 0);
    const second = runGps(det, [60, 60, 2], 20_000);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
  });
});

describe('gForceOf', () => {
  it('reads 1 g for a phone at rest', () => {
    expect(gForceOf(0, 0, 9.81)).toBeCloseTo(1, 5);
  });
});

describe('fix time vs arrival time', () => {
  it('confirms with a spike measured against the arrival time, as the app does', () => {
    const det = createCrashDetector();
    // GPS fix timestamps lag the wall clock by 5 s; the spike is 1 s before arrival.
    det.onGps(60, 0, 5_000);
    det.onGps(60, 1_000, 6_000);
    det.onAccel(5, 6_500);
    expect(det.onGps(2, 2_000, 7_000)).toMatchObject({ t: 7_000, trigger: 'gps+accel' });
  });
});

describe('alert reports the speed before the stop', () => {
  it('includes the highest speed in the window as fromKmh', () => {
    const d = createCrashDetector();
    d.onGps(55, 0);
    d.onGps(62, 1000);
    const hit = d.onGps(2, 2000);
    expect(hit.fromKmh).toBe(62);
  });
});
