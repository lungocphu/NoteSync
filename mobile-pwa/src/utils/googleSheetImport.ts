import * as XLSX from 'xlsx';

export interface GoogleSheetRef {
  spreadsheetId: string;
  gid?: string;
  directCsvUrl?: string;
}

export function parseGoogleSheetUrl(rawUrl: string): GoogleSheetRef | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (/[?&](format|output)=csv\b/i.test(trimmed)) {
    return { spreadsheetId: '', directCsvUrl: trimmed };
  }

  const idMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!idMatch) return null;

  const gidMatch = trimmed.match(/[?#&]gid=(\d+)/);
  return {
    spreadsheetId: idMatch[1],
    gid: gidMatch ? gidMatch[1] : undefined,
  };
}

function parseCsvWithXlsx(csvText: string): string[][] {
  const wb = XLSX.read(csvText, { type: 'string' });
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) return [];
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[firstSheet], {
    header: 1,
    defval: '',
  });
  return aoa.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : []));
}

export async function fetchGoogleSheetRows(rawUrl: string): Promise<string[][]> {
  const parsed = parseGoogleSheetUrl(rawUrl);
  if (!parsed) {
    throw new Error('Link Google Sheets không hợp lệ (cần dạng https://docs.google.com/spreadsheets/d/...)');
  }

  const urls = parsed.directCsvUrl
    ? [parsed.directCsvUrl]
    : [
        `https://docs.google.com/spreadsheets/d/${parsed.spreadsheetId}/gviz/tq?tqx=out:csv${
          parsed.gid ? `&gid=${parsed.gid}` : ''
        }`,
        `https://docs.google.com/spreadsheets/d/${parsed.spreadsheetId}/export?format=csv${
          parsed.gid ? `&gid=${parsed.gid}` : ''
        }`,
      ];

  let lastErr = '';
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const text = await res.text();
      const head = text.trimStart().slice(0, 80).toLowerCase();
      if (head.startsWith('<!doctype') || head.startsWith('<html')) {
        lastErr = 'Sheet chưa bật chia sẻ công khai ("Anyone with the link")';
        continue;
      }
      const rows = parseCsvWithXlsx(text);
      if (rows.length > 0) {
        return rows;
      }
      lastErr = 'Sheet trống hoặc không có dữ liệu';
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(
    `Không tải được dữ liệu Google Sheets (${lastErr || 'Lỗi mạng'}). Hãy bật chia sẻ "Anyone with the link" (Xem) hoặc copy-paste trực tiếp ô từ Sheets.`
  );
}
