/**
 * Gets an exported trip off the phone. The share sheet is preferred because
 * it can send straight to WhatsApp, Drive or email; a plain download is the
 * fallback where file sharing is not supported.
 */

import { Capacitor } from '@capacitor/core';

const PIECE_CHARS = 256 * 1024;

async function saveExportNative(filename, data) {
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');
  const file = { path: filename, directory: Directory.Cache, encoding: Encoding.UTF8 };

  // Android holds each call's text in memory, several times over. A few hours
  // of trip in one call ran it out and closed the app, so write it in pieces.
  const { chunks, ...head } = data;
  let pending = `${JSON.stringify(head).slice(0, -1)},"chunks":[`;
  const { uri } = await Filesystem.writeFile({ ...file, data: pending });
  pending = '';
  for (let i = 0; i < chunks.length; i += 1) {
    pending += (i ? ',' : '') + JSON.stringify(chunks[i]);
    if (pending.length >= PIECE_CHARS) {
      await Filesystem.appendFile({ ...file, data: pending });
      pending = '';
    }
  }
  await Filesystem.appendFile({ ...file, data: `${pending}]}` });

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
