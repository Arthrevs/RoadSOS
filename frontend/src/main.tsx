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

// The field-test logger opens at /log or #log. The test APK (built with
// `vite build --mode apk`) opens it by default and reaches the main app at #app.
// Both views can switch back and forth through those hashes. It is loaded only
// when used.
const TripLogger = React.lazy(() => import('./components/TripLogger'));

function isLoggerHash(hash: string): boolean {
  if (hash === '#log') return true;
  if (hash === '#app') return false;
  return import.meta.env.MODE === 'apk' && (hash === '' || hash === '#');
}

function isLoggerRoute(): boolean {
  return window.location.pathname === '/log' || isLoggerHash(window.location.hash);
}

function Root() {
  const [isLogger, setIsLogger] = useState(isLoggerRoute);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash;
      // Ignore in-page anchors such as #nearby-services; only the two view
      // hashes and returning to the empty hash (Android back) swap screens.
      if (hash === '#log' || hash === '#app' || hash === '' || hash === '#') {
        setIsLogger(isLoggerRoute());
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return isLogger ? (
    <React.Suspense fallback={null}>
      <TripLogger />
    </React.Suspense>
  ) : (
    <App />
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
