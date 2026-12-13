export type DesktopConnectivityState = 'online' | 'reconnecting' | 'offline';

const PROBE_URL = 'https://www.googleapis.com/drive/v3/about?fields=user';

/**
 * Lightweight internet reachability probe against Google Drive API.
 * Any HTTP response (including 401 Unauthorized) proves internet connectivity.
 */
export async function probeDesktopConnectivity(
  signal?: AbortSignal,
  timeoutMs = 3_000
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(PROBE_URL, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function subscribeDesktopNetworkAndFocus(callbacks: {
  onOnline: () => void;
  onReconnecting: () => void;
  onOffline: () => void;
  onFocusResume: () => void;
}): () => void {
  let disposed = false;
  let lastOnline: boolean | null =
    typeof navigator !== 'undefined' ? navigator.onLine : true;

  const handleOnline = () => {
    if (disposed) return;
    if (lastOnline === false) {
      lastOnline = true;
      callbacks.onReconnecting();
      return;
    }
    lastOnline = true;
    callbacks.onOnline();
  };

  const handleOffline = () => {
    if (disposed) return;
    lastOnline = false;
    callbacks.onOffline();
  };

  const handleFocus = () => {
    if (!disposed) {
      callbacks.onFocusResume();
    }
  };

  const handleVisibility = () => {
    if (!disposed && document.visibilityState === 'visible') {
      callbacks.onFocusResume();
    }
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  window.addEventListener('focus', handleFocus);
  document.addEventListener('visibilitychange', handleVisibility);

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    window.removeEventListener('focus', handleFocus);
    document.removeEventListener('visibilitychange', handleVisibility);
  };
}
