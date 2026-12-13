import type { NormalizedCropBox, ReportImageCropMeta } from '../types/report';

export const DEFAULT_FULL_CROP_BOX: NormalizedCropBox = {
  x: 0,
  y: 0,
  width: 1000,
  height: 1000,
};

const MAX_RENDER_CACHE = 80;
const croppedUrlCache = new Map<string, string>();

export function clampCropBox(box: Partial<NormalizedCropBox> | undefined): NormalizedCropBox {
  const x = Math.max(0, Math.min(920, Math.round(Number(box?.x ?? 0))));
  const y = Math.max(0, Math.min(920, Math.round(Number(box?.y ?? 0))));
  const rawW = Math.round(Number(box?.width ?? 1000));
  const rawH = Math.round(Number(box?.height ?? 1000));
  const width = Math.max(80, Math.min(1000 - x, rawW || 1000));
  const height = Math.max(80, Math.min(1000 - y, rawH || 1000));
  return { x, y, width, height };
}

export function isFullCrop(crop: ReportImageCropMeta | undefined): boolean {
  if (!crop) return true;
  if (Math.abs(crop.rotation || 0) > 0.01) return false;
  const b = crop.cropBox;
  return b.x <= 2 && b.y <= 2 && b.width >= 996 && b.height >= 996;
}

function quickHash(str: string): string {
  let h = 2166136261;
  const step = Math.max(1, Math.floor(str.length / 64));
  for (let i = 0; i < str.length; i += step) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${str.length}_${(h >>> 0).toString(36)}`;
}

/**
 * Non-destructive crop & rotate renderer.
 * Applies `rotation` around image center (expanding bounding canvas so no corners clip),
 * then extracts `cropBox` (0..1000 normalized to rotated bounds) onto a crisp JPEG/PNG dataUrl.
 */
export async function renderCroppedImageDataUrl(
  sourceDataUrl: string,
  crop: ReportImageCropMeta,
  maxEdge = 1400
): Promise<string> {
  if (!sourceDataUrl) return '';
  if (isFullCrop(crop)) return sourceDataUrl;

  const box = clampCropBox(crop.cropBox);
  const rotation = Number(crop.rotation || 0);
  const cacheKey = `${quickHash(sourceDataUrl)}:${rotation.toFixed(1)}:${box.x},${box.y},${box.width},${box.height}:${maxEdge}`;
  const cached = croppedUrlCache.get(cacheKey);
  if (cached) return cached;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode source image for cropping'));
    el.src = sourceDataUrl;
  });

  const iw = img.naturalWidth || 1;
  const ih = img.naturalHeight || 1;
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));

  const rotW = Math.max(1, Math.round(iw * cos + ih * sin));
  const rotH = Math.max(1, Math.round(iw * sin + ih * cos));

  const rotatedCanvas = document.createElement('canvas');
  rotatedCanvas.width = rotW;
  rotatedCanvas.height = rotH;
  const rctx = rotatedCanvas.getContext('2d');
  if (!rctx) return sourceDataUrl;

  rctx.fillStyle = '#FFFFFF';
  rctx.fillRect(0, 0, rotW, rotH);
  rctx.translate(rotW / 2, rotH / 2);
  rctx.rotate(rad);
  rctx.drawImage(img, -iw / 2, -ih / 2, iw, ih);

  const sx = Math.max(0, Math.round((box.x / 1000) * rotW));
  const sy = Math.max(0, Math.round((box.y / 1000) * rotH));
  const sw = Math.max(1, Math.min(rotW - sx, Math.round((box.width / 1000) * rotW)));
  const sh = Math.max(1, Math.min(rotH - sy, Math.round((box.height / 1000) * rotH)));

  const longest = Math.max(sw, sh);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const octx = outCanvas.getContext('2d');
  if (!octx) return sourceDataUrl;

  octx.fillStyle = '#FFFFFF';
  octx.fillRect(0, 0, outW, outH);
  octx.drawImage(rotatedCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  const resultUrl = outCanvas.toDataURL('image/jpeg', 0.9);
  if (croppedUrlCache.size >= MAX_RENDER_CACHE) {
    const firstKey = croppedUrlCache.keys().next().value;
    if (firstKey !== undefined) croppedUrlCache.delete(firstKey);
  }
  croppedUrlCache.set(cacheKey, resultUrl);
  return resultUrl;
}
