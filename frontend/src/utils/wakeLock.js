/**
 * Keeps the screen on while a trip is logging. Browsers pause sensor events
 * when the screen sleeps, so without this a pocketed phone records nothing.
 * The lock is dropped whenever the page is hidden, so it is re-requested on
 * every return to the page.
 */

export function holdScreenAwake(onChange = () => {}) {
  let sentinel = null;
  let released = false;

  async function acquire() {
    if (released || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      sentinel = await navigator.wakeLock.request('screen');
      onChange(true);
      sentinel.addEventListener('release', () => onChange(false));
    } catch {
      onChange(false);
    }
  }

  const onVisible = () => { if (document.visibilityState === 'visible') acquire(); };
  document.addEventListener('visibilitychange', onVisible);
  acquire();

  return () => {
    released = true;
    document.removeEventListener('visibilitychange', onVisible);
    sentinel?.release().catch(() => {});
    onChange(false);
  };
}
