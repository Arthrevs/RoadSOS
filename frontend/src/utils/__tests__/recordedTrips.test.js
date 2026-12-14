/**
 * Offline replay of trip logs through the crash detector. An emulator cannot
 * produce GPS speed, so this is where the rule meets real-shaped data.
 *
 * To replay real field logs (exported from the /log screen), point
 * ROADSOS_TRIPS at a folder of them. They hold GPS traces of people's homes,
 * so they stay out of the repository. Every field trip is a non-crash, so any
 * alert is a failure.
 *
 *   ROADSOS_TRIPS=/path/to/logs npx vitest run recordedTrips
 */
// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { floatsToBase64 } from '../tripMath';
import { diagnoseTrip, replayTrip } from '../tripReplay';

const dir = process.env.ROADSOS_TRIPS;
const files = dir ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];

describe.skipIf(!dir)('recorded field trips', () => {
  it('finds trip logs in ROADSOS_TRIPS', () => {
    expect(files.length).toBeGreaterThan(0);
  });
  for (const file of files) {
    it(`${file} raises no alert`, () => {
      const doc = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      expect(replayTrip(doc).alerts).toEqual([]);
    });
  }
});

// A synthetic log in PR 38's export format: wall-clock stamps only, and motion
// readings in pairs that share a timestamp, as the field log showed.
function oldFormatLog() {
  const t0 = Date.UTC(2026, 11, 14, 6, 0, 0);
  const accel = [];
  const push = (ms, g) => accel.push(ms, 0, 0, g * 9.81);
  for (let ms = 0; ms < 8_000; ms += 17) {
    // Phone leaves the seat under braking: free fall, then a ~30 ms spike.
    const g = ms >= 4_000 && ms < 4_130 ? 0.1 : ms >= 4_130 && ms < 4_164 ? 13.7 : 1;
    push(ms, g);
    push(ms, g);
  }
  const fix = (s, kmh, accuracy) => ({
    t: t0 + s * 1000, rx: t0 + s * 1000, lat: 20.3 + s / 10_000, lon: 85.8, speed: kmh / 3.6, accuracy,
  });
  return {
    format: 'roadsos-trip/1',
    trip: { id: `trip-${t0}`, startedAt: t0, endedAt: t0 + 600_000 },
    chunks: [{
      seq: 0,
      t0,
      accel: floatsToBase64(new Float32Array(accel)),
      gps: [fix(0, 40, 8), fix(1, 40, 8), fix(2, 40, 8), fix(3, 40, 8), fix(4, 20, 8), fix(5, 5, 8), fix(7, 16.5, 156)],
    }],
  };
}

describe('replaying a log', () => {
  it('records hard braking with a dropped phone, and does not alert', () => {
    const r = replayTrip(oldFormatLog());
    expect(r.peakG).toBeCloseTo(13.7, 1);
    expect(r.alerts).toEqual([]);
    expect(r.candidates).toHaveLength(1);
  });

  it('shows where GPS stopped, what was rejected and the shared timestamps', () => {
    const d = diagnoseTrip(oldFormatLog());
    expect(d).toMatchObject({ fixes: 7, rejectedFixes: 1, lastFixAfterS: 7, longestGapS: 593 });
    expect(d.maxKmh).toBeCloseTo(40);
    expect(d.distinctStampRatio).toBeCloseTo(0.5);
  });
});
