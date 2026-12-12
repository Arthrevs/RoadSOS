/**
 * Pure crash detector: the same two-signal logic as useLocation.js, with no
 * React or browser dependencies, so the trip logger and the offline replay
 * script (tools/replay_trips.mjs) score trips with exactly the rule the app uses.
 *
 * DEFAULT_CONFIG must stay equal to the constants in hooks/useLocation.js;
 * crashDetector.test.js reads that file and fails if they drift apart.
 */

export const DEFAULT_CONFIG = Object.freeze({
  velocityWindowMs: 6_000,
  speedFromKmh: 40,
  speedToKmh: 5,
  dropMaxMs: 2_500,
  minSustainedSamples: 2,
  gThreshold: 3.5,
  accelConfirmMs: 4_000,
  cooldownMs: 12_000,
});

export function gForceOf(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z) / 9.81;
}

/**
 * Feed it GPS fixes and accelerometer samples in time order. Each method
 * returns a trigger { t, trigger } when the app would have raised a crash
 * alert at that moment, otherwise null. `t` is in milliseconds.
 */
export function createCrashDetector(overrides = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...overrides };
  let history = [];
  let gpsCollapseAt = null;
  let accelSpikeAt = null;
  let lastFiredAt = -Infinity;
  // Speed just before the most recent collapse, reported with the alert.
  let collapseFromKmh = null;

  function fire(t, trigger) {
    // The app's de-dup flag blocks repeat alerts until the cooldown ends.
    if (t - lastFiredAt < cfg.cooldownMs) return null;
    lastFiredAt = t;
    return { t, trigger, fromKmh: collapseFromKmh };
  }

  // `t` is the fix's own timestamp, used for the speed window as in the app.
  // `now` is when the fix arrived; the app compares that wall-clock time with
  // accelerometer spikes, so the replay must pass it too.
  function onGps(speedKmh, t, now = t) {
    history.push({ speedKmh, t });
    history = history.filter((e) => e.t >= t - cfg.velocityWindowMs);
    if (history.length < 2) return null;

    const newest = history[history.length - 1];
    if (newest.speedKmh > cfg.speedToKmh) return null;

    const fast = history.filter((e) => e.speedKmh >= cfg.speedFromKmh);
    if (fast.length < cfg.minSustainedSamples) return null;

    const lastFast = fast[fast.length - 1];
    if (newest.t - lastFast.t > cfg.dropMaxMs) return null;

    history = [];
    gpsCollapseAt = now;
    collapseFromKmh = Math.max(...fast.map((e) => e.speedKmh));
    const confirmed = accelSpikeAt !== null && now - accelSpikeAt <= cfg.accelConfirmMs;
    return fire(now, confirmed ? 'gps+accel' : 'gps_velocity');
  }

  function onAccel(gForce, t) {
    if (gForce <= cfg.gThreshold) return null;
    accelSpikeAt = t;
    if (gpsCollapseAt !== null && t - gpsCollapseAt <= cfg.accelConfirmMs) {
      return fire(t, 'gps+accel');
    }
    return null;
  }

  return { onGps, onAccel, config: cfg };
}
