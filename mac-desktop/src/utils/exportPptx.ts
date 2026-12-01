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

  const slideW = is16x9 ? 10 : 10;
  const slideH = is16x9 ? 5.625 : 7.5;
  const bodySize = Math.max(10, Math.min(20, deck.fontSizePt || 14));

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

    if (s.layout === 'title') {
      slide.addText(s.title || 'Untitled Presentation', {
        x: 0.8,
        y: slideH * 0.28,
        w: slideW - 1.6,
        h: 1.1,
        fontSize: 30,
        bold: true,
        color: '0F172A',
        align: 'center',
      });
      if (s.subtitle || s.body) {
        slide.addText(s.subtitle || s.body, {
          x: 1.0,
          y: slideH * 0.52,
          w: slideW - 2.0,
          h: 1.2,
          fontSize: 16,
          color: '475569',
          align: 'center',
        });
      }
    } else {
      // Header Title
      slide.addText(s.title || `Slide ${i + 1}`, {
        x: 0.5,
        y: 0.28,
        w: slideW - 1.0,
        h: 0.55,
        fontSize: 22,
        bold: true,
        color: '0F172A',
      });

      const contentTop = 0.95;
      const contentH = slideH - contentTop - 0.45;

      if (s.layout === 'table' && s.table && s.table.rows.length > 0) {
        const tableRows: PptxGenJS.TableRow[] = s.table.rows.map((row, rIdx) =>
          row.map((cell) => ({
            text: cell,
            options: {
              bold: rIdx === 0,
              fill: { color: rIdx === 0 ? 'F1F5F9' : 'FFFFFF' },
              color: '0F172A',
              fontSize: Math.max(9, bodySize - 2),
              border: { pt: 1, color: 'CBD5E1' },
            },
          }))
        );
        slide.addTable(tableRows, {
          x: 0.5,
          y: contentTop,
          w: slideW - 1.0,
        });
      } else if (s.layout === 'two_column') {
        const colW = (slideW - 1.3) / 2;
        if (s.body.trim()) {
          slide.addText(s.body, {
            x: 0.5,
            y: contentTop,
            w: colW,
            h: contentH,
            fontSize: bodySize,
            color: '1E293B',
            valign: 'top',
          });
        }
        if (s.images.length > 0) {
          await addFittedImage(slide, s.images[0].src, {
            x: 0.8 + colW,
            y: contentTop,
            w: colW,
            h: contentH,
          });
        } else if (s.rightBody?.trim()) {
          slide.addText(s.rightBody, {
            x: 0.8 + colW,
            y: contentTop,
            w: colW,
            h: contentH,
            fontSize: bodySize,
            color: '1E293B',
            valign: 'top',
          });
        }
      } else if (s.layout === 'media_caption' && s.images.length > 0) {
        const hasBody = Boolean(s.body.trim());
        const imgH = hasBody ? contentH * 0.72 : contentH;
        const imgW = (slideW - 1.0 - (s.images.length - 1) * 0.2) / s.images.length;
        for (let idx = 0; idx < s.images.length; idx++) {
          await addFittedImage(slide, s.images[idx].src, {
            x: 0.5 + idx * (imgW + 0.2),
            y: contentTop,
            w: imgW,
            h: imgH,
          });
        }
        if (hasBody) {
          slide.addText(s.body, {
            x: 0.5,
            y: contentTop + imgH + 0.12,
            w: slideW - 1.0,
            h: contentH - imgH - 0.12,
            fontSize: bodySize,
            color: '1E293B',
            valign: 'top',
          });
        }
      } else {
        // Default content layout
        if (s.images.length > 0) {
          const textW = s.body.trim() ? (slideW - 1.3) * 0.52 : 0;
          if (s.body.trim()) {
            slide.addText(s.body, {
              x: 0.5,
              y: contentTop,
              w: textW,
              h: contentH,
              fontSize: bodySize,
              color: '1E293B',
              valign: 'top',
            });
          }
          const imgX = s.body.trim() ? 0.8 + textW : 0.5;
          const imgW = s.body.trim() ? slideW - imgX - 0.5 : slideW - 1.0;
          await addFittedImage(slide, s.images[0].src, {
            x: imgX,
            y: contentTop,
            w: imgW,
            h: contentH,
          });
        } else if (s.body.trim()) {
          slide.addText(s.body, {
            x: 0.5,
            y: contentTop,
            w: slideW - 1.0,
            h: contentH,
            fontSize: bodySize,
            color: '1E293B',
            valign: 'top',
          });
        }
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
