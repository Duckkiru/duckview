// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

export interface SpreadsheetGuardLimits {
  maxTotalExpandedStringBytes: number;
  maxCellDisplayChars: number;
  maxRowsPerSheet: number;
  maxColsPerSheet: number;
  maxMergedCellSpan: number;
}

export const DEFAULT_SPREADSHEET_LIMITS: SpreadsheetGuardLimits = {
  maxTotalExpandedStringBytes: 64 * 1024 * 1024,
  maxCellDisplayChars: 2000,
  maxRowsPerSheet: 200_000,
  maxColsPerSheet: 1024,
  maxMergedCellSpan: 10_000,
};

export class SpreadsheetBombError extends Error {
  constructor(
    public readonly code: 'STRING_BUDGET_EXCEEDED' | 'MERGED_SPAN_EXCEEDED' | 'DIMENSIONS_EXCEEDED',
    message: string,
  ) {
    super(message);
    this.name = 'SpreadsheetBombError';
  }
}

export class SpreadsheetStringBudget {
  private usedBytes = 0;

  constructor(private readonly maxBytes: number = DEFAULT_SPREADSHEET_LIMITS.maxTotalExpandedStringBytes) {}

  consume(str: string): void {
    // Estimate UTF-16 JS memory footprint (~2 bytes per code unit)
    this.usedBytes += str.length * 2;
    if (this.usedBytes > this.maxBytes) {
      throw new SpreadsheetBombError(
        'STRING_BUDGET_EXCEEDED',
        `Spreadsheet expanded string memory exceeded safe cap (${Math.round(this.maxBytes / (1024 * 1024))} MB). Possible Shared Strings Bomb.`,
      );
    }
  }

  getUsedBytes(): number {
    return this.usedBytes;
  }
}

export function truncateCellText(
  rawText: string,
  maxDisplayChars: number = DEFAULT_SPREADSHEET_LIMITS.maxCellDisplayChars,
): { value: string; fullLength: number; truncated: boolean } {
  if (rawText.length <= maxDisplayChars) {
    return { value: rawText, fullLength: rawText.length, truncated: false };
  }
  return {
    value: rawText.slice(0, maxDisplayChars) + '…',
    fullLength: rawText.length,
    truncated: true,
  };
}

export function assertSafeMergeSpan(
  top: number,
  left: number,
  bottom: number,
  right: number,
  maxSpan: number = DEFAULT_SPREADSHEET_LIMITS.maxMergedCellSpan,
): void {
  const rows = Math.max(1, bottom - top + 1);
  const cols = Math.max(1, right - left + 1);
  if (rows * cols > maxSpan) {
    throw new SpreadsheetBombError(
      'MERGED_SPAN_EXCEEDED',
      `Merged cell range (${rows}x${cols} = ${rows * cols} cells) exceeds safe limit (${maxSpan}).`,
    );
  }
}
