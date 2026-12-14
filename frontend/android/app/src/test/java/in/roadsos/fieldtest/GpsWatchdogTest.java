package in.roadsos.fieldtest;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class GpsWatchdogTest {

    @Test
    public void quietWhileFixesArrive() {
        GpsWatchdog dog = new GpsWatchdog(0);
        for (long t = 1_000; t <= 120_000; t += 1_000) {
            dog.onFix(t);
            assertFalse(dog.shouldRestart(t + 500));
        }
    }

    @Test
    public void asksForARestartAfterSilenceAndThenSpacesThemOut() {
        GpsWatchdog dog = new GpsWatchdog(0);
        dog.onFix(5_000);
        assertFalse(dog.shouldRestart(34_999));
        assertTrue(dog.shouldRestart(35_000));
        // Restarting too often would keep resetting a slow cold fix.
        assertFalse(dog.shouldRestart(95_000));
        assertTrue(dog.shouldRestart(155_000));
    }

    @Test
    public void restartsEvenIfNoFixEverArrived() {
        GpsWatchdog dog = new GpsWatchdog(1_000);
        assertTrue(dog.shouldRestart(31_000));
    }

    @Test
    public void reportsHowLongGpsWasLostOnRecovery() {
        GpsWatchdog dog = new GpsWatchdog(0);
        dog.onFix(1_000);
        assertEquals(0, dog.onFix(2_000));
        dog.shouldRestart(40_000);
        assertEquals(48_000, dog.onFix(50_000));
    }
}
