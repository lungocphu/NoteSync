import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { registerSW } from 'virtual:pwa-register';
import './index.css';
import App from './App.tsx';

if (!Capacitor.isNativePlatform()) {
  registerSW({ immediate: true });
} else {
  // Mark active bundle ready immediately so CapacitorUpdater never rolls back
  void CapacitorUpdater.notifyAppReady().catch(() => {});
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((r) => void r.unregister());
    });
  }
  if ('caches' in window) {
    void caches.keys().then((keys) => {
      keys.forEach((k) => void caches.delete(k));
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
