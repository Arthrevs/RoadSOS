package in.roadsos.fieldtest;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Cases from a 3.3 h car trip where the sensor ran at 232 Hz, not the 60 Hz asked for. */
public class MotionBufferTest {

    private static int feed(MotionBuffer b, double hz, int seconds) {
        int n = (int) (hz * seconds);
        for (int i = 0; i < n; i++) b.add((long) (i * 1000 / hz), (long) (i * 1e9 / hz), 0, 0, 9.8f);
        return n;
    }

    private static int drainCount(MotionBuffer b) {
        int n = 0;
        for (MotionBuffer.Block x = b.take(); x != null; x = b.take()) n += x.size();
        return n;
    }

    @Test
    public void keepsEverySampleAtTheRateAskedFor() {
        MotionBuffer b = new MotionBuffer(1000, 100);
        assertEquals(feed(b, 60, 60), drainCount(b));
    }

    @Test
    public void thinsAFastSensor() {
        for (double hz : new double[] {116, 232, 400}) {
            MotionBuffer b = new MotionBuffer(1000, 100);
            feed(b, hz, 60);
            int perSecond = drainCount(b) / 60;
            assertTrue(hz + " Hz kept " + perSecond + "/s", perSecond >= 55 && perSecond <= 85);
        }
    }

    @Test
    public void neverThinsAwayTheStrongestReading() {
        for (int spike = 0; spike < 40; spike++) {
            MotionBuffer b = new MotionBuffer(1000, 100);
            for (int i = 0; i < 40; i++) b.add(i * 4, i * 4_310_000L, 0, 0, i == spike ? 90f : 9.8f);
            MotionBuffer.Block block = b.take();
            float peak = 0;
            for (int i = 0; i < block.size(); i++) peak = Math.max(peak, block.data[i * 4 + 3]);
            assertEquals("spike at sample " + spike, 90f, peak, 0);
        }
    }

    @Test
    public void handsOverALongTripInSmallBlocksInOrder() {
        MotionBuffer b = new MotionBuffer(100, 100);
        for (int i = 0; i < 1050; i++) b.add(5_000 + i * 20L, i * 20_000_000L, i, 0, 0);
        int next = 0;
        for (MotionBuffer.Block x = b.take(); x != null; x = b.take()) {
            assertTrue(x.size() <= 100);
            for (int i = 0; i < x.size(); i++, next++) {
                assertEquals(next, x.data[i * 4 + 1], 0);
                assertEquals(5_000 + next * 20L, x.t0 + (long) x.data[i * 4]);
            }
        }
        assertEquals(1050, next);
    }

    @Test
    public void dropsTheOldestBlockWhenFullAndCountsIt() {
        MotionBuffer b = new MotionBuffer(100, 3);
        for (int i = 0; i < 450; i++) b.add(i * 20L, i * 20_000_000L, i, 0, 0);
        assertEquals(200, b.dropped());
        assertEquals(250, b.size());
        assertEquals(200, b.take().data[1], 0);
    }

    @Test
    public void emptyBufferHasNothingToTake() {
        assertNull(new MotionBuffer(100, 3).take());
    }

    @Test
    public void anOddSensorClockNeverMovesTheLoggedTime() {
        long now = 1_000_000L;
        assertEquals(now - 280, MotionBuffer.sampledAt(now, 5_000_000_000L, 4_720_000_000L));
        assertEquals(now, MotionBuffer.sampledAt(now, 5_000_000_000L, 5_100_000_000L));
        assertEquals(now, MotionBuffer.sampledAt(now, 90_000_000_000_000L, 5_000_000_000L));
    }
}
