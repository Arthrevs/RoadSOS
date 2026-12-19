import { L } from '../pilot';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { isApproximate } from '../utils/approximate';
import { ArrowUpRight, Menu, IdCard, Phone, Navigation, AlertTriangle, RotateCw, MapPin, Languages, Map, LocateFixed, Activity,
  Moon, Sun, X, ChevronRight, DownloadCloud } from 'lucide-react';
import { guardedTelDial } from '../utils/demoMode';
import CountryEmergency from './CountryEmergency';
import { useTranslation } from 'react-i18next';
import { useBackHandler } from '../hooks/useBackHandler';
import RealMap from './RealMap';
import SOSButton from './SOSButton';
import ManualLocationModal from './ManualLocationModal';
import { subscribeBackendStatus } from '../utils/backendWarmup';
import { setManualLocation, refreshGpsLocation } from '../hooks/useLocation';
import { prefetchArea } from '../utils/routeCache';
import { fetchDrivingRoute } from '../utils/routing';
import { orderHospitalsByCapability } from '../utils/hospitalCapability';
function MiniContact({ contact }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const cat = (contact.category || 'repair').toLowerCase();
  // Backend's "tyre" category maps to the user-facing "puncture" label key
  const labelKey = cat === 'tyre' ? 'puncture' : cat;

  const phoneClean = contact.phone ? contact.phone.replace(/\s+/g, '') : null;
  const callHref = phoneClean ? `tel:${phoneClean}` : null;

  const kmText = typeof contact.distance === 'number' ? contact.distance.toFixed(1) + ' km' : '? km';
  const typeLabel = t(`category.${labelKey}`, labelKey.charAt(0).toUpperCase() + labelKey.slice(1));
  async function copyNumber() {
    try {
      await navigator.clipboard.writeText(contact.phone);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* The number remains visible for manual copying. */ }
  }

  return (
    <div className="rs-contact">
      <div className="rs-contact-main">
        <div className="rs-name">{contact.name}</div>
        <div className="rs-contact-meta">
          {typeLabel}
          {contact.phone && <button aria-label={'Copy number for ' + contact.name} onClick={copyNumber}>
            {copied ? t('actions.copied', 'Copied') : contact.phone}
          </button>}
        </div>
      </div>
      <span className="rs-km">{kmText}</span>
      {callHref ? (
        <a className="rs-call" href={callHref} aria-label={'Call ' + contact.name}
          onClick={e => guardedTelDial(e, phoneClean, contact.name)}>
          <Phone size={15}/><span>{t('actions.call', 'Call')}</span>
        </a>
      ) : (
        <a className="rs-call" target="_blank" rel="noopener noreferrer" aria-label={t('actions.directions')}
          href={`https://www.google.com/maps/dir/?api=1&destination=${contact.lat},${contact.lon}`}>
          <Navigation size={18}/>
        </a>
      )}
    </div>
  );
}

/**
 * MapHero — the map-anchored home hero section.
 * Wraps map background, service markers, user dot, SOS button, and quick contacts dock.
 */
export default function MapHero({
  numbers,
  location,
  landmark,
  countryCode,
  contacts,
  cat,
  topContact,
  isOnline,
  gpsLost,
  onFirstTap,
  // Action buttons
  onPlanTrip,
  onRefreshServices,
  onMedicalId,
  medicalIdCompletion = 0,
  onTestCrash,
  demoMode,
  // Truthful status signals: even if /health returned 200, we shouldn't
  // show "Online" if the frontend is still showing cached/bundled fallback
  // because the live /search call hasn't succeeded yet.
  searchLoading,
  usingFallbackData,
  onLanguagePicker,
  mapTheme = 'dark',
  onToggleTheme,
  onTutorialStart, blocked,
}) {
  const { t } = useTranslation();

  useEffect(()=>{ if(countryCode) sessionStorage.setItem("pilot-country",countryCode); },[countryCode]);
  const [urgent, setUrgent] = useState(false);
  const [compact, setCompact] = useState(() => typeof localStorage === 'undefined' || localStorage.getItem('compact') !== 'off');
  const [contrast, setContrast] = useState(() => typeof localStorage !== 'undefined' && localStorage.getItem('contrast') === 'on');
  useEffect(() => {
    document.documentElement.classList.toggle('hc', contrast);
    localStorage.setItem('contrast',contrast ? 'on' : 'off');
    localStorage.setItem('compact',compact ? 'on' : 'off');
    setTimeout(() => mapRef.current?.invalidateSize?.(), 100);
  }, [compact, contrast]);
  useEffect(() => { if (blocked) setUrgent(false); }, [blocked]);
  useEffect(() => {
    if(!urgent) return;
    const esc = e => { if(e.key==='Escape') setUrgent(false); };
    window.addEventListener('keydown',esc);
    return () => window.removeEventListener('keydown',esc);
  }, [urgent]);
  const dockMatches = [
    ['hospital'],
    ['towing'],
    ['tyre', 'puncture'],
    ['showroom']
  ];

  const dockContacts = [];
  if (contacts && Array.isArray(contacts)) {
    const nearestFirst = orderHospitalsByCapability([...contacts].sort((a,b)=>(a.distance??Infinity)-(b.distance??Infinity)));
    for (const match of dockMatches) {
      for (const c of nearestFirst) {
        if (!c?.phone && !(match[0]==='hospital' && Number.isFinite(c?.lat) && Number.isFinite(c?.lon))) continue;
        const cat = (c.category || '').toLowerCase();
        if (match.includes(cat)) {
          if (!dockContacts.some(existing => existing === c || (c.id && existing.id === c.id))) {
            dockContacts.push(c);
          }
          break;
        }
      }
    }
  }

  // Map markers: filter by the currently selected category in the ContactList
  const markerContacts = [];

  if (contacts && Array.isArray(contacts)) {
    if (!cat || cat === 'All') {
      for (const c of contacts) {
        if (markerContacts.length >= 3) break;
        markerContacts.push(c);
      }
    } else {
      const filterCat = cat === "Puncture" ? "tyre" : cat.toLowerCase();
      for (const c of contacts) {
        const cCat = (c.category || 'repair').toLowerCase();
        if (cCat === filterCat) {
          if (markerContacts.length >= 3) break;
          markerContacts.push(c);
        }
      }
    }
  }

  // Backend readiness — drives the warming-up state of the status pill.
  // 'warming' / 'cold' downgrade the green online indicator to amber so
  // the user understands the search backend is still spinning up.
  const [backendStatus, setBackendStatus] = useState('unknown');
  const [refreshing, setRefreshing] = useState(false);
  const [manualLocationOpen, setManualLocationOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [savingArea, setSavingArea] = useState(null); // { done, total } | null
  const [route, setRoute] = useState(null);
  const routeAbortRef = useRef(null);
  const mapRef = useRef(null);

  // Abort any in-flight route request when the map hero unmounts.
  useEffect(() => () => routeAbortRef.current?.abort(), []);

  // Service marker taps request a road route from the user's current location.
  // Each new tap cancels the previous request so a slow response cannot
  // overwrite a newer destination.
  const handleRouteTo = useCallback(
    async (dest) => {
      if (
        !dest ||
        !Number.isFinite(Number(dest.lat)) ||
        !Number.isFinite(Number(dest.lon))
      ) {
        return;
      }

      routeAbortRef.current?.abort();
      const controller = new AbortController();
      routeAbortRef.current = controller;

      if (!Number.isFinite(Number(location?.lat)) || !Number.isFinite(Number(location?.lon))) {
        setRoute({ status: 'error', dest });
        return;
      }

      setRoute({ status: 'loading', dest });
      const result = await fetchDrivingRoute(
        { lat: location.lat, lon: location.lon },
        { lat: dest.lat, lon: dest.lon },
        { signal: controller.signal },
      );

      if (controller.signal.aborted || routeAbortRef.current !== controller) return;
      if (result) {
        setRoute({ status: 'ok', dest, ...result });
      } else {
        setRoute({ status: 'error', dest });
      }
    },
    [location?.lat, location?.lon],
  );

  const clearRoute = useCallback(() => {
    routeAbortRef.current?.abort();
    routeAbortRef.current = null;
    setRoute(null);
  }, []);

  useBackHandler(!!route, clearRoute);
  useBackHandler(sidebarOpen, () => setSidebarOpen(false));
  useBackHandler(manualLocationOpen, () => setManualLocationOpen(false));
  useBackHandler(urgent, () => setUrgent(false));

  // Prevent background scrolling when sidebar is open
  useEffect(() => {
    if (sidebarOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [sidebarOpen]);

  useEffect(() => subscribeBackendStatus(setBackendStatus), []);

  // ── Manual location refresh (fixes stale browser geolocation cache on laptops) ──
  // Clears any manual override, then forces a fresh GPS acquisition via the
  // useLocation hook's GPS_REFRESH_EVENT — which commits the new position to
  // React state so activeLocation actually updates (previous version only
  // toggled the spinner without ever touching state).
  const handleRefreshLocation = useCallback(async () => {
    setRefreshing(true);
    try {
      clearRoute();
      const fix = await refreshGpsLocation();
      if (fix) {
        mapRef.current?.setView([fix.lat, fix.lon], 15, { animate: false });
        onRefreshServices?.();
      }
    } finally {
      setRefreshing(false);
    }
  }, [onRefreshServices, clearRoute]);

  // ── Handle save area for offline ──
  const handleSaveArea = useCallback(async () => {
    if (!location?.lat) return;
    setSavingArea({ done: 0, total: 0 });
    const res = await prefetchArea(location.lat, location.lon, {
      radiusKm: 8,
      onProgress: setSavingArea,
    });
    setSavingArea(null);
    alert(`Saved ${res.cached}/${res.total} nearby zones for offline use.`);
  }, [location]);

  // ── Handle manual location set ──
  // setManualLocation() dispatches roadsos:manual-location which the running
  // useLocation() hook catches, updating App.jsx's activeLocation and
  // triggering a fresh /search call for the new coords.
  const handleSetManualLocation = useCallback((locData) => {
    clearRoute();
    setManualLocation(locData.lat, locData.lon, locData.landmark);
    if (mapRef.current) {
      mapRef.current.setView([locData.lat, locData.lon], 15, { animate: true, duration: 0.5 });
    }
  }, [clearRoute]);

  const formatCoords = (loc) => {
    if (loc?.lat == null || loc?.lon == null) return t('location.waiting');
    const ns = loc.lat >= 0 ? 'N' : 'S';
    const ew = loc.lon >= 0 ? 'E' : 'W';
    return `${Math.abs(loc.lat).toFixed(4)}°${ns} · ${Math.abs(loc.lon).toFixed(4)}°${ew}`;
  };

  const selected = route?.dest;
  const nearby = dockContacts.filter(c => (c.id || `${c.lat},${c.lon}`) !== selected?.id);
  const live = !searchLoading && contacts?.length && !usingFallbackData;
  // Nothing found after the first-fix wait means GPS is not coming by itself.
  const hasFix = location?.lat != null;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (hasFix) return undefined;
    const timer = setTimeout(() => setWaited(true), 12_000);
    return () => clearTimeout(timer);
  }, [hasFix]);
  const gpsNotice = isApproximate(location)
    ? L('No live GPS. Turn on Location: this position may be far off.')
    : !hasFix && waited ? L('No GPS position. Turn on Location.') : '';
  const status = location?.source === 'manual' ? t('status.manual')
    : isApproximate(location) ? L(location.source === 'ip' ? 'Approximate' : 'Last known')
    : !isOnline || gpsLost ? t('status.offline')
    : live ? t('status.online')
    : searchLoading || ['warming', 'cold', 'unknown'].includes(backendStatus) ? t('status.connecting')
    : t('status.offline');

  return (
    <div className={compact ? "map-hero compact" : "map-hero"}>
      {!blocked && !urgent && !sidebarOpen && <nav className="rescue-bar">
        <button onClick={() => setUrgent(true)}><AlertTriangle size={19}/>{L("Emergency")}</button>
        {numbers?.ambulance && <a href={'tel:'+numbers.ambulance} onClick={e=>guardedTelDial(e,numbers.ambulance,t('category.ambulance'))}><Phone size={18}/>{numbers.ambulance}</a>}
        {numbers?.general && numbers.general!==numbers.ambulance && <a href={'tel:'+numbers.general} onClick={e=>guardedTelDial(e,numbers.general,L('Emergency'))}><Phone size={18}/>{numbers.general}</a>}
      </nav>}
      <div className="map-hero-header">
        <div className="rs-nav toolbar">
          <button onClick={() => setSidebarOpen(true)} aria-label={t('sidebar.menu')}><Menu size={21}/></button>
          <strong className="rs-word">RoadSOS</strong>
          {demoMode && onTestCrash && <button onClick={onTestCrash} aria-label={t('actions.test_crash', 'Test crash')}>
            <AlertTriangle size={18}/>
          </button>}
          {onMedicalId && <button className="rs-id" onClick={onMedicalId} aria-label={t('actions.medical_id')} title={medicalIdCompletion ? t('actions.medical_id') : t('actions.medical_id_unset')}>
            <IdCard size={18}/><span>{t('actions.medical_id')}</span>
          </button>}
          <button className="rs-log" aria-label="Open trip logger" onClick={() => { window.location.hash = '#log'; }}>
            <Activity size={18}/>{L("Trip log")}
          </button>
        </div>
        <div className="rs-loc">
          <div className="rs-locality">
            <div className="rs-locality-name">{landmark || location?.landmark || t('location.finding')}</div>
            <div className="rs-location-detail">
              <span>{formatCoords(location)}{gpsLost && ' · ' + t('location.cached')}</span>
              <span className="rs-health">{status}</span>
            </div>
            {gpsNotice && <div className="rs-gps-notice" role="alert">{gpsNotice}</div>}
          </div>
          <button onClick={handleRefreshLocation} disabled={refreshing} aria-label={t('actions.refresh_location','Refresh location')}>
            <RotateCw size={18} className={refreshing ? 'mh-action-spin' : ''}/>
          </button>
        </div>
      </div>

      <div className="pilot-row">
        <button onClick={()=>{window.location.hash='#protect'}}><Activity size={16}/>{L('Protected trip')}</button>
        <button aria-pressed={compact} onClick={()=>setCompact(!compact)}><Map size={16}/>{L('Compact map')}</button>
      </div>
      <RealMap
        ref={mapRef}
        location={location}
        contacts={markerContacts}
        countryCode={countryCode}
        gpsLost={gpsLost}
        draggable={true}
        zoom={15}
        mapTheme={mapTheme}
        route={route}
        onRouteTo={handleRouteTo}
        onClearRoute={clearRoute}
      />

      <div className={urgent ? "map-hero-dock emergency-mode" : "map-hero-dock"} role={urgent?"dialog":undefined} aria-modal={urgent||undefined}>
        {urgent && <div className="urgent-head">
          <button onClick={()=>setUrgent(false)}><X size={20}/>{t('dispatch.close')}</button>
          <h2>{L("Emergency")}</h2>
          <strong>{landmark || location?.landmark}</strong><p>{formatCoords(location)}</p>
        </div>}

        <div className="dock-interactive-zone">
          <SOSButton
            location={location}
            landmark={landmark}
            topContact={topContact}
            countryCode={countryCode}
            onFirstTap={onFirstTap}
            openMedical={onMedicalId}
          />
          <CountryEmergency numbers={numbers} contacts={contacts}/>
          {urgent && <button className="pilot-wide" onClick={onMedicalId}>{t("actions.medical_id")}</button>}
          {selected && <div className="rs-selected"><MiniContact contact={selected}/></div>}
          {nearby.length > 0 && (
            <div className="mh-dock-card">
              <div className="mh-dock-header">
                <span className="mh-dock-kicker">{t('dock.nearest', { count: nearby.length })}</span>
                <a href="#nearby-services" onClick={()=>setUrgent(false)} className="mh-dock-seeall">{t('dock.see_all')} <ChevronRight size={15}/></a>
              </div>
              <div className="mh-dock-scroll">
                {nearby.map((c, i) => (
                  <MiniContact key={c.id || i} contact={c} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sidebar Overlay */}
      {sidebarOpen && (
        <div className="rs-sidebar-overlay" onClick={() => setSidebarOpen(false)}>
          <div className="rs-sidebar-container" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <span className="drawer-title">{t('sidebar.menu')}</span>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="close-btn" aria-label={t("dispatch.close")} onClick={() => setSidebarOpen(false)}>
                  <X size={20}/>
                </button>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {onMedicalId && (
                <button className="menu-item" onClick={() => { setSidebarOpen(false); onMedicalId(); }}>
                  <div className="m-icon"><IdCard size={18}/></div>
                  <span className="m-label">{t('sidebar.medical_card')}</span>
                  <div className="m-chevron"><ChevronRight size={16}/></div>
                </button>
              )}
              {onLanguagePicker && (
                <button className="menu-item" onClick={() => { setSidebarOpen(false); onLanguagePicker(); }}>
                  <div className="m-icon"><Languages size={18}/></div>
                  <span className="m-label">{t('sidebar.language')}</span>
                  <div className="m-chevron"><ChevronRight size={16}/></div>
                </button>
              )}
              {onPlanTrip && (
                <button className="menu-item" onClick={() => { setSidebarOpen(false); onPlanTrip(); }}>
                  <div className="m-icon"><Map size={18}/></div>
                  <span className="m-label">{t('sidebar.plan_trip')}</span>
                  <div className="m-chevron"><ChevronRight size={16}/></div>
                </button>
              )}
              <button className="menu-item" onClick={() => { setSidebarOpen(false); setManualLocationOpen(true); }}>
                <div className="m-icon"><MapPin size={18} strokeWidth={1.8} /></div>
                <span className="m-label">{t('sidebar.manual_location')}</span>
                <div className="m-chevron"><ChevronRight size={16}/></div>
              </button>
              <button className="menu-item" aria-pressed={contrast} onClick={()=>setContrast(!contrast)}>
                <div className="m-icon"><Sun size={18}/></div><span className="m-label">{L('High contrast')} · {L(contrast?'On':'Off')}</span>
              </button>
              {onToggleTheme && (
                <div className="rs-theme-picker" role="group" aria-label={t('sidebar.toggle_theme')}>
                  {['light', 'dark'].map(mode => (
                    <button key={mode} aria-pressed={mapTheme === mode} onClick={() => {
                      if (mapTheme !== mode) onToggleTheme();
                    }}>
                      {mode === 'light' ? <><Sun size={18}/>{L("Light")}</> : <><Moon size={18}/>{L("Dark")}</>}
                    </button>
                  ))}
                </div>
              )}
              <button className="menu-item" onClick={handleSaveArea} disabled={!!savingArea}>
                <div className="m-icon"><DownloadCloud size={17} strokeWidth={1.8} /></div>
                <span className="m-label">
                  {savingArea ? `Saving… ${savingArea.done}/${savingArea.total}` : t('sidebar.save_area', 'Save Area for Offline')}
                </span>
              </button>

              <button className="menu-item" onClick={() => { setSidebarOpen(false); if (location?.lat != null && location?.lon != null) mapRef.current?.setView([location.lat, location.lon], 17); }}>
                <div className="m-icon"><LocateFixed size={18}/></div>
                <span className="m-label">{t('sidebar.recenter', 'Recenter Map')}</span>
                <div className="m-chevron"><ChevronRight size={16}/></div>
              </button>

              <button
                onClick={() => { setSidebarOpen(false); if(onTutorialStart) onTutorialStart(); }}
                style={{
                  width: 'calc(100% - 24px)',
                  margin: '10px 12px 4px 12px',
                  padding: '12px 16px',
                  background: '#333',
                  color: 'white',
                  border: 'none',
                  borderRadius: '12px',
                  fontWeight: '700',
                  fontSize: '15px',
                  cursor: 'pointer',
                  textAlign: 'center',
                  boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
                  transition: 'transform 0.1s, opacity 0.15s'
                }}
                onMouseDown={(e) => e.currentTarget.style.transform = 'scale(0.96)'}
                onMouseUp={(e) => e.currentTarget.style.transform = 'scale(1)'}
                onMouseLeave={(e) => e.currentTarget.style.transform = 'scale(1)'}
              >
                {t('sidebar.tutorial', 'Tutorial')}
              </button>
              <div className="divider"/>
              <details className="pilot-info"><summary>{L("Data and limits")}</summary>
                <p>{L("Your medical card is stored locally. Searches and tracking share location with the service. Messages and map links can share it with others.")}</p>
                <p>{L("Offline listings stay readable. Calls and SMS need network access. Sensors can miss crashes or raise false alarms. No ambulance dispatch is confirmed.")}</p>
              </details>
              <div className="info-block">
                <a className="demo-btn" href="https://roadsos-frontend.vercel.app/demo"
                  target="_blank" rel="noopener noreferrer">
                  <ArrowUpRight size={16}/>{t('sidebar.open_crash_test', 'Open Crash Test Demo')}
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      <ManualLocationModal
        open={manualLocationOpen}
        onClose={() => setManualLocationOpen(false)}
        onSetLocation={handleSetManualLocation}
        mapRef={mapRef}
      />
    </div>
  );
}
