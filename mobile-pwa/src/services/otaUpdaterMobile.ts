import { Capacitor, CapacitorHttp, type PluginListenerHandle } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';

export const MOBILE_OTA_MANIFEST_URL =
  'https://lungocphu.github.io/NoteSync/ota/mobile-ota.json';
export const NATIVE_SCHEMA_VERSION = 1;

const APPLIED_OTA_SHA_KEY = 'notesync_applied_ota_sha_v1';
const APPLIED_OTA_BUILD_KEY = 'notesync_applied_ota_build_v1';

export interface MobileOtaManifest {
  version: string;
  buildNumber?: string;
  commitSha?: string;
  minNativeSchema?: number;
  checksum?: string;
  url: string;
  notes?: string;
  publishedAt?: string;
}

export interface MobileOtaCurrentInfo {
  appVersion: string;
  buildId: string;
  commitSha: string;
  nativeBundleVersion: string;
  isNative: boolean;
  platform: string;
}

export interface MobileOtaCheckResult {
  status: 'available' | 'up-to-date' | 'native-required' | 'pwa-reload' | 'error';
  current: MobileOtaCurrentInfo;
  manifest?: MobileOtaManifest;
  message?: string;
}

export async function getCurrentMobileOtaInfo(): Promise<MobileOtaCurrentInfo> {
  const isNative = Capacitor.isNativePlatform();
  const platform = Capacitor.getPlatform();
  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.0';
  const buildId = typeof __OTA_BUILD_ID__ !== 'undefined' ? __OTA_BUILD_ID__ : `${appVersion}-local`;
  const commitSha = typeof __COMMIT_SHA__ !== 'undefined' ? __COMMIT_SHA__ : 'local';

  let nativeBundleVersion = 'builtin';
  if (isNative) {
    try {
      const cur = await CapacitorUpdater.current();
      nativeBundleVersion = cur.bundle?.version || 'builtin';
    } catch {
      nativeBundleVersion = 'builtin';
    }
  }

  return {
    appVersion,
    buildId,
    commitSha,
    nativeBundleVersion,
    isNative,
    platform,
  };
}

export async function checkMobileOtaUpdate(opts?: {
  silent?: boolean;
}): Promise<MobileOtaCheckResult> {
  const silent = opts?.silent ?? false;
  const current = await getCurrentMobileOtaInfo();

  if (!current.isNative) {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update();
          if (reg.waiting) {
            return {
              status: 'pwa-reload',
              current,
              message: 'Đã có bản Web PWA mới — bấm "Tải lại app" để áp dụng.',
            };
          }
        }
      }
      return {
        status: 'up-to-date',
        current,
        message: `Web PWA đang ở bản mới nhất (v${current.appVersion}).`,
      };
    } catch (err) {
      if (silent) {
        return { status: 'up-to-date', current };
      }
      return {
        status: 'error',
        current,
        message: err instanceof Error ? err.message : 'Không kiểm tra được bản cập nhật PWA.',
      };
    }
  }

  try {
    const res = await CapacitorHttp.get({
      url: `${MOBILE_OTA_MANIFEST_URL}?t=${Date.now()}`,
      headers: {
        'Cache-Control': 'no-cache',
      },
      connectTimeout: 8000,
      readTimeout: 8000,
    });

    if (res.status === 404) {
      return {
        status: 'up-to-date',
        current,
        message: `Đang dùng bản hiện tại (${current.nativeBundleVersion === 'builtin' ? `v${current.appVersion}` : current.nativeBundleVersion}).`,
      };
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }

    const parsed = (
      typeof res.data === 'string' ? JSON.parse(res.data) : res.data
    ) as Partial<MobileOtaManifest>;

    if (!parsed || !parsed.url || !parsed.version) {
      throw new Error('Manifest OTA không hợp lệ.');
    }

    const manifest: MobileOtaManifest = {
      version: String(parsed.version),
      buildNumber: parsed.buildNumber ? String(parsed.buildNumber) : undefined,
      commitSha: parsed.commitSha ? String(parsed.commitSha) : undefined,
      minNativeSchema:
        typeof parsed.minNativeSchema === 'number' ? parsed.minNativeSchema : 1,
      checksum: parsed.checksum ? String(parsed.checksum).trim().toLowerCase() : undefined,
      url: String(parsed.url),
      notes: parsed.notes ? String(parsed.notes) : undefined,
      publishedAt: parsed.publishedAt ? String(parsed.publishedAt) : undefined,
    };

    if ((manifest.minNativeSchema ?? 1) > NATIVE_SCHEMA_VERSION) {
      return {
        status: 'native-required',
        current,
        manifest,
        message:
          'Bản mới có thay đổi mã native (Android/iOS), cần cài lại file APK / Xcode.',
      };
    }

    const targetBundleId = manifest.buildNumber || manifest.version;
    const appliedBuildId = localStorage.getItem(APPLIED_OTA_BUILD_KEY) || '';
    const appliedSha = localStorage.getItem(APPLIED_OTA_SHA_KEY) || '';

    const isSameBundle =
      current.nativeBundleVersion === targetBundleId ||
      appliedBuildId === targetBundleId ||
      (Boolean(manifest.commitSha) &&
        (appliedSha === manifest.commitSha || current.commitSha === manifest.commitSha));

    if (isSameBundle) {
      return {
        status: 'up-to-date',
        current,
        manifest,
        message: `Đang dùng bản mới nhất (${targetBundleId}).`,
      };
    }

    return {
      status: 'available',
      current,
      manifest,
      message: `Có bản cập nhật OTA mới (${targetBundleId}).`,
    };
  } catch (err) {
    if (silent) {
      return { status: 'up-to-date', current };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      current,
      message: `Không kiểm tra được cập nhật: ${msg}`,
    };
  }
}

export async function downloadAndApplyMobileOta(
  manifest: MobileOtaManifest,
  onProgress?: (percent: number) => void
): Promise<void> {
  let listener: PluginListenerHandle | null = null;
  try {
    listener = await CapacitorUpdater.addListener('download', (info) => {
      onProgress?.(Math.min(100, Math.max(0, Math.round(info.percent))));
    });
    const targetBundleVersion = manifest.buildNumber || manifest.version;
    const checksum = (manifest.checksum || '').trim().toLowerCase();
    if (!checksum) {
      throw new Error(
        'Manifest OTA thiếu mã kiểm tra SHA-256 (checksum) — vui lòng cài lại APK / IPA mới nhất.'
      );
    }
    const bundle = await CapacitorUpdater.download({
      url: manifest.url,
      version: targetBundleVersion,
      checksum,
    });
    try {
      localStorage.setItem(APPLIED_OTA_BUILD_KEY, targetBundleVersion);
      if (manifest.commitSha) {
        localStorage.setItem(APPLIED_OTA_SHA_KEY, manifest.commitSha);
      }
    } catch {
      // Ignore storage error
    }
    await CapacitorUpdater.set(bundle);
  } finally {
    await listener?.remove();
  }
}

export async function reloadPwaUpdate(): Promise<void> {
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
  }
  window.location.reload();
}
