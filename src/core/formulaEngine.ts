// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import type { ParsedWorkbook } from '../adapters/spreadsheetAdapter';
import { truncateCellText } from './spreadsheetGuard';

export type FormulaScalar = number | string | boolean | null;

const MAX_EVAL_STEPS = 5000;
const MAX_RECURSION_DEPTH = 32;
const MAX_RANGE_CELLS = 5000;
const MAX_AST_CACHE_SIZE = 4096;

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

export interface CellRefCoord {
  sheetName?: string;
  row: number;
  col: number;
}

export interface RangeRefCoord {
  sheetName?: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

type AstNode =
  | { kind: 'literal'; value: FormulaScalar }
  | { kind: 'cellRef'; coord: CellRefCoord }
  | { kind: 'rangeRef'; range: RangeRefCoord }
  | { kind: 'unary'; op: '+' | '-'; operand: AstNode }
  | { kind: 'binary'; op: string; left: AstNode; right: AstNode }
  | { kind: 'call'; name: string; args: AstNode[] };

interface CompiledFormula {
  ast: AstNode;
  cellRefs: CellRefCoord[];
  rangeRefs: RangeRefCoord[];
}

const astCache = new Map<string, CompiledFormula>();

function colLettersToIndex(letters: string): number {
  const up = letters.toUpperCase();
  let col = 0;
  for (let i = 0; i < up.length; i++) {
    col = col * 26 + (up.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseCellCoord(token: string): CellRefCoord | null {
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
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch === '"') {
      const parts: string[] = [];
      let segStart = ++i;
      while (i < len) {
        if (src[i] === '"') {
          parts.push(src.slice(segStart, i));
          if (src[i + 1] === '"') {
            parts.push('"');
            i += 2;
            segStart = i;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      tokens.push({ kind: 'str', value: parts.join('') });
      continue;
    }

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

    if ((ch >= '0' && ch <= '9') || (ch === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      let j = i;
      while (j < len && ((src[j] >= '0' && src[j] <= '9') || src[j] === '.')) j++;
      if ((src[j] === 'e' || src[j] === 'E') && /[+-]?\d/.test(src.slice(j + 1, j + 3))) {
        j++;
        if (src[j] === '+' || src[j] === '-') j++;
        while (j < len && src[j] >= '0' && src[j] <= '9') j++;
      }
      tokens.push({ kind: 'num', value: src.slice(i, j) });
      i = j;
      continue;
    }

    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }

    if ('+-*/^&=<>'.includes(ch)) {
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

class AstCompiler {
  private pos = 0;
  readonly cellRefs: CellRefCoord[] = [];
  readonly rangeRefs: RangeRefCoord[] = [];

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos] ?? { kind: 'eof', value: '' };
  }

  private consume(): Token {
    return this.tokens[this.pos++] ?? { kind: 'eof', value: '' };
  }

  compile(): AstNode {
    const node = this.parseComparison();
    if (this.peek().kind !== 'eof') {
      throw new FormulaEvalError('#VALUE!');
    }
    return node;
  }

  private parseComparison(): AstNode {
    let left = this.parseConcat();
    while (this.peek().kind === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes(this.peek().value)) {
      const op = this.consume().value;
      const right = this.parseConcat();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseConcat(): AstNode {
    let left = this.parseAddSub();
    while (this.peek().kind === 'op' && this.peek().value === '&') {
      this.consume();
      left = { kind: 'binary', op: '&', left, right: this.parseAddSub() };
    }
    return left;
  }

  private parseAddSub(): AstNode {
    let left = this.parseMulDiv();
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parseMulDiv() };
    }
    return left;
  }

  private parseMulDiv(): AstNode {
    let left = this.parsePower();
    while (this.peek().kind === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value;
      left = { kind: 'binary', op, left, right: this.parsePower() };
    }
    return left;
  }

  private parsePower(): AstNode {
    let base = this.parseUnary();
    while (this.peek().kind === 'op' && this.peek().value === '^') {
      this.consume();
      base = { kind: 'binary', op: '^', left: base, right: this.parseUnary() };
    }
    return base;
  }

  private parseUnary(): AstNode {
    if (this.peek().kind === 'op' && (this.peek().value === '-' || this.peek().value === '+')) {
      const op = this.consume().value as '+' | '-';
      return { kind: 'unary', op, operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parseArg(): AstNode {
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
      const range: RangeRefCoord = {
        sheetName: a.sheetName ?? b.sheetName,
        r1: Math.min(a.row, b.row),
        c1: Math.min(a.col, b.col),
        r2: Math.max(a.row, b.row),
        c2: Math.max(a.col, b.col),
      };
      this.rangeRefs.push(range);
      return { kind: 'rangeRef', range };
    }
    return this.parseComparison();
  }

  private parsePrimary(): AstNode {
    const tok = this.peek();
    if (tok.kind === 'num') {
      this.consume();
      return { kind: 'literal', value: Number(tok.value) };
    }
    if (tok.kind === 'str') {
      this.consume();
      return { kind: 'literal', value: tok.value };
    }
    if (tok.kind === 'bool') {
      this.consume();
      return { kind: 'literal', value: tok.value === 'TRUE' };
    }
    if (tok.kind === 'ref') {
      this.consume();
      const coord = parseCellCoord(tok.value);
      if (!coord) throw new FormulaEvalError('#REF!');
      this.cellRefs.push(coord);
      return { kind: 'cellRef', coord };
    }
    if (tok.kind === 'lparen') {
      this.consume();
      const node = this.parseComparison();
      if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#VALUE!');
      this.consume();
      return node;
    }
    if (tok.kind === 'ident') {
      const name = this.consume().value;
      if (this.peek().kind !== 'lparen') throw new FormulaEvalError('#NAME?');
      this.consume();
      const args: AstNode[] = [];
      if (this.peek().kind !== 'rparen') {
        args.push(this.parseArg());
        while (this.peek().kind === 'comma') {
          this.consume();
          args.push(this.parseArg());
        }
      }
      if (this.peek().kind !== 'rparen') throw new FormulaEvalError('#VALUE!');
      this.consume();
      return { kind: 'call', name, args };
    }
    throw new FormulaEvalError('#VALUE!');
  }
}

export function compileFormulaCached(formula: string): CompiledFormula {
  const clean = formula.trim().replace(/^=/, '');
  const hit = astCache.get(clean);
  if (hit) return hit;

  const tokens = tokenizeFormula(clean);
  const compiler = new AstCompiler(tokens);
  const compiled: CompiledFormula = {
    ast: compiler.compile(),
    cellRefs: compiler.cellRefs,
    rangeRefs: compiler.rangeRefs,
  };

  if (astCache.size >= MAX_AST_CACHE_SIZE) {
    const oldest = astCache.keys().next().value;
    if (oldest !== undefined) astCache.delete(oldest);
  }
  astCache.set(clean, compiled);
  return compiled;
}

export function getFormulaAstCacheSize(): number {
  return astCache.size;
}

interface EvalContext {
  workbook: ParsedWorkbook;
  currentSheetIndex: number;
  visiting: Set<string>;
  memo: Map<string, FormulaScalar>;
  steps: number;
  depth: number;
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

function tick(ctx: EvalContext): void {
  ctx.steps++;
  if (ctx.steps > MAX_EVAL_STEPS) {
    throw new FormulaEvalError('#LIMIT!');
  }
}

function readCellScalar(ctx: EvalContext, sheetIdx: number, row: number, col: number): FormulaScalar {
  const key = `${sheetIdx}:${row}:${col}`;
  if (ctx.memo.has(key)) return ctx.memo.get(key)!;
  if (ctx.visiting.has(key)) throw new FormulaEvalError('#CYCLE!');

  const sheet = ctx.workbook.sheets[sheetIdx];
  const cell = sheet?.rows[row]?.[col];
  if (!cell || cell.type === 'empty') return null;

  if (cell.formula) {
    if (ctx.depth + 1 > MAX_RECURSION_DEPTH) throw new FormulaEvalError('#CYCLE!');
    ctx.visiting.add(key);
    try {
      const compiled = compileFormulaCached(cell.formula);
      const val = evalAstScalar(compiled.ast, {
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

function evalAstArg(node: AstNode, ctx: EvalContext): ArgValue {
  tick(ctx);
  if (node.kind === 'rangeRef') {
    const r = node.range;
    const sheetIdx = resolveSheetIndex(ctx, r.sheetName);
    const total = (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);
    if (total > MAX_RANGE_CELLS) throw new FormulaEvalError('#LIMIT!');
    const matrix: FormulaScalar[][] = [];
    for (let row = r.r1; row <= r.r2; row++) {
      const rowVals: FormulaScalar[] = [];
      for (let col = r.c1; col <= r.c2; col++) {
        tick(ctx);
        rowVals.push(readCellScalar(ctx, sheetIdx, row, col));
      }
      matrix.push(rowVals);
    }
    return { kind: 'range', matrix };
  }
  return { kind: 'scalar', value: evalAstScalar(node, ctx) };
}

function evalAstScalar(node: AstNode, ctx: EvalContext): FormulaScalar {
  tick(ctx);
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'cellRef': {
      const sheetIdx = resolveSheetIndex(ctx, node.coord.sheetName);
      return readCellScalar(ctx, sheetIdx, node.coord.row, node.coord.col);
    }
    case 'rangeRef': {
      const sheetIdx = resolveSheetIndex(ctx, node.range.sheetName);
      return readCellScalar(ctx, sheetIdx, node.range.r1, node.range.c1);
    }
    case 'unary': {
      const v = toNumber(evalAstScalar(node.operand, ctx));
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const left = evalAstScalar(node.left, ctx);
      const right = evalAstScalar(node.right, ctx);
      switch (node.op) {
        case '+':
          return toNumber(left) + toNumber(right);
        case '-':
          return toNumber(left) - toNumber(right);
        case '*':
          return toNumber(left) * toNumber(right);
        case '/': {
          const denom = toNumber(right);
          if (denom === 0) throw new FormulaEvalError('#DIV/0!');
          return toNumber(left) / denom;
        }
        case '^':
          return Math.pow(toNumber(left), toNumber(right));
        case '&':
          return toStringVal(left) + toStringVal(right);
        default: {
          const cmp =
            typeof left === 'number' && typeof right === 'number'
              ? left - right
              : toStringVal(left).toLowerCase().localeCompare(toStringVal(right).toLowerCase());
          if (node.op === '=') return cmp === 0;
          if (node.op === '<>') return cmp !== 0;
          if (node.op === '<') return cmp < 0;
          if (node.op === '<=') return cmp <= 0;
          if (node.op === '>') return cmp > 0;
          return cmp >= 0;
        }
      }
    }
    case 'call': {
      // Short-circuit IFERROR and IF before evaluating unnecessary branches
      if (node.name === 'IFERROR') {
        try {
          return node.args[0] ? evalAstScalar(node.args[0], ctx) : '';
        } catch {
          return node.args[1] ? evalAstScalar(node.args[1], ctx) : '';
        }
      }
      if (node.name === 'IF') {
        const cond = node.args[0] ? toBool(evalAstScalar(node.args[0], ctx)) : false;
        return cond
          ? (node.args[1] ? evalAstScalar(node.args[1], ctx) : true)
          : (node.args[2] ? evalAstScalar(node.args[2], ctx) : false);
      }
      const args = node.args.map((a) => evalAstArg(a, ctx));
      return evalFunction(node.name, args);
    }
  }
}

function evalFunction(name: string, args: ArgValue[]): FormulaScalar {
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

function formatScalarOutput(res: FormulaScalar): string {
  if (res === null) return '';
  if (typeof res === 'boolean') return res ? 'TRUE' : 'FALSE';
  if (typeof res === 'number') {
    if (!Number.isFinite(res)) return '#NUM!';
    return String(Number(res.toFixed(10)));
  }
  return String(res);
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
    const clean = formula.trim().replace(/^=/, '');
    if (!clean) return '';
    const compiled = compileFormulaCached(clean);
    return formatScalarOutput(evalAstScalar(compiled.ast, ctx));
  } catch (err) {
    if (err instanceof FormulaEvalError) return err.excelError;
    return '#ERR!';
  }
}

interface RangeSubscriber {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  dependentKey: string;
}

interface FormulaNodeRecord {
  key: string;
  sheetIdx: number;
  row: number;
  col: number;
  formula: string;
}

interface DependencyGraphIndex {
  /** Direct reverse edges: sourceCellKey -> dependent formula cell keys */
  directDependents: Map<string, Set<string>>;
  /** Range subscriptions per target sheetIdx */
  rangeDependents: Map<number, RangeSubscriber[]>;
  /** All formula nodes indexed by `sheetIdx:row:col` */
  formulaNodes: Map<string, FormulaNodeRecord>;
}

const graphCache = new WeakMap<ParsedWorkbook, DependencyGraphIndex>();

function resolveTargetSheet(workbook: ParsedWorkbook, currentSheetIdx: number, sheetName?: string): number {
  if (!sheetName) return currentSheetIdx;
  return workbook.sheets.findIndex((s) => s.name.toLowerCase() === sheetName.toLowerCase());
}

function registerFormulaInGraph(
  graph: DependencyGraphIndex,
  workbook: ParsedWorkbook,
  rec: FormulaNodeRecord,
): void {
  graph.formulaNodes.set(rec.key, rec);
  try {
    const compiled = compileFormulaCached(rec.formula);
    for (const ref of compiled.cellRefs) {
      const tSheet = resolveTargetSheet(workbook, rec.sheetIdx, ref.sheetName);
      if (tSheet < 0) continue;
      const srcKey = `${tSheet}:${ref.row}:${ref.col}`;
      let set = graph.directDependents.get(srcKey);
      if (!set) {
        set = new Set();
        graph.directDependents.set(srcKey, set);
      }
      set.add(rec.key);
    }
    for (const rng of compiled.rangeRefs) {
      const tSheet = resolveTargetSheet(workbook, rec.sheetIdx, rng.sheetName);
      if (tSheet < 0) continue;
      let list = graph.rangeDependents.get(tSheet);
      if (!list) {
        list = [];
        graph.rangeDependents.set(tSheet, list);
      }
      list.push({ r1: rng.r1, c1: rng.c1, r2: rng.r2, c2: rng.c2, dependentKey: rec.key });
    }
  } catch {
    // Malformed formula still stays registered in formulaNodes so it reports error cleanly
  }
}

export function invalidateFormulaGraph(workbook: ParsedWorkbook): void {
  graphCache.delete(workbook);
}

function getOrBuildDependencyGraph(workbook: ParsedWorkbook): DependencyGraphIndex {
  const cached = graphCache.get(workbook);
  if (cached) return cached;

  const graph: DependencyGraphIndex = {
    directDependents: new Map(),
    rangeDependents: new Map(),
    formulaNodes: new Map(),
  };

  for (let sIdx = 0; sIdx < workbook.sheets.length; sIdx++) {
    const sheet = workbook.sheets[sIdx];
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (!cell?.formula) continue;
        registerFormulaInGraph(graph, workbook, {
          key: `${sIdx}:${r}:${c}`,
          sheetIdx: sIdx,
          row: r,
          col: c,
          formula: cell.formula,
        });
      }
    }
  }

  graphCache.set(workbook, graph);
  return graph;
}

function findDirectAndRangeDependents(
  graph: DependencyGraphIndex,
  sheetIdx: number,
  row: number,
  col: number,
): string[] {
  const key = `${sheetIdx}:${row}:${col}`;
  const out = new Set<string>();
  const direct = graph.directDependents.get(key);
  if (direct) {
    for (const d of direct) out.add(d);
  }
  const ranges = graph.rangeDependents.get(sheetIdx);
  if (ranges) {
    for (const rng of ranges) {
      if (row >= rng.r1 && row <= rng.r2 && col >= rng.c1 && col <= rng.c2) {
        out.add(rng.dependentKey);
      }
    }
  }
  return Array.from(out);
}

/**
 * Incremental DAG recalculation: starting from edited `changedCells`, discovers ONLY
 * reachable dependent formula cells via BFS, computes a 3-color topological order
 * (detecting cycles in O(V+E)), and evaluates each dirty formula once using cached ASTs.
 */
export function recalculateDirtyCells(
  workbook: ParsedWorkbook,
  changedCells: Array<{ sheetIndex: number; row: number; col: number }>,
  maxDisplayChars = 2000,
): number {
  if (changedCells.length === 0) return 0;
  // Rebuild graph cleanly if edited cell added/removed/changed a formula
  const graph = getOrBuildDependencyGraph(workbook);
  for (const ch of changedCells) {
    const key = `${ch.sheetIndex}:${ch.row}:${ch.col}`;
    const cell = workbook.sheets[ch.sheetIndex]?.rows[ch.row]?.[ch.col];
    const prev = graph.formulaNodes.get(key);
    if ((cell?.formula ?? '') !== (prev?.formula ?? '')) {
      invalidateFormulaGraph(workbook);
      break;
    }
  }

  const activeGraph = getOrBuildDependencyGraph(workbook);
  const dirtyKeys = new Set<string>();
  const queue: Array<{ sheetIdx: number; row: number; col: number }> = [];

  for (const ch of changedCells) {
    const selfKey = `${ch.sheetIndex}:${ch.row}:${ch.col}`;
    if (activeGraph.formulaNodes.has(selfKey) && !dirtyKeys.has(selfKey)) {
      dirtyKeys.add(selfKey);
    }
    queue.push({ sheetIdx: ch.sheetIndex, row: ch.row, col: ch.col });
  }

  // BFS transitive closure over reverse dependency edges
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const deps = findDirectAndRangeDependents(activeGraph, curr.sheetIdx, curr.row, curr.col);
    for (const depKey of deps) {
      if (dirtyKeys.has(depKey)) continue;
      dirtyKeys.add(depKey);
      const rec = activeGraph.formulaNodes.get(depKey);
      if (rec) queue.push({ sheetIdx: rec.sheetIdx, row: rec.row, col: rec.col });
    }
  }

  if (dirtyKeys.size === 0) return 0;
  return evaluateFormulaSubset(workbook, activeGraph, dirtyKeys, maxDisplayChars);
}

/**
 * Full workbook recalculation using cached ASTs and 3-color DFS topological evaluation.
 */
export function recalculateWorkbookFormulas(
  workbook: ParsedWorkbook,
  maxDisplayChars = 2000,
): number {
  invalidateFormulaGraph(workbook);
  const graph = getOrBuildDependencyGraph(workbook);
  if (graph.formulaNodes.size === 0) return 0;
  return evaluateFormulaSubset(workbook, graph, new Set(graph.formulaNodes.keys()), maxDisplayChars);
}

function evaluateFormulaSubset(
  workbook: ParsedWorkbook,
  graph: DependencyGraphIndex,
  targetKeys: Set<string>,
  maxDisplayChars: number,
): number {
  // 3-color DFS topological sort (0=unvisited, 1=visiting/cycle, 2=done)
  const color = new Map<string, 0 | 1 | 2>();
  const cycleKeys = new Set<string>();
  const topoOrder: string[] = [];

  const dfs = (key: string) => {
    const state = color.get(key) ?? 0;
    if (state === 2) return;
    if (state === 1) {
      cycleKeys.add(key);
      return;
    }
    color.set(key, 1);
    const rec = graph.formulaNodes.get(key);
    if (rec) {
      const deps = findDirectAndRangeDependents(graph, rec.sheetIdx, rec.row, rec.col);
      for (const d of deps) {
        if (targetKeys.has(d)) {
          if (color.get(d) === 1) {
            cycleKeys.add(key);
            cycleKeys.add(d);
          } else {
            dfs(d);
          }
        }
      }
    }
    color.set(key, 2);
    topoOrder.push(key);
  };

  for (const key of targetKeys) {
    if ((color.get(key) ?? 0) === 0) dfs(key);
  }
  // Post-order over reverse-dependency edges yields exact source-before-dependent order when reversed!
  topoOrder.reverse();

  const memo = new Map<string, FormulaScalar>();
  let updated = 0;

  for (const key of topoOrder) {
    const rec = graph.formulaNodes.get(key);
    if (!rec) continue;
    const sheet = workbook.sheets[rec.sheetIdx];
    const row = sheet?.rows[rec.row];
    const cell = row?.[rec.col];
    if (!cell || !cell.formula) continue;

    let display: string;
    if (cycleKeys.has(key)) {
      display = '#CYCLE!';
    } else {
      const ctx: EvalContext = {
        workbook,
        currentSheetIndex: rec.sheetIdx,
        visiting: new Set([key]),
        memo,
        steps: 0,
        depth: 0,
      };
      try {
        const compiled = compileFormulaCached(cell.formula);
        const val = evalAstScalar(compiled.ast, ctx);
        memo.set(key, val);
        display = formatScalarOutput(val);
      } catch (err) {
        display = err instanceof FormulaEvalError ? err.excelError : '#ERR!';
      }
    }

    const t = truncateCellText(display, maxDisplayChars);
    row[rec.col] = {
      ...cell,
      value: t.value,
      fullLength: t.fullLength,
      truncated: t.truncated,
      type: 'formula',
    };
    updated++;
  }

  return updated;
}
