import type { JSONContent } from '@tiptap/react';
import {
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { save } from '@tauri-apps/plugin-dialog';
import { writeFile } from '@tauri-apps/plugin-fs';

function base64DataUrlToUint8Array(dataUrl: string): {
  bytes: Uint8Array;
  type: 'png' | 'jpg';
} {
  const [header, b64] = dataUrl.split(',');
  const type = header?.includes('jpeg') || header?.includes('jpg') ? 'jpg' : 'png';
  const binary = atob(b64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, type };
}

function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDocWidth = 540;
      const ratio = img.naturalWidth > maxDocWidth ? maxDocWidth / img.naturalWidth : 1;
      resolve({
        width: Math.round(img.naturalWidth * ratio),
        height: Math.round(img.naturalHeight * ratio),
      });
    };
    img.onerror = () => resolve({ width: 480, height: 320 });
    img.src = dataUrl;
  });
}

function normalizeHexColor(color: unknown): string | undefined {
  if (typeof color !== 'string' || !color.trim()) return undefined;
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    return trimmed.slice(1).toUpperCase();
  }
  const rgbMatch = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(trimmed);
  if (rgbMatch) {
    const hex = [rgbMatch[1], rgbMatch[2], rgbMatch[3]]
      .map((v) => Number(v).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    return hex;
  }
  return undefined;
}

function convertInlineNodes(nodes?: JSONContent[], sizeHalfPt?: number): TextRun[] {
  if (!nodes || nodes.length === 0) return [new TextRun({ text: '', size: sizeHalfPt })];
  const runs: TextRun[] = [];
  for (const node of nodes) {
    if (node.type === 'text') {
      const marks = node.marks || [];
      const bold = marks.some((m) => m.type === 'bold');
      const italics = marks.some((m) => m.type === 'italic');
      const strike = marks.some((m) => m.type === 'strike');
      runs.push(
        new TextRun({
          text: node.text || '',
          bold,
          italics,
          strike,
          size: sizeHalfPt,
        })
      );
    } else if (node.type === 'hardBreak') {
      runs.push(new TextRun({ break: 1 }));
    }
  }
  return runs.length > 0 ? runs : [new TextRun({ text: '', size: sizeHalfPt })];
}

async function convertBlockNode(
  node: JSONContent,
  fontSizePt: number,
  listContext?: { ordered: boolean; level: number }
): Promise<Array<Paragraph | Table>> {
  const results: Array<Paragraph | Table> = [];
  const bodySizeHalfPt = fontSizePt * 2;

  if (node.type === 'heading') {
    const levelNum = Number(node.attrs?.level ?? 1);
    const heading =
      levelNum === 1
        ? HeadingLevel.HEADING_1
        : levelNum === 2
          ? HeadingLevel.HEADING_2
          : HeadingLevel.HEADING_3;
    const headingSizeHalfPt =
      levelNum === 1
        ? (fontSizePt + 7) * 2
        : levelNum === 2
          ? (fontSizePt + 4) * 2
          : (fontSizePt + 2) * 2;
    results.push(
      new Paragraph({
        heading,
        children: convertInlineNodes(node.content, headingSizeHalfPt),
        spacing: { before: 160, after: 80 },
      })
    );
    return results;
  }

  if (node.type === 'paragraph') {
    // Check if paragraph contains an inline image node
    const children: Array<TextRun | ImageRun> = [];
    for (const child of node.content || []) {
      if (child.type === 'image' && typeof child.attrs?.src === 'string') {
        const src = child.attrs.src;
        if (src.startsWith('data:image')) {
          const { bytes, type } = base64DataUrlToUint8Array(src);
          const dims = await getImageDimensions(src);
          children.push(
            new ImageRun({
              data: bytes,
              transformation: dims,
              type,
            })
          );
        }
      } else {
        children.push(...convertInlineNodes([child], bodySizeHalfPt));
      }
    }

    results.push(
      new Paragraph({
        children: children.length > 0 ? children : [new TextRun('')],
        bullet: listContext && !listContext.ordered ? { level: listContext.level } : undefined,
        numbering:
          listContext && listContext.ordered
            ? { reference: 'default-numbering', level: listContext.level }
            : undefined,
        spacing: { after: 100 },
      })
    );
    return results;
  }

  if (node.type === 'image' && typeof node.attrs?.src === 'string') {
    const src = node.attrs.src;
    if (src.startsWith('data:image')) {
      const { bytes, type } = base64DataUrlToUint8Array(src);
      const dims = await getImageDimensions(src);
      results.push(
        new Paragraph({
          children: [
            new ImageRun({
              data: bytes,
              transformation: dims,
              type,
            }),
          ],
          spacing: { before: 120, after: 120 },
        })
      );
    }
    return results;
  }

  if (node.type === 'horizontalRule') {
    results.push(
      new Paragraph({
        border: {
          bottom: { color: 'CBD5E1', space: 1, style: 'single', size: 6 },
        },
        spacing: { before: 120, after: 120 },
      })
    );
    return results;
  }

  if (node.type === 'blockquote') {
    for (const child of node.content || []) {
      const converted = await convertBlockNode(child, fontSizePt);
      for (const block of converted) {
        if (block instanceof Paragraph) {
          results.push(
            new Paragraph({
              children: convertInlineNodes(child.content, bodySizeHalfPt),
              indent: { left: 480 },
              border: {
                left: { color: 'F59E0B', space: 8, style: 'single', size: 18 },
              },
              spacing: { before: 80, after: 80 },
            })
          );
        } else {
          results.push(block);
        }
      }
    }
    return results;
  }

  if (node.type === 'bulletList' || node.type === 'orderedList') {
    const ordered = node.type === 'orderedList';
    const level = listContext ? listContext.level + 1 : 0;
    for (const item of node.content || []) {
      if (item.type === 'listItem') {
        for (const sub of item.content || []) {
          const converted = await convertBlockNode(sub, fontSizePt, { ordered, level });
          results.push(...converted);
        }
      }
    }
    return results;
  }

  if (node.type === 'table') {
    const rows: TableRow[] = [];
    for (const rowNode of node.content || []) {
      if (rowNode.type !== 'tableRow') continue;
      const cells: TableCell[] = [];

      for (const cellNode of rowNode.content || []) {
        if (cellNode.type !== 'tableCell' && cellNode.type !== 'tableHeader') continue;

        const cellChildren: Paragraph[] = [];
        for (const inner of cellNode.content || []) {
          const converted = await convertBlockNode(inner, fontSizePt);
          for (const block of converted) {
            if (block instanceof Paragraph) {
              cellChildren.push(block);
            }
          }
        }
        if (cellChildren.length === 0) {
          cellChildren.push(new Paragraph({ children: [new TextRun('')] }));
        }

        const colSpan = Number(cellNode.attrs?.colspan ?? 1);
        const rowSpan = Number(cellNode.attrs?.rowspan ?? 1);
        const colwidthArr = Array.isArray(cellNode.attrs?.colwidth)
          ? (cellNode.attrs.colwidth as number[])
          : null;
        const totalPx = colwidthArr
          ? colwidthArr.reduce((acc, w) => acc + (Number(w) || 120), 0)
          : undefined;
        // Convert CSS px (~96dpi) to DXA (1440 twips/inch -> * 15)
        const widthDxa = totalPx ? Math.round(totalPx * 15) : undefined;

        const bgHex =
          normalizeHexColor(cellNode.attrs?.backgroundColor) ||
          (cellNode.type === 'tableHeader' ? 'F1F5F9' : undefined);

        cells.push(
          new TableCell({
            children: cellChildren,
            columnSpan: colSpan > 1 ? colSpan : undefined,
            rowSpan: rowSpan > 1 ? rowSpan : undefined,
            width: widthDxa ? { size: widthDxa, type: WidthType.DXA } : undefined,
            shading: bgHex
              ? {
                  type: ShadingType.CLEAR,
                  color: 'auto',
                  fill: bgHex,
                }
              : undefined,
          })
        );
      }

      if (cells.length > 0) {
        rows.push(new TableRow({ children: cells }));
      }
    }

    if (rows.length > 0) {
      results.push(
        new Table({
          rows,
          width: { size: 100, type: WidthType.PERCENTAGE },
        })
      );
    }
    return results;
  }

  // Fallback for any container nodes
  if (node.content) {
    for (const child of node.content) {
      results.push(...(await convertBlockNode(child, fontSizePt)));
    }
  }
  return results;
}

export async function buildDocxBlob(docJson: JSONContent, fontSizePt = 11): Promise<Blob> {
  const children: Array<Paragraph | Table> = [];
  for (const node of docJson.content || []) {
    const blocks = await convertBlockNode(node, fontSizePt);
    children.push(...blocks);
  }

  const doc = new Document({
    styles: {
      default: {
        document: {
          run: {
            size: fontSizePt * 2,
          },
        },
      },
    },
    numbering: {
      config: [
        {
          reference: 'default-numbering',
          levels: [
            {
              level: 0,
              format: 'decimal',
              text: '%1.',
              alignment: 'left',
            },
            {
              level: 1,
              format: 'lowerLetter',
              text: '%2.',
              alignment: 'left',
            },
          ],
        },
      ],
    },
    sections: [
      {
        children,
      },
    ],
  });

  return Packer.toBlob(doc);
}

export async function exportTipTapToDocx(
  docJson: JSONContent,
  defaultFileName = 'LineLog-Report.docx',
  fontSizePt = 11
): Promise<string | null> {
  const filePath = await save({
    defaultPath: defaultFileName,
    filters: [{ name: 'Word Document', extensions: ['docx'] }],
  });

  if (!filePath) return null;

  const blob = await buildDocxBlob(docJson, fontSizePt);
  const buffer = new Uint8Array(await blob.arrayBuffer());
  await writeFile(filePath, buffer);
  return filePath;
}
