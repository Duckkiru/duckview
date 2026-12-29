// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import type { ParsedWorkbook } from '../adapters/spreadsheetAdapter';
import { truncateCellText } from './spreadsheetGuard';

export type FormulaScalar = number | string | boolean | null;

const MAX_EVAL_STEPS = 5000;
const MAX_RECURSION_DEPTH = 32;
const MAX_RANGE_CELLS = 5000;

interface EvalContext {
  workbook: ParsedWorkbook;
  currentSheetIndex: number;
  visiting: Set<string>;
  memo: Map<string, FormulaScalar>;
  steps: number;
  depth: number;
}

class FormulaEvalError extends Error {
  constructor(public readonly excelError: string) {
    super(excelError);
  }
}

type TokenKind =
  | 'num'
  | 'str'
  | 'bool'
  | 'ident'
  | 'ref'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'colon'
  | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
}

function colLettersToIndex(letters: string): number {
  const up = letters.toUpperCase();
  let col = 0;
  for (let i = 0; i < up.length; i++) {
    col = col * 26 + (up.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseCellCoord(token: string): { sheetName?: string; row: number; col: number } | null {
  let sheetName: string | undefined;
  let refPart = token;
  const bangIdx = token.lastIndexOf('!');
  if (bangIdx !== -1) {
    sheetName = token.slice(0, bangIdx).replace(/^'|'$/g, '').replace(/''/g, "'");
    refPart = token.slice(bangIdx + 1);
  }
  const m = refPart.match(/^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/);
  if (!m) return null;
  const row = parseInt(m[2], 10) - 1;
  const col = colLettersToIndex(m[1]);
  if (row < 0 || col < 0) return null;
  return { sheetName, row, col };
}

function tokenizeFormula(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // String literal "..."
    if (ch === '"') {
      let s = '';
      i++;
      while (i < len) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      tokens.push({ kind: 'str', value: s });
      continue;
    }

    // Quoted sheet reference: 'Sheet 2'!A1
    if (ch === '\'') {
      let j = i + 1;
      while (j < len) {
        if (src[j] === '\'') {
          if (src[j + 1] === '\'') {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      if (src[j] === '!') {
        let k = j + 1;
        while (k < len && /[A-Za-z0-9$]/.test(src[k])) k++;
        tokens.push({ kind: 'ref', value: src.slice(i, k) });
        i = k;
        continue;
      }
      throw new FormulaEvalError('#NAME?');
    }

    // Number literal
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(src[i + 1] ?? ''))) {
      let j = i;
      while (j < len && /[\d.]/.test(src[j])) j++;
      if ((src[j] === 'e' || src[j] === 'E') && /[+-]?\d/.test(src.slice(j + 1, j + 3))) {
        j++;
        if (src[j] === '+' || src[j] === '-') j++;
        while (j < len && /\d/.test(src[j])) j++;
      }
      tokens.push({ kind: 'num', value: src.slice(i, j) });
      i = j;
      continue;
    }

    // Two-character operators
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }

    if ('+-*/^&=< >'.includes(ch) && ch !== ' ') {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ')' });
      i++;
      continue;
    }
    if (ch === ',' || ch === ';') {
      tokens.push({ kind: 'comma', value: ',' });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon', value: ':' });
      i++;
      continue;
    }

    // Identifier, boolean, cell ref, or Sheet2!A1
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < len && /[A-Za-z0-9_$.]/.test(src[j])) j++;
      if (src[j] === '!') {
        j++;
        while (j < len && /[A-Za-z0-9$]/.test(src[j])) j++;
        tokens.push({ kind: 'ref', value: src.slice(i, j) });
        i = j;
        continue;
      }
      const word = src.slice(i, j);
      const upper = word.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({ kind: 'bool', value: upper });
      } else if (src[j] !== '(' && parseCellCoord(word)) {
        tokens.push({ kind: 'ref', value: word });
      } else {
        tokens.push({ kind: 'ident', value: upper });
      }
      i = j;
      continue;
    }

    throw new FormulaEvalError('#VALUE!');
  }

  tokens.push({ kind: 'eof', value: '' });
  return tokens;
}

function toNumber(v: FormulaScalar): number {
  if (v === null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const cleaned = v.replace(/,/g, '').trim();
  const n = Number(cleaned);
  if (!Number.isFinite(n)) throw new FormulaEvalError('#VALUE!');
  return n;
}

function toStringVal(v: FormulaScalar): string {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

function toBool(v: FormulaScalar): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const up = v.trim().toUpperCase();
    if (up === 'TRUE') return true;
    if (up === 'FALSE' || up === '') return false;
    return true;
  }
  return false;
}

function matchCriteria(val: FormulaScalar, criteria: FormulaScalar): boolean {
  if (typeof criteria === 'string') {
    const opMatch = criteria.match(/^(<=|>=|<>|<|>|=)(.*)$/);
    if (opMatch) {
      const op = opMatch[1];
      const rhsRaw = opMatch[2].trim();
      const rhsNum = Number(rhsRaw);
      const lhsNum = typeof val === 'number' ? val : Number(String(val ?? '').replace(/,/g, ''));
      if (rhsRaw !== '' && Number.isFinite(rhsNum) && val !== null && val !== '' && Number.isFinite(lhsNum)) {
        if (op === '<') return lhsNum < rhsNum;
        if (op === '<=') return lhsNum <= rhsNum;
        if (op === '>') return lhsNum > rhsNum;
        if (op === '>=') return lhsNum >= rhsNum;
        if (op === '=') return lhsNum === rhsNum;
        return lhsNum !== rhsNum;
      }
      const lhsStr = toStringVal(val).toLowerCase();
      const rhsStr = rhsRaw.toLowerCase();
      if (op === '=') return lhsStr === rhsStr;
      if (op === '<>') return lhsStr !== rhsStr;
      return false;
    }
    return toStringVal(val).toLowerCase() === criteria.toLowerCase();
  }
  if (typeof criteria === 'number') {
    return typeof val === 'number' ? val === criteria : Number(String(val ?? '')) === criteria;
  }
  return val === criteria;
}

function resolveSheetIndex(ctx: EvalContext, sheetName?: string): number {
  if (!sheetName) return ctx.currentSheetIndex;
  const idx = ctx.workbook.sheets.findIndex((s) => s.name.toLowerCase() === sheetName.toLowerCase());
  if (idx === -1) throw new FormulaEvalError('#REF!');
  return idx;
}

function readCellScalar(ctx: EvalContext, sheetIdx: number, row: number, col: number): FormulaScalar {
  const key = `${sheetIdx}:${row}:${col}`;
  if (ctx.memo.has(key)) return ctx.memo.get(key)!;
  if (ctx.visiting.has(key)) throw new FormulaEvalError('#CYCLE!');

  const sheet = ctx.workbook.sheets[sheetIdx];
  const cell = sheet?.rows[row]?.[col];
  if (!cell || cell.type === 'empty') return null;

  if (cell.formula) {
    ctx.visiting.add(key);
    try {
      const val = evaluateFormulaInContext(cell.formula, {
        ...ctx,
        currentSheetIndex: sheetIdx,
        depth: ctx.depth + 1,
      });
      ctx.memo.set(key, val);
      return val;
    } finally {
      ctx.visiting.delete(key);
    }
  }

  if (cell.type === 'boolean') return cell.value.toUpperCase() === 'TRUE';
  if (cell.type === 'number') {
    const num = Number(cell.value.replace(/,/g, '').replace(/%$/, ''));
    if (Number.isFinite(num)) {
      return cell.value.endsWith('%') ? num / 100 : num;
    }
  }
  const maybeNum = Number(cell.value.replace(/,/g, ''));
  if (cell.value.trim() !== '' && Number.isFinite(maybeNum) && /^-?[\d,]+(?:\.\d+)?$/.test(cell.value.trim())) {
    return maybeNum;
  }
  return cell.value;
}

type ArgValue = { kind: 'scalar'; value: FormulaScalar } | { kind: 'range'; matrix: FormulaScalar[][] };

function flattenArgValues(args: ArgValue[]): FormulaScalar[] {
  const out: FormulaScalar[] = [];
  for (const a of args) {
    if (a.kind === 'scalar') out.push(a.value);
    else {
      for (const row of a.matrix) {
        for (const v of row) out.push(v);
      }
    }
  }
  return out;
}

function asScalar(arg: ArgValue | undefined): FormulaScalar {
  if (!arg) return null;
  if (arg.kind === 'scalar') return arg.value;
  return arg.matrix[0]?.[0] ?? null;
}

class FormulaParser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly ctx: EvalContext,
  ) {}

  private tick() {
    this.ctx.steps++;
    if (this.ctx.steps > MAX_EVAL_STEPS) {
      throw new FormulaEvalError('#LIMIT!');
    }
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? { kind: 'eof', value: '' };
  }

  private consume(): Token {
    this.tick();
    return this.tokens[this.pos++] ?? { kind: 'eof', value: '' };
  }

  parseRoot(): FormulaScalar {
    const v = this.parseComparison();
    if (this.peek().kind !== 'eof') {
      throw new FormulaEvalError('#VALUE!');
    }
    return v;
  }

  private parseComparison(): FormulaScalar {
    let left = this.parseConcat();
    while (
      this.peek().kind === 'op' &&
      ['=', '<>', '<', '<=', '>', '>='].includes(this.peek().value)
    ) {
      const op = this.consume().value;
      const right = this.parseConcat();
      const cmp =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : toStringVal(left).toLowerCase().localeCompare(toStringVal(right).toLowerCase());
      if (op === '=') left = cmp === 0;
      else if (op === '<>') left = cmp !== 0;
      else if (op === '<') left = cmp < 0;
      else if (op === '<=') left = cmp <= 0;
      else if (op === '>') left = cmp > 0;
      else left = cmp >= 0;
    }
    return left;
  }

  private parseConcat(): FormulaScalar {
    let left = this.parseAddSub();
    while (this.peek().kind === 'op' && this.peek().value === '&') {
      this.consume();
      const right = this.parseAddSub();
      left = toStringVal(left) + toStringVal(right);
    }
    return left;
  }

  private parseAddSub(): FormulaScalar {
    let left = this.parseMulDiv();
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      const right = this.parseMulDiv();
      left = op === '+' ? toNumber(left) + toNumber(right) : toNumber(left) - toNumber(right);
    }
    return left;
  }

  private parseMulDiv(): FormulaScalar {
    let left = this.parsePower();
    while (this.peek().kind === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value;
      const right = this.parsePower();
      if (op === '*') {
        left = toNumber(left) * toNumber(right);
      } else {
        const denom = toNumber(right);
        if (denom === 0) throw new FormulaEvalError('#DIV/0!');
        left = toNumber(left) / denom;
      }
    }
    return left;
  }

  private parsePower(): FormulaScalar {
    let base = this.parseUnary();
    while (this.peek().kind === 'op' && this.peek().value === '^') {
      this.consume();
      const exp = this.parseUnary();
      base = Math.pow(toNumber(base), toNumber(exp));
    }
    return base;
  }

  private parseUnary(): FormulaScalar {
    if (this.peek().kind === 'op' && (this.peek().value === '-' || this.peek().value === '+')) {
      const op = this.consume().value;
      const v = this.parseUnary();
      return op === '-' ? -toNumber(v) : toNumber(v);
    }
    return this.parsePrimary();
  }

  private parseArg(): ArgValue {
    // Check if argument is a cell range ref:ref
    if (
      this.peek().kind === 'ref' &&
      this.tokens[this.pos + 1]?.kind === 'colon' &&
      this.tokens[this.pos + 2]?.kind === 'ref'
    ) {
      const startTok = this.consume();
      this.consume(); // ':'
      const endTok = this.consume();
      const a = parseCellCoord(startTok.value);
      const b = parseCellCoord(endTok.value);
      if (!a || !b) throw new FormulaEvalError('#REF!');
      const sheetIdx = resolveSheetIndex(this.ctx, a.sheetName ?? b.sheetName);
      const r1 = Math.min(a.row, b.row);
      const r2 = Math.max(a.row, b.row);
      const c1 = Math.min(a.col, b.col);
      const c2 = Math.max(a.col, b.col);
      const totalCells = (r2 - r1 + 1) * (c2 - c1 + 1);
      if (totalCells > MAX_RANGE_CELLS) throw new FormulaEvalError('#LIMIT!');

      const matrix: FormulaScalar[][] = [];
      for (let r = r1; r <= r2; r++) {
        const rowVals: FormulaScalar[] = [];
        for (let c = c1; c <= c2; c++) {
          this.tick();
          rowVals.push(readCellScalar(this.ctx, sheetIdx, r, c));
        }
        matrix.push(rowVals);
      }
      return { kind: 'range', matrix };
    }
    return { kind: 'scalar', value: this.parseComparison() };
  }

  private parsePrimary(): FormulaScalar {
    const tok = this.peek();
    if (tok.kind === 'num') {
      this.consume();
      return Number(tok.value);
    }
    if (tok.kind === 'str') {
      this.consume();
      return tok.value;
    }
    if (tok.kind === 'bool') {
      this.consume();
      return tok.value === 'TRUE';
    }
    if (tok.kind === 'ref') {
      this.consume();
      const coord = parseCellCoord(tok.value);
      if (!coord) throw new FormulaEvalError('#REF!');
      const sheetIdx = resolveSheetIndex(this.ctx, coord.sheetName);
      return readCellScalar(this.ctx, sheetIdx, coord.row, coord.col);
    }
    if (tok.kind === 'lparen') {
      this.consume();
      const v = this.parseComparison();
      if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#VALUE!');
      this.consume();
      return v;
    }
    if (tok.kind === 'ident') {
      const fnName = this.consume().value;
      if (this.peek().kind !== 'lparen') throw new FormulaEvalError('#NAME?');
      this.consume(); // '('

      // Special short-circuit for IFERROR so errors in arg 0 are caught cleanly
      if (fnName === 'IFERROR') {
        let firstVal: FormulaScalar;
        let failed = false;
        const savedPos = this.pos;
        try {
          firstVal = this.parseComparison();
        } catch {
          failed = true;
          firstVal = null;
          // Advance cleanly to matching comma at depth 0
          this.pos = savedPos;
          let depth = 0;
          while (this.peek().kind !== 'eof') {
            const k = this.peek().kind;
            if (k === 'lparen') depth++;
            else if (k === 'rparen') {
              if (depth === 0) break;
              depth--;
            } else if (k === 'comma' && depth === 0) break;
            this.consume();
          }
        }
        let fallback: FormulaScalar = '';
        if (this.peek().kind === 'comma') {
          this.consume();
          fallback = this.parseComparison();
        }
        if (this.peek().kind === 'rparen') this.consume();
        return failed ? fallback : firstVal;
      }

      const args: ArgValue[] = [];
      if (this.peek().kind !== 'rparen') {
        args.push(this.parseArg());
        while (this.peek().kind === 'comma') {
          this.consume();
          args.push(this.parseArg());
        }
      }
      if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#VALUE!');
      this.consume();
      return this.evalFunction(fnName, args);
    }
    throw new FormulaEvalError('#VALUE!');
  }

  private evalFunction(name: string, args: ArgValue[]): FormulaScalar {
    switch (name) {
      case 'SUM': {
        let s = 0;
        for (const v of flattenArgValues(args)) {
          if (typeof v === 'number') s += v;
        }
        return s;
      }
      case 'AVERAGE': {
        let s = 0;
        let c = 0;
        for (const v of flattenArgValues(args)) {
          if (typeof v === 'number') {
            s += v;
            c++;
          }
        }
        if (c === 0) throw new FormulaEvalError('#DIV/0!');
        return s / c;
      }
      case 'COUNT': {
        let c = 0;
        for (const v of flattenArgValues(args)) {
          if (typeof v === 'number') c++;
        }
        return c;
      }
      case 'COUNTA': {
        let c = 0;
        for (const v of flattenArgValues(args)) {
          if (v !== null && v !== '') c++;
        }
        return c;
      }
      case 'MIN': {
        const nums = flattenArgValues(args).filter((v): v is number => typeof v === 'number');
        return nums.length > 0 ? Math.min(...nums) : 0;
      }
      case 'MAX': {
        const nums = flattenArgValues(args).filter((v): v is number => typeof v === 'number');
        return nums.length > 0 ? Math.max(...nums) : 0;
      }
      case 'IF': {
        const cond = toBool(asScalar(args[0]));
        return cond ? asScalar(args[1]) : (args[2] ? asScalar(args[2]) : false);
      }
      case 'IFS': {
        for (let i = 0; i + 1 < args.length; i += 2) {
          if (toBool(asScalar(args[i]))) return asScalar(args[i + 1]);
        }
        throw new FormulaEvalError('#N/A');
      }
      case 'AND':
        return flattenArgValues(args).every((v) => toBool(v));
      case 'OR':
        return flattenArgValues(args).some((v) => toBool(v));
      case 'NOT':
        return !toBool(asScalar(args[0]));
      case 'ABS':
        return Math.abs(toNumber(asScalar(args[0])));
      case 'INT':
        return Math.floor(toNumber(asScalar(args[0])));
      case 'MOD': {
        const a = toNumber(asScalar(args[0]));
        const b = toNumber(asScalar(args[1]));
        if (b === 0) throw new FormulaEvalError('#DIV/0!');
        return ((a % b) + b) % b;
      }
      case 'ROUND': {
        const n = toNumber(asScalar(args[0]));
        const d = Math.trunc(toNumber(asScalar(args[1])));
        const f = Math.pow(10, d);
        return Math.round(n * f) / f;
      }
      case 'ROUNDUP': {
        const n = toNumber(asScalar(args[0]));
        const d = Math.trunc(toNumber(asScalar(args[1])));
        const f = Math.pow(10, d);
        return (n >= 0 ? Math.ceil(n * f) : Math.floor(n * f)) / f;
      }
      case 'ROUNDDOWN': {
        const n = toNumber(asScalar(args[0]));
        const d = Math.trunc(toNumber(asScalar(args[1])));
        const f = Math.pow(10, d);
        return Math.trunc(n * f) / f;
      }
      case 'LEN':
        return toStringVal(asScalar(args[0])).length;
      case 'TRIM':
        return toStringVal(asScalar(args[0])).trim().replace(/\s+/g, ' ');
      case 'UPPER':
        return toStringVal(asScalar(args[0])).toUpperCase();
      case 'LOWER':
        return toStringVal(asScalar(args[0])).toLowerCase();
      case 'LEFT': {
        const s = toStringVal(asScalar(args[0]));
        const count = args[1] ? Math.max(0, Math.trunc(toNumber(asScalar(args[1])))) : 1;
        return s.slice(0, count);
      }
      case 'RIGHT': {
        const s = toStringVal(asScalar(args[0]));
        const count = args[1] ? Math.max(0, Math.trunc(toNumber(asScalar(args[1])))) : 1;
        return count === 0 ? '' : s.slice(-count);
      }
      case 'MID': {
        const s = toStringVal(asScalar(args[0]));
        const start = Math.max(1, Math.trunc(toNumber(asScalar(args[1]))));
        const count = Math.max(0, Math.trunc(toNumber(asScalar(args[2]))));
        return s.slice(start - 1, start - 1 + count);
      }
      case 'CONCAT':
      case 'CONCATENATE':
        return flattenArgValues(args).map(toStringVal).join('');
      case 'COUNTIF': {
        const rangeVals = args[0] ? flattenArgValues([args[0]]) : [];
        const crit = asScalar(args[1]);
        let count = 0;
        for (const v of rangeVals) {
          if (matchCriteria(v, crit)) count++;
        }
        return count;
      }
      case 'SUMIF': {
        const critVals = args[0] ? flattenArgValues([args[0]]) : [];
        const crit = asScalar(args[1]);
        const sumVals = args[2] ? flattenArgValues([args[2]]) : critVals;
        let sum = 0;
        for (let i = 0; i < critVals.length; i++) {
          if (matchCriteria(critVals[i], crit) && typeof sumVals[i] === 'number') {
            sum += sumVals[i] as number;
          }
        }
        return sum;
      }
      case 'VLOOKUP': {
        const needle = asScalar(args[0]);
        const tableArg = args[1];
        if (!tableArg || tableArg.kind !== 'range') throw new FormulaEvalError('#VALUE!');
        const colIdx = Math.trunc(toNumber(asScalar(args[2]))) - 1;
        if (colIdx < 0) throw new FormulaEvalError('#REF!');
        for (const row of tableArg.matrix) {
          if (matchCriteria(row[0] ?? null, needle)) {
            if (colIdx >= row.length) throw new FormulaEvalError('#REF!');
            return row[colIdx] ?? null;
          }
        }
        throw new FormulaEvalError('#N/A');
      }
      case 'INDEX': {
        const rangeArg = args[0];
        if (!rangeArg || rangeArg.kind !== 'range') throw new FormulaEvalError('#REF!');
        const rIdx = Math.trunc(toNumber(asScalar(args[1]))) - 1;
        const cIdx = args[2] ? Math.trunc(toNumber(asScalar(args[2]))) - 1 : 0;
        const val = rangeArg.matrix[rIdx]?.[cIdx];
        if (val === undefined) throw new FormulaEvalError('#REF!');
        return val;
      }
      case 'MATCH': {
        const needle = asScalar(args[0]);
        const vals = args[1] ? flattenArgValues([args[1]]) : [];
        for (let i = 0; i < vals.length; i++) {
          if (matchCriteria(vals[i], needle)) return i + 1;
        }
        throw new FormulaEvalError('#N/A');
      }
      case 'TODAY': {
        const d = new Date();
        return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      }
      case 'NOW': {
        const d = new Date();
        return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      }
      default:
        throw new FormulaEvalError('#NAME?');
    }
  }
}

function evaluateFormulaInContext(formula: string, ctx: EvalContext): FormulaScalar {
  if (ctx.depth > MAX_RECURSION_DEPTH) {
    throw new FormulaEvalError('#CYCLE!');
  }
  const clean = formula.trim().replace(/^=/, '');
  if (!clean) return '';
  const tokens = tokenizeFormula(clean);
  const parser = new FormulaParser(tokens, ctx);
  return parser.parseRoot();
}

export function evaluateFormula(
  formula: string,
  workbook: ParsedWorkbook,
  sheetIndex: number,
): string {
  const ctx: EvalContext = {
    workbook,
    currentSheetIndex: sheetIndex,
    visiting: new Set(),
    memo: new Map(),
    steps: 0,
    depth: 0,
  };
  try {
    const res = evaluateFormulaInContext(formula, ctx);
    if (res === null) return '';
    if (typeof res === 'boolean') return res ? 'TRUE' : 'FALSE';
    if (typeof res === 'number') {
      if (!Number.isFinite(res)) return '#NUM!';
      return String(Number(res.toFixed(10)));
    }
    return String(res);
  } catch (err) {
    if (err instanceof FormulaEvalError) return err.excelError;
    return '#ERR!';
  }
}

/**
 * Safely recalculates all formula cells across a workbook with shared memoization
 * and hard step/recursion guards (called ONLY on user edits or explicit user request).
 */
export function recalculateWorkbookFormulas(
  workbook: ParsedWorkbook,
  maxDisplayChars = 2000,
): number {
  const memo = new Map<string, FormulaScalar>();
  let updated = 0;

  for (let sIdx = 0; sIdx < workbook.sheets.length; sIdx++) {
    const sheet = workbook.sheets[sIdx];
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (!cell || !cell.formula) continue;
        const ctx: EvalContext = {
          workbook,
          currentSheetIndex: sIdx,
          visiting: new Set([`${sIdx}:${r}:${c}`]),
          memo,
          steps: 0,
          depth: 0,
        };
        let display: string;
        try {
          const val = evaluateFormulaInContext(cell.formula, ctx);
          memo.set(`${sIdx}:${r}:${c}`, val);
          if (val === null) display = '';
          else if (typeof val === 'boolean') display = val ? 'TRUE' : 'FALSE';
          else if (typeof val === 'number') display = Number.isFinite(val) ? String(Number(val.toFixed(10))) : '#NUM!';
          else display = String(val);
        } catch (err) {
          display = err instanceof FormulaEvalError ? err.excelError : '#ERR!';
        }
        const t = truncateCellText(display, maxDisplayChars);
        row[c] = {
          ...cell,
          value: t.value,
          fullLength: t.fullLength,
          truncated: t.truncated,
          type: 'formula',
        };
        updated++;
      }
    }
  }
  return updated;
}
