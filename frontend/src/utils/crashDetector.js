// Match TripGps in the Android background service. Distance statistics
// still use their own 50 m threshold and raw exports retain every fix.
export const MAX_RULE_ACCURACY_M = 25;
export function fixUsableForRule(fix) {
  return fix.ruleEligible !== false && Number.isFinite(fix.accuracy) &&
    fix.accuracy >= 0 && fix.accuracy <= MAX_RULE_ACCURACY_M;
}

/**
 * Pure crash detector: the same two-signal logic as useLocation.js, with no
 * React or browser dependencies, so the trip logger and the offline replay
 * script (tools/replay_trips.mjs) score trips with exactly the rule the app uses.
 *
 * DEFAULT_CONFIG must stay equal to the constants in hooks/useLocation.js;
 * crashDetector.test.js reads that file and fails if they drift apart.
 *
 * Rule (v2): a sudden speed collapse is only a CANDIDATE. It is recorded as
 * `hard_braking` unless accelerometer evidence arrives within the confirm
 * window, in which case it is a real alert. This is what stops an aggressive
 * but legal brake from texting someone's family.
 */

export const DEFAULT_CONFIG = Object.freeze({
  velocityWindowMs: 6_000,
  speedFromKmh: 40,
  speedToKmh: 5,
  dropMaxMs: 2_500,
  minSustainedSamples: 2,
  // Fast fixes must be this close together to count as "sustained". Without
  // it, 45 km/h ... 0 ... 0 ... 0 ... 45 km/h ... 0 would fire.
  maxFastGapMs: 2_000,
  gThreshold: 3.5,
  accelConfirmMs: 3_000,
  cooldownMs: 12_000,
});

export function gForceOf(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z) / 9.81;
}

/**
 * Feed it GPS fixes and accelerometer samples in time order.
 *
 * Returns { t, trigger, fromKmh, kind } or null.
 *   kind: 'alert'     — would escalate (gps+accel)
 *         'candidate' — hard braking, recorded only, never alerts
 */
export function createCrashDetector(overrides = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...overrides };
  let history = [];
  let accelSpikeAt = null;
  let lastFiredAt = -Infinity;
  // A collapse waiting for impact evidence: { now, fromKmh, t }.
  let pending = null;
  let collapseFromKmh = null;

  function alert(t, trigger) {
    // Cooldown runs after classification, so a late impact can still upgrade.
    if (t - lastFiredAt < cfg.cooldownMs) return null;
    lastFiredAt = t;
    return { t, trigger, fromKmh: collapseFromKmh, kind: 'alert' };
  }

  function takeExpiredCandidate(now) {
    if (!pending) return null;
    // Expired = confirmed window passed with no impact, or wall clock jumped.
    if (now - pending.now < cfg.accelConfirmMs) return null;
    const out = {
      t: pending.now,
      trigger: 'hard_braking',
      fromKmh: pending.fromKmh,
      kind: 'candidate',
    };
    pending = null;
    return out;
  }

  // `t` is the fix's own (monotonic where available) timestamp, used for the
  // speed window. `now` is when the fix arrived; impact times compare with it.
  function onGps(speedKmh, t, now = t) {
    const expired = takeExpiredCandidate(now);

    history.push({ speedKmh, t });
    history = history.filter((e) => e.t >= t - cfg.velocityWindowMs);

    const hit = evaluate(t, now);
    return hit || expired;
  }

  function evaluate(t, now) {
    if (history.length < 2) return null;

    const newest = history[history.length - 1];
    if (newest.speedKmh > cfg.speedToKmh) return null;

    const fast = history.filter((e) => e.speedKmh >= cfg.speedFromKmh);
    if (fast.length < cfg.minSustainedSamples) return null;

    // Sustained means contiguous: each fast fix close to the previous one.
    for (let i = 1; i < fast.length; i += 1) {
      if (fast[i].t - fast[i - 1].t > cfg.maxFastGapMs) return null;
    }

    const lastFast = fast[fast.length - 1];
    if (newest.t - lastFast.t > cfg.dropMaxMs) return null;

    history = [];
    collapseFromKmh = Math.max(...fast.map((e) => e.speedKmh));

    const confirmed = accelSpikeAt !== null && now - accelSpikeAt <= cfg.accelConfirmMs;
    if (confirmed) {
      pending = null;
      return alert(now, 'gps+accel');
    }

    // Speed alone is never enough: record it, wait for impact evidence.
    pending = { now, fromKmh: collapseFromKmh, t };
    return null;
  }

  function onAccel(gForce, t, now = t) {
    if (gForce <= cfg.gThreshold) return null;
    accelSpikeAt = now;
    if (pending && now - pending.now <= cfg.accelConfirmMs) {
      pending = null;
      return alert(now, 'gps+accel');
    }
    return null;
  }

  /** Called by the UI timer so a hard-braking candidate is not lost. */
  function poll(now) {
    return takeExpiredCandidate(now);
  }

  return { onGps, onAccel, poll, config: cfg };
}
