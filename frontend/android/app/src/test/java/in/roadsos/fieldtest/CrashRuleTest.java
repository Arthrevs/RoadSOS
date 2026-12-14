package in.roadsos.fieldtest;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

import org.junit.Test;

/** Same cases as frontend/src/utils/__tests__/crashDetector.test.js. */
public class CrashRuleTest {

    /** An 80 ms impact ending at {@code t}; returns the hit, if any sample produced one. */
    private static CrashRule.Hit impact(CrashRule r, double g, long t) {
        CrashRule.Hit hit = null;
        for (long s = t - 80; s <= t; s += 10) {
            CrashRule.Hit h = r.onAccel(g, s);
            if (h != null) hit = h;
        }
        return hit;
    }

    /** The same scenarios the JavaScript rule runs (tripFeed.test.js). */
    @Test
    public void sharedScenarios() throws Exception {
        // Gradle runs unit tests from the module directory, android/app.
        List<String> lines = Files.readAllLines(
            Paths.get("../../src/utils/__tests__/fixtures/crash_vectors.txt"), StandardCharsets.UTF_8);
        String name = null;
        List<double[]> events = new ArrayList<>();
        int cases = 0;
        for (String raw : lines) {
            String line = raw.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            String[] f = line.split("\\s+");
            if (f[0].equals("case")) {
                name = line.substring(5);
                events.clear();
            } else if (f[0].equals("gps")) {
                events.add(new double[] {Double.parseDouble(f[1]), 0, Double.parseDouble(f[2]), Double.parseDouble(f[3])});
            } else if (f[0].equals("pulse")) {
                long start = Long.parseLong(f[1]);
                long end = start + Long.parseLong(f[2]);
                for (long t = start; t <= end; t += 10) events.add(new double[] {t, 1, Double.parseDouble(f[3])});
            } else {
                events.sort((a, b) -> Double.compare(a[0], b[0]));
                runScenario(name, events, Integer.parseInt(f[1]), Integer.parseInt(f[2]));
                cases++;
            }
        }
        assertTrue("no scenarios read", cases >= 9);
    }

    private static void runScenario(String name, List<double[]> events, int alerts, int candidates) {
        CrashRule r = new CrashRule();
        List<CrashRule.Hit> hits = new ArrayList<>();
        long last = 0;
        for (double[] e : events) {
            last = (long) e[0];
            CrashRule.Hit hit = null;
            if (e[1] == 1) hit = r.onAccel(e[2], last);
            else if (CrashRule.usableFix(true, (float) e[3])) hit = r.onGps(e[2], last, last);
            if (hit != null) hits.add(hit);
        }
        CrashRule.Hit waiting = r.poll(last + 3_000);
        if (waiting != null) hits.add(waiting);
        int alerted = 0;
        for (CrashRule.Hit h : hits) if (h.alert) alerted++;
        assertEquals(name + ": alerts", alerts, alerted);
        assertEquals(name + ": candidates", candidates, hits.size() - alerted);
    }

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
        impact(r, 5.0, 1500);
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
        CrashRule.Hit hit = impact(r, 6.0, 2600);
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
        CrashRule.Hit hit = impact(r, 9.0, 5500);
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
        assertNull(impact(r, 8.0, 1000));
    }

    @Test
    public void cooldownBlocksRepeatAlerts() {
        CrashRule r = new CrashRule();
        r.onGps(60, 0, 0);
        r.onGps(60, 1000, 1000);
        impact(r, 5.0, 2500);
        assertNotNull(r.onGps(2, 3000, 3000));

        r.onGps(60, 4000, 4000);
        r.onGps(60, 5000, 5000);
        impact(r, 5.0, 6500);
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
