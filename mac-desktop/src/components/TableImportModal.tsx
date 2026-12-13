import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Check,
  FileSpreadsheet,
  Link2,
  Plus,
  Sigma,
  Table as TableIcon,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { fetchGoogleSheetTable } from '../utils/googleSheetImport';
import {
  appendTotalColumn,
  appendTotalRow,
  cellKey,
  colIndexToLabel,
  commitTableCell,
  extractTableFromWorksheet,
  FormulaMap,
  normalizeTableRows,
  recalculateTable,
  shiftFormulasOnDeleteCol,
  shiftFormulasOnDeleteRow,
} from '../utils/formulaTable';

export function normalizeRows(raw: string[][]): string[][] {
  return normalizeTableRows(raw);
}

export function parsePastedExcelText(text: string): string[][] {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l, idx, arr) => idx < arr.length - 1 || l.trim().length > 0);
  if (lines.length === 0) return [];
  const parsed = lines.map((line) => line.split('\t'));
  return normalizeRows(parsed);
}

interface ModalGridCellProps {
  displayValue: string;
  formula?: string;
  isHeader: boolean;
  onCommit: (rawInput: string) => void;
}

const ModalGridCell: React.FC<ModalGridCellProps> = ({
  displayValue,
  formula,
  isHeader,
  onCommit,
}) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const cancelRef = useRef(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(displayValue);

  const shownText = editing ? draft : displayValue;
  const isError =
    displayValue === '#ERR!' ||
    displayValue === '#DIV/0!' ||
    displayValue === '#CYCLE!' ||
    displayValue === '#REF!';

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [shownText]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={shownText}
      title={formula ? `${formula} → ${displayValue}` : undefined}
      onFocus={() => {
        cancelRef.current = false;
        setDraft(formula ?? displayValue);
        setEditing(true);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelRef.current = true;
          setDraft(formula ?? displayValue);
          setEditing(false);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (cancelRef.current) {
          cancelRef.current = false;
          setEditing(false);
          return;
        }
        const initial = formula ?? displayValue;
        setEditing(false);
        if (draft !== initial) {
          onCommit(draft);
        }
      }}
      className={`block w-full min-w-[96px] resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent px-2 py-1 text-xs leading-snug focus:bg-blue-50/60 focus:outline-none ${
        isHeader ? 'font-bold text-slate-900' : ''
      } ${
        !editing && isError
          ? 'bg-rose-50/70 font-semibold text-rose-600'
          : !editing && formula
          ? 'bg-emerald-50/50 font-semibold text-emerald-900'
          : 'text-slate-800'
      }`}
    />
  );
};

interface TableImportModalProps {
  onCancel: () => void;
  onSave: (title: string, rows: string[][], formulas?: FormulaMap) => Promise<void> | void;
}

export const TableImportModal: React.FC<TableImportModalProps> = ({ onCancel, onSave }) => {
  const [title, setTitle] = useState('Standard Table');
  const [rows, setRows] = useState<string[][]>(() =>
    normalizeRows([
      ['Parameter', 'Target', 'Actual'],
      ['Temperature (°C)', '112', ''],
      ['Pressure (bar)', '1.8', ''],
    ])
  );
  const [formulas, setFormulas] = useState<FormulaMap>({});
  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState<string>('');
  const [pasteBox, setPasteBox] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [colWidths, setColWidths] = useState<number[]>([180, 140, 140]);
  const dragRef = useRef<{ colIdx: number; startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const colCount = Math.max(1, ...rows.map((r) => r.length));
    setColWidths((prev) => {
      if (prev.length === colCount) return prev;
      return Array.from({ length: colCount }, (_, i) => {
        if (prev[i]) return prev[i];
        const maxLen = rows.reduce((m, r) => Math.max(m, String(r[i] ?? '').length), 6);
        return Math.min(280, Math.max(110, maxLen * 7 + 26));
      });
    });
  }, [rows]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const nextWidth = Math.max(80, Math.min(600, drag.startWidth + (e.clientX - drag.startX)));
      setColWidths((prev) => prev.map((w, i) => (i === drag.colIdx ? nextWidth : w)));
    };
    const onMouseUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const applyWorkbookSheet = (wb: XLSX.WorkBook, sheetName: string) => {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) return;
    const extracted = extractTableFromWorksheet(sheet);
    setRows(extracted.rows);
    setFormulas(extracted.formulas);
    setSelectedSheet(sheetName);
  };

  const handleImportGoogleSheet = async () => {
    if (!sheetUrl.trim() || loadingSheet) return;
    setLoadingSheet(true);
    setSheetError(null);
    try {
      const imported = await fetchGoogleSheetTable(sheetUrl);
      const calc = recalculateTable(imported.rows, imported.formulas);
      setRows(calc.rows);
      setFormulas(calc.formulas);
      if (imported.workbook && imported.sheetNames && imported.sheetNames.length > 0) {
        setWorkbook(imported.workbook);
        setSheetNames(imported.sheetNames);
        setSelectedSheet(imported.sheetNames[0]);
      } else {
        setWorkbook(null);
        setSheetNames([]);
        setSelectedSheet('');
      }
      if (imported.title && title === 'Standard Table') {
        setTitle(imported.title);
      }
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
      const firstSheet = wb.SheetNames[0];
      if (!firstSheet) return;
      setWorkbook(wb);
      setSheetNames(wb.SheetNames);
      applyWorkbookSheet(wb, firstSheet);
      if (title === 'Standard Table') {
        setTitle(file.name.replace(/\.(xlsx|xls|csv)$/i, ''));
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleApplyPaste = (text: string) => {
    setPasteBox(text);
    const parsed = parsePastedExcelText(text);
    if (parsed.length > 0) {
      const calc = recalculateTable(parsed, {});
      setRows(calc.rows);
      setFormulas(calc.formulas);
      setWorkbook(null);
      setSheetNames([]);
      setSelectedSheet('');
    }
  };

  const updateCell = (rIdx: number, cIdx: number, rawInput: string) => {
    const next = commitTableCell(rows, formulas, rIdx, cIdx, rawInput);
    setRows(next.rows);
    setFormulas(next.formulas);
  };

  const addRow = () => {
    const cols = rows[0]?.length || 3;
    setRows((prev) => [...prev, Array(cols).fill('')]);
  };

  const addCol = () => {
    setRows((prev) => prev.map((r, idx) => [...r, idx === 0 ? `Col ${r.length + 1}` : '']));
  };

  const removeRow = (rIdx: number) => {
    if (rows.length <= 1) return;
    const nextRows = rows.filter((_, i) => i !== rIdx);
    const shifted = shiftFormulasOnDeleteRow(formulas, rIdx);
    const calc = recalculateTable(nextRows, shifted);
    setRows(calc.rows);
    setFormulas(calc.formulas);
  };

  const removeCol = (cIdx: number) => {
    if ((rows[0]?.length || 0) <= 1) return;
    const nextRows = rows.map((r) => r.filter((_, i) => i !== cIdx));
    const shifted = shiftFormulasOnDeleteCol(formulas, cIdx);
    const calc = recalculateTable(nextRows, shifted);
    setRows(calc.rows);
    setFormulas(calc.formulas);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const calc = recalculateTable(rows, formulas);
      await onSave(
        title,
        calc.rows,
        Object.keys(calc.formulas).length > 0 ? calc.formulas : undefined
      );
    } finally {
      setSaving(false);
    }
  };

  const formulaCount = Object.keys(formulas).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-6 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-bold">Add Excel / Formula Table</h3>
            {formulaCount > 0 && (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                {formulaCount} fx
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 border-b border-slate-200 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Table title..."
              className="min-w-[180px] flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-900 focus:border-amber-500 focus:outline-none"
            />
            {workbook && sheetNames.length > 1 && (
              <select
                value={selectedSheet}
                onChange={(e) => applyWorkbookSheet(workbook, e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:outline-none"
                title="Chọn tab (sheet)"
              >
                {sheetNames.map((name) => (
                  <option key={name} value={name}>
                    Sheet: {name}
                  </option>
                ))}
              </select>
            )}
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
              className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
            >
              <Upload className="h-3.5 w-3.5" />
              Import .xlsx / .csv
            </button>
            <button
              type="button"
              onClick={addRow}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <Plus className="h-3.5 w-3.5" /> Row
            </button>
            <button
              type="button"
              onClick={addCol}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <Plus className="h-3.5 w-3.5" /> Col
            </button>
            <button
              type="button"
              onClick={() => {
                const next = appendTotalColumn(rows, formulas, 'SUM');
                setRows(next.rows);
                setFormulas(next.formulas);
              }}
              title="Thêm cột Tổng (SUM)"
              className="flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
            >
              <Sigma className="h-3.5 w-3.5" /> Col
            </button>
            <button
              type="button"
              onClick={() => {
                const next = appendTotalRow(rows, formulas, 'SUM');
                setRows(next.rows);
                setFormulas(next.formulas);
              }}
              title="Thêm dòng Tổng (SUM)"
              className="flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
            >
              <Sigma className="h-3.5 w-3.5" /> Row
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <Link2 className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="url"
                value={sheetUrl}
                onChange={(e) => {
                  setSheetUrl(e.target.value);
                  if (sheetError) setSheetError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleImportGoogleSheet();
                  }
                }}
                placeholder="Paste Google Sheets link (hỗ trợ cả Sheet riêng tư nếu đã đăng nhập Drive)..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={!sheetUrl.trim() || loadingSheet}
              onClick={() => void handleImportGoogleSheet()}
              className="flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
            >
              {loadingSheet ? 'Loading...' : 'Load Google Sheet'}
            </button>
          </div>
          {sheetError && <p className="text-[11px] font-medium text-rose-600">{sheetError}</p>}

          <textarea
            rows={2}
            value={pasteBox}
            onChange={(e) => handleApplyPaste(e.target.value)}
            placeholder="Or copy cells directly from Excel / Google Sheets and paste (Cmd+V) here..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
          />
        </div>

        {/* Editable Grid Preview */}
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <table
            style={{
              width: `${34 + colWidths.reduce((s, w) => s + w, 0)}px`,
              tableLayout: 'fixed',
            }}
            className="border-collapse text-xs"
          >
            <colgroup>
              <col style={{ width: '34px' }} />
              {colWidths.map((w, idx) => (
                <col key={idx} style={{ width: `${w}px` }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="w-8 border border-slate-200 bg-slate-100 p-1 text-center font-mono text-[10px] text-slate-400">
                  #
                </th>
                {(rows[0] || []).map((_, cIdx) => (
                  <th key={cIdx} className="relative border border-slate-200 bg-slate-100 p-1 text-center">
                    <button
                      type="button"
                      onClick={() => removeCol(cIdx)}
                      className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-slate-500 hover:text-rose-600"
                      title="Remove column"
                    >
                      {colIndexToLabel(cIdx)} <Trash2 className="h-2.5 w-2.5" />
                    </button>
                    <div
                      onMouseDown={(e) => {
                        e.preventDefault();
                        dragRef.current = {
                          colIdx: cIdx,
                          startX: e.clientX,
                          startWidth: colWidths[cIdx] ?? 140,
                        };
                        document.body.style.cursor = 'col-resize';
                      }}
                      title="Drag to resize column width"
                      className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize bg-transparent transition hover:bg-amber-400/80"
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx === 0 ? 'bg-amber-50/70 font-bold' : 'bg-white'}>
                  <td className="border border-slate-200 bg-slate-50 p-1 text-center font-mono">
                    <button
                      type="button"
                      onClick={() => removeRow(rIdx)}
                      className="text-[10px] text-slate-500 hover:text-rose-600"
                      title="Remove row"
                    >
                      {rIdx + 1}
                    </button>
                  </td>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="min-w-[96px] max-w-[260px] border border-slate-300 p-0 align-top">
                      <ModalGridCell
                        displayValue={cell}
                        formula={formulas[cellKey(rIdx, cIdx)]}
                        isHeader={rIdx === 0}
                        onCommit={(val) => updateCell(rIdx, cIdx, val)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-3">
          <span className="flex items-center gap-1.5 text-xs text-slate-500">
            <TableIcon className="h-3.5 w-3.5" />
            Hỗ trợ công thức trực tiếp: =SUM(D3:L3), =AVERAGE(...), =IF(...), +, -, *, /
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg bg-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-bold text-white hover:bg-amber-600 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Table to Note'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
