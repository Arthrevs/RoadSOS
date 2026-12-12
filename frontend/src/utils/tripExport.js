/**
 * Gets an exported trip off the phone. The share sheet is preferred because
 * it can send straight to WhatsApp, Drive or email; a plain download is the
 * fallback where file sharing is not supported.
 */

import { Capacitor } from '@capacitor/core';

async function saveExportNative(filename, data) {
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');
  const { uri } = await Filesystem.writeFile({
    path: filename,
    data: JSON.stringify(data),
    directory: Directory.Cache,
    encoding: Encoding.UTF8,
  });
  try {
    await Share.share({ title: filename, files: [uri], dialogTitle: 'Send trip log' });
    return `Shared ${filename}`;
  } catch {
    return 'Share cancelled';
  }
}

export async function saveExport(filename, data) {
  // WebView has no download manager, so the APK writes a file and shares it.
  if (Capacitor.isNativePlatform()) return saveExportNative(filename, data);

  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const file = new File([blob], filename, { type: 'application/json' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return `Shared ${filename}`;
    } catch (e) {
      if (e?.name === 'AbortError') return 'Share cancelled';
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return `Saved ${filename} to Downloads`;
}
