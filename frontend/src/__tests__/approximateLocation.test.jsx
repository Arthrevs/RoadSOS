// @vitest-environment jsdom
// Found on a real phone with Location off: a network guess was shown and sent
// as the exact position.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildSosSmsBody } from '../utils/medicalId';
import { buildDispatchText } from '../utils/speechUtils';
import { useLocation } from '../hooks/useLocation';

const at = source => ({ lat: 26.12388, lon: 91.53974, source });

it('warns the recipient when the position is not from GPS', () => {
  for (const source of ['ip', 'last']) {
    expect(buildSosSmsBody(at(source))).toMatch(/APPROXIMATE/);
    expect(buildDispatchText({ ...at(source) }, key => key)).toMatch(/approximate/i);
  }
  for (const source of ['gps', 'gps_low', 'manual']) {
    expect(buildSosSmsBody(at(source))).not.toMatch(/APPROXIMATE/);
    expect(buildDispatchText({ ...at(source) }, key => key)).not.toMatch(/approximate/i);
  }
});

let host; let root; let seen;
function Probe() { seen = useLocation().location; return null; }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  localStorage.clear(); seen = null;
  vi.stubGlobal('navigator', {
    language: 'en', onLine: false,
    geolocation: { watchPosition: () => 1, clearWatch() {}, getCurrentPosition() {} },
  });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  host = document.createElement('div'); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });
const wait = async () => {
  await act(async () => { root.render(<Probe />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
};

it('offline with no GPS uses the last GPS position and says so', async () => {
  localStorage.setItem('roadsos:last-gps', JSON.stringify({ lat: 26.14, lon: 91.8, at: Date.now() - 3600_000 }));
  await wait();
  expect(seen).toMatchObject({ lat: 26.14, lon: 91.8, source: 'last' });
});

it('does not revive a position older than a day', async () => {
  localStorage.setItem('roadsos:last-gps', JSON.stringify({ lat: 26.14, lon: 91.8, at: Date.now() - 25 * 3600_000 }));
  await wait();
  expect(seen).toBeNull();
});

it('remembers each real GPS fix', async () => {
  navigator.geolocation.watchPosition = ok => {
    ok({ timestamp: Date.now(), coords: { latitude: 26.14, longitude: 91.8, accuracy: 8, speed: 0 } });
    return 1;
  };
  await wait();
  expect(JSON.parse(localStorage.getItem('roadsos:last-gps'))).toMatchObject({ lat: 26.14, lon: 91.8 });
});
