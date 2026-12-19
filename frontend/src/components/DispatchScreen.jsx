import { L } from '../pilot';
import { NativeSms } from '../utils/nativeSms';
import React, { useEffect, useState } from 'react';
import { Ambulance, Battery, ClipboardList, Cross, Gauge, Navigation, MapPin, Phone, Plus, Shield, Truck, User, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { buildSosLinks } from '../utils/sosDispatch';
import { isApproximate } from '../utils/approximate';
import { guardedTelDial } from '../utils/demoMode';
import { getEmergencyNumbers } from '../utils/emergencyNumbers';
import { orderHospitalsByCapability } from '../utils/hospitalCapability';


function Detail({ icon: Icon, label, children, note }) {
  return (
    <div className="rr-detail">
      <Icon size={20}/>
      <div className="rr-desc">
        <span className="rr-label">{label}</span>
        <strong>{children}</strong>
        {note && <span className="rr-sub">{note}</span>}
      </div>
    </div>
  );
}

function CallLink({ number, label, icon: Icon, tone = 'plain' }) {
  const { t } = useTranslation();
  const phone = String(number || '').replace(/[\s()-]/g, '');
  if (!/^\+?\d+$/.test(phone)) return null;
  return (
    <a className={'rr-call ' + tone} href={'tel:' + phone} aria-label={`Call ${label} ${number}`}
      onClick={event => guardedTelDial(event, phone, label)}>
      <span className="rr-icon"><Icon size={22}/></span>
      <div className="rr-desc"><strong>{label}</strong><span className="rr-phone">{number}</span></div>
      <span className="rr-action"><Phone size={16}/>{t('actions.call', 'Call')}</span>
    </a>
  );
}

export default function DispatchScreen({ open, onClose, location, landmark, contacts = [], request, dispatchedAt, isCrash = false, triageReason = null, scenePhoto = null, countryCode }) {
  const { t } = useTranslation();
  const [receipts,setReceipts]=useState([]);
  useEffect(()=>{
    setReceipts([]);
    if(!open || !NativeSms || request?.channel!=='native_sms') return;
    let live=true;
    const timer=setInterval(async()=>{
      if(request.receipt?.failed){setReceipts(request.contacts?.map(()=>'failed') || []);return}
      if(!request.receipt?.id) return;
      const r=await NativeSms.receipts().catch(()=>null);
      if(live && r?.id===request.receipt.id) setReceipts(r.states || []);
    },1500);
    return ()=>{live=false;clearInterval(timer)};
  },[open,request]);
  const [elapsed, setElapsed] = useState(0);
  const [batteryPct, setBatteryPct] = useState(null);
  const [batteryCharging, setBatteryCharging] = useState(false);

  const numbers = getEmergencyNumbers(countryCode || location?.country_code || 'IN') || { general: '112' };

  useEffect(() => {
    if (!open) return;
    setElapsed(0);
    const start = dispatchedAt || Date.now();
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [open, dispatchedAt]);

  // ── Battery level via navigator.getBattery() ────────────────────────────
  // Supported on Chrome/Edge/Opera (Android + desktop). Not on iOS Safari
  // (returns undefined → we hide the row). Live updates via levelchange.
  useEffect(() => {
    if (!open || typeof navigator === 'undefined' || !navigator.getBattery) return;
    let battery = null;
    let mounted = true;

    const updateLevel = () => {
      if (!mounted || !battery) return;
      setBatteryPct(Math.round(battery.level * 100));
      setBatteryCharging(!!battery.charging);
    };

    navigator.getBattery().then(b => {
      if (!mounted) return;
      battery = b;
      updateLevel();
      b.addEventListener('levelchange', updateLevel);
      b.addEventListener('chargingchange', updateLevel);
    }).catch(() => { /* unsupported — leave batteryPct null */ });

    return () => {
      mounted = false;
      if (battery) {
        battery.removeEventListener('levelchange', updateLevel);
        battery.removeEventListener('chargingchange', updateLevel);
      }
    };
  }, [open, dispatchedAt]);

  if (!open) return null;

  // No ambulance ETA is shown: nothing confirms one is coming or when.
  // Time since the alert is the only timing the app actually knows.
  const sinceAlert = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const stamp = new Date(dispatchedAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

  const formatCoords = (loc) => {
    if (loc?.lat == null || loc?.lon == null) return '— — —';
    const ns = loc.lat >= 0 ? 'N' : 'S';
    const ew = loc.lon >= 0 ? 'E' : 'W';
    return `${Math.abs(loc.lat).toFixed(4)}°${ns}, ${Math.abs(loc.lon).toFixed(4)}°${ew}`;
  };

  const { priority, injured, blocked, channel, contacts: recipients = [] } = request || {};
  const policeFirst = priority && !injured;
  const title = priority ? (injured ? L('Ambulance first') : L('Police and towing first'))
    : isCrash ? L('Crash alert') : L('Location SOS');
  // Nearest, but one checked as able to treat comes before one that cannot.
  const hospital = orderHospitalsByCapability(contacts.filter(c => c.category === 'hospital'))[0];
  const distance = Number.isFinite(hospital?.distance) ? hospital.distance.toFixed(1) + ' km' : '';
  const towing = policeFirst && contacts.find(c => c.category === 'towing' && c.phone);
  const speed = request?.preStopSpeed;
  const live = ['gps', 'gps_low'].includes(location?.source);
  const locationStatus = live ? L('Live GPS') : location?.source === 'manual' ? L('Manual') : isApproximate(location) ? L('Approximate') : '';
  const contactStatus = index => {
    if (channel === 'wa') return index === 0 ? L('Check WhatsApp') : L('Saved');
    if (channel === 'sms') return L('Check SMS app');
    if (channel === 'native_sms') return L(receipts[index] || 'Delivery unconfirmed');
    return L('Saved');
  };
  const ambulance = { number: numbers.ambulance, label: t('category.ambulance'), icon: Ambulance, tone: 'red' };
  const police = { number: numbers.police, label: t('category.police'), icon: Shield, tone: 'blue' };
  const general = { number: numbers.general, label: L('Emergency'), icon: Phone };
  const choices = policeFirst ? [police, ambulance] : blocked ? [ambulance, police] : [ambulance];
  const calls = choices.filter((item, index) => item.number && item.number !== general.number &&
    choices.findIndex(other => other.number === item.number) === index);
  const closeLabel = t('dispatch.close', 'Close');
  // A popup opened by an automatic alert can be blocked, so every saved
  // contact also gets a link that sends the same message by hand.
  const links = recipients.length ? buildSosLinks(location, landmark, recipients) : null;

  return (
    <div className="dispatch-overlay rr-screen" role="dialog" aria-modal="true" aria-label={title}>
      <header className="rr-top">
        <span className="rr-mark"><Plus size={20}/></span><strong>RoadSOS</strong>
        <button className="rr-close" onClick={onClose}><X size={17}/>{t('dispatch.close', 'Close')}</button>
      </header>
      <main className="rr-main">
        <div className="rr-hero">
          <span className={'rr-symbol ' + (isCrash ? 'red' : 'blue')}>
            {isCrash ? <Ambulance size={32}/> : <MapPin size={30}/>}
          </span>
          <div className="rr-desc">
            <span className="rr-kicker">{priority ? L('Prioritised help') : isCrash ? L('Incident') : L('SOS request')} &middot; {stamp}</span>
            <h2>{title}</h2>
            {isCrash && hospital && <span className="rr-sub">{hospital.name}{distance && ' · ' + distance}</span>}
          </div>
          {isCrash && <div className="rr-time"><strong>{sinceAlert}</strong><span>{L('Elapsed')}</span></div>}
        </div>
        {(calls.length > 0 || towing) && (
          <section className="rr-quick" aria-label="Call for help">
            {calls.map(call => <CallLink key={call.number} {...call}/>)}
            {towing && <CallLink number={towing.phone} label={towing.name} icon={Truck}/>}
          </section>
        )}
        <section className="rr-box">
          <h3>{L('Incident details')}</h3>
          <Detail icon={MapPin} label={[t('dispatch.location', 'Location'), locationStatus].filter(Boolean).join(' · ')}
            note={landmark || location?.landmark}>{formatCoords(location)}</Detail>
          {isCrash && <Detail icon={Gauge} label={L('Speed before stop')}>
            {Number.isFinite(speed) ? Math.round(speed) + ' km/h' : L('Not recorded')}
          </Detail>}
          {priority && <Detail icon={ClipboardList} label={t('dispatch.triage', 'Triage')} note={triageReason}>
            {injured ? L('Injury reported') : L('No injuries reported')} &middot; {blocked ? L('Road blocked') : L('Road clear')}
          </Detail>}
          {batteryPct !== null && <Detail icon={Battery} label={t('dispatch.battery', 'Battery')}>
            {batteryPct}%{batteryCharging && ' · Charging'}
          </Detail>}
          {scenePhoto && <details className="rr-photo">
            <summary>{t('scene.photo_label', 'Scene photo')}</summary>
            <img src={scenePhoto} alt="Scene photo"/>
          </details>}
        </section>
        <section className="rr-box">
          <h3>{t('dispatch.your_circle', 'Your circle')}</h3>
          <div className="rr-circle">
            {general.number && <CallLink {...general}/>}
            {hospital && (hospital.phone ? (
              <CallLink number={hospital.phone} label={hospital.name} icon={Cross}/>
            ) : Number.isFinite(hospital.lat) && Number.isFinite(hospital.lon) ? (
              <a className="rr-call plain" href={`https://www.google.com/maps/dir/?api=1&destination=${hospital.lat},${hospital.lon}`}
                target="_blank" rel="noopener noreferrer">
                <Cross size={20}/><span className="rr-desc"><strong>{hospital.name}</strong>{distance}</span>
                <span className="rr-action"><Navigation size={16}/>{t('actions.directions', 'Directions')}</span>
              </a>
            ) : <Detail icon={Cross} label={t('category.hospital', 'Hospital')}>{hospital.name}</Detail>)}
          </div>
          {recipients.map((contact, index) => (
            <div className="rr-person" key={index}>
              <User size={17}/><strong>{contact.name || contact.phone}</strong>
              <span>{contactStatus(index)}</span>
              {links?.perContact[index] && (channel === 'wa'
                ? <a href={links.perContact[index].waHref} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                : <a href={links.perContact[index].smsHref}>SMS</a>)}
            </div>
          ))}
          <p className="rr-note">
            {isCrash && !channel ? (recipients.length ? L('Contact your circle directly.') : L('No saved contacts. Call for help above.'))
              : channel === 'native_sms' ? L('Delivery does not confirm help.')
              : L('Check your messaging app and tap Send if needed.')}
          </p>
        </section>
        <button className="rr-finish" onClick={onClose}>{closeLabel}</button>
      </main>
    </div>
  );
}
