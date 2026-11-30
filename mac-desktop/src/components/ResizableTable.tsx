import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AutoGrowCell } from './AutoGrowCell';

interface ResizableTableProps {
  tableId: string;
  rows: string[][];
  onCommitCell: (rIdx: number, cIdx: number, next: string) => void;
}

function estimateInitialWidths(rows: string[][]): number[] {
  const colCount = Math.max(1, ...(rows.map((r) => r.length)));
  return Array.from({ length: colCount }, (_, cIdx) => {
    const maxLen = rows.reduce((max, r) => {
      const len = String(r[cIdx] ?? '').length;
      return Math.max(max, len);
    }, 6);
    return Math.min(280, Math.max(100, maxLen * 7 + 26));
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
  onCommitCell,
}) => {
  const storageKey = `notesync_col_widths_${tableId}`;
  const colCount = useMemo(() => Math.max(1, ...rows.map((r) => r.length)), [rows]);

  const [colWidths, setColWidths] = useState<number[]>(() => {
    const stored = loadStoredWidths(storageKey);
    if (stored && stored.length === colCount) return stored;
    return estimateInitialWidths(rows);
  });

  // Sync column count when +Col is clicked or table changes
  useEffect(() => {
    setColWidths((prev) => {
      if (prev.length === colCount) return prev;
      const estimated = estimateInitialWidths(rows);
      return Array.from({ length: colCount }, (_, i) => prev[i] ?? estimated[i] ?? 130);
    });
  }, [colCount, rows]);

  // Reload if switching to a different table entry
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

  const totalWidth = colWidths.reduce((sum, w) => sum + w, 0);

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table
        style={{ width: `${totalWidth}px`, tableLayout: 'fixed' }}
        className="border-collapse text-[11px]"
      >
        <colgroup>
          {colWidths.map((w, idx) => (
            <col key={idx} style={{ width: `${w}px` }} />
          ))}
        </colgroup>
        <tbody>
          {rows.map((row, rIdx) => (
            <tr key={rIdx} className={rIdx === 0 ? 'bg-amber-50/80 font-bold' : 'bg-white'}>
              {row.map((cell, cIdx) => (
                <td
                  key={cIdx}
                  className="relative border border-slate-200 p-0 align-top"
                >
                  <AutoGrowCell
                    value={cell}
                    onBlurCommit={(next) => onCommitCell(rIdx, cIdx, next)}
                    className="text-[11px] text-slate-800"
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
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
