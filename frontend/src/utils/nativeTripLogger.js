import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Native background logger, present only in the test APK. In the browser
 * this is null and the trip recorder uses devicemotion and geolocation.
 */
export const NativeTripLogger = Capacitor.isNativePlatform() ? registerPlugin('TripLogger') : null;

/**
 * Options for the background service. Real alerts are opt-in per trip and
 * need saved contacts; field-test trips always run record-only.
 */
export function serviceOptions(trip, contacts, name) {
  const numbers = (contacts || []).map((c) => (c.phone || '').replace(/[^+\d]/g, '')).filter(Boolean);
  const alerts = !!trip?.realAlerts && numbers.length > 0;
  return { alerts, numbers: alerts ? numbers : [], name: alerts ? (name || '') : '' };
}
