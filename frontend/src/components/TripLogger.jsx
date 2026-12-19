import React, { useCallback, useEffect, useState } from 'react';
import { useTripRecorder } from '../hooks/useTripRecorder';
import { useBackHandler } from '../hooks/useBackHandler';
import { deleteTrip, exportTrip, listTrips } from '../utils/tripStore';
import { summarizeTrips, MIN_KM_FOR_RATE } from '../utils/tripMath';
import { saveExport } from '../utils/tripExport';
import { NativeTripLogger } from '../utils/nativeTripLogger';
import { NativeSms } from '../utils/nativeSms';
import { getEmergencyContacts } from '../utils/medicalId';
import '../trip-logger.css';

// Internal field-testing screen for the team, so it is English-only and kept
// out of the 48 translated bundles.

const VEHICLES = [
  ['2w_rider', 'Two-wheeler (rider)'],
  ['2w_pillion', 'Two-wheeler (pillion)'],
  ['car', 'Car'],
  ['auto', 'Auto-rickshaw'],
  ['bus', 'Bus'],
  ['truck', 'Truck'],
  ['other', 'Other'],
];

const PLACEMENTS = [
  ['trouser_pocket', 'Trouser pocket'],
  ['shirt_jacket_pocket', 'Shirt or jacket pocket'],
  ['bag', 'Bag or backpack'],
  ['mount', 'Phone mount'],
  ['hand', 'In hand'],
  ['seat', 'On seat or tray'],
];

const ROADS = [
  ['highway', 'Highway'],
  ['city', 'City'],
  ['rural', 'Rural road'],
  ['mixed', 'Mixed'],
];

const MARKS = ['Hard brake', 'Pothole or bump', 'Phone dropped', 'Rain started', 'Rain stopped'];

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function fmt(n, digits = 1) {
  return n == null || Number.isNaN(n) ? '—' : n.toFixed(digits);
}

function Select({ label, value, options, onChange }) {
  return (
    <label className="tl-field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

function SetupForm({ onStart, error }) {
  const [meta, setMeta] = useState(() => {
    const defaults = { vehicle: '2w_rider', placement: 'trouser_pocket', road: 'mixed', rain: false, tester: '', notes: '' };
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem('roadsos:trip-meta')) };
    } catch {
      return defaults;
    }
  });
  const set = (k) => (v) => setMeta((m) => ({ ...m, [k]: v }));

  const contactCount = NativeTripLogger ? getEmergencyContacts().length : 0;

  const begin = async () => {
    // Real alerts never carry over to the next trip: each one is a choice.
    try { localStorage.setItem('roadsos:trip-meta', JSON.stringify({ ...meta, notes: '', realAlerts: false })); } catch { /* ignore */ }
    if (meta.realAlerts && NativeSms) {
      const access = await NativeSms.requestAccess().catch(() => ({ granted: false }));
      if (!access.granted) {
        onStart({ ...meta, realAlerts: false });
        return;
      }
    }
    onStart(meta);
  };

  return (
    <div className="tl-card">
      <h2>New trip</h2>
      <p className="tl-hint">
        {NativeTripLogger
          ? 'Set this up before you move. The screen can be off; a notification shows while it logs.'
          : 'Set this up before you move. Keep the app open with the screen on and the phone charging.'}{' '}
        Never touch the phone while riding or driving.
      </p>
      {NativeTripLogger && (
        <p className="tl-hint">
          OnePlus and some other phones stop background apps. Once, set RoadSOS Field Test to
          &quot;Don&apos;t optimise&quot;:{' '}
          <button onClick={() => NativeTripLogger.openBatterySettings()}>Battery settings</button>
        </p>
      )}
      <Select label="Vehicle" value={meta.vehicle} options={VEHICLES} onChange={set('vehicle')} />
      <Select label="Where the phone is" value={meta.placement} options={PLACEMENTS} onChange={set('placement')} />
      <Select label="Mostly on" value={meta.road} options={ROADS} onChange={set('road')} />
      <label className="tl-field tl-check">
        <input type="checkbox" checked={meta.rain} onChange={(e) => set('rain')(e.target.checked)} />
        <span>Raining at the start</span>
      </label>
      <label className="tl-field">
        <span>Tester name or initials</span>
        <input value={meta.tester} onChange={(e) => set('tester')(e.target.value)} maxLength={20} />
      </label>
      <label className="tl-field">
        <span>Notes (route, phone model)</span>
        <input value={meta.notes} onChange={(e) => set('notes')(e.target.value)} maxLength={200} />
      </label>
      {NativeTripLogger && (
        <label className="tl-field tl-check tl-real">
          <input
            type="checkbox"
            checked={!!meta.realAlerts}
            disabled={contactCount === 0}
            onChange={(e) => set('realAlerts')(e.target.checked)}
          />
          <span>
            Send real alerts to my emergency contacts on this trip.{' '}
            {contactCount === 0
              ? 'Add contacts in the RoadSOS app (ID button) first.'
              : `A sudden stop sounds an alarm; if you do not tap I'm OK within 30 s, ${contactCount} contact(s) get an SMS with your location. Leave this off for test trips.`}
          </span>
        </label>
      )}
      {error && <p className="tl-error">{error}</p>}
      <button className="tl-primary" onClick={begin}>Start logging</button>
    </div>
  );
}

function LiveView({ trip, live, screenAwake, serviceAlerts, onMark, onStop }) {
  const [confirmStop, setConfirmStop] = useState(false);
  useBackHandler(confirmStop, () => setConfirmStop(false));
  const triggers = live?.triggers || [];
  const alerts = triggers.filter((h) => h.kind !== 'candidate');
  const candidates = triggers.length - alerts.length;
  // The saved trip says what the user asked for; the service says what is
  // actually running. They must not disagree.
  const mismatch = serviceAlerts != null && !!trip?.realAlerts !== serviceAlerts;
  return (
    <div className="tl-card tl-live">
      <div className="tl-status">
        <span className="tl-dot" />{' '}
        {trip?.realAlerts
          ? 'Logging · REAL ALERTS ON: a crash impact texts your contacts unless cancelled'
          : 'Logging · record only, no alerts are sent'}
      </div>
      {mismatch && (
        <p className="tl-error">
          Warning: the background service reports alerts {serviceAlerts ? 'ON' : 'OFF'}, which does not
          match this trip. End the trip and start again before relying on it.
        </p>
      )}
      {!screenAwake && (
        <p className="tl-error">Screen may turn off. Keep this page open or logging will pause.</p>
      )}
      <div className="tl-grid">
        <div><b>{fmtDuration(live?.elapsedMs || 0)}</b><span>time</span></div>
        <div><b>{fmt(live?.km, 2)}</b><span>km</span></div>
        <div><b>{live?.speedUnreliable ? '—' : fmt(live?.speedKmh, 0)}</b><span>km/h</span></div>
        <div><b>{fmt(live?.accuracy, 0)}</b><span>GPS ± m</span></div>
        <div><b>{fmt(live?.hz, 0)}</b><span>motion Hz</span></div>
        <div><b>{fmt(live?.currentG, 1)}</b><span>now g</span></div>
        <div><b>{fmt(live?.peakG, 1)}</b><span>peak g</span></div>
        <div>
          <b>{live?.coverage == null ? '—' : `${Math.round(live.coverage * 100)}%`}</b>
          <span>sensed</span>
        </div>
        <div className={alerts.length ? 'tl-warn' : ''}>
          <b>{alerts.length}</b><span>would alert</span>
        </div>
        <div><b>{candidates}</b><span>hard braking</span></div>
      </div>
      {live?.speedUnreliable && (
        <p className="tl-hint">Speed hidden: this GPS fix is too inaccurate to trust.</p>
      )}
      {triggers.length > 0 && (
        <ul className="tl-list">
          {triggers.map((h) => (
            <li key={h.t}>
              {new Date(h.t).toLocaleTimeString()} · {h.trigger}
              {h.kind === 'candidate' ? ' (recorded, no alert)' : ''} · {fmt(h.fromKmh, 0)} → {fmt(h.speedKmh, 0)} km/h
            </li>
          ))}
        </ul>
      )}
      <p className="tl-hint">Passengers only: tap when something happens, so we can check the alerts later.</p>
      <div className="tl-marks">
        {MARKS.map((m) => <button key={m} onClick={() => onMark(m)}>{m}</button>)}
      </div>
      <p className="tl-hint">{trip.vehicle} · {trip.placement} · {trip.road}</p>
      {confirmStop ? (
        <div className="tl-row">
          <button className="tl-danger" onClick={onStop}>Yes, end trip</button>
          <button onClick={() => setConfirmStop(false)}>Keep logging</button>
        </div>
      ) : (
        <button className="tl-primary" onClick={() => setConfirmStop(true)}>End trip</button>
      )}
    </div>
  );
}

function TripList({ trips, onRefresh, onResume, onFinish }) {
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);
  const total = summarizeTrips(trips);

  const doExport = async (id) => {
    setBusy(id);
    try {
      const data = await exportTrip(id);
      setMessage(await saveExport(`${id}.json`, data));
    } catch (e) {
      setMessage(`Export failed: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  };

  const doDelete = async (id) => {
    if (!window.confirm('Delete this trip and its sensor data from this phone? This cannot be undone.')) return;
    await deleteTrip(id);
    onRefresh();
  };

  return (
    <div className="tl-card">
      <h2>Logged trips</h2>
      <p className="tl-summary">
        {total.trips} trips · {fmt(total.km, 1)} km · {fmt(total.hours, 1)} h ·{' '}
        {total.alerts} confirmed alert(s) · {total.candidates} hard-braking ·{' '}
        {total.rateReliable ? `${fmt(total.per100km, 2)} per 100 km` : `per 100 km needs ${MIN_KM_FOR_RATE} km`}
      </p>
      <p className="tl-hint">
        Only confirmed alerts count as false alarms. A hard-braking record is a speed drop with no
        impact evidence; it is kept so we can report how often the old speed-only rule would have texted
        someone. Unusable trips (poor GPS) still appear, flagged below.
      </p>
      {message && <p className="tl-hint">{message}</p>}
      {trips.length === 0 && <p className="tl-hint">No trips yet.</p>}
      <ul className="tl-trips">
        {trips.map((t) => (
          <li key={t.id}>
            <div>
              <b>{new Date(t.startedAt).toLocaleString()}</b>
              <span>
                {t.vehicle} · {t.placement} · {fmt((t.distanceM || 0) / 1000, 1)} km ·{' '}
                {fmtDuration((t.endedAt || t.lastSavedAt || t.startedAt) - t.startedAt)} ·{' '}
                {t.alertCount ?? t.triggerCount ?? 0} alert(s)
                {t.candidateCount ? ` · ${t.candidateCount} hard-braking` : ''}
                {t.usable === false ? ' · UNUSABLE GPS' : ''}
                {t.endedAt ? '' : ' · not ended'}
              </span>
            </div>
            {!t.endedAt && (
              <div className="tl-row">
                <button className="tl-primary-sm" onClick={() => onResume(t)}>Resume logging</button>
                <button onClick={async () => { await onFinish(t); onRefresh(); }}>End it here</button>
              </div>
            )}
            <div className="tl-row">
              <button onClick={() => doExport(t.id)} disabled={busy === t.id}>
                {busy === t.id ? 'Exporting…' : 'Export'}
              </button>
              <button className="tl-danger" onClick={() => doDelete(t.id)}>Delete</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TripLogger() {
  const { trip, live, screenAwake, error, serviceAlerts, start, stop, mark, resume, finishSaved } = useTripRecorder();
  const [trips, setTrips] = useState([]);

  const refresh = useCallback(() => {
    listTrips().then(setTrips).catch(() => setTrips([]));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const handleStop = async () => {
    await stop();
    refresh();
  };

  return (
    <div className="tl-page">
      <header className="tl-header">
        <h1>RoadSOS trip logger</h1>
        <p>Field test of crash detection on real roads</p>
        {!trip && (
          <button
            onClick={() => {
              if (window.location.pathname === '/log') {
                window.location.assign('/');
              } else {
                window.location.hash = '#app';
              }
            }}
          >
            Open RoadSOS app
          </button>
        )}
      </header>
      {trip ? (
        <LiveView trip={trip} live={live} screenAwake={screenAwake} serviceAlerts={serviceAlerts} onMark={mark} onStop={handleStop} />
      ) : (
        <>
          {trips.some((t) => !t.endedAt) && (
            <div className="tl-card tl-notice">
              A trip was interrupted (the app was closed or stopped by the phone). Resume it or end
              it below; data up to the interruption is saved.
            </div>
          )}
          <SetupForm onStart={start} error={error} />
          <TripList trips={trips} onRefresh={refresh} onResume={resume} onFinish={finishSaved} />
        </>
      )}
    </div>
  );
}
