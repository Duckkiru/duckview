// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

/**
 * Built-in OOXML numFmtId table (ECMA-376 §18.8.30).
 */
const BUILTIN_NUM_FMTS: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  14: 'dd/mm/yyyy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'dd/mm/yyyy h:mm',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  49: '@',
};

const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

export interface ParsedStylesInfo {
  /** Maps cell `@_s` (xf index) -> OOXML numFmtId */
  xfNumFmtIds: number[];
  /** Maps custom numFmtId -> formatCode string */
  customNumFmts: Map<number, string>;
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

export function extractStylesInfo(parsedStylesXml: Record<string, unknown>): ParsedStylesInfo {
  const styleSheet = parsedStylesXml.styleSheet as Record<string, unknown> | undefined;
  const customNumFmts = new Map<number, string>();
  const numFmtsNode = styleSheet?.numFmts as Record<string, unknown> | undefined;
  for (const nf of asArray(numFmtsNode?.numFmt)) {
    const rec = nf as Record<string, unknown>;
    const id = parseInt(String(rec['@_numFmtId'] ?? ''), 10);
    const code = typeof rec['@_formatCode'] === 'string' ? rec['@_formatCode'] : '';
    if (Number.isFinite(id) && code) {
      customNumFmts.set(id, code);
    }
  }

  const xfNumFmtIds: number[] = [];
  const cellXfsNode = styleSheet?.cellXfs as Record<string, unknown> | undefined;
  for (const xf of asArray(cellXfsNode?.xf)) {
    const rec = xf as Record<string, unknown>;
    const id = parseInt(String(rec['@_numFmtId'] ?? '0'), 10);
    xfNumFmtIds.push(Number.isFinite(id) ? id : 0);
  }

  return { xfNumFmtIds, customNumFmts };
}

function stripFormatLiterals(code: string): string {
  return code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '');
}

export function isDateNumberFormat(numFmtId: number, customNumFmts: Map<number, string>): boolean {
  if (DATE_FMT_IDS.has(numFmtId)) return true;
  const code = customNumFmts.get(numFmtId) ?? BUILTIN_NUM_FMTS[numFmtId];
  if (!code || code === 'General' || code === '@') return false;
  const firstSection = stripFormatLiterals(code.split(';')[0] ?? '');
  return /[ymdhs]/i.test(firstSection) && !/[#0?]/.test(firstSection.replace(/s\.0+/gi, ''));
}

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

/**
 * Converts an Excel 1900-system serial date number (including the Lotus 1-2-3 leap-year offset)
 * into a clean human-readable date/time string.
 */
export function formatExcelSerialDate(serial: number, formatCode: string): string {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) {
    return String(serial);
  }
  const hasTime = /h|s|am\/pm/i.test(stripFormatLiterals(formatCode));
  const hasDate = /[yd]/i.test(stripFormatLiterals(formatCode));

  // Excel epoch: 1899-12-30 UTC accounts for the 1900-02-29 bug for serial >= 60
  const adjustedSerial = serial >= 60 ? serial : serial + 1;
  const totalMs = Math.round(adjustedSerial * 86_400_000);
  const baseMs = Date.UTC(1899, 11, 30);
  const dt = new Date(baseMs + totalMs);

  const yyyy = dt.getUTCFullYear();
  const mm = pad2(dt.getUTCMonth() + 1);
  const dd = pad2(dt.getUTCDate());
  const hh = pad2(dt.getUTCHours());
  const mi = pad2(dt.getUTCMinutes());
  const ss = pad2(dt.getUTCSeconds());

  if (!hasDate && hasTime) {
    return /s/i.test(formatCode) ? `${hh}:${mi}:${ss}` : `${hh}:${mi}`;
  }
  const isIso = /yyyy[-/]mm[-/]dd/i.test(formatCode);
  const datePart = isIso ? `${yyyy}-${mm}-${dd}` : `${dd}/${mm}/${yyyy}`;
  if (hasTime && (dt.getUTCHours() !== 0 || dt.getUTCMinutes() !== 0 || dt.getUTCSeconds() !== 0)) {
    return `${datePart} ${hh}:${mi}`;
  }
  return datePart;
}

function addThousandsSep(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Formats a numeric Excel value using its resolved OOXML style (`numFmtId` + custom formats).
 */
export function formatExcelNumber(
  num: number,
  styleIndex: number | undefined,
  styles?: ParsedStylesInfo,
): { text: string; isDate: boolean } {
  if (!Number.isFinite(num)) return { text: String(num), isDate: false };
  if (styleIndex === undefined || !styles) return { text: String(num), isDate: false };

  const numFmtId = styles.xfNumFmtIds[styleIndex] ?? 0;
  const code = styles.customNumFmts.get(numFmtId) ?? BUILTIN_NUM_FMTS[numFmtId] ?? 'General';
  if (code === 'General' || code === '@' || numFmtId === 0) {
    return { text: String(num), isDate: false };
  }

  if (isDateNumberFormat(numFmtId, styles.customNumFmts)) {
    return { text: formatExcelSerialDate(num, code), isDate: true };
  }

  const section = code.split(';')[0] ?? code;
  const stripped = stripFormatLiterals(section);

  // Percentage
  if (stripped.includes('%')) {
    const decMatch = stripped.match(/\.([0#]+)/);
    const decimals = decMatch ? decMatch[1].length : 0;
    return { text: `${(num * 100).toFixed(decimals)}%`, isDate: false };
  }

  // Currency prefix / suffix detection
  let prefix = '';
  let suffix = '';
  if (/₫|vnd/i.test(section)) suffix = ' ₫';
  else if (/\$/i.test(section)) prefix = '$';
  else if (/€/.test(section)) suffix = ' €';

  const useGrouping = stripped.includes(',');
  const decMatch = stripped.match(/\.([0#]+)/);
  const decimals = decMatch ? decMatch[1].length : 0;
  const fixed = decimals > 0 ? Math.abs(num).toFixed(decimals) : String(Math.round(Math.abs(num)));
  const [intPart, fracPart] = fixed.split('.');
  const formattedInt = useGrouping ? addThousandsSep(intPart) : intPart;
  const sign = num < 0 ? '-' : '';
  const body = fracPart !== undefined ? `${formattedInt}.${fracPart}` : formattedInt;

  return { text: `${sign}${prefix}${body}${suffix}`, isDate: false };
}
