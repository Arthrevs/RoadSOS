import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { WifiOff } from 'lucide-react';
import { useLocation } from './hooks/useLocation';
import { useNetwork } from './hooks/useNetwork';
import { searchNearby } from './utils/overpass';
import { useBackHandler } from './hooks/useBackHandler';
import { hasContacts, withServerPlace } from './utils/searchFallback';
import { triageContacts } from './utils/googlePlaces';
import { annotateContacts, orderHospitalsByCapability } from './utils/hospitalCapability';
import { saveSearchResult, loadSearchResult, loadNearestCached } from './utils/offlineDB';
import { getEmergencyNumbers } from './utils/emergencyNumbers';
import { hasMedicalId, getMedicalIdCompletion } from './utils/medicalId';
import { autoFireSos } from './utils/sosDispatch';
import { buildBundledSearchResult, mergeBundledPhones } from './utils/bundledFacilities';

import CountryEmergency from './components/CountryEmergency';
import ContactList from './components/ContactList';
import SOSButton from './components/SOSButton';
import TriageModal from './components/TriageModal';
import CrashAlert from './components/CrashAlert';
import OfflineBanner from './components/OfflineBanner';
import RoutePlanner from './components/RoutePlanner';
import MedicalIdModal from './components/MedicalIdModal';
import MapHero from './components/MapHero';
import DispatchScreen from './components/DispatchScreen';
import LanguagePicker from './components/LanguagePicker';
import TutorialOverlay from './components/TutorialOverlay';
import PermissionDisclaimer from './components/PermissionDisclaimer';
import { hasUserChosenLanguage } from './i18n';
import { requestMotionPermission } from './hooks/useLocation';
import { DEMO_MODE } from './utils/demoMode';
import { startBackendWarmup, subscribeBackendStatus } from './utils/backendWarmup';
import JudgeTip from './components/JudgeTip';
import { NativeTripLogger } from './utils/nativeTripLogger';

// ─── Demo location picker ─────────────────────────────────────────────────────
const DEMO_LOCATIONS = [
  { label: 'GPS', lat: null, lon: null, country: null },
  { label: 'JONAI', lat: 27.8322, lon: 95.1668, country: 'IN' },
  { label: 'BLR', lat: 12.9716, lon: 77.5946, country: 'IN' },
  { label: 'MUM', lat: 19.0760, lon: 72.8777, country: 'IN' },
  { label: 'LON', lat: 51.5074, lon: -0.1278, country: 'GB' },
  { label: 'TYO', lat: 35.6762, lon: 139.6503, country: 'JP' },
  { label: 'BER', lat: 52.5200, lon: 13.4050, country: 'DE' },
];


// CATS moved to ./constants.js to break the App ↔ ContactList circular
// import that caused a production TDZ crash. Re-export here so any
// external importer expecting it from App.jsx keeps working.
export { CATS } from './constants';

// ─── First-launch detection ───────────────────────────────────────────────────
const ONBOARDED_KEY = 'roadsos_onboarded_v1';
function isFirstLaunch() {
  try { return !localStorage.getItem(ONBOARDED_KEY); } catch { return false; }
}
function markOnboarded() {
  try { localStorage.setItem(ONBOARDED_KEY, '1'); } catch {}
}

// ─── App ──────────────────────────────────────────────────────────────────────
// In the Android build a trip with real alerts runs its own crash alarm and
// SMS from the background service; the page must not raise a second one.
async function backgroundAlertsActive() {
  if (!NativeTripLogger) return false;
  try {
    const s = await NativeTripLogger.status();
    return !!(s.running && s.alerts);
  } catch {
    return false;
  }
}

export default function App() {
  const { t } = useTranslation();
  const [langPickerOpen, setLangPickerOpen] = useState(() => !hasUserChosenLanguage());
  const [demoIdx, setDemoIdx] = useState(0);
  const [crashOpen, setCrashOpen] = useState(false);
  const openCrashUnlessServiceWatching = useCallback(() => {
    backgroundAlertsActive().then((active) => { if (!active) setCrashOpen(true); });
  }, []);
  const [cat, setCat] = useState("All");
  const [routePlannerOpen, setRoutePlannerOpen] = useState(false);
  // Show Medical ID only AFTER the user picks a language on first launch.
  const [medicalOpen, setMedicalOpen] = useState(
    () => !hasUserChosenLanguage() ? false : isFirstLaunch(),
  );
  const [medicalIdCompletion, setMedicalIdCompletion] = useState(() => getMedicalIdCompletion());
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchedAt, setDispatchedAt] = useState(null);
  const [dispatchContext, setDispatchContext] = useState({ isCrash: false, reason: null });
  const [scenePhoto, setScenePhoto] = useState(null);

  // Tutorial state
  const [tutorialStep, setTutorialStep] = useState(0);

  const {
    location: gpsLocation,
    error: gpsError,
    loading: gpsLoading,
  } = useLocation({ onCrashDetected: openCrashUnlessServiceWatching });

  const isOnline = useNetwork();
  const [mapTheme, setMapTheme] = useState('dark');

  // Wake up the Render backend immediately on app load
  useEffect(() => {
    startBackendWarmup();
  }, []);

  // NOTE: the backend-status auto-retry effect lives further down, AFTER
  // searchHasRealData and searchLat are declared.  Placing it here caused
  // a Temporal Dead Zone crash because those consts hadn't been
  // initialised yet when this effect's dependency array was evaluated.

  // (Permissions are now requested via the PermissionDisclaimer banner)

  // Listen for SOS dispatch events to open the dispatch screen
  useEffect(() => {
    const onDispatch = (e) => {
      setDispatchedAt(Date.now());
      setDispatchContext({
        isCrash: e.detail?.isCrash || false,
        reason: e.detail?.reason || null
      });
      if (e.detail?.scenePhoto) setScenePhoto(e.detail.scenePhoto);
      setDispatchOpen(true);
    };
    window.addEventListener('roadsos:sos-sent', onDispatch);
    return () => window.removeEventListener('roadsos:sos-sent', onDispatch);
  }, []);

  const activeLocation = useMemo(() => {
    const demo = DEMO_LOCATIONS[demoIdx];
    if (demo.lat != null) {
      return { lat: demo.lat, lon: demo.lon, country_code: demo.country, source: 'demo' };
    }
    return gpsLocation;
  }, [demoIdx, gpsLocation]);

  const [searchData, setSearchData] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [cachedAt, setCachedAt] = useState(null);
  // searchRetry increments when the backend warms up after a failed attempt,
  // triggering a fresh search automatically without the user having to reload.
  const [searchRetry, setSearchRetry] = useState(0);
  const searchHasRealData = !!(searchData && !searchData._bundled && !searchData._fallback);

  const [triageOpen, setTriageOpen] = useState(false);
  const [triageLoading, setTriageLoading] = useState(false);
  const [triaged, setTriaged] = useState(false);
  const [triageOffline, setTriageOffline] = useState(false);

  const searchLat = activeLocation?.lat ?? null;
  const searchLon = activeLocation?.lon ?? null;

  // Auto-retry search when backend finishes cold-starting.
  // Render free tier takes 35–55 s to cold-start.  If the first /search
  // attempt times out before the dyno is ready, the warmup utility will
  // eventually get a /health 200 and flip status → 'ready'.  At that
  // point, if we still have no real data, bump searchRetry so the search
  // effect re-runs against the now-warm backend.
  useEffect(() => {
    const unsub = subscribeBackendStatus((status) => {
      if (status === 'ready' && !searchHasRealData && searchLat != null) {
        setSearchRetry((n) => n + 1);
      }
    });
    return unsub;
  }, [searchHasRealData, searchLat]);

  // ── Periodic auto-refresh while stuck on bundled fallback ──
  // If the user is staring at pre-loaded directory data (network was
  // flaky, backend was sleeping), retry every 30 s automatically so the
  // app self-heals without the user reloading.  Cleared the moment real
  // data arrives — no point burning Render quota when we already have
  // live results.
  useEffect(() => {
    if (searchHasRealData || searchLat == null || !isOnline) return;
    const id = setInterval(() => {
      setSearchRetry((n) => n + 1);
    }, 30_000);
    return () => clearInterval(id);
  }, [searchHasRealData, searchLat, isOnline]);

  useEffect(() => {
    if (searchLat == null || searchLon == null) return;

    let cancelled = false;
    setSearchLoading(true);
    setSearchError(null);
    setCachedAt(null);
    setTriaged(false);
    setTriageOffline(false);

    const controller = new AbortController();
    // 25 s — covers the parallelized backend's worst case (Overpass 5-10 s
    // expansion + concurrent Google phone enrichment 10-15 s) for sparse
    // rural areas like Jonai.  Dense urban searches still return in 2-5 s.
    // First-load cold start is handled by the retry-on-warmup effect.
    const hardTimeout = setTimeout(() => controller.abort(), 25_000);

    (async () => {
      let emptyReply = null;
      try {
        const data = await searchNearby(searchLat, searchLon, controller.signal);
        if (cancelled) return;
        if (!hasContacts(data)) {
          emptyReply = data;
          throw new Error('Search returned no services');
        }
        const merged = { ...data, contacts: mergeBundledPhones(data.contacts) };
        setSearchData(merged);
        saveSearchResult(searchLat, searchLon, merged);
      } catch (err) {
        if (cancelled) return;

        const cached =
          loadSearchResult(searchLat, searchLon) ||
          loadNearestCached(searchLat, searchLon, 5);
        if (hasContacts(cached)) {
          setSearchData({ ...cached, contacts: mergeBundledPhones(cached.contacts || []) });
          setCachedAt(cached.cachedAt);
          if (cached._nearestKm) {
            setSearchError(`Offline — showing cached results from ~${cached._nearestKm} km away.`);
          }
        } else {
          const bundled = buildBundledSearchResult(searchLat, searchLon, { maxKm: 80, limit: 8 });
          if (bundled) {
            console.info('[RoadSOS] Live + cache miss — serving bundled directory');
            setSearchData({ ...withServerPlace(bundled, emptyReply), _bundled: true });
            setSearchError(
              !isOnline
                ? 'You are offline — showing pre-loaded directory.'
                : emptyReply
                  ? 'Live search found nothing — showing pre-loaded directory.'
                  : 'Network issue — showing pre-loaded directory.'
            );
          } else {
            // The bundled directory returns a result whenever the bundle is
            // non-empty (it is — 938 facilities), so this branch is
            // effectively unreachable. If it ever fires (e.g. the bundle
            // failed to load), show NO contacts rather than fabricated demo
            // data. The national emergency-numbers banner still renders from
            // the country code, so the user always has a number to call.
            console.warn('[RoadSOS] Backend + cache + bundle all unavailable:', err.message);
            setSearchData({
              contacts: [],
              landmark: emptyReply?.landmark || null,
              country_code: emptyReply?.country_code || activeLocation?.country_code || null,
              source: 'none',
              count: 0,
              _fallback: true,
            });
            setSearchError(
              isOnline
                ? 'Could not reach the server. Use the national emergency numbers above to call directly.'
                : 'You are offline. Use the national emergency numbers above to call directly.'
            );
          }
        }
      } finally {
        clearTimeout(hardTimeout);
        if (!cancelled) setSearchLoading(false);
      }
    })();

    return () => { cancelled = true; controller.abort(); clearTimeout(hardTimeout); };
  // searchRetry increments when the warmup confirms the backend is ready
  // after a previous attempt failed — triggers a clean retry automatically.
  }, [searchLat, searchLon, searchRetry]);

  const countryCode = searchData?.country_code || activeLocation?.country_code || 'IN';

  const handleTriage = useCallback(async ({ injured, blocking }) => {
    if (!searchData?.contacts?.length) return;
    setTriageLoading(true);
    try {
      // triageContacts never throws — it falls back to client-side rules offline
      const result = await triageContacts(injured, blocking, searchData.contacts);
      // For an injured person, hospitals checked as able to treat serious
      // injuries go first; distance alone is not enough.
      const contacts = injured ? orderHospitalsByCapability(annotateContacts(result.contacts, activeLocation)) : result.contacts;
      setSearchData(prev => ({ ...prev, contacts, reason: result.reason }));
      setTriaged(true);
      setTriageOffline(result._offline === true);
      if (injured || blocking) {
        autoFireSos(activeLocation, searchData?.landmark, countryCode);
        window.dispatchEvent(new CustomEvent('roadsos:sos-sent', {
          detail: { isCrash: true, reason: result.reason }
        }));
      }
    } catch {
      // Should never reach here, but defensive just in case
    } finally {
      setTriageLoading(false);
      setTriageOpen(false);
    }
  }, [searchData, activeLocation, countryCode]);

  const numbers = getEmergencyNumbers(countryCode);
  // Badges for checked hospitals, plus checked hospitals the search missed.
  const shownContacts = useMemo(
    () => (searchData?.contacts ? annotateContacts(searchData.contacts, activeLocation) : []),
    [searchData?.contacts, activeLocation],
  );
  const topContact = shownContacts[0];

  const handleMotionPermissionOnce = useCallback(() => {
    requestMotionPermission();
    import('./utils/sosAlert').then(m => m.requestCameraPermission());
  }, []);

  // GPS lost detection — use cached location flag when no live GPS
  const gpsLost = activeLocation?.lat == null && !!gpsError;

  // Android Back closes whatever is on top instead of leaving the app.
  useBackHandler(medicalOpen, () => {
    markOnboarded();
    setMedicalOpen(false);
    setMedicalIdCompletion(getMedicalIdCompletion());
  });
  useBackHandler(tutorialStep > 0, () => {
    setTutorialStep(0);
    if (isFirstLaunch()) setMedicalOpen(true);
  });
  useBackHandler(routePlannerOpen, () => setRoutePlannerOpen(false));
  useBackHandler(triageOpen, () => setTriageOpen(false));
  useBackHandler(dispatchOpen, () => { setDispatchOpen(false); setScenePhoto(null); });
  useBackHandler(langPickerOpen && hasUserChosenLanguage(), () => setLangPickerOpen(false));
  // A crash countdown must not be dismissed by a stray Back press in a pocket.
  useBackHandler(crashOpen, () => {});

  // Disable background scroll when any full-screen dialog/modal is open
  const isAnyDialogOpen = langPickerOpen || tutorialStep > 0 || medicalOpen || routePlannerOpen || crashOpen || triageOpen || dispatchOpen;
  
  useEffect(() => {
    if (isAnyDialogOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isAnyDialogOpen]);

  return (
    <div className={`app has-map-hero theme-${mapTheme} ${tutorialStep > 0 ? `tutorial-step-${tutorialStep}` : ''}`}>
      {/* ── Judge Tip Banner (Local Dev Only) ── */}
      {import.meta.env.DEV && import.meta.env.VITE_API_URL !== "https://roadsos-pl3k.onrender.com" && (
        <JudgeTip />
      )}

      {/* ── First-launch language picker (gates Medical ID) ── */}
      {langPickerOpen && (
        <LanguagePicker
          onConfirm={() => {
            setLangPickerOpen(false);
            // After language chosen, open Tutorial on first launch
            if (isFirstLaunch()) {
              setTutorialStep(1);
            }
          }}
        />
      )}

      {/* 🪄 Tutorial Overlay 🪄 */}
      {tutorialStep > 0 && (
        <TutorialOverlay
          theme={mapTheme}
          onComplete={() => {
            setTutorialStep(0);
            if (isFirstLaunch()) setMedicalOpen(true);
          }}
        />
      )}

      {/* ── Map-anchored Hero (replaces old telemetry header + SOS section) ── */}
      <MapHero
        location={activeLocation}
        landmark={searchData?.landmark}
        countryCode={countryCode}
        contacts={shownContacts}
        cat={cat}
        topContact={topContact}
        isOnline={isOnline}
        gpsLost={gpsLost}
        onFirstTap={handleMotionPermissionOnce}
        onPlanTrip={() => setRoutePlannerOpen(true)}
        onMedicalId={() => setMedicalOpen(true)}
        medicalIdCompletion={medicalIdCompletion}
        onTestCrash={() => setCrashOpen(true)}
        onLanguagePicker={() => setLangPickerOpen(true)}
        demoMode={DEMO_MODE}
        searchLoading={searchLoading}
        usingFallbackData={!!searchData && !searchHasRealData}
        mapTheme={mapTheme}
        onToggleTheme={() => setMapTheme(prev => prev === 'dark' ? 'light' : 'dark')}
        onTutorialStart={() => setTutorialStep(1)}
      />

      {/* ── Offline banner — also fires when fallback data is in use ── */}
      <OfflineBanner
        usingBundled={!!searchData?._bundled}
        usingMock={!!searchData?._fallback}
      />

      {/* ── GPS error strip ── */}
      {gpsError && demoIdx === 0 && !activeLocation && (
        <div className="status-strip status-strip--error" style={{ marginTop: 20 }}>
          {gpsError} — using national numbers below.
        </div>
      )}

      {/* ── National Emergency ── */}
      <div className="sec-head">
        <span className="sec-title">{t('header.emergency_numbers')}</span>
        <span className="sec-note">{t('header.always_offline')}</span>
      </div>
      <CountryEmergency numbers={numbers} contacts={shownContacts} />

      {/* ── Nearby Services ── */}
      <div id="nearby-services" className="sec-head" style={{ paddingTop: 22 }}>
        <span className="sec-title">{t('header.nearby_services')}</span>
        <span className="sec-note">
          {searchLoading
            ? t('header.searching')
            : t('header.found', { n: searchData?.count ?? searchData?.contacts?.length ?? 0 })}
          {triaged && (triageOffline ? ` · ${t('header.prioritised')}` : ` · ${t('header.ai')}`)}
        </span>
      </div>

      {/* Manual triage trigger — opt-in, not auto-open on every search */}
      {searchData?.contacts?.length > 0 && !triaged && (
        <button
          type="button"
          className="btn-prioritise"
          onClick={() => setTriageOpen(true)}
          id="open-triage-btn"
          title={t('actions.prioritise')}
        >
          <span>{t('actions.prioritise')}</span>
          <div className="arrow">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7 }}>
              <line x1="5" y1="12" x2="19" y2="12"/>
              <polyline points="12 5 19 12 12 19"/>
            </svg>
          </div>
        </button>
      )}
      {triaged && (
        <button
          type="button"
          className="btn-prioritise"
          onClick={() => setTriageOpen(true)}
        >
          <span>{t('actions.re_prioritise')}</span>
          <div className="arrow">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7 }}>
              <line x1="5" y1="12" x2="19" y2="12"/>
              <polyline points="12 5 19 12 12 19"/>
            </svg>
          </div>
        </button>
      )}

      <ContactList
        contacts={shownContacts}
        loading={searchLoading}
        error={searchError}
        cachedAt={cachedAt}
        cat={cat}
        setCat={setCat}
      />

      {/* 💡 Footer Note 💡 */}
      {searchError && (
        <div className="footer-error-note">
          <WifiOff size={12} strokeWidth={1.8} className="footer-error-icon" style={{ flexShrink: 0, marginTop: 1 }} />
          <span className="footer-error-text">
            {searchError || t('footer.offline_fallback')}
          </span>
        </div>
      )}
      {/* ── Footer Note ── */}

      {/* ── Modals ── */}
      <TriageModal
        open={triageOpen && !!searchData?.contacts?.length}
        loading={triageLoading}
        onSubmit={handleTriage}
        onSkip={() => setTriageOpen(false)}
        location={activeLocation}
        countryCode={countryCode}
        landmark={searchData?.landmark}
        topContact={topContact}
      />

      <CrashAlert
        open={crashOpen}
        onConfirm={() => setCrashOpen(false)}
        onCancel={() => setCrashOpen(false)}
        numbers={numbers}
        location={activeLocation}
        landmark={searchData?.landmark}
        countryCode={countryCode}
        mapTheme={mapTheme}
      />

      <RoutePlanner
        open={routePlannerOpen}
        onClose={() => setRoutePlannerOpen(false)}
      />

      <MedicalIdModal
        open={medicalOpen}
        startInEdit={!hasMedicalId()}
        mapTheme={mapTheme}
        onClose={() => {
          markOnboarded();
          setMedicalOpen(false);
          setMedicalIdCompletion(getMedicalIdCompletion());
        }}
      />

      {/* ── Full-screen Dispatch Glass overlay (after SOS sent) ── */}
      <DispatchScreen
        open={dispatchOpen}
        onClose={() => { setDispatchOpen(false); setScenePhoto(null); }}
        location={activeLocation}
        countryCode={countryCode}
        landmark={searchData?.landmark}
        contacts={shownContacts}
        topContact={topContact}
        dispatchedAt={dispatchedAt}
        isCrash={dispatchContext.isCrash}
        triageReason={dispatchContext.reason}
        scenePhoto={scenePhoto}
      />
      {!langPickerOpen &&
        !medicalOpen &&
        tutorialStep === 0 &&
        !crashOpen &&
        !dispatchOpen &&
        !routePlannerOpen &&
        !triageOpen && <PermissionDisclaimer />}
    </div>
  );
}
