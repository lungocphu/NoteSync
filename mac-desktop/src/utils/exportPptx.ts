import PptxGenJS from 'pptxgenjs';
import { save } from '@tauri-apps/plugin-dialog';
import { writeFile } from '@tauri-apps/plugin-fs';
import type { SlideDeck, SlideItem } from '../types';

function hexNoHash(color: string | undefined, fallback: string): string {
  const c = (color || fallback).trim().replace(/^#/, '');
  return /^[0-9A-Fa-f]{6}$/.test(c) ? c : fallback;
}

function getImageAspect(dataUrl: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve(img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 16 / 9);
    };
    img.onerror = () => resolve(16 / 9);
    img.src = dataUrl;
  });
}

async function addFittedImage(
  slide: PptxGenJS.Slide,
  src: string,
  box: { x: number; y: number; w: number; h: number }
): Promise<void> {
  const ratio = await getImageAspect(src);
  let w = box.w;
  let h = w / ratio;
  if (h > box.h) {
    h = box.h;
    w = h * ratio;
  }
  const x = box.x + (box.w - w) / 2;
  const y = box.y + (box.h - h) / 2;
  slide.addImage({ data: src, x, y, w, h });
}

export async function buildPptxBlob(deck: SlideDeck): Promise<Blob> {
  const pptx = new PptxGenJS();
  const is16x9 = deck.aspect === '16:9';
  pptx.layout = is16x9 ? 'LAYOUT_16x9' : 'LAYOUT_4x3';
  pptx.title = deck.title || 'NoteSync Presentation';

  const slideW = 10;
  const slideH = is16x9 ? 5.625 : 7.5;
  const defaultFontSize = Math.max(10, Math.min(36, deck.fontSizePt || 14));

  for (let i = 0; i < deck.slides.length; i++) {
    const s: SlideItem = deck.slides[i];
    const slide = pptx.addSlide();
    const bgHex = hexNoHash(s.bgColor, 'FFFFFF');
    const accentHex = hexNoHash(s.accentColor, 'F59E0B');
    slide.background = { color: bgHex };

    // Top accent bar
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0,
      w: slideW,
      h: 0.08,
      fill: { color: accentHex },
    });

    for (const el of s.elements) {
      const x = (el.x / 100) * slideW;
      const y = (el.y / 100) * slideH;
      const w = (el.w / 100) * slideW;
      const h = (el.h / 100) * slideH;

      if (el.kind === 'text') {
        const hasFill = el.fillColor && el.fillColor !== 'transparent';
        const hasBorder = el.borderColor && el.borderColor !== 'transparent';
        slide.addText(el.text || '', {
          x,
          y,
          w,
          h,
          fontSize: el.fontSize || defaultFontSize,
          bold: Boolean(el.bold),
          italic: Boolean(el.italic),
          align: el.align || 'left',
          color: hexNoHash(el.color, '0F172A'),
          fill: hasFill ? { color: hexNoHash(el.fillColor, 'FFFFFF') } : undefined,
          line: hasBorder ? { color: hexNoHash(el.borderColor, 'CBD5E1'), pt: 1 } : undefined,
          valign: 'top',
          margin: 4,
        });
      } else if (el.kind === 'image' && el.src) {
        await addFittedImage(slide, el.src, { x, y, w, h });
      } else if (el.kind === 'table' && el.rows && el.rows.length > 0) {
        const tableRows: PptxGenJS.TableRow[] = el.rows.map((row, rIdx) =>
          row.map((cell) => ({
            text: cell,
            options: {
              bold: rIdx === 0,
              fill: { color: rIdx === 0 ? 'F1F5F9' : 'FFFFFF' },
              color: '0F172A',
              fontSize: Math.max(9, (el.fontSize || defaultFontSize) - 2),
              border: { pt: 1, color: 'CBD5E1' },
            },
          }))
        );
        slide.addTable(tableRows, { x, y, w });
      }
    }

    // Slide number footer
    slide.addText(`${i + 1} / ${deck.slides.length}`, {
      x: slideW - 1.2,
      y: slideH - 0.32,
      w: 0.8,
      h: 0.25,
      fontSize: 9,
      color: '94A3B8',
      align: 'right',
    });

    if (s.notes?.trim()) {
      slide.addNotes(s.notes);
    }
  }

  return (await pptx.write({ outputType: 'blob' })) as Blob;
}

export async function exportSlideDeckToPptx(
  deck: SlideDeck,
  defaultFileName = 'NoteSync-Presentation.pptx'
): Promise<string | null> {
  const blob = await buildPptxBlob(deck);
  const filePath = await save({
    defaultPath: defaultFileName,
    filters: [{ name: 'PowerPoint Presentation', extensions: ['pptx'] }],
  });
  if (!filePath) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await writeFile(filePath, bytes);
  return filePath;
}
