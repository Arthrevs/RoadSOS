import { getEmergencyNumbers } from "../utils/emergencyNumbers";
import { L } from '../pilot';
import React, { useCallback, useEffect, useState } from 'react';
import { useTripRecorder } from '../hooks/useTripRecorder';
import { useBackHandler } from '../hooks/useBackHandler';
import { minimizeApp } from '../utils/androidBack';
import { deleteTrip, exportTrip, listTrips } from '../utils/tripStore';
import { summarizeTrips, MIN_KM_FOR_RATE } from '../utils/tripMath';
import { saveExport } from '../utils/tripExport';
import { NativeTripLogger } from '../utils/nativeTripLogger';
import { NativeSms } from '../utils/nativeSms';
import { getEmergencyContacts } from '../utils/medicalId';
import '../trip-logger.css';
import '../showcase-trip.css';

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

function optionLabel(options, value) {
  return options.find(([key]) => key === value)?.[1] ?? value;
}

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

const shortLabels = {
  '2w_rider': 'Bike rider', '2w_pillion': 'Pillion', auto: 'Auto', rural: 'Rural',
  trouser_pocket: 'Trouser pocket', shirt_jacket_pocket: 'Shirt / jacket',
  bag: 'Bag', mount: 'Mount', hand: 'In hand', seat: 'Seat / tray',
};

function Select({ label, value, options, onChange }) {
  const group = options === VEHICLES ? 'vehicle' : options === PLACEMENTS ? 'placement' : 'road';
  return (
    <fieldset className={'rs-options ' + group}>
      <legend>{label}</legend>
      <div className="rs-choices">
        {options.map(([key, title]) => (
          <label key={key} className={'rs-choice' + (value === key ? ' chosen' : '')} title={title}>
            <input type="radio" name={group} value={key} checked={value === key}
              aria-label={title} onChange={() => onChange(key)} />
            <span>{L(shortLabels[key] || title)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const checks = {gps:'GPS enabled',location:'Precise location',motion:'Motion sensor',contact:'Emergency contact',sim:'SMS SIM',sms:'SMS permission',notifications:'Notifications',service:'Trip service',unrestricted:'Battery unrestricted'};
function useProtection(active) {
  const [status,setStatus]=useState(null);
  useEffect(()=>{
    if (!NativeTripLogger || !active) return;
    let mounted=true;
    const poll=async()=>{
      try {
        const [r,s]=await Promise.all([NativeTripLogger.readiness(),NativeTripLogger.status()]);
        if(mounted) setStatus({...s,...r,contact:getEmergencyContacts().some(c=>c.phone?.replace(/[^0-9]/g,'').length>=5)});
      } catch { if(mounted) setStatus(null); }
    };
    poll();
    const id=setInterval(poll,2500);
    window.addEventListener('focus',poll);
    return ()=>{mounted=false;clearInterval(id);window.removeEventListener('focus',poll)};
  },[active]);
  return status;
}
function Checks({status,access}) {
  return <div className="protect">
    <strong>{L("Protection")} · {L(!status?'Unknown':Object.keys(checks).every(k=>status[k])?'Checks passed':'Limited')}</strong>
    <div className="protect-grid">{Object.entries(checks).map(([k,text])=>
      <span key={k}><b>{status?.[k]===true?'✓':status?.[k]===false?'!':'?'}</b>{L(text)}</span>)}</div>
    <p>{L("GPS setting only. Check the live fix after starting. Delivery depends on signal.")}</p>
    <button onClick={access}>{L("Check permissions")}</button>
  </div>;
}

function SetupForm({ onStart, error }) {
  const protect=window.location.hash==='#protect';
  const status=useProtection(protect);
  const [warning,setWarning]=useState('');
  const [busy,setBusy]=useState(false);
  const [meta, setMeta] = useState(() => {
    const defaults = { vehicle: '2w_rider', placement: 'trouser_pocket', road: 'mixed', rain: false, tester: '', notes: '' };
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem('roadsos:trip-meta')), realAlerts:false };
    } catch {
      return defaults;
    }
  });
  const set = (k) => (v) => setMeta((m) => ({ ...m, [k]: v }));

  const contactCount = NativeTripLogger ? getEmergencyContacts().length : 0;

  const canStart = s => s && !s.running && Object.keys(checks).every(k => k==='unrestricted' || s[k]);
  async function access(){
    try {
      setWarning('');
      await NativeTripLogger.prepare();
      await NativeSms.requestAccess();
    } catch { setWarning(L('Permissions unavailable')); }
  }
  const begin = async () => {
    if(busy) return;
    setBusy(true);
    try {
      if(NativeTripLogger && (await NativeTripLogger.status()).running){
        setWarning('A trip is already running. Resume the saved trip.');return;
      }
      if(protect){
        const fresh=await NativeTripLogger.readiness();
        const service=await NativeTripLogger.status();
        if(!meta.realAlerts || !canStart({...fresh,...service,contact:status?.contact})) {
          setWarning(L('Check permissions'));return;
        }
      }
      try {localStorage.setItem('roadsos:trip-meta',JSON.stringify({...meta,notes:'',realAlerts:false}));}catch{}
      await onStart({...meta,realAlerts:protect && !!meta.realAlerts});
    } catch(e){setWarning(e.message || L('Permissions unavailable'))}
    finally {setBusy(false)}
  };
  return (
    <div className="tl-card">
      <h2>{L(protect?'Protected trip':'Trip logger')}</h2>
      <p className="tl-hint tl-intro">{L(protect?'Set up only when parked.':'Recording only · Alerts off')}</p>
      {protect && <Checks status={status} access={access}/>}
      {warning && <p className="tl-error">{warning}</p>}
      {protect && !contactCount && <p>{L("Add a contact in Medical ID first.")}</p>}
      {!protect && <>
      <Select label={L("Vehicle")} value={meta.vehicle} options={VEHICLES} onChange={set('vehicle')} />
      <Select label={L("Phone position")} value={meta.placement} options={PLACEMENTS} onChange={set('placement')} />
      <Select label={L("Road type")} value={meta.road} options={ROADS} onChange={set('road')} />
      <label className="tl-field tl-check">
        <input type="checkbox" checked={meta.rain} onChange={(e) => set('rain')(e.target.checked)} />
        <span>{L('Raining at departure')}</span>
      </label>
      <div className="meta">
        <label className="tl-field">
          <span>{L('Tester')}</span>
          <input placeholder="Initials" value={meta.tester} onChange={(e) => set('tester')(e.target.value)} maxLength={20} />
        </label>
        <label className="tl-field">
          <span>{L('Trip notes')}</span>
          <input placeholder="Route, phone model" value={meta.notes} onChange={(e) => set('notes')(e.target.value)} maxLength={200} />
        </label>
      </div>
      </>}
      {protect && NativeTripLogger && (
        <label className="tl-field tl-check tl-real">
          <input
            type="checkbox"
            checked={!!meta.realAlerts}
            disabled={contactCount === 0}
            onChange={(e) => set('realAlerts')(e.target.checked)}
          />
          <span>
            <strong>{L('Send real SMS alerts')}</strong>
            {contactCount === 0
              ? L('Add a contact in Medical ID first.')
              : L('After a suspected crash, cancel in 30 seconds or the phone will try to text your contacts.')}
          </span>
        </label>
      )}
      {error && <p className="tl-error">{error}</p>}
      <button className="tl-primary" disabled={busy || (protect && (!meta.realAlerts || !canStart(status)))} onClick={begin}>{L(protect?"Start protected trip":"Start logging")}</button>
      {NativeTripLogger && <div className="tl-battery">
        <p>{L('Allow background use to log with the screen off. Check the notification.')}</p>
        <button onClick={() => NativeTripLogger.openBatterySettings()}>{L('Battery settings')}</button>
      </div>}
    </div>
  );
}

function LiveView({ trip, live, screenAwake, serviceAlerts, onMark, onStop }) {
  const state=useProtection(true);
  const numbers=getEmergencyNumbers(sessionStorage.getItem("pilot-country") || "IN");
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
      <div className={state?.running && state.alerts && !state.limited ? 'tl-status armed':'tl-status'}>
        {L(!state?.running?'Service unconfirmed':state.alerts && state.limited?'Limited':state.alerts?'Monitoring · SMS enabled':'Recording only · Alerts off')}
      </div>
      {state?.running && state.alerts && <div className="protect" aria-live="polite">
        <strong>{L(!state.limited && Object.keys(checks).every(k=>state[k])?'Checks passed':'Limited')}</strong>
        {state.lastAlert && <p>SMS · {L(state.lastAlert.state)}</p>}
        {state.lastAlert && state.receipts?.map((v,i)=><p key={i}>{L('Contact')} {i+1} · {L(v)}</p>)}
        <p>{L('Delivery does not confirm help.')}</p>
      </div>}
      {state?.running && state.gpsUsable === false && <p role="status" className="tl-error">Waiting for GPS speed with accuracy of 25 m or better. Crash detection limited.</p>}
      {mismatch && (
        <p className="tl-error">
          Warning: the background service reports alerts {serviceAlerts ? 'ON' : 'OFF'}, which does not
          match this trip. End the trip and start again before relying on it.
        </p>
      )}
      {!screenAwake && (
        <p className="tl-error">Screen may turn off. Keep this page open or logging will pause.</p>
      )}
      <div className="pilot-row">
        {[...new Set([numbers?.ambulance,numbers?.general].filter(Boolean))].map(n=><a key={n} className="pilot-wide" href={"tel:"+n}>{L("Emergency")} · {n}</a>)}
      </div>
      <div className="tl-grid">
        <div><b>{fmtDuration(live?.elapsedMs || 0)}</b><span>{L('Elapsed')}</span></div>
        <div><b>{fmt(live?.km, 2)}</b><span>Distance · km</span></div>
        <div><b>{live?.speedUnreliable ? '—' : fmt(live?.speedKmh, 0)}</b><span>Speed · km/h</span></div>
        <div><b>{fmt(live?.accuracy, 0)}</b><span>GPS · ± m</span></div>
        <div><b>{fmt(live?.hz, 0)}</b><span>Motion · Hz</span></div>
        <div><b>{fmt(live?.currentG, 1)}</b><span>Current · g</span></div>
        <div><b>{fmt(live?.peakG, 1)}</b><span>Peak · g</span></div>
        <div>
          <b>{live?.coverage == null ? '—' : `${Math.round(live.coverage * 100)}%`}</b>
          <span>{L('Coverage')}</span>
        </div>
        <div className={alerts.length ? 'tl-warn' : ''}>
          <b>{alerts.length}</b><span>Potential alerts</span>
        </div>
        <div><b>{candidates}</b><span>{L('Hard brakes')}</span></div>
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
      <p className="tl-hint">{L('Mark an event · Passengers only')}</p>
      <div className="tl-marks">
        {MARKS.map((m) => <button key={m} onClick={() => onMark(m)}>{L(m)}</button>)}
      </div>
      <p className="tl-hint">{optionLabel(VEHICLES, trip.vehicle)} · {optionLabel(PLACEMENTS, trip.placement)} · {optionLabel(ROADS, trip.road)}</p>
      {confirmStop ? (
        <div className="tl-row">
          <button className="tl-danger" onClick={onStop}>{L('Yes, end trip')}</button>
          <button onClick={() => setConfirmStop(false)}>{L('Keep logging')}</button>
        </div>
      ) : (
        <button className="tl-primary" onClick={() => setConfirmStop(true)}>{L('End trip')}</button>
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
    <div className="tl-card tl-history">
      <h2>{L('Logged trips')}</h2>
      {trips.length > 0 && (
        <div className="tl-help">
          <p className="tl-summary">
            {total.trips} trips · {fmt(total.km, 1)} km · {fmt(total.hours, 1)} h ·{' '}
            {total.alerts} sensor trigger(s) · {total.candidates} hard-braking ·{' '}
            {total.rateReliable ? `${fmt(total.per100km, 2)} per 100 km` : `per 100 km needs ${MIN_KM_FOR_RATE} km`}
          </p>
          <p className="tl-hint">
            Review each trigger before calling it a false alarm. Hard braking is counted separately.
          </p>
        </div>
      )}
      {message && <p className="tl-hint">{message}</p>}
      {trips.length === 0 && <p className="tl-hint">{L('Your completed trips will appear here.')}</p>}
      <ul className="tl-trips">
        {trips.map((t) => (
          <li key={t.id}>
            <div>
              <b>{new Date(t.startedAt).toLocaleString()}</b>
              <span>
                {optionLabel(VEHICLES, t.vehicle)} · {optionLabel(PLACEMENTS, t.placement)} · {fmt((t.distanceM || 0) / 1000, 1)} km ·{' '}
                {fmtDuration((t.endedAt || t.lastSavedAt || t.startedAt) - t.startedAt)} ·{' '}
                {t.alertCount ?? t.triggerCount ?? 0} alert(s)
                {t.candidateCount ? ` · ${t.candidateCount} hard-braking` : ''}
                {t.usable === false ? ' · UNUSABLE GPS' : ''}
                {t.endedAt ? '' : ' · not ended'}
              </span>
            </div>
            {!t.endedAt && (
              <div className="tl-row">
                <button className="tl-primary-sm" onClick={() => {if(!t.realAlerts || window.confirm(L("Resume with real SMS alerts?"))) onResume(t)}}>{L('Resume logging')}</button>
                <button onClick={async () => { await onFinish(t); onRefresh(); }}>{L('End it here')}</button>
              </div>
            )}
            <div className="tl-row">
              <button onClick={() => doExport(t.id)} disabled={busy === t.id}>
                {busy === t.id ? L('Exporting…') : L('Export')}
              </button>
              <button className="tl-danger" onClick={() => doDelete(t.id)}>{L('Delete')}</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TripLogger({ modeButton }) {
  const { trip, live, screenAwake, error, serviceAlerts, start, stop, mark, resume, finishSaved } = useTripRecorder();
  // Leaving this screen detaches it from the running trip, which then shows as
  // interrupted. Back puts the app in the background instead.
  useBackHandler(!!trip, minimizeApp);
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
        <h1>RoadSOS</h1>
        <p>{L(window.location.hash==='#protect'?'Protection':'Research')}</p>
        {modeButton}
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
            {L('Open SOS app')}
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
          {(window.location.hash!=='#protect' || trips.some(t=>!t.endedAt)) && <TripList trips={trips} onRefresh={refresh} onResume={resume} onFinish={finishSaved} />}
        </>
      )}
    </div>
  );
}
