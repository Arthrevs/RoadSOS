// @vitest-environment jsdom
/**
 * Drives the real recorder hook the way the APK does: the background service
 * hands over batches on drain(). Only the native plugin and storage are faked.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useTripRecorder } from '../useTripRecorder';
import { floatsToBase64 } from '../../utils/tripMath';
import { saveChunk, saveTrip } from '../../utils/tripStore';

const service = vi.hoisted(() => ({
  batches: [],
  drain: vi.fn(async () => service.batches.shift() ?? {}),
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => ({})),
  status: vi.fn(async () => ({ running: true, alerts: false })),
}));
vi.mock('../../utils/nativeTripLogger', () => ({ NativeTripLogger: service, serviceOptions: () => ({}) }));
vi.mock('../../utils/tripStore', () => ({ saveChunk: vi.fn(async () => {}), saveTrip: vi.fn(async () => {}) }));

const T0 = Date.UTC(2026, 11, 14, 6, 0, 0);
const BOOT = 5_000_000;

// Times are ms after T0; the monotonic clock is offset from the wall clock.
function batch({ from, fixes = [], samples = [], events = [] }) {
  const floats = [];
  for (const [at, g] of samples) floats.push(at - from, 0, 0, g * 9.81);
  return {
    t0: T0 + from,
    mt0: BOOT + from,
    accel: floatsToBase64(new Float32Array(floats)),
    gps: fixes.map(([at, kmh, accuracy = 8]) => ({
      t: T0 + at, mt: BOOT + at, rx: T0 + at, rxm: BOOT + at,
      lat: 20.3, lon: 85.8, speed: kmh / 3.6, accuracy,
    })),
    events,
  };
}
const pulse = (from, ms, g) => Array.from({ length: ms / 10 + 1 }, (_, i) => [from + i * 10, g]);

let recorder;
let root;
function Probe() {
  recorder = useTripRecorder();
  return null;
}

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ now: T0 });
  vi.clearAllMocks();
  service.batches.length = 0;
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => recorder.start({ vehicle: 'car' }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

describe('native batches', () => {
  it('matches an impact that arrives in the batch after the stop', async () => {
    service.batches.push(
      batch({ from: 0, fixes: [[7000, 45], [8000, 45], [9500, 0]] }),
      batch({ from: 10_000, samples: pulse(11_000, 80, 6) }),
    );
    await advance(21_000);
    expect(recorder.live.triggers).toMatchObject([{ kind: 'alert', trigger: 'gps+accel' }]);
    expect(recorder.live.triggers[0].t).toBe(T0 + 11_050);
  });

  it('stores distinct monotonic sample offsets and the clock they use', async () => {
    service.batches.push(batch({ from: 0, samples: [[1000, 1], [1008, 1], [1017, 1]] }));
    await advance(10_000);
    const [chunk] = saveChunk.mock.calls[0];
    // Offsets are measured from the buffer's first sample.
    expect([chunk.t0, chunk.mt0]).toEqual([T0 + 1000, BOOT + 1000]);
    expect([...chunk.accel].filter((_, i) => i % 4 === 0)).toEqual([0, 8, 17]);
  });

  it('keeps the service diagnostics with the trip', async () => {
    const lost = { t: T0 + 100, type: 'gps_restart', detail: 'silent 30 s' };
    service.batches.push(batch({ from: 0, events: [lost] }));
    await advance(10_000);
    expect(saveTrip.mock.lastCall[0].events).toEqual([lost]);
  });

  it('shows no speed from a fix worse than 25 m', async () => {
    service.batches.push(batch({ from: 0, fixes: [[9800, 16.5, 30]] }));
    await advance(11_000);
    expect(recorder.live.speedKmh).toBeNull();
    expect(recorder.live.speedUnreliable).toBe(true);
  });

  it('stops showing a speed once GPS goes quiet', async () => {
    service.batches.push(batch({ from: 0, fixes: [[9800, 40]] }));
    await advance(11_000);
    expect(recorder.live.speedKmh).toBeCloseTo(40);
    await advance(20_000);
    expect(recorder.live.speedKmh).toBeNull();
    expect(recorder.live.gpsLostMs).toBeGreaterThan(15_000);
  });
});
