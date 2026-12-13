export function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function slugifyFilename(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'notesync-report'
  );
}

export function buildStandaloneA4Html(opts: {
  title: string;
  accentColor?: string;
  sheetsHtml: string[];
}): string {
  const accent = opts.accentColor || '#2563EB';
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(opts.title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: A4 landscape;
      margin: 10mm;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      background: #f1f5f9;
      color: #0f172a;
      font-family: 'Inter', 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .tabular-nums { font-variant-numeric: tabular-nums; }
    .toolbar {
      max-width: 297mm;
      margin: 0 auto 14px auto;
      padding: 10px 16px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      box-shadow: 0 2px 8px rgba(15,23,42,0.06);
    }
    .toolbar h1 { margin: 0; font-size: 14px; font-weight: 700; color: #0f172a; }
    .toolbar button {
      background: ${accent};
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .a4-sheet {
      width: 277mm;
      min-height: 190mm;
      margin: 0 auto 18px auto;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      box-shadow: 0 4px 18px rgba(15,23,42,0.06);
      page-break-after: always;
      break-after: page;
    }
    .a4-sheet:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .a4-header {
      border-bottom: 2px solid ${accent};
      padding-bottom: 8px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .a4-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .a4-grid {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      gap: 10px;
      align-items: start;
    }
    .a4-card {
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 8px 10px;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .a4-card h3 {
      margin: 0 0 6px 0;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: #1e293b;
      border-left: 3px solid ${accent};
      padding-left: 6px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      break-inside: avoid;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 4px 6px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #f8fafc;
      font-weight: 700;
      color: #334155;
    }
    .badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
    }
    .badge-pass, .badge-ok, .badge-resolved { background: #dcfce7; color: #166534; }
    .badge-fail, .badge-ng, .badge-open { background: #fee2e2; color: #991b1b; }
    .badge-warn, .badge-pending, .badge-monitoring { background: #fef3c7; color: #92400e; }
    .badge-info { background: #e0f2fe; color: #075985; }
    .a4-footer {
      border-top: 1px solid #e2e8f0;
      padding-top: 6px;
      margin-top: 10px;
      display: flex;
      justify-content: space-between;
      font-size: 9.5px;
      color: #64748b;
      font-variant-numeric: tabular-nums;
    }
    .img-grid {
      display: grid;
      gap: 8px;
    }
    .img-card {
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 5px;
      background: #f8fafc;
      break-inside: avoid;
    }
    .img-card img {
      width: 100%;
      height: 125px;
      object-fit: contain;
      background: #ffffff;
      border-radius: 4px;
      display: block;
    }
    .img-cap {
      margin-top: 4px;
      font-size: 9.5px;
      color: #334155;
      line-height: 1.3;
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .toolbar { display: none !important; }
      .a4-sheet {
        width: 100%;
        min-height: 186mm;
        margin: 0;
        border: none;
        box-shadow: none;
        padding: 0;
      }
      * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <h1>${escapeHtml(opts.title)} — A4 Landscape</h1>
    <button onclick="window.print()">Print / Save as PDF (A4 Landscape)</button>
  </div>
  ${opts.sheetsHtml.join('\n')}
</body>
</html>`;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/html;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
