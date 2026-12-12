package in.roadsos.fieldtest;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Same cases as frontend/src/utils/__tests__/crashDetector.test.js. */
public class CrashRuleTest {

    @Test
    public void suddenStopFromSustainedSpeedFires() {
        CrashRule r = new CrashRule();
        assertNull(r.onGps(60, 0, 0));
        assertNull(r.onGps(60, 1000, 1000));
        CrashRule.Hit hit = r.onGps(2, 2000, 2000);
        assertNotNull(hit);
        assertEquals("gps_velocity", hit.trigger);
        assertEquals(60, hit.fromKmh, 0.001);
    }

    @Test
    public void gradualStopDoesNotFire() {
        CrashRule r = new CrashRule();
        double[] speeds = {60, 55, 45, 35, 25, 15, 8, 3};
        for (int i = 0; i < speeds.length; i++) assertNull(r.onGps(speeds[i], i * 1000L, i * 1000L));
    }

    @Test
    public void cityStopBelowFortyDoesNotFire() {
        CrashRule r = new CrashRule();
        r.onGps(35, 0, 0);
        r.onGps(35, 1000, 1000);
        assertNull(r.onGps(0, 2000, 2000));
    }

    @Test
    public void singleFastFixIsNotEnough() {
        CrashRule r = new CrashRule();
        r.onGps(20, 0, 0);
        r.onGps(70, 1000, 1000);
        assertNull(r.onGps(0, 2000, 2000));
    }

    @Test
    public void accelerometerAloneNeverFires() {
        CrashRule r = new CrashRule();
        assertNull(r.onAccel(8.0, 1000));
    }

    @Test
    public void spikeBeforeStopUpgradesTrigger() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        r.onAccel(5.0, 2500);
        CrashRule.Hit hit = r.onGps(2, 3000, 3000);
        assertEquals("gps+accel", hit.trigger);
    }

    @Test
    public void cooldownBlocksRepeatAlerts() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        assertNotNull(r.onGps(2, 2000, 2000));
        r.onGps(60, 4000, 4000);
        r.onGps(60, 5000, 5000);
        assertNull(r.onGps(2, 6000, 6000));
    }

    @Test
    public void smsNamesRiderAndLinksLocation() {
        String body = CrashAlertMessage.build("Asha", 20.3, 85.82, 8f, 0);
        assertTrue(body.contains("Asha"));
        assertTrue(body.contains("https://maps.google.com/?q=20.30000,85.82000"));
        assertTrue(body.contains("within 8 m"));
        assertTrue(CrashAlertMessage.build(" ", null, null, null, 0).contains("Location unavailable"));
    }
}
