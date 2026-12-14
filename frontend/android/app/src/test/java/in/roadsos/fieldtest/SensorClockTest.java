package in.roadsos.fieldtest;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class SensorClockTest {

    private static final long MS = 1_000_000L;

    @Test
    public void usesTheEventsOwnTimeNotWhenItWasDelivered() {
        SensorClock clock = new SensorClock();
        // Two samples 8 ms apart, delivered together: they keep distinct times.
        assertEquals(10_000, clock.toElapsedMs(10_000 * MS, 10_020 * MS));
        assertEquals(10_008, clock.toElapsedMs(10_008 * MS, 10_020 * MS));
    }

    @Test
    public void shiftsAPhoneThatStampsEventsOnAnotherClock() {
        SensorClock clock = new SensorClock();
        // Event clock an hour behind elapsedRealtime (it skips time asleep).
        assertEquals(3_610_000, clock.toElapsedMs(10_000 * MS, 3_610_000 * MS));
        assertEquals(3_610_008, clock.toElapsedMs(10_008 * MS, 3_610_030 * MS));
    }
}
