package in.roadsos.fieldtest;

/**
 * Decides when a silent GPS should be re-requested. All times are
 * elapsedRealtime milliseconds. Kept free of Android classes so it can be
 * unit tested.
 */
final class GpsWatchdog {

    static final long SILENT_MS = 30_000;
    // Spacing between restarts, so a slow cold fix is not interrupted over and over.
    static final long RETRY_MS = 120_000;

    private long lastFixAt;
    private Long lastRestartAt = null;

    GpsWatchdog(long startedAt) {
        lastFixAt = startedAt;
    }

    /** Returns how long GPS had been silent if this fix ends a loss, else 0. */
    long onFix(long now) {
        long lost = lastRestartAt != null ? now - lastFixAt : 0;
        lastFixAt = now;
        lastRestartAt = null;
        return lost;
    }

    long silentFor(long now) {
        return now - lastFixAt;
    }

    boolean shouldRestart(long now) {
        if (now - lastFixAt < SILENT_MS) return false;
        if (lastRestartAt != null && now - lastRestartAt < RETRY_MS) return false;
        lastRestartAt = now;
        return true;
    }
}
