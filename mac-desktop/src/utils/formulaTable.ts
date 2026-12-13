import * as XLSX from 'xlsx';
import { save } from '@tauri-apps/plugin-dialog';
import { writeFile } from '@tauri-apps/plugin-fs';

export type FormulaMap = Record<string, string>;

export function colIndexToLabel(colIdx: number): string {
  let n = colIdx + 1;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label || 'A';
}

export function labelToColIndex(label: string): number {
  const clean = label.replace(/\$/g, '').toUpperCase().trim();
  if (!/^[A-Z]+$/.test(clean)) return -1;
  let idx = 0;
  for (let i = 0; i < clean.length; i++) {
    idx = idx * 26 + (clean.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function cellKey(r: number, c: number): string {
  return `${r}:${c}`;
}

export function cellRef(r: number, c: number): string {
  return `${colIndexToLabel(c)}${r + 1}`;
}

export function parseCellRef(ref: string): { r: number; c: number } | null {
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  const c = labelToColIndex(m[1]);
  const r = Number.parseInt(m[2], 10) - 1;
  if (c < 0 || !Number.isFinite(r) || r < 0) return null;
  return { r, c };
}

export function normalizeTableRows(raw: string[][]): string[][] {
  if (raw.length === 0) {
    return [
      ['Parameter', 'Standard', 'Actual'],
      ['', '', ''],
      ['', '', ''],
    ];
  }
  const maxCols = Math.max(1, ...raw.map((r) => r.length));
  return raw.map((r) => {
    const row = [...r];
    while (row.length < maxCols) row.push('');
    return row.map((cell) => String(cell ?? ''));
  });
}

export function formatNumericValue(n: number): string {
  if (!Number.isFinite(n)) return '#DIV/0!';
  const rounded = Number(n.toFixed(6));
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return String(clean);
}

export function parseNumericValue(raw: string | number | boolean | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;

  if (/^[+-]?\d+(?:\.\d+)?%$/.test(s)) {
    const num = Number(s.slice(0, -1));
    return Number.isFinite(num) ? num / 100 : null;
  }

  // Standard or thousand-separated numbers like 1,250.5 or -2,400
  const normalized = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)
    ? s.replace(/,/g, '')
    : s;

  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
    const num = Number(normalized);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

class FormulaEvalError extends Error {
  code: '#ERR!' | '#DIV/0!' | '#CYCLE!';
  constructor(code: '#ERR!' | '#DIV/0!' | '#CYCLE!') {
    super(code);
    this.code = code;
  }
}

type TokenType =
  | 'num'
  | 'str'
  | 'ident'
  | 'cell'
  | 'op'
  | 'cmp'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'colon'
  | 'percent'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
}

function tokenizeFormula(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"') {
      let str = '';
      i++;
      while (i < expr.length) {
        if (expr[i] === '"' && expr[i + 1] === '"') {
          str += '"';
          i += 2;
        } else if (expr[i] === '"') {
          i++;
          break;
        } else {
          str += expr[i++];
        }
      }
      tokens.push({ type: 'str', value: str });
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(expr[i + 1] || ''))) {
      let numStr = '';
      while (i < expr.length && /[\d.]/.test(expr[i])) {
        numStr += expr[i++];
      }
      if ((expr[i] === 'e' || expr[i] === 'E') && /[+-]?\d/.test(expr.slice(i + 1))) {
        numStr += expr[i++];
        if (expr[i] === '+' || expr[i] === '-') numStr += expr[i++];
        while (i < expr.length && /\d/.test(expr[i])) numStr += expr[i++];
      }
      tokens.push({ type: 'num', value: numStr });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let ident = '';
      while (i < expr.length && /[A-Za-z0-9_$]/.test(expr[i])) {
        ident += expr[i++];
      }
      if (parseCellRef(ident)) {
        tokens.push({ type: 'cell', value: ident });
      } else {
        tokens.push({ type: 'ident', value: ident.toUpperCase() });
      }
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>' || two === '!=' || two === '==') {
      tokens.push({ type: 'cmp', value: two });
      i += 2;
      continue;
    }
    if (ch === '=' || ch === '<' || ch === '>') {
      tokens.push({ type: 'cmp', value: ch });
      i++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: ch });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ch });
      i++;
      continue;
    }
    if (ch === ',' || ch === ';') {
      tokens.push({ type: 'comma', value: ',' });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon', value: ch });
      i++;
      continue;
    }
    if (ch === '%') {
      tokens.push({ type: 'percent', value: ch });
      i++;
      continue;
    }
    throw new FormulaEvalError('#ERR!');
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

type Scalar = number | string | boolean;

type AstNode =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'cell'; r: number; c: number }
  | { kind: 'range'; r1: number; c1: number; r2: number; c2: number }
  | { kind: 'unary'; op: string; arg: AstNode }
  | { kind: 'percent'; arg: AstNode }
  | { kind: 'bin'; op: string; left: AstNode; right: AstNode }
  | { kind: 'call'; name: string; args: AstNode[] };

function parseFormulaAst(formula: string): AstNode {
  const body = formula.trim().slice(1).trim();
  if (!body) throw new FormulaEvalError('#ERR!');
  const tokens = tokenizeFormula(body);
  let pos = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseComparison(): AstNode {
    let left = parseAdditive();
    while (peek().type === 'cmp') {
      const op = next().value;
      const right = parseAdditive();
      left = { kind: 'bin', op, left, right };
    }
    return left;
  }

  function parseAdditive(): AstNode {
    let left = parseMultiplicative();
    while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      const right = parseMultiplicative();
      left = { kind: 'bin', op, left, right };
    }
    return left;
  }

  function parseMultiplicative(): AstNode {
    let left = parsePower();
    while (peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = next().value;
      const right = parsePower();
      left = { kind: 'bin', op, left, right };
    }
    return left;
  }

  function parsePower(): AstNode {
    let left = parseUnary();
    while (peek().type === 'op' && peek().value === '^') {
      const op = next().value;
      const right = parseUnary();
      left = { kind: 'bin', op, left, right };
    }
    return left;
  }

  function parseUnary(): AstNode {
    if (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      return { kind: 'unary', op, arg: parseUnary() };
    }
    return parsePostfix();
  }

  function parsePostfix(): AstNode {
    let node = parsePrimary();
    while (peek().type === 'percent') {
      next();
      node = { kind: 'percent', arg: node };
    }
    return node;
  }

  function parsePrimary(): AstNode {
    const tok = peek();
    if (tok.type === 'num') {
      next();
      const n = Number(tok.value);
      if (!Number.isFinite(n)) throw new FormulaEvalError('#ERR!');
      return { kind: 'num', value: n };
    }
    if (tok.type === 'str') {
      next();
      return { kind: 'str', value: tok.value };
    }
    if (tok.type === 'cell') {
      next();
      const start = parseCellRef(tok.value);
      if (!start) throw new FormulaEvalError('#ERR!');
      if (peek().type === 'colon') {
        next();
        const endTok = next();
        if (endTok.type !== 'cell') throw new FormulaEvalError('#ERR!');
        const end = parseCellRef(endTok.value);
        if (!end) throw new FormulaEvalError('#ERR!');
        return {
          kind: 'range',
          r1: Math.min(start.r, end.r),
          c1: Math.min(start.c, end.c),
          r2: Math.max(start.r, end.r),
          c2: Math.max(start.c, end.c),
        };
      }
      return { kind: 'cell', r: start.r, c: start.c };
    }
    if (tok.type === 'ident') {
      next();
      if (peek().type === 'lparen') {
        next();
        const args: AstNode[] = [];
        if (peek().type !== 'rparen') {
          args.push(parseComparison());
          while (peek().type === 'comma') {
            next();
            args.push(parseComparison());
          }
        }
        if (next().type !== 'rparen') throw new FormulaEvalError('#ERR!');
        return { kind: 'call', name: tok.value, args };
      }
      if (tok.value === 'TRUE') return { kind: 'bool', value: true };
      if (tok.value === 'FALSE') return { kind: 'bool', value: false };
      throw new FormulaEvalError('#ERR!');
    }
    if (tok.type === 'lparen') {
      next();
      const inner = parseComparison();
      if (next().type !== 'rparen') throw new FormulaEvalError('#ERR!');
      return inner;
    }
    throw new FormulaEvalError('#ERR!');
  }

  const root = parseComparison();
  if (peek().type !== 'eof') throw new FormulaEvalError('#ERR!');
  return root;
}

function scalarToNumber(v: Scalar, strict = false): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = v.trim();
  if (!s) return strict ? NaN : 0;
  const parsed = parseNumericValue(s);
  if (parsed != null) return parsed;
  if (strict) throw new FormulaEvalError('#ERR!');
  throw new FormulaEvalError('#ERR!');
}

function scalarToBool(v: Scalar): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const u = v.trim().toUpperCase();
  if (u === 'TRUE') return true;
  if (u === 'FALSE' || u === '') return false;
  const n = parseNumericValue(u);
  if (n != null) return n !== 0;
  return true;
}

function roundWithMode(n: number, digits: number, mode: 'nearest' | 'up' | 'down'): number {
  const factor = Math.pow(10, Math.trunc(digits));
  if (!Number.isFinite(factor) || factor === 0) return n;
  const scaled = n * factor;
  if (mode === 'nearest') return Math.round(scaled) / factor;
  if (mode === 'up') return (scaled >= 0 ? Math.ceil(scaled) : Math.floor(scaled)) / factor;
  return (scaled >= 0 ? Math.floor(scaled) : Math.ceil(scaled)) / factor;
}

export function recalculateTable(
  rawRows: string[][],
  rawFormulas?: FormulaMap | null
): { rows: string[][]; formulas: FormulaMap } {
  const baseRows = normalizeTableRows(rawRows);
  const rowCount = baseRows.length;
  const colCount = baseRows[0]?.length || 1;
  const formulas: FormulaMap = {};

  if (rawFormulas) {
    for (const [key, expr] of Object.entries(rawFormulas)) {
      const [rs, cs] = key.split(':');
      const r = Number.parseInt(rs, 10);
      const c = Number.parseInt(cs, 10);
      if (
        Number.isInteger(r) &&
        Number.isInteger(c) &&
        r >= 0 &&
        r < rowCount &&
        c >= 0 &&
        c < colCount &&
        typeof expr === 'string' &&
        expr.trim().startsWith('=')
      ) {
        formulas[key] = expr.trim();
      }
    }
  }

  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const raw = (baseRows[r][c] ?? '').trim();
      if (raw.startsWith('=')) {
        formulas[cellKey(r, c)] = raw;
      }
    }
  }

  const memo = new Map<string, Scalar>();
  const visiting = new Set<string>();

  function getCellScalar(r: number, c: number): Scalar {
    if (r < 0 || r >= rowCount || c < 0 || c >= colCount) return '';
    const key = cellKey(r, c);
    const expr = formulas[key];
    if (!expr) {
      return baseRows[r][c] ?? '';
    }
    if (memo.has(key)) return memo.get(key)!;
    if (visiting.has(key)) throw new FormulaEvalError('#CYCLE!');
    visiting.add(key);
    try {
      const ast = parseFormulaAst(expr);
      const val = evalNode(ast);
      memo.set(key, val);
      return val;
    } finally {
      visiting.delete(key);
    }
  }

  function collectRangeGrid(node: AstNode): Scalar[][] {
    if (node.kind === 'range') {
      const grid: Scalar[][] = [];
      for (let r = node.r1; r <= node.r2; r++) {
        const row: Scalar[] = [];
        for (let c = node.c1; c <= node.c2; c++) {
          row.push(getCellScalar(r, c));
        }
        grid.push(row);
      }
      return grid;
    }
    return [[evalNode(node)]];
  }

  function collectNumericArgList(args: AstNode[]): number[] {
    const nums: number[] = [];
    for (const arg of args) {
      if (arg.kind === 'range') {
        for (let r = arg.r1; r <= arg.r2; r++) {
          for (let c = arg.c1; c <= arg.c2; c++) {
            const v = getCellScalar(r, c);
            if (typeof v === 'string') {
              if (v === '#CYCLE!') throw new FormulaEvalError('#CYCLE!');
              if (v === '#DIV/0!') throw new FormulaEvalError('#DIV/0!');
              if (v === '#ERR!') throw new FormulaEvalError('#ERR!');
            }
            const n = parseNumericValue(v);
            if (n != null) nums.push(n);
          }
        }
      } else {
        const v = evalNode(arg);
        if (typeof v === 'string' && v.trim() === '') continue;
        nums.push(scalarToNumber(v));
      }
    }
    return nums;
  }

  function evalNode(node: AstNode): Scalar {
    switch (node.kind) {
      case 'num':
        return node.value;
      case 'str':
        return node.value;
      case 'bool':
        return node.value;
      case 'cell':
        return getCellScalar(node.r, node.c);
      case 'range':
        throw new FormulaEvalError('#ERR!');
      case 'unary': {
        const n = scalarToNumber(evalNode(node.arg));
        return node.op === '-' ? -n : n;
      }
      case 'percent': {
        const n = scalarToNumber(evalNode(node.arg));
        return n / 100;
      }
      case 'bin': {
        const lv = evalNode(node.left);
        const rv = evalNode(node.right);
        if (
          node.op === '=' ||
          node.op === '==' ||
          node.op === '!=' ||
          node.op === '<>' ||
          node.op === '<' ||
          node.op === '<=' ||
          node.op === '>' ||
          node.op === '>='
        ) {
          const ln = parseNumericValue(lv);
          const rn = parseNumericValue(rv);
          let cmp = 0;
          if (ln != null && rn != null) {
            cmp = ln === rn ? 0 : ln < rn ? -1 : 1;
          } else {
            const ls = String(lv);
            const rs = String(rv);
            cmp = ls === rs ? 0 : ls < rs ? -1 : 1;
          }
          if (node.op === '=' || node.op === '==') return cmp === 0;
          if (node.op === '!=' || node.op === '<>') return cmp !== 0;
          if (node.op === '<') return cmp < 0;
          if (node.op === '<=') return cmp <= 0;
          if (node.op === '>') return cmp > 0;
          return cmp >= 0;
        }
        const ln = scalarToNumber(lv);
        const rn = scalarToNumber(rv);
        if (node.op === '+') return ln + rn;
        if (node.op === '-') return ln - rn;
        if (node.op === '*') return ln * rn;
        if (node.op === '/') {
          if (rn === 0) throw new FormulaEvalError('#DIV/0!');
          return ln / rn;
        }
        if (node.op === '^') return Math.pow(ln, rn);
        throw new FormulaEvalError('#ERR!');
      }
      case 'call': {
        const fn = node.name;
        if (fn === 'IF') {
          if (node.args.length < 2 || node.args.length > 3) throw new FormulaEvalError('#ERR!');
          const cond = scalarToBool(evalNode(node.args[0]));
          if (cond) return evalNode(node.args[1]);
          return node.args[2] ? evalNode(node.args[2]) : '';
        }
        if (fn === 'SUM') {
          const nums = collectNumericArgList(node.args);
          return nums.reduce((acc, n) => acc + n, 0);
        }
        if (fn === 'AVERAGE' || fn === 'AVG') {
          const nums = collectNumericArgList(node.args);
          if (nums.length === 0) throw new FormulaEvalError('#DIV/0!');
          return nums.reduce((acc, n) => acc + n, 0) / nums.length;
        }
        if (fn === 'COUNT') {
          const nums = collectNumericArgList(node.args);
          return nums.length;
        }
        if (fn === 'COUNTA') {
          let count = 0;
          for (const arg of node.args) {
            if (arg.kind === 'range') {
              for (let r = arg.r1; r <= arg.r2; r++) {
                for (let c = arg.c1; c <= arg.c2; c++) {
                  const v = getCellScalar(r, c);
                  if (String(v).trim() !== '') count++;
                }
              }
            } else {
              const v = evalNode(arg);
              if (String(v).trim() !== '') count++;
            }
          }
          return count;
        }
        if (fn === 'MIN') {
          const nums = collectNumericArgList(node.args);
          return nums.length === 0 ? 0 : Math.min(...nums);
        }
        if (fn === 'MAX') {
          const nums = collectNumericArgList(node.args);
          return nums.length === 0 ? 0 : Math.max(...nums);
        }
        if (fn === 'PRODUCT') {
          const nums = collectNumericArgList(node.args);
          return nums.length === 0 ? 0 : nums.reduce((acc, n) => acc * n, 1);
        }
        if (fn === 'SUMPRODUCT') {
          if (node.args.length < 1) throw new FormulaEvalError('#ERR!');
          const grids = node.args.map(collectRangeGrid);
          const h = grids[0].length;
          const w = grids[0][0]?.length || 0;
          for (const g of grids) {
            if (g.length !== h || (g[0]?.length || 0) !== w) throw new FormulaEvalError('#ERR!');
          }
          let total = 0;
          for (let r = 0; r < h; r++) {
            for (let c = 0; c < w; c++) {
              let prod = 1;
              for (const g of grids) {
                const n = parseNumericValue(g[r][c]);
                prod *= n ?? 0;
              }
              total += prod;
            }
          }
          return total;
        }
        if (fn === 'ROUND' || fn === 'ROUNDUP' || fn === 'ROUNDDOWN') {
          if (node.args.length < 1 || node.args.length > 2) throw new FormulaEvalError('#ERR!');
          const n = scalarToNumber(evalNode(node.args[0]));
          const digits = node.args[1] ? scalarToNumber(evalNode(node.args[1])) : 0;
          const mode = fn === 'ROUND' ? 'nearest' : fn === 'ROUNDUP' ? 'up' : 'down';
          return roundWithMode(n, digits, mode);
        }
        if (fn === 'ABS') {
          if (node.args.length !== 1) throw new FormulaEvalError('#ERR!');
          return Math.abs(scalarToNumber(evalNode(node.args[0])));
        }
        if (fn === 'SQRT') {
          if (node.args.length !== 1) throw new FormulaEvalError('#ERR!');
          const n = scalarToNumber(evalNode(node.args[0]));
          if (n < 0) throw new FormulaEvalError('#ERR!');
          return Math.sqrt(n);
        }
        throw new FormulaEvalError('#ERR!');
      }
    }
  }

  const outRows = baseRows.map((row) => [...row]);
  for (const key of Object.keys(formulas)) {
    const [rs, cs] = key.split(':');
    const r = Number.parseInt(rs, 10);
    const c = Number.parseInt(cs, 10);
    try {
      const val = getCellScalar(r, c);
      if (typeof val === 'number') {
        outRows[r][c] = formatNumericValue(val);
      } else if (typeof val === 'boolean') {
        outRows[r][c] = val ? 'TRUE' : 'FALSE';
      } else {
        outRows[r][c] = val;
      }
    } catch (err) {
      if (err instanceof FormulaEvalError) {
        outRows[r][c] = err.code;
      } else {
        outRows[r][c] = '#ERR!';
      }
    }
  }

  return { rows: outRows, formulas };
}

export function commitTableCell(
  rows: string[][],
  formulas: FormulaMap | null | undefined,
  rIdx: number,
  cIdx: number,
  rawInput: string
): { rows: string[][]; formulas: FormulaMap } {
  const nextRows = normalizeTableRows(rows).map((r) => [...r]);
  const nextFormulas: FormulaMap = { ...(formulas || {}) };
  const key = cellKey(rIdx, cIdx);
  const trimmed = rawInput.trim();

  if (trimmed.startsWith('=')) {
    nextFormulas[key] = trimmed;
  } else {
    delete nextFormulas[key];
    if (nextRows[rIdx]) {
      nextRows[rIdx][cIdx] = rawInput;
    }
  }
  return recalculateTable(nextRows, nextFormulas);
}

function rewriteFormulaRefs(
  expr: string,
  transformCoord: (r: number, c: number, isRangeEnd?: boolean) => { r: number; c: number } | null
): string {
  // Replace cell/range references outside quoted strings
  const parts = expr.split(/("(?:[^"]|"")*")/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(
        /(\$?[A-Za-z]+\$?\d+)(?::(\$?[A-Za-z]+\$?\d+))?/g,
        (full, leftRef: string, rightRef?: string) => {
          const p1 = parseCellRef(leftRef);
          if (!p1) return full;
          if (!rightRef) {
            const next1 = transformCoord(p1.r, p1.c, false);
            return next1 ? cellRef(next1.r, next1.c) : '#REF!';
          }
          const p2 = parseCellRef(rightRef);
          if (!p2) return full;
          const rMin = Math.min(p1.r, p2.r);
          const cMin = Math.min(p1.c, p2.c);
          const rMax = Math.max(p1.r, p2.r);
          const cMax = Math.max(p1.c, p2.c);
          const nextStart = transformCoord(rMin, cMin, false);
          const nextEnd = transformCoord(rMax, cMax, true);
          if (!nextStart || !nextEnd || nextStart.r > nextEnd.r || nextStart.c > nextEnd.c) {
            return '#REF!';
          }
          return `${cellRef(nextStart.r, nextStart.c)}:${cellRef(nextEnd.r, nextEnd.c)}`;
        }
      );
    })
    .join('');
}

export function shiftFormulasOnDeleteRow(formulas: FormulaMap, deletedRowIdx: number): FormulaMap {
  const out: FormulaMap = {};
  for (const [key, expr] of Object.entries(formulas)) {
    const [rs, cs] = key.split(':');
    const r = Number.parseInt(rs, 10);
    const c = Number.parseInt(cs, 10);
    if (r === deletedRowIdx) continue;
    const nextR = r > deletedRowIdx ? r - 1 : r;
    out[cellKey(nextR, c)] = rewriteFormulaRefs(expr, (refR, refC, isEnd) => {
      if (isEnd) {
        if (refR < deletedRowIdx) return { r: refR, c: refC };
        return { r: refR - 1, c: refC };
      }
      if (refR === deletedRowIdx) return null;
      return { r: refR > deletedRowIdx ? refR - 1 : refR, c: refC };
    });
  }
  return out;
}

export function shiftFormulasOnDeleteCol(formulas: FormulaMap, deletedColIdx: number): FormulaMap {
  const out: FormulaMap = {};
  for (const [key, expr] of Object.entries(formulas)) {
    const [rs, cs] = key.split(':');
    const r = Number.parseInt(rs, 10);
    const c = Number.parseInt(cs, 10);
    if (c === deletedColIdx) continue;
    const nextC = c > deletedColIdx ? c - 1 : c;
    out[cellKey(r, nextC)] = rewriteFormulaRefs(expr, (refR, refC, isEnd) => {
      if (isEnd) {
        if (refC < deletedColIdx) return { r: refR, c: refC };
        return { r: refR, c: refC - 1 };
      }
      if (refC === deletedColIdx) return null;
      return { r: refR, c: refC > deletedColIdx ? refC - 1 : refC };
    });
  }
  return out;
}

export function isLikelyIdColumn(rows: string[][], colIdx: number): boolean {
  const header = (rows[0]?.[colIdx] ?? '').trim();
  if (/^(sap|id|code|sku|lot|no\.?|#|stt|mã)\b/i.test(header)) {
    return true;
  }
  let nonEmpty = 0;
  let longIntCodes = 0;
  for (let r = 1; r < rows.length; r++) {
    const cell = (rows[r]?.[colIdx] ?? '').trim();
    if (!cell) continue;
    nonEmpty++;
    if (/^\d{7,}$/.test(cell)) {
      longIntCodes++;
    }
  }
  return nonEmpty > 0 && longIntCodes / nonEmpty >= 0.5;
}

function classifyColumnStats(rows: string[][], formulas: FormulaMap, colIdx: number) {
  let numCount = 0;
  let textCount = 0;
  for (let r = 1; r < rows.length; r++) {
    const key = cellKey(r, colIdx);
    if (formulas[key]) {
      numCount++;
      continue;
    }
    const cell = (rows[r]?.[colIdx] ?? '').trim();
    if (!cell) continue;
    if (parseNumericValue(cell) != null) {
      numCount++;
    } else {
      textCount++;
    }
  }
  return { numCount, textCount };
}

function isTextColumn(rows: string[][], formulas: FormulaMap, colIdx: number): boolean {
  const { numCount, textCount } = classifyColumnStats(rows, formulas, colIdx);
  return textCount > 0 && textCount >= numCount;
}

export function appendTotalColumn(
  rawRows: string[][],
  rawFormulas?: FormulaMap | null,
  mode: 'SUM' | 'AVERAGE' = 'SUM'
): { rows: string[][]; formulas: FormulaMap } {
  const { rows: curRows, formulas: curFormulas } = recalculateTable(rawRows, rawFormulas);
  const colCount = curRows[0]?.length || 1;
  const nextFormulas: FormulaMap = { ...curFormulas };

  const eligible = Array.from(
    { length: colCount },
    (_, c) => !isLikelyIdColumn(curRows, c) && !isTextColumn(curRows, curFormulas, c)
  );

  let endCol = colCount - 1;
  while (endCol > 0 && !eligible[endCol]) endCol--;
  let startCol = endCol;
  while (startCol > 0 && eligible[startCol - 1]) startCol--;

  if (!eligible[endCol]) {
    startCol = Math.max(0, colCount - 1);
    endCol = colCount - 1;
  }

  const startLabel = colIndexToLabel(startCol);
  const endLabel = colIndexToLabel(endCol);
  const newColIdx = colCount;
  const headerLabel = mode === 'SUM' ? 'Total' : 'Avg';

  const nextRows = curRows.map((row, rIdx) => {
    if (rIdx === 0) return [...row, headerLabel];
    nextFormulas[cellKey(rIdx, newColIdx)] = `=${mode}(${startLabel}${rIdx + 1}:${endLabel}${rIdx + 1})`;
    return [...row, ''];
  });

  return recalculateTable(nextRows, nextFormulas);
}

export function appendTotalRow(
  rawRows: string[][],
  rawFormulas?: FormulaMap | null,
  mode: 'SUM' | 'AVERAGE' = 'SUM'
): { rows: string[][]; formulas: FormulaMap } {
  const { rows: curRows, formulas: curFormulas } = recalculateTable(rawRows, rawFormulas);
  const rowCount = curRows.length;
  const colCount = curRows[0]?.length || 1;
  const nextFormulas: FormulaMap = { ...curFormulas };

  const labelCol =
    isLikelyIdColumn(curRows, 0) && colCount > 1 && isTextColumn(curRows, curFormulas, 1) ? 1 : 0;

  const newRowIdx = rowCount;
  const newRow = Array.from({ length: colCount }, (_, cIdx) => {
    if (cIdx === labelCol) return mode === 'SUM' ? 'Total' : 'Average';
    if (cIdx < labelCol) return '';
    if (isLikelyIdColumn(curRows, cIdx) || isTextColumn(curRows, curFormulas, cIdx)) return '';
    if (rowCount <= 1) return '';
    const colLabel = colIndexToLabel(cIdx);
    nextFormulas[cellKey(newRowIdx, cIdx)] = `=${mode}(${colLabel}2:${colLabel}${rowCount})`;
    return '';
  });

  return recalculateTable([...curRows, newRow], nextFormulas);
}

export function extractTableFromWorksheet(sheet: XLSX.WorkSheet): {
  rows: string[][];
  formulas: FormulaMap;
} {
  const ref = sheet['!ref'];
  if (!ref) {
    return { rows: normalizeTableRows([]), formulas: {} };
  }
  const range = XLSX.utils.decode_range(ref);
  const rowLen = range.e.r - range.s.r + 1;
  const colLen = range.e.c - range.s.c + 1;

  const rawRows: string[][] = [];
  const candidateFormulas: FormulaMap = {};

  for (let r = 0; r < rowLen; r++) {
    const rowArr: string[] = [];
    for (let c = 0; c < colLen; c++) {
      const addr = XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
      const cell = sheet[addr] as XLSX.CellObject | undefined;
      if (!cell) {
        rowArr.push('');
        continue;
      }
      const displayVal =
        cell.w !== undefined && cell.w !== null
          ? String(cell.w)
          : cell.v !== undefined && cell.v !== null
          ? String(cell.v)
          : '';
      rowArr.push(displayVal);
      if (cell.f && typeof cell.f === 'string' && cell.f.trim()) {
        // Adjust sheet reference coordinates when sheet range doesn't start at A1
        let formulaStr = `=${cell.f.trim().replace(/^=+/, '')}`;
        if (range.s.r > 0 || range.s.c > 0) {
          formulaStr = rewriteFormulaRefs(formulaStr, (rr, cc) => ({
            r: rr - range.s.r,
            c: cc - range.s.c,
          }));
        }
        candidateFormulas[cellKey(r, c)] = formulaStr;
      }
    }
    rawRows.push(rowArr);
  }

  // Trim trailing all-empty rows and columns
  let lastRow = rawRows.length - 1;
  while (lastRow > 0 && rawRows[lastRow].every((v, c) => !v.trim() && !candidateFormulas[cellKey(lastRow, c)])) {
    lastRow--;
  }
  const trimmedRows = rawRows.slice(0, lastRow + 1);
  let lastCol = (trimmedRows[0]?.length || 1) - 1;
  while (
    lastCol > 0 &&
    trimmedRows.every((row, r) => !(row[lastCol] || '').trim() && !candidateFormulas[cellKey(r, lastCol)])
  ) {
    lastCol--;
  }
  const finalBase = trimmedRows.map((row) => row.slice(0, lastCol + 1));

  // Keep only supported formulas; fall back to cached display value for unsupported Excel formulas
  const supportedFormulas: FormulaMap = {};
  for (const [key, expr] of Object.entries(candidateFormulas)) {
    const [rs, cs] = key.split(':');
    const r = Number.parseInt(rs, 10);
    const c = Number.parseInt(cs, 10);
    if (r <= lastRow && c <= lastCol) {
      supportedFormulas[key] = expr;
    }
  }

  const probe = recalculateTable(finalBase, supportedFormulas);
  const safeFormulas: FormulaMap = {};
  for (const [key, expr] of Object.entries(probe.formulas)) {
    const [rs, cs] = key.split(':');
    const r = Number.parseInt(rs, 10);
    const c = Number.parseInt(cs, 10);
    const val = probe.rows[r]?.[c];
    if (val !== '#ERR!') {
      safeFormulas[key] = expr;
    }
  }

  return recalculateTable(finalBase, safeFormulas);
}

export function buildXlsxUint8Array(
  title: string,
  rawRows: string[][],
  rawFormulas?: FormulaMap | null
): Uint8Array {
  const { rows, formulas } = recalculateTable(rawRows, rawFormulas);
  const ws: XLSX.WorkSheet = {};
  const rowCount = rows.length;
  const colCount = rows[0]?.length || 1;

  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const val = rows[r][c] ?? '';
      const formula = formulas[cellKey(r, c)];
      const num = parseNumericValue(val);

      if (formula && formula.startsWith('=')) {
        ws[addr] = num != null
          ? { t: 'n', v: num, f: formula.slice(1) }
          : { t: 's', v: val, f: formula.slice(1) };
      } else if (r > 0 && num != null && !/^0\d+$/.test(val.trim()) && !/^\d{7,}$/.test(val.trim())) {
        ws[addr] = { t: 'n', v: num };
      } else {
        ws[addr] = { t: 's', v: val };
      }
    }
  }

  ws['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(0, rowCount - 1), c: Math.max(0, colCount - 1) },
  });
  ws['!cols'] = Array.from({ length: colCount }, (_, cIdx) => {
    const maxLen = rows.reduce((m, r) => Math.max(m, String(r[cIdx] ?? '').length), 8);
    return { wch: Math.min(40, Math.max(10, maxLen + 2)) };
  });

  const wb = XLSX.utils.book_new();
  const safeSheetName = (title || 'NoteSync').replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet1';
  XLSX.utils.book_append_sheet(wb, ws, safeSheetName);
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

export async function exportTableToXlsxDesktop(
  title: string,
  rows: string[][],
  formulas?: FormulaMap | null
): Promise<string | null> {
  const safeName = (title || 'NoteSync-Table').replace(/[\\/:*?"<>|]/g, '-').trim() || 'NoteSync-Table';
  const filePath = await save({
    defaultPath: `${safeName}.xlsx`,
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  if (!filePath) return null;
  const bytes = buildXlsxUint8Array(title, rows, formulas);
  await writeFile(filePath, bytes);
  return filePath;
}
