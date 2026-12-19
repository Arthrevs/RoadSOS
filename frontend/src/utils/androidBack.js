import { App as NativeApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { handleBack } from './backStack';

/** Takes over the hardware Back button in the Android build only. */
export function installAndroidBack() {
  if (!Capacitor.isNativePlatform()) return;
  NativeApp.addListener('backButton', ({ canGoBack }) => {
    handleBack(canGoBack, {
      goBack: () => window.history.back(),
      minimize: () => NativeApp.minimizeApp(),
    });
  });
}
