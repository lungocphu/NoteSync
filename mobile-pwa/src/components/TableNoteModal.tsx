import React, { useLayoutEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Check,
  FileSpreadsheet,
  Link2,
  Plus,
  Sigma,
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

interface ModalCellProps {
  displayValue: string;
  formula?: string;
  isHeader: boolean;
  onCommit: (rawInput: string) => void;
}

const ModalGridCell: React.FC<ModalCellProps> = ({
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
      className={`block w-full min-w-[92px] resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent px-2 py-1.5 text-xs leading-snug focus:bg-blue-50/60 focus:outline-none ${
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

interface TableNoteModalProps {
  onCancel: () => void;
  onSave: (title: string, rows: string[][], formulas?: FormulaMap) => Promise<void> | void;
}

export const TableNoteModal: React.FC<TableNoteModalProps> = ({ onCancel, onSave }) => {
  const [title, setTitle] = useState('Standard Table');
  const [rows, setRows] = useState<string[][]>(() =>
    normalizeTableRows([
      ['Parameter', 'Target', 'Actual'],
      ['Temp (°C)', '112', ''],
      ['Pressure (bar)', '1.8', ''],
    ])
  );
  const [formulas, setFormulas] = useState<FormulaMap>({});
  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [pasteBox, setPasteBox] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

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
      const first = wb.SheetNames[0];
      if (!first) return;
      setWorkbook(wb);
      setSheetNames(wb.SheetNames);
      applyWorkbookSheet(wb, first);
      if (title === 'Standard Table') {
        setTitle(file.name.replace(/\.(xlsx|xls|csv)$/i, ''));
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
      const calc = recalculateTable(
        lines.map((l) => l.split('\t')),
        {}
      );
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
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/45 p-3 pt-4 backdrop-blur-xs sm:items-center sm:p-4">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-bold">Excel / Formula Table</h3>
            {formulaCount > 0 && (
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                {formulaCount} fx
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2 border-b border-slate-200 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Table title..."
              className="min-w-[140px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 focus:border-amber-500 focus:outline-none"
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
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {workbook && sheetNames.length > 1 && (
              <select
                value={selectedSheet}
                onChange={(e) => applyWorkbookSheet(workbook, e.target.value)}
                className="rounded-xl border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:outline-none"
              >
                {sheetNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() =>
                setRows((prev) => [...prev, Array(prev[0]?.length || 3).fill('')])
              }
              className="flex items-center gap-0.5 rounded-xl bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700"
            >
              <Plus className="h-3.5 w-3.5" /> Row
            </button>
            <button
              type="button"
              onClick={() =>
                setRows((prev) => prev.map((r, i) => [...r, i === 0 ? `C${r.length + 1}` : '']))
              }
              className="flex items-center gap-0.5 rounded-xl bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700"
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
              className="flex items-center gap-0.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700"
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
              className="flex items-center gap-0.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700"
            >
              <Sigma className="h-3.5 w-3.5" /> Row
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
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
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
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 focus:border-amber-500 focus:outline-none"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100">
                <th className="w-7 border border-slate-200 p-1 text-center font-mono text-[10px] text-slate-400">
                  #
                </th>
                {(rows[0] || []).map((_, cIdx) => (
                  <th
                    key={cIdx}
                    className="border border-slate-200 p-1 text-center font-mono text-[10px] font-bold text-slate-500"
                  >
                    <button
                      type="button"
                      onClick={() => removeCol(cIdx)}
                      className="inline-flex items-center gap-0.5 hover:text-rose-600"
                    >
                      {colIndexToLabel(cIdx)} <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx === 0 ? 'bg-amber-50 font-bold' : 'bg-white'}>
                  <td className="w-7 border border-slate-200 bg-slate-50 text-center font-mono text-[10px] text-slate-500">
                    {rows.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => removeRow(rIdx)}
                        className="p-0.5 hover:text-rose-500"
                        title="Remove row"
                      >
                        {rIdx + 1}
                      </button>
                    ) : (
                      rIdx + 1
                    )}
                  </td>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="min-w-[92px] max-w-[260px] border border-slate-300 p-0 align-top"
                    >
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

        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
          <span className="text-[11px] text-slate-500">Hỗ trợ =SUM, =AVERAGE, =IF...</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl bg-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Table'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
