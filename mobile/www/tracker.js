// tracker.js - thin wrapper over the native PairlyTracker plugin.
//
// The plugin only exists in the iOS build. On the web (and in the browser-based
// dev loop) these functions fall back to a simulation so the UI can be worked on
// without a device, and so a missing native side is visible rather than silent.
//
// @capacitor/core is loaded through an import map declared in index.html rather
// than a bare "…from '@capacitor/core'" specifier: the WebView loads www/ as
// plain static files with no bundler, so a bare specifier would fail to resolve.
import { Capacitor, registerPlugin } from '@capacitor/core';

const Native = registerPlugin('PairlyTracker');

export const isNative = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';

export async function configure({ apiBase, sessionId }) {
  if (!isNative()) return { simulated: true };
  return Native.configure({ apiBase, sessionId });
}

export async function requestAlways() {
  if (!isNative()) return { status: 'simulated' };
  return Native.requestAlwaysAuthorization();
}

export async function start() {
  if (!isNative()) {
    // Web fallback: report the browser's own geolocation so the dev loop works.
    if (!navigator.geolocation) return { tracking: false, reason: 'unsupported' };
    await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 8000 });
    }).catch(() => {});
    return { tracking: false, reason: 'web_has_no_background_tracking' };
  }
  return Native.start();
}

export async function stop() {
  if (!isNative()) return { tracking: false };
  return Native.stop();
}

export async function status() {
  if (!isNative()) {
    return { tracking: false, authorization: 'web', pending: 0, significantOnly: false };
  }
  return Native.getStatus();
}

/**
 * Ask for Always in the right order. iOS only offers "Always" after "When In
 * Use" is granted, and the second prompt sometimes only appears on a later call,
 * so this re-queries until it settles or the user gives up.
 */
export async function ensureAlways({ onUpdate } = {}) {
  const first = await requestAlways();
  onUpdate?.(first);

  let current = first;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (current?.status === 'always') return current;
    if (current?.status === 'denied' || current?.status === 'restricted') return current;
    await new Promise((r) => setTimeout(r, 900));
    current = await requestAlways();
    onUpdate?.(current);
  }
  return current;
}
export async function getStoredSession() {
  if (!isNative()) return { apiBase: '', sessionId: '' };
  try {
    return await Native.getStoredSession();
  } catch {
    return { apiBase: '', sessionId: '' };
  }
}
