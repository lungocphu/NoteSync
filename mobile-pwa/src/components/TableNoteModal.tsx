import React, { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { Check, FileSpreadsheet, Link2, Plus, Trash2, Upload, X } from 'lucide-react';
import { AutoGrowCell } from './AutoGrowCell';
import { fetchGoogleSheetRows } from '../utils/googleSheetImport';

function normalizeRows(raw: string[][]): string[][] {
  if (raw.length === 0) {
    return [
      ['Parameter', 'Standard', 'Actual'],
      ['', '', ''],
    ];
  }
  const maxCols = Math.max(1, ...raw.map((r) => r.length));
  return raw.map((r) => {
    const row = [...r];
    while (row.length < maxCols) row.push('');
    return row.map((c) => String(c ?? ''));
  });
}

interface TableNoteModalProps {
  onCancel: () => void;
  onSave: (title: string, rows: string[][]) => Promise<void> | void;
}

export const TableNoteModal: React.FC<TableNoteModalProps> = ({ onCancel, onSave }) => {
  const [title, setTitle] = useState('Standard Table');
  const [rows, setRows] = useState<string[][]>(() =>
    normalizeRows([
      ['Parameter', 'Target', 'Actual'],
      ['Temp (°C)', '112', ''],
      ['Pressure (bar)', '1.8', ''],
    ])
  );
  const [pasteBox, setPasteBox] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const handleImportGoogleSheet = async () => {
    if (!sheetUrl.trim() || loadingSheet) return;
    setLoadingSheet(true);
    setSheetError(null);
    try {
      const parsed = await fetchGoogleSheetRows(sheetUrl);
      setRows(normalizeRows(parsed));
    } catch (err) {
      setSheetError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingSheet(false);
    }
  };

  const handleExcelFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const first = wb.SheetNames[0];
      if (!first) return;
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[first], {
        header: 1,
        defval: '',
      });
      const parsed = aoa.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : []));
      if (parsed.length > 0) {
        setRows(normalizeRows(parsed));
        if (title === 'Standard Table') {
          setTitle(file.name.replace(/\.(xlsx|xls|csv)$/i, ''));
        }
      }
    } finally {
      e.target.value = '';
    }
  };

  const handlePaste = (text: string) => {
    setPasteBox(text);
    const lines = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .filter((l, i, arr) => i < arr.length - 1 || l.trim().length > 0);
    if (lines.length > 0) {
      setRows(normalizeRows(lines.map((l) => l.split('\t'))));
    }
  };

  const updateCell = (rIdx: number, cIdx: number, val: string) => {
    setRows((prev) =>
      prev.map((row, ri) => (ri === rIdx ? row.map((c, ci) => (ci === cIdx ? val : c)) : row))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onSave(title, rows);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/45 p-3 pt-4 backdrop-blur-xs sm:items-center sm:p-4">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-bold">Excel / Standard Table</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2 border-b border-slate-200 p-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Table title..."
              className="min-w-[140px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 focus:border-amber-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleExcelFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex items-center gap-1 rounded-xl border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-700"
            >
              <Upload className="h-3.5 w-3.5" />
              .xlsx/.csv
            </button>
            <button
              type="button"
              onClick={() =>
                setRows((prev) => [...prev, Array(prev[0]?.length || 3).fill('')])
              }
              className="flex items-center gap-0.5 rounded-xl bg-slate-100 px-2 py-1.5 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Plus className="h-3.5 w-3.5" /> Row
            </button>
            <button
              type="button"
              onClick={() =>
                setRows((prev) => prev.map((r, i) => [...r, i === 0 ? `C${r.length + 1}` : '']))
              }
              className="flex items-center gap-0.5 rounded-xl bg-slate-100 px-2 py-1.5 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Plus className="h-3.5 w-3.5" /> Col
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Link2 className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="url"
                value={sheetUrl}
                onChange={(e) => {
                  setSheetUrl(e.target.value);
                  if (sheetError) setSheetError(null);
                }}
                placeholder="Paste Google Sheets link..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200"
              />
            </div>
            <button
              type="button"
              disabled={!sheetUrl.trim() || loadingSheet}
              onClick={() => void handleImportGoogleSheet()}
              className="shrink-0 rounded-xl border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-700 disabled:opacity-50"
            >
              {loadingSheet ? 'Loading...' : 'Load Sheet'}
            </button>
          </div>
          {sheetError && <p className="text-[11px] font-medium text-rose-600">{sheetError}</p>}

          <textarea
            rows={1}
            value={pasteBox}
            onChange={(e) => handlePaste(e.target.value)}
            placeholder="Or paste cells copied from Excel / Google Sheets..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 focus:border-amber-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          <table className="w-full border-collapse text-xs">
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx === 0 ? 'bg-amber-50 font-bold dark:bg-amber-500/15' : ''}>
                  <td className="w-6 border border-slate-200 bg-slate-50 text-center dark:border-slate-700 dark:bg-slate-800">
                    {rows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setRows((prev) => prev.filter((_, i) => i !== rIdx))}
                        className="p-0.5 text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </td>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="min-w-[110px] max-w-[260px] border border-slate-300 p-0 align-top dark:border-slate-700"
                    >
                      <AutoGrowCell
                        value={cell}
                        onChange={(val) => updateCell(rIdx, cIdx, val)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl bg-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Table'}
          </button>
        </div>
      </form>
    </div>
  );
};
