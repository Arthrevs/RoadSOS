import { it, expect, vi, afterEach } from 'vitest';
import { watchGps } from '../watchGps';

afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers();
  const gps = { watchPosition: vi.fn(() => 0), clearWatch: vi.fn() };
  const fix = vi.fn();
  const stop = watchGps(fix, vi.fn(), {}, gps);
  return { gps, fix, stop, calls: gps.watchPosition.mock.calls };
}
it('renews only after 30 seconds of silence and stops cleanly', () => {
  const {gps, stop, calls, fix} = setup();
  vi.advanceTimersByTime(29_999);
  expect(calls).toHaveLength(1);
  calls[0][0]({ timestamp: Date.now() });
  vi.advanceTimersByTime(29_999);
  expect(calls).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(calls).toHaveLength(2);
  expect(gps.clearWatch).toHaveBeenCalledWith(0);
  calls[0][0]({timestamp: Date.now()});
  expect(fix).toHaveBeenCalledTimes(1);
  stop();
  vi.advanceTimersByTime(90_000);
  expect(calls).toHaveLength(2);
});
it('does not retry a denied permission', () => {
  const {calls, stop} = setup();
  calls[0][1]({ code: 1 });
  vi.advanceTimersByTime(60_000);
  expect(calls).toHaveLength(1);
  stop();
});
it('stale and repeated fixes cannot keep a dead watch alive', () => {
  const {calls, fix, stop} = setup();
  const pos = {timestamp: Date.now()};
  calls[0][0](pos);
  vi.advanceTimersByTime(1_000);
  calls[0][0](pos);
  expect(fix).toHaveBeenLastCalledWith(pos, false);
  vi.advanceTimersByTime(28_000);
  calls[0][0](pos);
  vi.advanceTimersByTime(1_000);
  expect(calls).toHaveLength(2);
  stop();
});
