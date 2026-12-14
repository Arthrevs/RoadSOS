/**
 * The one place recorded or live data enters the crash detector. The trip
 * recorder and the offline replay both use it, so a replay makes the same
 * accept/reject decisions the phone made.
 */

/** Fixes worse than this cannot inform speed or crash detection. */
export const MAX_FIX_ACCURACY_M = 25;

// Events arrive slightly out of order; going back further than this means the
// monotonic clock itself restarted (reboot or page reload).
const CLOCK_RESTART_MS = 10_000;

export function fixUsable(fix) {
  // Unknown accuracy is allowed (some fixes omit it); known-bad is not.
  return fix.accuracy == null || fix.accuracy <= MAX_FIX_ACCURACY_M;
}

/**
 * Times are given as { wall, mono }. The detector runs on the monotonic clock
 * where one was recorded (older logs have only wall time), and hits come back
 * with wall-clock `t` for display.
 */
export function createTripFeed(detector) {
  let lastFixT = null;
  let wall = 0;
  let clock = 0;

  const tick = (time) => {
    const next = time.mono ?? time.wall;
    const restarted = next < clock - CLOCK_RESTART_MS;
    const out = restarted ? toWall([detector.poll(clock + detector.config.accelConfirmMs)]) : [];
    if (restarted) {
      detector.reset();
      lastFixT = null;
    }
    wall = time.wall;
    clock = next;
    return [out, clock];
  };
  const toWall = (hits) => hits.filter(Boolean).map((h) => ({ ...h, t: h.t + (wall - clock) }));

  return {
    accel(g, time) {
      const [before, now] = tick(time);
      return [...before, ...toWall([detector.poll(now), detector.onAccel(g, now)])];
    },
    fix(fix, time) {
      const [before, now] = tick(time);
      // Native fixes carry their own monotonic stamp; prefer it for the speed window.
      const fixT = fix.mt ?? fix.t;
      const fresh = lastFixT == null || fixT > lastFixT;
      if (fix.speed == null || !fixUsable(fix) || !fresh) return [...before, ...toWall([detector.poll(now)])];
      lastFixT = fixT;
      return [...before, ...toWall([detector.onGps(fix.speed * 3.6, fixT, now)])];
    },
    /** Expires a waiting hard-braking candidate as of `time`. */
    poll(time) {
      const [before, now] = tick(time);
      return [...before, ...toWall([detector.poll(now)])];
    },
    /** No more data is coming: resolve whatever is still waiting. */
    flush() {
      return toWall([detector.poll(clock + detector.config.accelConfirmMs)]);
    },
  };
}
