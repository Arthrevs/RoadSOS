import { App as NativeApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { handleBack } from './backStack';

/** Leaves the app running in the background, as the Home button does. */
export function minimizeApp() {
  if (Capacitor.isNativePlatform()) NativeApp.minimizeApp();
}

/** Takes over the hardware Back button in the Android build only. */
export function installAndroidBack() {
  if (!Capacitor.isNativePlatform()) return;
  NativeApp.addListener('backButton', ({ canGoBack }) => {
    handleBack(canGoBack, {
      goBack: () => window.history.back(),
      minimize: minimizeApp,
    });
  });
}
