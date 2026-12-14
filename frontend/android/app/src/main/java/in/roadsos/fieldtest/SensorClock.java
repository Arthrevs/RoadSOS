package in.roadsos.fieldtest;

/**
 * Turns a SensorEvent timestamp into elapsedRealtime milliseconds, the clock
 * GPS fixes use. Android specifies that both share one time base, but some
 * phones stamp events with a clock that stops during sleep, so a large gap on
 * the first event is treated as a fixed offset.
 */
final class SensorClock {

    // Delivery delay is well under this; a different clock base is far over it.
    private static final long MAX_DELIVERY_MS = 10_000;

    private Long offsetMs = null;

    long toElapsedMs(long eventNanos, long nowNanos) {
        long eventMs = eventNanos / 1_000_000L;
        if (offsetMs == null) {
            long gap = nowNanos / 1_000_000L - eventMs;
            offsetMs = Math.abs(gap) > MAX_DELIVERY_MS ? gap : 0L;
        }
        return eventMs + offsetMs;
    }
}
