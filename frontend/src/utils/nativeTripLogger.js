import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Native background logger, present only in the test APK. In the browser
 * this is null and the trip recorder uses devicemotion and geolocation.
 */
export const NativeTripLogger = Capacitor.isNativePlatform() ? registerPlugin('TripLogger') : null;
