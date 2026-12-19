package in.roadsos.fieldtest;

import static org.junit.Assert.*;
import org.junit.Test;

public class TripGpsTest {
    @Test public void accuracyBoundaryAndSpeed() {
        TripGps gps = new TripGps();
        assertTrue(gps.accept(10, 10, 25, 12));
        assertFalse(gps.accept(11, 11, 25.01f, 12));
        assertFalse(gps.accept(12, 12, Float.NaN, 12));
        assertFalse(gps.accept(13, 13, 1, Float.NaN));
        assertFalse(gps.accept(14, 14, 1, -1));
    }

    @Test public void stallRenewsOnceAndIgnoresReplayedFixes() {
        TripGps gps = new TripGps();
        gps.start(0);
        assertTrue(gps.accept(1000, 1000, 12, 0));
        assertFalse(gps.accept(1000, 1500, 12, 0));
        assertFalse(gps.accept(2000, 5000, 12, 0));
        assertFalse(gps.retryDue(30999));
        assertTrue(gps.retryDue(31000));
        assertFalse(gps.usable(31000));
        assertFalse(gps.retryDue(31001));
        assertTrue(gps.retryDue(61000));
        assertEquals(2, gps.retries);
        assertTrue(gps.accept(62000, 62000, 1, 3));
        assertTrue(gps.usable(62000));
    }

    @Test public void poorAccuracyIsNotAStalledListener() {
        TripGps gps = new TripGps();
        gps.start(0);
        assertFalse(gps.accept(29000, 29000, 90, 4));
        assertFalse(gps.retryDue(30000));
        assertFalse(gps.usable(30000));
    }
}
