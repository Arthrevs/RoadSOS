package in.roadsos.fieldtest;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * The app's crash rule (frontend/src/utils/crashDetector.js), in Java so the
 * background service can run it with the screen off. Constants and logic
 * must stay identical to the JavaScript version; CrashRuleTest checks the
 * same cases as crashDetector.test.js.
 *
 * Fires on a sudden GPS speed collapse: at least 40 km/h for two or more
 * fixes, then 5 km/h or less within 2.5 s, inside a 6 s window. A spike over
 * 3.5 g within 4 s upgrades the trigger to gps+accel but never fires alone.
 */
public class CrashRule {

    static final long VELOCITY_WINDOW_MS = 6_000;
    static final double SPEED_FROM_KMH = 40;
    static final double SPEED_TO_KMH = 5;
    static final long DROP_MAX_MS = 2_500;
    static final int MIN_SUSTAINED_SAMPLES = 2;
    static final double G_THRESHOLD = 3.5;
    static final long ACCEL_CONFIRM_MS = 4_000;
    static final long COOLDOWN_MS = 12_000;

    /** A would-be alert: when, why, and the speed just before the stop. */
    public static final class Hit {
        public final long t;
        public final String trigger;
        public final double fromKmh;

        Hit(long t, String trigger, double fromKmh) {
            this.t = t;
            this.trigger = trigger;
            this.fromKmh = fromKmh;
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
    private Long gpsCollapseAt = null;
    private Long accelSpikeAt = null;
    private long lastFiredAt = Long.MIN_VALUE / 2;
    private double collapseFromKmh = Double.NaN;

    public static double gForce(float x, float y, float z) {
        return Math.sqrt(x * x + y * y + z * z) / 9.81;
    }

    private Hit fire(long t, String trigger) {
        if (t - lastFiredAt < COOLDOWN_MS) return null;
        lastFiredAt = t;
        return new Hit(t, trigger, collapseFromKmh);
    }

    /**
     * @param t   the fix's own timestamp, used for the speed window
     * @param now when the fix arrived, compared with accelerometer spikes
     */
    public Hit onGps(double speedKmh, long t, long now) {
        history.addLast(new Sample(speedKmh, t));
        for (Iterator<Sample> it = history.iterator(); it.hasNext();) {
            if (it.next().t < t - VELOCITY_WINDOW_MS) it.remove();
        }
        if (history.size() < 2) return null;

        Sample newest = history.peekLast();
        if (newest.kmh > SPEED_TO_KMH) return null;

        int fast = 0;
        long lastFastT = 0;
        double maxFast = 0;
        for (Sample s : history) {
            if (s.kmh >= SPEED_FROM_KMH) {
                fast++;
                lastFastT = s.t;
                maxFast = Math.max(maxFast, s.kmh);
            }
        }
        if (fast < MIN_SUSTAINED_SAMPLES) return null;
        if (newest.t - lastFastT > DROP_MAX_MS) return null;

        history.clear();
        gpsCollapseAt = now;
        collapseFromKmh = maxFast;
        boolean confirmed = accelSpikeAt != null && now - accelSpikeAt <= ACCEL_CONFIRM_MS;
        return fire(now, confirmed ? "gps+accel" : "gps_velocity");
    }

    public Hit onAccel(double gForce, long t) {
        if (gForce <= G_THRESHOLD) return null;
        accelSpikeAt = t;
        if (gpsCollapseAt != null && t - gpsCollapseAt <= ACCEL_CONFIRM_MS) {
            return fire(t, "gps+accel");
        }
        return null;
    }
}
