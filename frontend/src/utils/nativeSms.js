import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Direct SMS sending, available only in the Android build. In the browser
 * this is null and SOS falls back to opening WhatsApp or the SMS app.
 */
export const NativeSms = Capacitor.isNativePlatform() ? registerPlugin('EmergencySms') : null;

export async function nativeSmsGranted() {
  if (!NativeSms) return false;
  try {
    return (await NativeSms.status()).granted === true;
  } catch {
    return false;
  }
}
