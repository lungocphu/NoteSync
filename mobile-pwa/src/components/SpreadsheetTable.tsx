import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, FunctionSquare } from 'lucide-react';
import {
  cellKey,
  cellRef,
  colIndexToLabel,
  FormulaMap,
  parseNumericValue,
} from '../utils/formulaTable';

interface SpreadsheetTableProps {
  rows: string[][];
  formulas?: FormulaMap | null;
  showGridCoords?: boolean;
  onCommitCell: (rIdx: number, cIdx: number, rawInput: string) => void;
}

interface MobileSpreadsheetCellProps {
  displayValue: string;
  formula?: string;
  isHeader: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onCommit: (rawInput: string) => void;
}

const MobileSpreadsheetCell: React.FC<MobileSpreadsheetCellProps> = ({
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
        isSelected ? 'ring-1 ring-inset ring-amber-500 bg-amber-50/40' : ''
      } ${
        !editing && isError
          ? 'bg-rose-50/75'
          : !editing && isFormula
          ? 'bg-emerald-50/45'
          : ''
      }`}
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
        className={`block w-full min-w-[92px] resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent px-2 py-1.5 text-xs leading-snug focus:bg-blue-50/50 focus:outline-none ${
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

export const SpreadsheetTable: React.FC<SpreadsheetTableProps> = ({
  rows,
  formulas,
  showGridCoords = false,
  onCommitCell,
}) => {
  const [activeCell, setActiveCell] = useState<{ r: number; c: number } | null>(null);
  const [fxDraft, setFxDraft] = useState('');
  const fxInputRef = useRef<HTMLInputElement | null>(null);

  const colCount = Math.max(1, ...rows.map((r) => r.length));

  useEffect(() => {
    if (!activeCell) {
      setFxDraft('');
      return;
    }
    const { r, c } = activeCell;
    const key = cellKey(r, c);
    setFxDraft(formulas?.[key] ?? rows[r]?.[c] ?? '');
  }, [activeCell, rows, formulas]);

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
      setActiveCell({ r: rows.length > 1 ? 1 : 0, c: Math.max(0, colCount - 1) });
    }
    setFxDraft(snippet);
    setTimeout(() => fxInputRef.current?.focus(), 0);
  };

  const showFormulaBar = showGridCoords || activeCell !== null;

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      {showFormulaBar && (
        <div className="space-y-1.5 border-b border-slate-200 bg-slate-50 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <span className="min-w-[36px] rounded-md border border-slate-200 bg-white px-1.5 py-1 text-center font-mono text-[11px] font-bold text-slate-700">
              {activeCell ? cellRef(activeCell.r, activeCell.c) : 'fx'}
            </span>
            <FunctionSquare className="h-4 w-4 shrink-0 text-emerald-600" />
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
                activeCell ? 'Nhập số hoặc =SUM(D3:L3)...' : 'Chạm vào ô để sửa công thức...'
              }
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-800 placeholder:font-sans placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
            />
            {activeCell && (
              <button
                type="button"
                onClick={commitFxBar}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 active:bg-emerald-100"
              >
                <Check className="h-3.5 w-3.5" /> Apply
              </button>
            )}
          </div>
          {showGridCoords && (
            <div className="flex flex-wrap items-center gap-1">
              {['=SUM(', '=AVERAGE(', '=IF('].map((fn) => (
                <button
                  key={fn}
                  type="button"
                  onClick={() => insertSnippet(fn)}
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600 active:bg-emerald-50"
                >
                  {fn.slice(1, -1)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          {showGridCoords && (
            <thead>
              <tr className="bg-slate-100">
                <th className="w-7 border border-slate-200 p-1 text-center font-mono text-[10px] font-semibold text-slate-400">
                  #
                </th>
                {Array.from({ length: colCount }, (_, cIdx) => (
                  <th
                    key={cIdx}
                    className={`border border-slate-200 px-1 py-0.5 text-center font-mono text-[10px] font-bold ${
                      activeCell?.c === cIdx
                        ? 'bg-amber-100 text-amber-800'
                        : 'text-slate-500'
                    }`}
                  >
                    {colIndexToLabel(cIdx)}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className={rIdx === 0 ? 'bg-amber-50 font-bold' : 'bg-white'}>
                {showGridCoords && (
                  <td
                    className={`w-7 border border-slate-200 px-1 py-1 text-center font-mono text-[10px] select-none ${
                      activeCell?.r === rIdx
                        ? 'bg-amber-100 font-bold text-amber-800'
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
                      className="min-w-[92px] max-w-[260px] border border-slate-200 p-0 align-top"
                    >
                      <MobileSpreadsheetCell
                        displayValue={cell}
                        formula={formulas?.[key]}
                        isHeader={rIdx === 0}
                        isSelected={activeCell?.r === rIdx && activeCell?.c === cIdx}
                        onSelect={() => setActiveCell({ r: rIdx, c: cIdx })}
                        onCommit={(rawInput) => onCommitCell(rIdx, cIdx, rawInput)}
                      />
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
