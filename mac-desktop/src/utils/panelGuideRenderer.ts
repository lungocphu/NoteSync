import type { PanelReadingRegion } from '../types/report';
import { clampCropBox } from './imageCropRenderer';
import { stripDataUrlPrefix } from '../services/aiClient';

export const PANEL_REGION_COLORS = [
  '#2563EB', // Blue
  '#D97706', // Amber
  '#059669', // Emerald
  '#DC2626', // Red
  '#7C3AED', // Violet
  '#0891B2', // Cyan
] as const;

export function getRegionColor(index: number): string {
  return PANEL_REGION_COLORS[(Math.max(1, index) - 1) % PANEL_REGION_COLORS.length];
}

export async function compressImageDataUrlForStorage(
  dataUrl: string,
  maxDim = 1200,
  quality = 0.82
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const longest = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = longest > maxDim ? maxDim / longest : 1;
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Failed to decode reference panel image'));
    img.src = dataUrl;
  });
}

/**
 * Renders the reference control panel image with crisp numbered bounding boxes (#1, #2, ...)
 * so Vision AI can ground each parameter name & unit to its exact visual location.
 */
export async function renderAnnotatedPanelReference(
  sourceDataUrl: string,
  regions: PanelReadingRegion[],
  maxDim = 1024
): Promise<{ base64: string; mimeType: string }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode HMI reference image'));
    el.src = sourceDataUrl;
  });

  const longest = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return stripDataUrlPrefix(sourceDataUrl);
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const lineW = Math.max(2, Math.round(w / 320));
  const fontSize = Math.max(12, Math.round(w / 48));

  for (const reg of regions) {
    const box = clampCropBox(reg.box);
    const rx = (box.x / 1000) * w;
    const ry = (box.y / 1000) * h;
    const rw = (box.width / 1000) * w;
    const rh = (box.height / 1000) * h;
    const color = getRegionColor(reg.index);

    ctx.save();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = lineW + 2;
    ctx.strokeRect(rx, ry, rw, rh);

    ctx.strokeStyle = color;
    ctx.lineWidth = lineW;
    ctx.strokeRect(rx, ry, rw, rh);

    // Draw numbered badge (#1, #2, ...)
    const label = `#${reg.index}`;
    ctx.font = `700 ${fontSize}px Inter, -apple-system, sans-serif`;
    const textW = ctx.measureText(label).width;
    const padX = 5;
    const badgeW = textW + padX * 2;
    const badgeH = fontSize + 6;
    const badgeY = ry >= badgeH ? ry - badgeH : ry;

    ctx.fillStyle = color;
    ctx.fillRect(rx, badgeY, badgeW, badgeH);

    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, rx + padX, badgeY + badgeH / 2);
    ctx.restore();
  }

  return stripDataUrlPrefix(canvas.toDataURL('image/jpeg', 0.86));
}
