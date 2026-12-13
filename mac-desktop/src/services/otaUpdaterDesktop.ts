import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

export const DESKTOP_FALLBACK_VERSION = '1.2.0';

export interface DesktopUpdateInfo {
  version: string;
  notes?: string;
  date?: string;
  rawUpdate: Update;
}

export interface DesktopUpdateProgress {
  downloaded: number;
  total?: number;
  percent?: number;
}

export interface DesktopUpdateCheckResult {
  status: 'available' | 'up-to-date' | 'error';
  currentVersion: string;
  update?: DesktopUpdateInfo;
  message?: string;
}

export async function getDesktopAppVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    return DESKTOP_FALLBACK_VERSION;
  }
}

export async function checkDesktopUpdate(opts?: {
  silent?: boolean;
}): Promise<DesktopUpdateCheckResult> {
  const silent = opts?.silent ?? false;
  const currentVersion = await getDesktopAppVersion();

  try {
    const update = await check({ timeout: 10_000 });
    if (update) {
      return {
        status: 'available',
        currentVersion,
        update: {
          version: update.version,
          notes: update.body,
          date: update.date,
          rawUpdate: update,
        },
      };
    }
    return {
      status: 'up-to-date',
      currentVersion,
      message: `Đang dùng phiên bản mới nhất (v${currentVersion}).`,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
    const lower = msg.toLowerCase();
    const noReleasePublishedYet =
      lower.includes('404') ||
      lower.includes('not found') ||
      lower.includes('valid release json');

    if (silent || noReleasePublishedYet) {
      return {
        status: 'up-to-date',
        currentVersion,
        message: `Đang dùng phiên bản hiện tại (v${currentVersion}).`,
      };
    }

    return {
      status: 'error',
      currentVersion,
      message: `Không kiểm tra được cập nhật: ${msg}`,
    };
  }
}

export async function installDesktopUpdate(
  update: DesktopUpdateInfo,
  onProgress?: (progress: DesktopUpdateProgress) => void
): Promise<void> {
  let total: number | undefined;
  let downloaded = 0;

  await update.rawUpdate.downloadAndInstall((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength;
      downloaded = 0;
      onProgress?.({ downloaded: 0, total, percent: total ? 0 : undefined });
    } else if (event.event === 'Progress') {
      downloaded += event.data.chunkLength;
      const percent = total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : undefined;
      onProgress?.({ downloaded, total, percent });
    } else if (event.event === 'Finished') {
      onProgress?.({ downloaded: total ?? downloaded, total, percent: 100 });
    }
  });

  await relaunch();
}
