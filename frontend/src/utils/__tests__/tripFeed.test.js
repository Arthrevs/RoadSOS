import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createCrashDetector } from '../crashDetector';
import { createTripFeed } from '../tripFeed';

/** The same file CrashRuleTest.java reads, so the two rules cannot drift. */
function loadVectors() {
  const text = readFileSync(new URL('./fixtures/crash_vectors.txt', import.meta.url), 'utf8');
  const cases = [];
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line || line.startsWith('#')) continue;
    const [kind, ...rest] = line.split(/\s+/);
    if (kind === 'case') cases.push({ name: rest.join(' '), events: [] });
    else if (kind === 'expect') cases.at(-1).expect = rest.map(Number);
    else if (kind === 'gps') {
      const [t, kmh, accuracy] = rest.map(Number);
      cases.at(-1).events.push({ at: t, kmh, accuracy });
    } else {
      const [start, duration, g] = rest.map(Number);
      for (let t = start; t <= start + duration; t += 10) cases.at(-1).events.push({ at: t, g });
    }
  }
  return cases;
}

describe('shared crash scenarios', () => {
  for (const c of loadVectors()) {
    it(c.name, () => {
      const feed = createTripFeed(createCrashDetector());
      const hits = [];
      for (const e of c.events.sort((a, b) => a.at - b.at)) {
        hits.push(...(e.g == null
          ? feed.fix({ t: e.at, speed: e.kmh / 3.6, accuracy: e.accuracy }, { wall: e.at })
          : feed.accel(e.g, { wall: e.at })));
      }
      hits.push(...feed.flush());
      const alerts = hits.filter((h) => h.kind === 'alert').length;
      expect([alerts, hits.length - alerts]).toEqual(c.expect);
    });
  }
});

describe('clocks', () => {
  const stop = (feed, wallOf) => {
    const hits = [];
    for (const [mono, kmh] of [[0, 60], [1000, 60], [2000, 0]]) {
      hits.push(...feed.fix(
        { t: wallOf(mono), mt: mono, speed: kmh / 3.6, accuracy: 8 },
        { wall: wallOf(mono), mono },
      ));
    }
    for (let mono = 2100; mono <= 2200; mono += 10) {
      hits.push(...feed.accel(6, { wall: wallOf(mono), mono }));
    }
    return hits;
  };

  it('uses the monotonic clock, so a wall-clock jump cannot hide an impact', () => {
    // The wall clock is corrected forward by an hour between the stop and the impact.
    const hits = stop(createTripFeed(createCrashDetector()), (m) => 1e12 + m + (m > 2000 ? 3_600_000 : 0));
    expect(hits).toMatchObject([{ kind: 'alert' }]);
  });

  it('reports hit times as wall-clock times', () => {
    const [hit] = stop(createTripFeed(createCrashDetector()), (m) => 1e12 + m);
    expect(hit.t).toBeGreaterThanOrEqual(1e12 + 2100);
    expect(hit.t).toBeLessThanOrEqual(1e12 + 2200);
  });
});

describe('a resumed trip', () => {
  // After a reboot or page reload the monotonic clock starts again near zero.
  const drive = (feed, mono, wall, fixes) => fixes.flatMap((kmh, i) => feed.fix(
    { t: wall + i * 1000, mt: mono + i * 1000, speed: kmh / 3.6, accuracy: 8 },
    { wall: wall + i * 1000, mono: mono + i * 1000 },
  ));
  const impactAt = (feed, mono, wall) => Array.from({ length: 9 }, (_, i) => i * 10)
    .flatMap((ms) => feed.accel(6, { wall: wall + ms, mono: mono + ms }));

  it('does not let an impact from before the restart confirm a later stop', () => {
    const feed = createTripFeed(createCrashDetector());
    impactAt(feed, 900_000, 1e12);
    const hits = [...drive(feed, 1_000, 1e12 + 60_000, [60, 60, 0]), ...feed.flush()];
    expect(hits).toMatchObject([{ kind: 'candidate' }]);
  });

  it('can still alert when the clock has restarted since the last alert', () => {
    const feed = createTripFeed(createCrashDetector());
    drive(feed, 900_000, 1e12, [60, 60, 0]);
    expect(impactAt(feed, 902_500, 1e12 + 2_500)).toHaveLength(1);
    drive(feed, 1_000, 1e12 + 60_000, [60, 60, 0]);
    expect(impactAt(feed, 3_500, 1e12 + 62_500)).toMatchObject([{ kind: 'alert' }]);
  });
});
