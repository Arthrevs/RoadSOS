package in.roadsos.fieldtest;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Same cases as frontend/src/utils/__tests__/crashDetector.test.js. */
public class CrashRuleTest {

    @Test
    public void speedCollapseWithoutImpactIsNotAnAlert() {
        CrashRule r = new CrashRule();
        assertNull(r.onGps(60, 0, 0));
        assertNull(r.onGps(60, 1000, 1000));
        assertNull(r.onGps(2, 2000, 2000));
    }

    @Test
    public void recordedAsHardBrakingOnceTheConfirmWindowPasses() {
        CrashRule r = new CrashRule();
        r.onGps(45, 0, 0);
        r.onGps(45, 1000, 1000);
        r.onGps(0, 3000, 3000);

        CrashRule.Hit candidate = r.poll(6000);
        assertNotNull(candidate);
        assertEquals("hard_braking", candidate.trigger);
        assertFalse(candidate.alert);
        assertEquals(45, candidate.fromKmh, 0.001);
    }

    @Test
    public void impactBeforeTheStopConfirmsTheCrash() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        r.onAccel(5.0, 1500);
        CrashRule.Hit hit = r.onGps(2, 2000, 2000);
        assertNotNull(hit);
        assertEquals("gps+accel", hit.trigger);
        assertTrue(hit.alert);
    }

    @Test
    public void impactAfterTheStopConfirmsWithinThreeSeconds() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        assertNull(r.onGps(2, 2000, 2000));
        CrashRule.Hit hit = r.onAccel(6.0, 2600);
        assertNotNull(hit);
        assertEquals("gps+accel", hit.trigger);
    }

    @Test
    public void impactTooLateDoesNotConfirm() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        r.onGps(2, 2000, 2000);
        // 3.5 s later: outside the 3 s confirmation window, so this is only a
        // hard-braking record if anything, never an alert.
        CrashRule.Hit hit = r.onAccel(9.0, 5500);
        assertTrue(hit == null || !hit.alert);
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
    public void twoSeparatedFastFixesAreNotSustainedSpeed() {
        CrashRule r = new CrashRule();
        r.onGps(45, 0, 0);
        r.onGps(0, 2000, 2000);
        r.onGps(0, 4000, 4000);
        r.onGps(45, 5000, 5000);
        assertNull(r.onGps(0, 6000, 6000));
    }

    @Test
    public void accelerometerAloneNeverFires() {
        CrashRule r = new CrashRule();
        assertNull(r.onAccel(8.0, 1000));
    }

    @Test
    public void cooldownBlocksRepeatAlerts() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        r.onAccel(5.0, 2500);
        assertNotNull(r.onGps(2, 3000, 3000));

        r.onGps(60, 4000, 4000);
        r.onGps(60, 5000, 5000);
        r.onAccel(5.0, 6500);
        assertNull(r.onGps(2, 7000, 7000));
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
