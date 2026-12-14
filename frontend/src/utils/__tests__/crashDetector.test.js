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

// An 80 ms impact ending at `t`; returns the hit, if any sample produced one.
function impact(det, g, t) {
  let hit = null;
  for (let s = t - 80; s <= t; s += 10) hit = det.onAccel(g, s) || hit;
  return hit;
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
      maxFastGapMs: read('MAX_FAST_GAP_MS'),
      gThreshold: read('CRASH_G_THRESHOLD'),
      minImpactMs: read('MIN_IMPACT_MS'),
      maxImpactGapMs: read('MAX_IMPACT_GAP_MS'),
      accelConfirmMs: read('ACCEL_CONFIRM_MS'),
      cooldownMs: read('CRASH_COOLDOWN_MS'),
    });
  });
});

describe('speed collapse alone is never an alert', () => {
  it('does not alert on a sudden stop without impact evidence', () => {
    expect(runGps(createCrashDetector(), [60, 60, 60, 2])).toHaveLength(0);
  });

  it('records the event as hard braking once the confirm window passes', () => {
    const det = createCrashDetector();
    runGps(det, [45, 45, 0]);
    const candidate = det.poll(10_000);
    expect(candidate).toMatchObject({ trigger: 'hard_braking', kind: 'candidate', fromKmh: 45 });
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

  it('does not treat two separated fast fixes as sustained speed', () => {
    const det = createCrashDetector();
    // 45, then idle, then 45 again, then a stop. Not one sustained speed.
    const hits = runGps(det, [45, 0, 0, 0, 45, 0]);
    expect(hits).toHaveLength(0);
  });
});

describe('accelerometer confirmation', () => {
  it('never fires on a spike alone', () => {
    const det = createCrashDetector();
    expect(impact(det, 8, 1000)).toBeNull();
  });

  it('alerts when a spike precedes the stop', () => {
    const det = createCrashDetector();
    det.onGps(60, 0);
    det.onGps(60, 1000);
    impact(det, 5, 1500);
    expect(det.onGps(2, 2000)).toMatchObject({ t: 2000, trigger: 'gps+accel', kind: 'alert' });
  });

  it('alerts when the impact follows the stop within 3 s', () => {
    const det = createCrashDetector();
    expect(runGps(det, [60, 60, 2])).toHaveLength(0);
    expect(impact(det, 6, 3000)).toMatchObject({ trigger: 'gps+accel', kind: 'alert' });
  });

  it('does not confirm with an impact after the window', () => {
    const det = createCrashDetector();
    runGps(det, [60, 60, 2]);
    expect(impact(det, 9, 6000)).toBeNull();
  });
});

describe('cooldown', () => {
  it('blocks a second alert inside the cooldown and allows it after', () => {
    const det = createCrashDetector();
    det.onGps(60, 0);
    det.onGps(60, 1000);
    impact(det, 5, 1500);
    expect(det.onGps(2, 2000)).not.toBeNull();

    det.onGps(60, 4000);
    det.onGps(60, 5000);
    impact(det, 5, 5500);
    expect(det.onGps(2, 6000)).toBeNull();

    det.onGps(60, 20_000);
    det.onGps(60, 21_000);
    impact(det, 5, 21_500);
    expect(det.onGps(2, 22_000)).not.toBeNull();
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
    impact(det, 5, 6_500);
    expect(det.onGps(2, 2_000, 7_000)).toMatchObject({ t: 7_000, trigger: 'gps+accel' });
  });
});

describe('alert reports the speed before the stop', () => {
  it('includes the highest speed in the window as fromKmh', () => {
    const d = createCrashDetector();
    d.onGps(55, 0);
    d.onGps(62, 1000);
    impact(d, 6, 2500);
    const hit = d.onGps(2, 2000);
    expect(hit.fromKmh).toBe(62);
  });
});
