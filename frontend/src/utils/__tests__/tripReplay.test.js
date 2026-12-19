import { describe, it, expect } from 'vitest';
import { floatsToBase64 } from '../tripMath';
import { groupResults, isNightAt, replayTrip, sampleTrack, splitTrips, sunElevation } from '../tripReplay';

// Builds an exported trip: 1 Hz GPS heading north at `speeds` (m/s), with
// 50 Hz resting motion and optional spikes { atS, g }.
function makeTrip({ t0 = Date.UTC(2026, 11, 12, 6, 0, 0), speeds, spikes = [], meta = {} }) {
  const accel = [];
  const gps = [];
  let lat = 20.3;
  speeds.forEach((v, s) => {
    for (let k = 0; k < 50; k++) accel.push(s * 1000 + k * 20, 0, 0, 9.81);
    lat += v / 111_000;
    gps.push({ t: t0 + s * 1000, rx: t0 + s * 1000 + 200, lat, lon: 85.82, speed: v, accuracy: 8 });
  });
  for (const { atS, g } of spikes) accel.push(atS * 1000, 0, 0, g * 9.81);
  return {
    format: 'roadsos-trip/1',
    trip: { id: `trip-${t0}`, startedAt: t0, endedAt: t0 + speeds.length * 1000, vehicle: 'car', placement: 'mount', rain: false, gapMs: 0, ...meta },
    chunks: [{ seq: 0, t0, accel: floatsToBase64(new Float32Array(accel)), gps }],
  };
}

const cruise = (n, v = 16.7) => Array(n).fill(v);

describe('replayTrip', () => {
  it('records a sudden stop without impact as hard braking, not an alert', () => {
    const r = replayTrip(makeTrip({ speeds: [...cruise(30), 0.3] }));
    expect(r.alerts).toHaveLength(0);
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].trigger).toBe('hard_braking');
    expect(r.km).toBeGreaterThan(0.45);
    expect(r.km).toBeLessThan(0.55);
  });

  it('a spike just before the stop turns it into an alert', () => {
    const r = replayTrip(makeTrip({ speeds: [...cruise(30), 0.3], spikes: [{ atS: 29.9, g: 5 }] }));
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0].trigger).toBe('gps+accel');
    expect(r.candidates).toHaveLength(0);
    expect(r.peakG).toBeGreaterThan(4.9);
  });

  it('a gradual stop is not an alert', () => {
    const r = replayTrip(makeTrip({ speeds: [...cruise(20), 12, 8, 5, 2, 0] }));
    expect(r.alerts).toHaveLength(0);
    expect(r.candidates).toHaveLength(0);
  });

  it('accepts threshold overrides', () => {
    expect(replayTrip(makeTrip({ speeds: [...cruise(30), 0.3] }), { speedFromKmh: 70 }).hits).toHaveLength(0);
  });

  it('reports sensor coverage from logged gaps', () => {
    const r = replayTrip(makeTrip({ speeds: cruise(100), meta: { gapMs: 25_000 } }));
    expect(r.covered).toBeCloseTo(0.75, 2);
  });
});

describe('night', () => {
  it('is daytime at noon IST in Bhubaneswar and night at 21:00 IST', () => {
    expect(sunElevation(Date.UTC(2026, 11, 12, 6, 30), 20.3, 85.8)).toBeGreaterThan(30);
    expect(isNightAt(Date.UTC(2026, 11, 12, 6, 30), 20.3, 85.8)).toBe(false);
    expect(isNightAt(Date.UTC(2026, 11, 12, 15, 30), 20.3, 85.8)).toBe(true);
  });

  it('counts night distance', () => {
    const r = replayTrip(makeTrip({ t0: Date.UTC(2026, 11, 12, 15, 30), speeds: cruise(30) }));
    expect(r.nightKm).toBeCloseTo(r.km, 5);
  });
});

describe('groupResults and splitTrips', () => {
  it('normalises per 100 km by group', () => {
    const rows = [
      replayTrip(makeTrip({ speeds: [...cruise(60), 0.3], spikes: [{ atS: 59.9, g: 5 }] })),
      replayTrip(makeTrip({ speeds: cruise(60), meta: { vehicle: 'bus' } })),
    ];
    const g = groupResults(rows);
    expect(g.get('all').alerts).toBe(1);
    expect(g.get('all').hits).toBe(1);
    expect(g.get('vehicle:bus').hits).toBe(0);
    expect(g.get('vehicle:car').per100km).toBeGreaterThan(0);
  });

  it('keeps hard braking out of the false-alarm rate', () => {
    const rows = [replayTrip(makeTrip({ speeds: [...cruise(60), 0.3] }))];
    const g = groupResults(rows);
    expect(g.get('all').alerts).toBe(0);
    expect(g.get('all').candidates).toBe(1);
    expect(g.get('all').per100km).toBe(0);
    expect(g.get('all').candidatesPer100km).toBeGreaterThan(0);
  });

  it('keeps earlier trips for tuning and later ones for reporting', () => {
    const docs = [3, 1, 2, 4].map((h) => makeTrip({ t0: Date.UTC(2026, 11, 12, h), speeds: cruise(2) }));
    const { tune, report } = splitTrips(docs);
    expect(tune.map((d) => new Date(d.trip.startedAt).getUTCHours())).toEqual([1, 2]);
    expect(report.map((d) => new Date(d.trip.startedAt).getUTCHours())).toEqual([3, 4]);
  });
});

describe('sampleTrack', () => {
  it('samples a point about every km of accurate track', () => {
    const pts = sampleTrack(makeTrip({ speeds: cruise(300, 20) }), 1);
    // 300 s at 20 m/s = 6 km: the first fix plus one per km.
    expect(pts.length).toBeGreaterThanOrEqual(6);
    expect(pts.length).toBeLessThanOrEqual(7);
  });

  it('skips inaccurate fixes', () => {
    const doc = makeTrip({ speeds: cruise(10) });
    doc.chunks[0].gps.forEach((f) => { f.accuracy = 200; });
    expect(sampleTrack(doc, 0.1)).toHaveLength(0);
  });
});

describe('crash GPS quality', () => {
  it.each([[25, true, 1], [25.01, true, 0], [null, true, 0], [5, false, 0]])(
    'checks accuracy %s and native eligibility %s', (accuracy, ruleEligible, count) => {
      const doc = makeTrip({ speeds: [...cruise(10), 0], spikes: [{ atS: 9.9, g: 5 }] });
      Object.assign(doc.chunks[0].gps.at(-1), { accuracy, ruleEligible });
      expect(replayTrip(doc).alerts).toHaveLength(count);
    });
});
