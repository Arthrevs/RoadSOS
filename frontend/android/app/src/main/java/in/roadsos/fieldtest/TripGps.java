package in.roadsos.fieldtest;

/** All times use elapsedRealtime, never the adjustable wall clock. */
final class TripGps {
    static final long STALL_MS = 30_000;
    static final long MAX_AGE_MS = 2_000;
    static final float MAX_RULE_ACCURACY_M = 25f;
    private long latest = -1;
    private long retryAt;
    private long lastUsable = -1;
    int retries;

    void start(long now) { retryAt = now + STALL_MS; }

    boolean retryDue(long now) {
        if (now < retryAt) return false;
        retries++;
        start(now);
        return true;
    }

    long delay(long now) { return Math.max(1, retryAt - now); }

    boolean accept(long stamp, long now, float accuracy, float speed) {
        if (stamp <= latest || stamp > now || now - stamp > MAX_AGE_MS) return false;
        latest = stamp;
        // Poor accuracy is different from a stalled GPS receiver.
        start(now);
        if (!(accuracy >= 0 && accuracy <= MAX_RULE_ACCURACY_M)
                || !(speed >= 0 && speed < Float.POSITIVE_INFINITY)) return false;
        lastUsable = now;
        return true;
    }

    boolean usable(long now) { return lastUsable >= 0 && now - lastUsable < STALL_MS; }
}
