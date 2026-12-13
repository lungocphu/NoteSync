import { Capacitor, registerPlugin } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

export interface NetworkStatus {
  connected: boolean;
  validated: boolean;
  connectionType: string;
}

interface NetworkMonitorNativePlugin {
  getStatus: () => Promise<NetworkStatus>;
  addListener: (
    eventName: 'networkStatusChange',
    listenerFunc: (status: NetworkStatus) => void
  ) => Promise<{ remove: () => Promise<void> }>;
}

const NetworkMonitor = registerPlugin<NetworkMonitorNativePlugin>('NetworkMonitor');

function fallbackStatus(): NetworkStatus {
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  return {
    connected: online,
    validated: online,
    connectionType: online ? 'unknown' : 'none',
  };
}

export async function getNetworkStatus(): Promise<NetworkStatus> {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      return await NetworkMonitor.getStatus();
    } catch {
      return fallbackStatus();
    }
  }
  return fallbackStatus();
}

export function subscribeNetworkAndResume(callbacks: {
  onOnline: (validated: boolean, connectionType: string) => void;
  onReconnecting?: (connectionType: string) => void;
  onOffline: () => void;
  onAppResume: () => void;
}): () => void {
  let disposed = false;
  let lastConnected: boolean | null = null;
  let lastValidated = false;
  const cleanups: Array<() => void> = [];

  const handleStatus = (status: NetworkStatus) => {
    if (disposed) return;
    const prevConnected = lastConnected;
    const prevValidated = lastValidated;
    lastConnected = status.connected;
    lastValidated = status.validated;

    if (!status.connected) {
      if (prevConnected !== false) {
        callbacks.onOffline();
      }
      return;
    }

    if (status.validated) {
      // Trigger onOnline immediately when transitioning offline->online or unvalidated->validated
      if (prevConnected === false || (prevConnected === true && !prevValidated)) {
        callbacks.onOnline(true, status.connectionType);
      }
    } else if (prevConnected === false || prevConnected === null) {
      callbacks.onReconnecting?.(status.connectionType);
      callbacks.onOnline(false, status.connectionType);
    }
  };

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    const listenerPromise = NetworkMonitor.addListener('networkStatusChange', handleStatus);
    cleanups.push(() => {
      void listenerPromise.then((h) => h.remove()).catch(() => {});
    });
    void getNetworkStatus().then((status) => {
      if (disposed) return;
      lastConnected = status.connected;
      lastValidated = status.validated;
      if (!status.connected) {
        callbacks.onOffline();
      } else if (!status.validated) {
        callbacks.onReconnecting?.(status.connectionType);
      }
    });
  }

  if (Capacitor.isNativePlatform()) {
    const appStatePromise = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (!disposed && isActive) {
        callbacks.onAppResume();
      }
    });
    const resumePromise = CapApp.addListener('resume', () => {
      if (!disposed) {
        callbacks.onAppResume();
      }
    });
    cleanups.push(() => {
      void appStatePromise.then((h) => h.remove()).catch(() => {});
      void resumePromise.then((h) => h.remove()).catch(() => {});
    });
  }

  const onWindowOnline = () => {
    if (disposed) return;
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      void getNetworkStatus().then(handleStatus);
    } else {
      handleStatus({ connected: true, validated: true, connectionType: 'unknown' });
    }
  };
  const onWindowOffline = () => {
    if (disposed) return;
    handleStatus({ connected: false, validated: false, connectionType: 'none' });
  };
  const onVisibilityChange = () => {
    if (!disposed && document.visibilityState === 'visible') {
      callbacks.onAppResume();
    }
  };
  const onWindowFocus = () => {
    if (!disposed) {
      callbacks.onAppResume();
    }
  };
  const onPageShow = () => {
    if (!disposed) {
      callbacks.onAppResume();
    }
  };

  window.addEventListener('online', onWindowOnline);
  window.addEventListener('offline', onWindowOffline);
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('pageshow', onPageShow);
  document.addEventListener('visibilitychange', onVisibilityChange);
  cleanups.push(() => {
    window.removeEventListener('online', onWindowOnline);
    window.removeEventListener('offline', onWindowOffline);
    window.removeEventListener('focus', onWindowFocus);
    window.removeEventListener('pageshow', onPageShow);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  });

  const navConn = (
    navigator as Navigator & {
      connection?: EventTarget & { type?: string };
    }
  ).connection;
  if (navConn && typeof navConn.addEventListener === 'function') {
    const onConnChange = () => {
      if (disposed) return;
      void getNetworkStatus().then(handleStatus);
    };
    navConn.addEventListener('change', onConnChange);
    cleanups.push(() => navConn.removeEventListener('change', onConnChange));
  }

  return () => {
    disposed = true;
    for (const fn of cleanups) fn();
  };
}
