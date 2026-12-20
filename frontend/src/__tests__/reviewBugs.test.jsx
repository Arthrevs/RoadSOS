// @vitest-environment jsdom
// Each test reproduces a bug found in the architecture review.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CrashAlert from '../components/CrashAlert';
import SOSButton from '../components/SOSButton';
import DispatchScreen from '../components/DispatchScreen';
import { useTripRecorder } from '../hooks/useTripRecorder';
import { ruleBasedTriage } from '../utils/googlePlaces';

const h = vi.hoisted(() => ({
  contacts: [], photo: null, drain: [], trip: null, saved: [], chunks: [],
  update: vi.fn(), create: vi.fn(async () => 'https://x/track/abc'),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init() {} },
}));
vi.mock('../i18n/index.js', () => ({ default: { t: key => key, language: 'en' } }));
vi.mock('../utils/speechUtils', () => ({ speakText: async () => {}, buildDispatchText: () => '', cancelSpeech() {} }));
vi.mock('../utils/alarmUtils', () => ({ startAlarm() {}, stopAlarm() {} }));
vi.mock('../utils/sosAlert', () => ({ triggerSOSAlert: async () => h.photo }));
vi.mock('../utils/trackingSession', () => ({ createTrackingSession: h.create, updateTrackingSession: h.update }));
vi.mock('../utils/medicalId', () => ({
  getEmergencyContacts: () => h.contacts, buildSosSmsBody: () => 'help', getMedicalId: () => ({ name: '' }),
}));
vi.mock('../utils/nativeTripLogger', () => ({
  NativeTripLogger: {
    status: async () => ({ running: true, alerts: false }),
    start: async () => {},
    stop: async () => ({}),
    drain: async () => h.drain.shift() ?? {},
  },
  serviceOptions: () => ({ alerts: false }),
}));
vi.mock('../utils/tripStore', () => ({ saveTrip: async t => { h.trip = t; }, saveChunk: async c => { h.chunks.push(c); }, loadChunks: async () => h.saved }));

const location = { lat: 20.3, lon: 85.8 };
const numbers = { ambulance: '108', police: '100', general: '112' };
let host; let root;
const render = el => act(async () => { root.render(el); });
const click = async (text, sel = 'button') => {
  const el = [...host.querySelectorAll(sel)].find(b => b.textContent.includes(text));
  await act(async () => { el.click(); });
};
const tick = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  h.contacts = []; h.photo = null; h.drain = []; h.trip = null;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks();
});

it('never makes a stale or approximate position look current, and stops after 2 h', async () => {
  h.contacts = [{ name: 'A', phone: '+919999999999' }];
  vi.stubGlobal('open', vi.fn(() => ({})));
  const at = (lat, source = 'gps') => render(<SOSButton location={{ lat, lon: 85.8, source }} countryCode="IN" />);
  await at(20.3);
  await click('SOS');
  await tick(60_000);                    // no new fix
  await at(21, 'ip'); await tick(15_000); // network guess, km off
  expect(h.update).not.toHaveBeenCalled();
  await at(20.31); await tick(60_000);   // one real move, one push
  expect(h.update).toHaveBeenCalledTimes(1);
  await tick(2 * 3600_000);
  await at(20.32); await tick(60_000);
  expect(h.update).toHaveBeenCalledTimes(1);
});

describe('crash alert', () => {
  it('manual mode call rows are real dialler links', async () => {
    await render(<CrashAlert open numbers={numbers} location={location} countryCode="IN" />);
    await click('', '.cf-mode--manual');
    expect([...host.querySelectorAll('a.svc-row')].map(a => a.getAttribute('href')))
      .toEqual(['tel:108', 'tel:100', 'tel:112']);
  });

  it('does not attach the previous crash photo to the next alert', async () => {
    const sent = [];
    const listen = e => sent.push(e.detail.scenePhoto);
    window.addEventListener('roadsos:sos-sent', listen);
    const el = open => <CrashAlert open={open} numbers={numbers} location={location} countryCode="IN" />;
    h.photo = 'data:first';
    await render(el(true)); await tick(10_000); await tick(4_000);
    await render(el(false));
    h.photo = null;
    await render(el(true)); await tick(10_000); await tick(4_000);
    window.removeEventListener('roadsos:sos-sent', listen);
    expect(sent).toEqual(['data:first', null]);
  });
});

describe('manual SOS', () => {
  it('uses SMS for one contact in an SMS country, as the button says', async () => {
    h.contacts = [{ name: 'A', phone: '+15551234567' }];
    const open = vi.fn(); vi.stubGlobal('open', open);
    let channel;
    const listen = e => { channel = e.detail.channel; };
    window.addEventListener('roadsos:sos-sent', listen);
    await render(<SOSButton location={location} countryCode="US" />);
    await click('SOS');
    window.removeEventListener('roadsos:sos-sent', listen);
    expect(open).not.toHaveBeenCalled();
    expect(channel).toBe('sms');
  });

  it('keeps the shared tracking link moving', async () => {
    h.contacts = [{ name: 'A', phone: '+919999999999' }];
    vi.stubGlobal('open', vi.fn(() => ({})));
    await render(<SOSButton location={{ ...location, source: 'gps' }} countryCode="IN" />);
    await click('SOS');
    const moved = { lat: 20.31, lon: 85.8, source: 'gps' };
    await render(<SOSButton location={moved} countryCode="IN" />);
    await tick(15_000);
    expect(h.update).toHaveBeenLastCalledWith('https://x/track/abc', moved, undefined);
  });
});

it('response screen offers a send link, so a blocked popup is not a dead end', async () => {
  await render(<DispatchScreen open isCrash countryCode="IN" location={location}
    request={{ channel: 'wa', contacts: [{ name: 'A', phone: '+919999999999' }] }} />);
  expect(host.querySelector('.rr-person a')?.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/919999999999\?text=/);
});

it('offline triage orders categories exactly as the server does', () => {
  const py = readFileSync('../backend/services/ai_triage.py', 'utf8');
  const server = [...py.split('def rule_based_triage')[1].matchAll(/order = \[([^\]]+)\]/g)]
    .map(m => m[1].match(/\w+/g));
  const sample = server[0].map((category, i) => ({ category, distance: i }));
  const client = [[true, true], [true, false], [false, true], [false, false]]
    .map(([i, b]) => ruleBasedTriage(i, b, sample).contacts.map(c => c.category));
  expect(client).toEqual(server);
});

describe('trip log in the Android app', () => {
  // 16-byte records: ms since chunk start, x, y, z as float32.
  const accel = rows => Buffer.from(new Float32Array(rows.flat()).buffer).toString('base64');
  let api;
  function Probe() { api = useTripRecorder(); return null; }

  it('counts a crash whose impact arrives in the next batch', async () => {
    vi.stubGlobal('atob', s => Buffer.from(s, 'base64').toString('binary'));
    const t0 = Date.now();
    const fix = (s, kmh) => ({ t: t0 + s * 1000, rx: t0 + s * 1000, mt: s * 1000, speed: kmh / 3.6, accuracy: 5 });
    await render(<Probe />);
    await act(async () => { await api.start({}); });
    h.drain = [
      { t0, gps: [fix(7, 50), fix(8, 50), fix(9, 0)] },
      { t0: t0 + 10_000, gps: [], accel: accel([[0, 0, 0, 60]]) },
    ];
    await tick(10_000);
    await tick(10_000);
    await act(async () => { await api.stop(); });
    expect(h.trip.alertCount).toBe(1);
    expect(h.trip.candidateCount).toBe(0);
  });

  it('reads every waiting block, one at a time, before ending a trip', async () => {
    vi.stubGlobal('atob', b => Buffer.from(b, 'base64').toString('binary'));
    await render(<Probe />);
    await act(async () => { await api.start({}); });
    const t0 = Date.now();
    h.drain = [0, 1, 2].map(i => ({ t0: t0 + i * 1000, gps: [], accel: accel([[0, 0, 0, 9.8], [20, 0, 0, 9.8]]), more: i < 2 }));
    h.chunks = [];
    await act(async () => { await api.stop(); });
    expect(h.chunks.map(c => c.accel.length / 4)).toEqual([2, 2, 2]);
    expect(h.chunks.map(c => c.seq)).toEqual([0, 1, 2]);
    expect(h.trip.samples).toBe(6);
    expect(h.trip.endedAt).toBeTruthy();
  });

  it('keeps GPS quality figures across a resume', async () => {
    h.saved = [{ gps: Array(100).fill({ accuracy: 8 }) }];
    await render(<Probe />);
    await act(async () => {
      await api.resume({ id: 't', startedAt: Date.now(), fixCount: 100, usable: true });
    });
    await act(async () => { await api.stop(); });
    expect(h.trip).toMatchObject({ fixCount: 100, medianAccuracyM: 8, usable: true });
  });
});
