package in.roadsos.fieldtest;

import java.util.ArrayDeque;
import java.util.Arrays;

/**
 * Motion samples waiting for the web layer, in blocks small enough to cross
 * to it one at a time. With the screen off nothing is read for an hour or
 * more, and one huge hand-over can run the app out of memory.
 *
 * Android may run the sensor far faster than asked when another app wants it
 * (232 Hz instead of 60 Hz beside a navigation app). Of the readings in one
 * 12 ms slot only the strongest is stored, so no impact is thinned away.
 */
final class MotionBuffer {

    private static final long SLOT_NANOS = 12_000_000L;
    private static final long MAX_DELIVERY_MS = 10_000;

    /** Records of ms since t0, x, y, z. */
    static final class Block {
        final long t0;
        float[] data = new float[4 * 256];
        private int length = 0;

        Block(long t0) {
            this.t0 = t0;
        }

        int size() {
            return length / 4;
        }
    }

    private final int blockSamples;
    private final int maxBlocks;
    private final ArrayDeque<Block> blocks = new ArrayDeque<>();
    private long slotStart;
    private float slotPeak;
    private int stored = 0;
    private long dropped = 0;

    MotionBuffer(int blockSamples, int maxBlocks) {
        this.blockSamples = blockSamples;
        this.maxBlocks = maxBlocks;
    }

    /** Wall-clock time of a reading. Phones deliver readings late, in bursts. */
    static long sampledAt(long wallMs, long nowNanos, long eventNanos) {
        long age = (nowNanos - eventNanos) / 1_000_000L;
        // Some phones stamp events with another clock; then arrival time is best.
        return age >= 0 && age <= MAX_DELIVERY_MS ? wallMs - age : wallMs;
    }

    /** @param eventNanos the sensor's own time, used only to space readings */
    void add(long t, long eventNanos, float x, float y, float z) {
        float strength = x * x + y * y + z * z;
        Block block = blocks.peekLast();
        long sinceSlot = eventNanos - slotStart;
        if (block != null && sinceSlot >= 0 && sinceSlot < SLOT_NANOS) {
            if (strength > slotPeak) {
                slotPeak = strength;
                write(block, block.length - 4, t, x, y, z);
            }
            return;
        }
        if (block == null || block.size() >= blockSamples) {
            if (blocks.size() >= maxBlocks) {
                int lost = blocks.removeFirst().size();
                stored -= lost;
                dropped += lost;
            }
            block = new Block(t);
            blocks.addLast(block);
        }
        if (block.length == block.data.length) {
            block.data = Arrays.copyOf(block.data, Math.min(block.length * 2, blockSamples * 4));
        }
        write(block, block.length, t, x, y, z);
        block.length += 4;
        stored++;
        slotStart = eventNanos;
        slotPeak = strength;
    }

    private static void write(Block block, int at, long t, float x, float y, float z) {
        block.data[at] = (float) (t - block.t0);
        block.data[at + 1] = x;
        block.data[at + 2] = y;
        block.data[at + 3] = z;
    }

    /** Removes and returns the oldest block, or null when nothing is waiting. */
    Block take() {
        Block block = blocks.pollFirst();
        if (block != null) stored -= block.size();
        return block;
    }

    boolean isEmpty() {
        return blocks.isEmpty();
    }

    int size() {
        return stored;
    }

    long dropped() {
        return dropped;
    }
}
