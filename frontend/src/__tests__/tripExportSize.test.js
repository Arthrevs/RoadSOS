// A 3-hour trip closed the app on Export: the whole file crossed to Android as
// one string and ran it out of memory.
import { describe, expect, it, vi } from 'vitest';

const writes = [];
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: {
    writeFile: vi.fn(async ({ data }) => { writes.length = 0; writes.push(data); return { uri: 'file:///cache/t.json' }; }),
    appendFile: vi.fn(async ({ data }) => { writes.push(data); }),
  },
}));
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn(async () => {}) } }));

const { saveExport } = await import('../utils/tripExport');

const trip = (chunks) => ({
  format: 'roadsos-trip/1',
  trip: { id: 't', note: 'Jorhat–Jonai' },
  chunks: Array.from({ length: chunks }, (_, seq) => ({ seq, accel: 'A'.repeat(12_800), gps: [{ lat: 26.1 }] })),
});

describe('native trip export', () => {
  for (const count of [0, 1, 1200]) {
    it(`writes ${count} chunks in small pieces that join to the same file`, async () => {
      const data = trip(count);
      await expect(saveExport('t.json', data)).resolves.toBe('Shared t.json');
      expect(Math.max(...writes.map((w) => w.length))).toBeLessThan(600_000);
      expect(writes.join('')).toBe(JSON.stringify(data));
    });
  }
});
