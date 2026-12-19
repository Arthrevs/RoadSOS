import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import './i18n';
import { installAndroidBack } from './utils/androidBack';
import './style.css';
import './final-design.css';
import './functional-theme.css';
import './route.css';
import './showcase.css';
import { Moon, Sun } from 'lucide-react';

import './pilot.css';
const TripLogger = React.lazy(() => import('./components/TripLogger'));

function isLoggerHash(hash: string): boolean {
  return hash === '#log' || hash === '#protect';
}

function isLoggerRoute(): boolean {
  return window.location.pathname === '/log' || isLoggerHash(window.location.hash);
}

function Root() {
  const [mode, setMode] = useState(document.documentElement.dataset.appearance === 'light' ? 'light' : 'dark');
  const toggle = () => setMode(previous => previous === 'light' ? 'dark' : 'light');
  useEffect(() => {
    document.documentElement.dataset.appearance = mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'light' ? '#ffffff' : '#080808');
    try { localStorage.setItem('roadsos:appearance:v1', mode); } catch { /* Storage unavailable */ }
  }, [mode]);
  const [isLogger, setIsLogger] = useState(isLoggerRoute);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash;
      // Ignore in-page anchors such as #nearby-services; only the two view
      // hashes and returning to the empty hash (Android back) swap screens.
      if (hash === '#protect' || hash === '#log' || hash === '#app' || hash === '' || hash === '#') {
        setIsLogger(isLoggerRoute());
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return isLogger ? (
    <React.Suspense fallback={null}>
      <TripLogger modeButton={
        <button className="rs-mode-btn" aria-label={mode === 'light' ? 'Switch to dark mode' : 'Switch to light mode'} onClick={toggle}>
          {mode === 'light' ? <Moon size={20}/> : <Sun size={20}/>}
        </button>
      } />
    </React.Suspense>
  ) : (
    <App mapTheme={mode} onToggleTheme={toggle} />
  );
}

installAndroidBack();

ReactDOM.createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </React.StrictMode>
);

// ── Service worker auto-update ─────────────────────────────────────────────
// When a new build deploys, the browser downloads the updated sw.js.
// skipWaiting() makes the new SW activate immediately; clients.claim()
// fires controllerchange on open pages.  We reload so the new bundle loads.
//
// IMPORTANT: capture hadController BEFORE adding the listener.
// On first SW install, controller is null → claim() fires controllerchange
// with null→SW transition.  We must NOT reload in that case or we get an
// infinite reload loop.  Only reload when there was already a controller
// (i.e. this is a genuine update from old SW → new SW).
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloading) {
      reloading = true;
      window.location.reload();
    }
  });

  // ── Force update check on every page load ──────────────────────────────
  // The browser's default SW update check happens at most every 24 h.
  // For a hackathon where deployments happen several times a day, that's
  // far too slow — users who opened the URL earlier see stale content.
  // Calling registration.update() forces an immediate byte-diff check
  // against the server's sw.js.  If the file changed, the new SW installs
  // and skipWaiting() + controllerchange triggers the reload above.
  navigator.serviceWorker.ready.then((registration) => {
    // Immediate check on load
    registration.update().catch(() => {});

    // Also check every 60 s while the tab is open — catches deploys that
    // land while the user is staring at the app.
    setInterval(() => {
      registration.update().catch(() => {});
    }, 60_000);
  });
}
