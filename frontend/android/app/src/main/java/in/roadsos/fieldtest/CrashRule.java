package in.roadsos.fieldtest;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * The app's crash rule (frontend/src/utils/crashDetector.js), in Java so the
 * background service can run it with the screen off. Constants and logic
 * must stay identical to the JavaScript version; CrashRuleTest checks the
 * same cases as crashDetector.test.js.
 *
 * Rule v2 — two independent signals:
 *   1. at least 40 km/h for two or more CONTIGUOUS fixes, then 5 km/h or less
 *      within 2.5 s, inside a 6 s window  -> possible hard braking (candidate)
 *   2. over 3.5 g for at least 50 ms, within 3 s      -> confirmed crash (alert)
 *
 * A speed collapse alone is NEVER an alert. From 45 to 0 km/h in 2.5 s is about
 * 0.5 g, which is ordinary deliberate braking, not a collision.
 */
public class CrashRule {

    static final long VELOCITY_WINDOW_MS = 6_000;
    static final double SPEED_FROM_KMH = 40;
    static final double SPEED_TO_KMH = 5;
    static final long DROP_MAX_MS = 2_500;
    static final int MIN_SUSTAINED_SAMPLES = 2;
    static final long MAX_FAST_GAP_MS = 2_000;
    static final double G_THRESHOLD = 3.5;
    static final long MIN_IMPACT_MS = 50;
    static final long MAX_IMPACT_GAP_MS = 40;
    // Fixes worse than this cannot say whether someone crashed.
    static final float MAX_FIX_ACCURACY_M = 25f;
    static final long ACCEL_CONFIRM_MS = 3_000;
    static final long COOLDOWN_MS = 12_000;

    /**
     * A recordable event. `alert` is false for hard braking, which is written
     * down for the field study but must never text anyone.
     */
    public static final class Hit {
        public final long t;
        public final String trigger;
        public final double fromKmh;
        public final boolean alert;

        Hit(long t, String trigger, double fromKmh, boolean alert) {
            this.t = t;
            this.trigger = trigger;
            this.fromKmh = fromKmh;
            this.alert = alert;
        }
    }

    private static final class Sample {
        final double kmh;
        final long t;

        Sample(double kmh, long t) {
            this.kmh = kmh;
            this.t = t;
        }
    }

    private final ArrayDeque<Sample> history = new ArrayDeque<>();
    private boolean hasPending = false;
    private long pendingAt = 0;
    private double pendingFromKmh = Double.NaN;
    private Long accelSpikeAt = null;
    private Long pulseStart = null;
    private long pulseLast = 0;
    private long lastFiredAt = Long.MIN_VALUE / 2;
    private double collapseFromKmh = Double.NaN;

    public static double gForce(float x, float y, float z) {
        return Math.sqrt(x * x + y * y + z * z) / 9.81;
    }

    static boolean usableFix(boolean hasAccuracy, float accuracy) {
        return !hasAccuracy || accuracy <= MAX_FIX_ACCURACY_M;
    }

    /** True while this reading belongs to a long enough pulse over the threshold. */
    private boolean impact(double gForce, long t) {
        if (!(gForce > G_THRESHOLD)) return false;
        if (pulseStart == null || t - pulseLast > MAX_IMPACT_GAP_MS || t < pulseLast) pulseStart = t;
        pulseLast = t;
        return t - pulseStart >= MIN_IMPACT_MS;
    }

    private Hit alert(long t, String trigger) {
        if (t - lastFiredAt < COOLDOWN_MS) return null;
        lastFiredAt = t;
        return new Hit(t, trigger, collapseFromKmh, true);
    }

    /** A candidate that never got impact evidence becomes hard braking. */
    private Hit takeExpired(long now) {
        if (!hasPending) return null;
        if (now - pendingAt < ACCEL_CONFIRM_MS) return null;
        hasPending = false;
        return new Hit(pendingAt, "hard_braking", pendingFromKmh, false);
    }

    /**
     * @param t   the fix's own timestamp (monotonic), used for the speed window
     * @param now when the fix arrived, compared with accelerometer spikes
     */
    public Hit onGps(double speedKmh, long t, long now) {
        Hit expired = takeExpired(now);

        history.addLast(new Sample(speedKmh, t));
        for (Iterator<Sample> it = history.iterator(); it.hasNext();) {
            if (it.next().t < t - VELOCITY_WINDOW_MS) it.remove();
        }

        Hit hit = evaluate(t, now);
        return hit != null ? hit : expired;
    }

    private Hit evaluate(long t, long now) {
        if (history.size() < 2) return null;

        Sample newest = history.peekLast();
        if (newest.kmh > SPEED_TO_KMH) return null;

        int fast = 0;
        long lastFastT = 0;
        double maxFast = 0;
        long previousFastT = 0;
        boolean contiguous = true;
        for (Sample s : history) {
            if (s.kmh >= SPEED_FROM_KMH) {
                if (fast > 0 && s.t - previousFastT > MAX_FAST_GAP_MS) contiguous = false;
                fast++;
                previousFastT = s.t;
                lastFastT = s.t;
                maxFast = Math.max(maxFast, s.kmh);
            }
        }
        if (fast < MIN_SUSTAINED_SAMPLES || !contiguous) return null;
        if (newest.t - lastFastT > DROP_MAX_MS) return null;

        history.clear();
        collapseFromKmh = maxFast;

        boolean confirmed = accelSpikeAt != null && now - accelSpikeAt <= ACCEL_CONFIRM_MS;
        if (confirmed) {
            hasPending = false;
            return alert(now, "gps+accel");
        }

        // Speed alone is never enough.
        hasPending = true;
        pendingAt = now;
        pendingFromKmh = maxFast;
        return null;
    }

    public Hit onAccel(double gForce, long t) {
        Hit expired = takeExpired(t);
        if (impact(gForce, t)) {
            accelSpikeAt = t;
            if (hasPending && t - pendingAt <= ACCEL_CONFIRM_MS) {
                hasPending = false;
                Hit hit = alert(t, "gps+accel");
                if (hit != null) return hit;
            }
        }
        return expired;
    }

    /** Lets the service record a hard-braking candidate without a new fix. */
    public Hit poll(long now) {
        return takeExpired(now);
    }
}
