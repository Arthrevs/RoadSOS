import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { WifiOff } from 'lucide-react';
import { useLocation } from './hooks/useLocation';
import { useNetwork } from './hooks/useNetwork';
import { searchNearby } from './utils/overpass';
import { useBackHandler } from './hooks/useBackHandler';
import { hasContacts, withServerPlace } from './utils/searchFallback';
import { useRetryWhenReady, useServiceSearch } from './hooks/useServiceSearch';
import { ruleBasedTriage, triageContacts } from './utils/googlePlaces';
import { annotateContacts, orderHospitalsByCapability } from './utils/hospitalCapability';
import { saveSearchResult, loadSearchResult, loadNearestCached } from './utils/offlineDB';
import { getEmergencyNumbers } from './utils/emergencyNumbers';
import { hasMedicalId, getMedicalIdCompletion, getEmergencyContacts } from './utils/medicalId';
import { autoFireSos } from './utils/sosDispatch';
import { buildBundledSearchResult, mergeBundledPhones } from './utils/bundledFacilities';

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
import { startBackendWarmup } from './utils/backendWarmup';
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

export default function App({ mapTheme = "dark", onToggleTheme }) {
  const { t } = useTranslation();
  const [langPickerOpen, setLangPickerOpen] = useState(() => !hasUserChosenLanguage());
  const [demoIdx, setDemoIdx] = useState(0);
  const [crashOpen, setCrashOpen] = useState(false);
  const [preStopSpeed, setPreStopSpeed] = useState(null);
  const openCrashUnlessServiceWatching = useCallback((incident) => {
    setPreStopSpeed(incident?.preStopSpeedKmh ?? null);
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

  // Wake up the Render backend immediately on app load
  useEffect(() => {
    startBackendWarmup();
  }, []);

  // Listen for SOS dispatch events to open the dispatch screen
  useEffect(() => {
    const onDispatch = (e) => {
      setDispatchedAt(Date.now());
      setDispatchContext({
        isCrash: e.detail?.isCrash || false,
        reason: e.detail?.reason || null,
        request: {
          receipt: e.detail?.receipt,
          preStopSpeed: e.detail?.preStopSpeed,
          priority: e.detail?.priority,
          injured: e.detail?.injured,
          blocked: e.detail?.blocked,
          channel: e.detail?.channel,
          contacts: e.detail?.contacts,
        },
      });
      setScenePhoto(e.detail?.scenePhoto ?? null);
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
  const searchHasRealData = !!(searchData && !searchData._bundled && !searchData._fallback && !searchData.cachedAt);

  const [triageOpen, setTriageOpen] = useState(false);
  const [triageLoading, setTriageLoading] = useState(false);
  const [priority, setPriority] = useState(null);
  const triaged = !!priority;
  const [query, refreshServices] = useServiceSearch(activeLocation, searchLoading);
  useRetryWhenReady(isOnline && !!searchData && !searchHasRealData, refreshServices);

  useEffect(() => {
    if (!query) return;
    const { lat: searchLat, lon: searchLon } = query;
    let cancelled = false;
    setSearchLoading(true);
    setSearchError(null);
    setCachedAt(null);
    const controller = new AbortController();
    // 25 s — covers the parallelized backend's worst case (Overpass 5-10 s
    // expansion + concurrent Google phone enrichment 10-15 s) for sparse
    // rural areas like Jonai.  Dense urban searches still return in 2-5 s.
    // Fallback results stay until the server wakes, a manual refresh or movement.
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
  }, [query]);

  const countryCode = searchData?.country_code || activeLocation?.country_code || 'IN';

  const handleTriage = useCallback(async ({ injured, blocking }) => {
    if (!searchData?.contacts?.length) return;
    setTriageLoading(true);
    try {
      // triageContacts never throws — it falls back to client-side rules offline
      const result = await triageContacts(injured, blocking, searchData.contacts);
      // Store the answers independently of GPS and network updates.
      setPriority({ injured, blocking, source: searchData.contacts, result });
      if (injured || blocking) {
        const channel = autoFireSos(activeLocation, searchData?.landmark, countryCode);
        window.dispatchEvent(new CustomEvent('roadsos:sos-sent', {
          detail: { isCrash: true, reason: result.reason, priority: true, injured, blocked: blocking, channel, contacts: getEmergencyContacts() }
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
  // Keep the initial ranking. Apply the same answers locally to a refreshed
  // directory, without another AI request or repeating the SOS side effect.
  const ranking = useMemo(() => {
    if (!priority || !searchData?.contacts) return null;
    return priority.source === searchData.contacts ? priority.result
      : ruleBasedTriage(priority.injured, priority.blocking, searchData.contacts);
  }, [priority, searchData]);
  const triageOffline = ranking?._offline;
  const shownContacts = useMemo(() => {
    if (!searchData?.contacts) return [];
    const annotated = annotateContacts(ranking?.contacts ?? searchData.contacts, activeLocation);
    return priority?.injured ? orderHospitalsByCapability(annotated) : annotated;
  }, [searchData, ranking, priority, activeLocation]);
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
      {tutorialStep > 0 && !crashOpen && !dispatchOpen && (
        <TutorialOverlay
          emergencyNumber={numbers?.general}
          onComplete={() => {
            setTutorialStep(0);
            if (isFirstLaunch()) setMedicalOpen(true);
          }}
        />
      )}

      {/* ── Map-anchored Hero (replaces old telemetry header + SOS section) ── */}
      <MapHero
        blocked={isAnyDialogOpen}
        numbers={numbers}
        location={activeLocation}
        landmark={searchData?.landmark}
        countryCode={countryCode}
        contacts={shownContacts}
        cat={cat}
        topContact={topContact}
        isOnline={isOnline}
        gpsLost={gpsLost}
        onFirstTap={handleMotionPermissionOnce}
        onRefreshServices={refreshServices}
        onPlanTrip={() => setRoutePlannerOpen(true)}
        onMedicalId={() => setMedicalOpen(true)}
        medicalIdCompletion={medicalIdCompletion}
        onTestCrash={() => { setPreStopSpeed(null); setCrashOpen(true); }}
        onLanguagePicker={() => setLangPickerOpen(true)}
        demoMode={DEMO_MODE}
        searchLoading={searchLoading}
        usingFallbackData={!!searchData && !searchHasRealData}
        mapTheme={mapTheme}
        onToggleTheme={onToggleTheme}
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
        directorySource={searchData?._bundled ? "Offline directory" : searchData?._fallback ? "Fallback directory" : searchData?.cachedAt ? "Cached directory" : "Nearby search"}
        contacts={shownContacts}
        loading={searchLoading && !shownContacts.length}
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
        preStopSpeed={preStopSpeed}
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
        onClose={() => { setDispatchOpen(false); setScenePhoto(null); setDispatchContext({}); }}
        location={activeLocation}
        countryCode={countryCode}
        landmark={searchData?.landmark}
        contacts={shownContacts}
        topContact={topContact}
        dispatchedAt={dispatchedAt}
        isCrash={dispatchContext.isCrash}
        triageReason={dispatchContext.reason}
        request={dispatchContext.request}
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
