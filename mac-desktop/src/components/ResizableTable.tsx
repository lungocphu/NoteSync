import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, CornerDownLeft, FunctionSquare } from 'lucide-react';
import {
  cellKey,
  cellRef,
  colIndexToLabel,
  FormulaMap,
  parseNumericValue,
} from '../utils/formulaTable';

interface ResizableTableProps {
  tableId: string;
  rows: string[][];
  formulas?: FormulaMap | null;
  showGridCoords?: boolean;
  onCommitCell: (rIdx: number, cIdx: number, next: string) => void;
}

interface SpreadsheetCellProps {
  displayValue: string;
  formula?: string;
  isHeader: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onCommit: (rawInput: string) => void;
}

const SpreadsheetCell: React.FC<SpreadsheetCellProps> = ({
  displayValue,
  formula,
  isHeader,
  isSelected,
  onSelect,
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
  const isFormula = Boolean(formula);
  const isNumericDisplay =
    !isHeader &&
    !editing &&
    (isFormula ||
      (parseNumericValue(displayValue) != null &&
        !/^\d{7,}$/.test(displayValue.trim()) &&
        !/^0\d+$/.test(displayValue.trim())));

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [shownText]);

  return (
    <div
      className={`relative h-full w-full ${
        isSelected ? 'ring-1 ring-inset ring-amber-500 bg-amber-50/35' : ''
      } ${
        !editing && isError
          ? 'bg-rose-50/75'
          : !editing && isFormula
          ? 'bg-emerald-50/45'
          : ''
      }`}
      title={formula ? `${formula} → ${displayValue}` : undefined}
    >
      {isFormula && !editing && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute top-0 right-0 h-0 w-0 border-t-[5px] border-l-[5px] border-l-transparent ${
            isError ? 'border-t-rose-500' : 'border-t-emerald-500'
          }`}
        />
      )}
      <textarea
        ref={ref}
        rows={1}
        value={shownText}
        onFocus={() => {
          cancelRef.current = false;
          setDraft(formula ?? displayValue);
          setEditing(true);
          onSelect();
        }}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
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
        className={`block w-full resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent px-2 py-1 text-[11px] leading-snug focus:bg-blue-50/50 focus:outline-none ${
          isHeader ? 'font-bold text-slate-900' : ''
        } ${
          !editing && isError
            ? 'font-semibold text-rose-600'
            : !editing && isFormula
            ? 'font-semibold text-emerald-900'
            : 'text-slate-800'
        } ${isNumericDisplay ? 'text-right tabular-nums' : 'text-left'}`}
      />
    </div>
  );
};

function estimateInitialWidths(rows: string[][]): number[] {
  const colCount = Math.max(1, ...rows.map((r) => r.length));
  return Array.from({ length: colCount }, (_, cIdx) => {
    const maxLen = rows.reduce((max, r) => {
      const len = String(r[cIdx] ?? '').length;
      return Math.max(max, len);
    }, 6);
    return Math.min(280, Math.max(96, maxLen * 7 + 26));
  });
}

function loadStoredWidths(storageKey: string): number[] | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((n) => typeof n === 'number') ? parsed : null;
  } catch {
    return null;
  }
}

export const ResizableTable: React.FC<ResizableTableProps> = ({
  tableId,
  rows,
  formulas,
  showGridCoords = false,
  onCommitCell,
}) => {
  const storageKey = `notesync_col_widths_${tableId}`;
  const colCount = useMemo(() => Math.max(1, ...rows.map((r) => r.length)), [rows]);

  const [colWidths, setColWidths] = useState<number[]>(() => {
    const stored = loadStoredWidths(storageKey);
    if (stored && stored.length === colCount) return stored;
    return estimateInitialWidths(rows);
  });

  const [activeCell, setActiveCell] = useState<{ r: number; c: number } | null>(null);
  const [fxDraft, setFxDraft] = useState('');
  const fxInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!activeCell) {
      setFxDraft('');
      return;
    }
    const { r, c } = activeCell;
    const key = cellKey(r, c);
    const val = formulas?.[key] ?? rows[r]?.[c] ?? '';
    setFxDraft(val);
  }, [activeCell, rows, formulas]);

  useEffect(() => {
    setColWidths((prev) => {
      if (prev.length === colCount) return prev;
      const estimated = estimateInitialWidths(rows);
      return Array.from({ length: colCount }, (_, i) => prev[i] ?? estimated[i] ?? 130);
    });
  }, [colCount, rows]);

  useEffect(() => {
    const stored = loadStoredWidths(storageKey);
    if (stored && stored.length === colCount) {
      setColWidths(stored);
    } else {
      setColWidths(estimateInitialWidths(rows));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const dragRef = useRef<{ colIdx: number; startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = e.clientX - drag.startX;
      const nextWidth = Math.max(72, Math.min(640, drag.startWidth + delta));
      setColWidths((prev) => prev.map((w, i) => (i === drag.colIdx ? nextWidth : w)));
    };

    const onMouseUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      document.body.style.cursor = '';
      setColWidths((current) => {
        try {
          localStorage.setItem(storageKey, JSON.stringify(current));
        } catch {
          // ignore storage errors
        }
        return current;
      });
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [storageKey]);

  const totalWidth = (showGridCoords ? 34 : 0) + colWidths.reduce((sum, w) => sum + w, 0);

  const commitFxBar = () => {
    if (!activeCell) return;
    const { r, c } = activeCell;
    const current = formulas?.[cellKey(r, c)] ?? rows[r]?.[c] ?? '';
    if (fxDraft !== current) {
      onCommitCell(r, c, fxDraft);
    }
  };

  const insertSnippet = (snippet: string) => {
    if (!activeCell) {
      const defaultRow = rows.length > 1 ? 1 : 0;
      const defaultCol = Math.max(0, colCount - 1);
      setActiveCell({ r: defaultRow, c: defaultCol });
    }
    setFxDraft(snippet);
    setTimeout(() => fxInputRef.current?.focus(), 0);
  };

  const showFormulaBar = showGridCoords || activeCell !== null;

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      {showFormulaBar && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5">
          <span className="min-w-[38px] rounded border border-slate-200 bg-white px-1.5 py-0.5 text-center font-mono text-[10px] font-bold text-slate-700">
            {activeCell ? cellRef(activeCell.r, activeCell.c) : 'fx'}
          </span>
          <FunctionSquare className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <input
            ref={fxInputRef}
            type="text"
            value={fxDraft}
            disabled={!activeCell}
            onChange={(e) => setFxDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitFxBar();
              } else if (e.key === 'Escape' && activeCell) {
                e.preventDefault();
                setFxDraft(
                  formulas?.[cellKey(activeCell.r, activeCell.c)] ??
                    rows[activeCell.r]?.[activeCell.c] ??
                    ''
                );
              }
            }}
            placeholder={
              activeCell
                ? 'Nhập giá trị hoặc công thức, vd: =SUM(D3:L3)'
                : 'Bấm vào ô bất kỳ để xem / sửa công thức...'
            }
            className="min-w-[180px] flex-1 rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-800 placeholder:font-sans placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
          />
          {activeCell && (
            <button
              type="button"
              onClick={commitFxBar}
              className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100"
              title="Apply formula (Enter)"
            >
              <Check className="h-3 w-3" />
              <CornerDownLeft className="h-2.5 w-2.5" />
            </button>
          )}
          {showGridCoords && (
            <div className="hidden items-center gap-1 sm:flex">
              {['=SUM(', '=AVERAGE(', '=IF('].map((fn) => (
                <button
                  key={fn}
                  type="button"
                  onClick={() => insertSnippet(fn)}
                  className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700"
                >
                  {fn.slice(1, -1)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="overflow-x-auto">
        <table
          style={{ width: `${totalWidth}px`, tableLayout: 'fixed' }}
          className="border-collapse text-[11px]"
        >
          <colgroup>
            {showGridCoords && <col style={{ width: '34px' }} />}
            {colWidths.map((w, idx) => (
              <col key={idx} style={{ width: `${w}px` }} />
            ))}
          </colgroup>
          {showGridCoords && (
            <thead>
              <tr className="bg-slate-100/90">
                <th className="border border-slate-200 p-1 text-center font-mono text-[10px] font-semibold text-slate-400">
                  #
                </th>
                {colWidths.map((_, cIdx) => (
                  <th
                    key={cIdx}
                    className={`relative border border-slate-200 px-1 py-0.5 text-center font-mono text-[10px] font-bold ${
                      activeCell?.c === cIdx
                        ? 'bg-amber-100/70 text-amber-800'
                        : 'text-slate-500'
                    }`}
                  >
                    {colIndexToLabel(cIdx)}
                    <div
                      onMouseDown={(e) => {
                        e.preventDefault();
                        dragRef.current = {
                          colIdx: cIdx,
                          startX: e.clientX,
                          startWidth: colWidths[cIdx] ?? 130,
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
          )}
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className={rIdx === 0 ? 'bg-amber-50/80 font-bold' : 'bg-white'}>
                {showGridCoords && (
                  <td
                    className={`border border-slate-200 px-1 py-1 text-center font-mono text-[10px] select-none ${
                      activeCell?.r === rIdx
                        ? 'bg-amber-100/70 font-bold text-amber-800'
                        : 'bg-slate-50 text-slate-400'
                    }`}
                  >
                    {rIdx + 1}
                  </td>
                )}
                {row.map((cell, cIdx) => {
                  const key = cellKey(rIdx, cIdx);
                  return (
                    <td
                      key={cIdx}
                      className="relative border border-slate-200 p-0 align-top"
                    >
                      <SpreadsheetCell
                        displayValue={cell}
                        formula={formulas?.[key]}
                        isHeader={rIdx === 0}
                        isSelected={activeCell?.r === rIdx && activeCell?.c === cIdx}
                        onSelect={() => setActiveCell({ r: rIdx, c: cIdx })}
                        onCommit={(rawInput) => onCommitCell(rIdx, cIdx, rawInput)}
                      />
                      {rIdx === 0 && (
                        <div
                          onMouseDown={(e) => {
                            e.preventDefault();
                            dragRef.current = {
                              colIdx: cIdx,
                              startX: e.clientX,
                              startWidth: colWidths[cIdx] ?? 130,
                            };
                            document.body.style.cursor = 'col-resize';
                          }}
                          title="Drag to resize column width"
                          className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize bg-transparent transition hover:bg-amber-400/80"
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
