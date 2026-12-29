// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const NON_ASCII_RE = /[^\x20-\x7e]/;
export const MAX_SEARCH_REGEX_LEN = 200;

export interface SmartSearchOptions {
  /** Match exact case and Vietnamese diacritics (default false = accent/case-insensitive) */
  matchExact?: boolean;
  /** Treat query as regular expression */
  useRegex?: boolean;
}

/**
 * Normalizes text for accent-insensitive Vietnamese & Latin search:
 * - Fast path for pure ASCII (no NFD allocation).
 * - Strips combining marks and maps `đ`/`Đ` -> `d`.
 */
export function foldVietnameseAccents(input: string): string {
  if (!input) return '';
  if (!NON_ASCII_RE.test(input)) return input.toLowerCase();
  return input
    .normalize('NFD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

export function tokenizeSearchClause(clause: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = clause.length;
  while (i < n) {
    while (i < n && /\s/.test(clause[i])) i++;
    if (i >= n) break;

    let buf = '';
    let inQuote = false;
    while (i < n) {
      const ch = clause[i];
      if (ch === '"') {
        inQuote = !inQuote;
        i++;
        continue;
      }
      if (!inQuote && /\s/.test(ch)) break;
      buf += ch;
      i++;
    }
    if (buf) tokens.push(buf);
  }
  return tokens;
}

export function splitOrClauses(rawQuery: string): string[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const clauses: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '"') {
      inQ = !inQ;
      cur += ch;
    } else if (!inQ && ch === '|') {
      if (cur.trim()) clauses.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) clauses.push(cur.trim());
  return clauses;
}

export function compileSafeRegex(
  pattern: string,
  matchExact: boolean,
  global = false,
): { regex: RegExp | null; error?: string } {
  const trimmed = pattern.trim();
  if (!trimmed) return { regex: null };
  if (trimmed.length > MAX_SEARCH_REGEX_LEN) {
    return { regex: null, error: `Regex too long (max ${MAX_SEARCH_REGEX_LEN} chars).` };
  }
  try {
    const flags = `${global ? 'g' : ''}${matchExact ? '' : 'i'}`;
    return { regex: new RegExp(trimmed, flags) };
  } catch (err) {
    return { regex: null, error: err instanceof Error ? err.message : 'Invalid regular expression.' };
  }
}

interface CompiledSmartMatcher {
  error?: string;
  test(text: string): boolean;
}

export function compileSmartMatcher(
  rawQuery: string,
  opts: SmartSearchOptions = {},
): CompiledSmartMatcher {
  const trimmed = rawQuery.trim();
  const matchExact = Boolean(opts.matchExact);
  const useRegex = Boolean(opts.useRegex);

  if (!trimmed) {
    return { test: () => true };
  }

  if (useRegex) {
    const { regex, error } = compileSafeRegex(trimmed, matchExact, false);
    if (error || !regex) {
      return { error: error ?? 'Invalid regular expression.', test: () => false };
    }
    return { test: (text: string) => regex.test(text) };
  }

  const parsedClauses = splitOrClauses(trimmed)
    .map((clause) =>
      tokenizeSearchClause(clause)
        .map((rawTok) => {
          let negated = false;
          let tok = rawTok;
          if (tok.startsWith('-') && tok.length > 1) {
            negated = true;
            tok = tok.slice(1);
          }
          const needle = matchExact ? tok : foldVietnameseAccents(tok);
          return needle ? { negated, needle } : null;
        })
        .filter((t): t is { negated: boolean; needle: string } => t !== null),
    )
    .filter((c) => c.length > 0);

  if (parsedClauses.length === 0) {
    return { test: () => true };
  }

  return {
    test: (text: string) => {
      const hay = matchExact ? text : foldVietnameseAccents(text);
      for (let cIdx = 0; cIdx < parsedClauses.length; cIdx++) {
        const clause = parsedClauses[cIdx];
        let allOk = true;
        for (let tIdx = 0; tIdx < clause.length; tIdx++) {
          const { negated, needle } = clause[tIdx];
          const found = hay.includes(needle);
          if (negated ? found : !found) {
            allOk = false;
            break;
          }
        }
        if (allOk) return true;
      }
      return false;
    },
  };
}

export function matchesSmartText(
  text: string,
  rawQuery: string,
  opts: SmartSearchOptions = {},
): { matched: boolean; error?: string } {
  const matcher = compileSmartMatcher(rawQuery, opts);
  if (matcher.error) return { matched: false, error: matcher.error };
  return { matched: matcher.test(text) };
}

export function extractTextHighlightTerms(rawQuery: string, matchExact: boolean): string[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const terms: string[] = [];
  for (const clause of splitOrClauses(trimmed)) {
    for (const rawTok of tokenizeSearchClause(clause)) {
      if (rawTok.startsWith('-') && rawTok.length > 1) continue;
      const norm = matchExact ? rawTok : foldVietnameseAccents(rawTok);
      if (norm && !terms.includes(norm)) terms.push(norm);
    }
  }
  return terms.sort((a, b) => b.length - a.length).slice(0, 10);
}

/**
 * Computes non-overlapping `[start, end)` highlight spans in original text,
 * supporting Vietnamese accent-insensitive matching (e.g. `"dak lak"` highlights `"Đắk Lắk"`).
 */
export function findTextHighlightRanges(
  text: string,
  rawQuery: string,
  opts: SmartSearchOptions = {},
): Array<[number, number]> {
  const trimmed = rawQuery.trim();
  if (!text || !trimmed) return [];
  const matchExact = Boolean(opts.matchExact);
  const useRegex = Boolean(opts.useRegex);
  const ranges: Array<[number, number]> = [];

  if (useRegex) {
    const { regex } = compileSafeRegex(trimmed, matchExact, true);
    if (!regex) return [];
    let m: RegExpExecArray | null;
    let guard = 0;
    while ((m = regex.exec(text)) !== null && guard < 200) {
      guard++;
      if (m[0].length === 0) {
        regex.lastIndex++;
        continue;
      }
      ranges.push([m.index, m.index + m[0].length]);
    }
    return ranges;
  }

  const terms = extractTextHighlightTerms(trimmed, matchExact);
  if (terms.length === 0) return [];

  if (matchExact) {
    for (const term of terms) {
      let pos = 0;
      while (pos < text.length) {
        const idx = text.indexOf(term, pos);
        if (idx === -1) break;
        ranges.push([idx, idx + term.length]);
        pos = idx + term.length;
      }
    }
  } else {
    let folded = '';
    const mapToOrig: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const f = foldVietnameseAccents(text[i]);
      for (let k = 0; k < f.length; k++) {
        folded += f[k];
        mapToOrig.push(i);
      }
    }

    for (const term of terms) {
      let pos = 0;
      while (pos < folded.length) {
        const idx = folded.indexOf(term, pos);
        if (idx === -1) break;
        const origStart = mapToOrig[idx];
        const origEnd = mapToOrig[idx + term.length - 1] + 1;
        ranges.push([origStart, origEnd]);
        pos = idx + term.length;
      }
    }
  }

  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1];
    if (ranges[i][0] <= last[1]) {
      last[1] = Math.max(last[1], ranges[i][1]);
    } else {
      merged.push(ranges[i]);
    }
  }
  return merged;
}

export function searchLinesInText(
  content: string,
  rawQuery: string,
  opts: SmartSearchOptions = {},
): { lines: string[]; matchingLineIndices: number[]; totalMatchCount: number; error?: string } {
  const lines = content.split(/\r?\n/);
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { lines, matchingLineIndices: [], totalMatchCount: 0 };
  }
  const matcher = compileSmartMatcher(trimmed, opts);
  if (matcher.error) {
    return { lines, matchingLineIndices: [], totalMatchCount: 0, error: matcher.error };
  }

  const matchingLineIndices: number[] = [];
  let totalMatchCount = 0;
  for (let i = 0; i < lines.length; i++) {
    if (matcher.test(lines[i])) {
      matchingLineIndices.push(i);
      const spans = findTextHighlightRanges(lines[i], trimmed, opts);
      totalMatchCount += Math.max(1, spans.length);
    }
  }
  return { lines, matchingLineIndices, totalMatchCount };
}
