// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import {
  parseDelimitedWorkbook,
  parseOdsWorkbook,
  parseXlsxWorkbook,
  createSpreadsheetPayload,
  type ParsedWorkbook,
} from '../adapters/spreadsheetAdapter';
import { parseXlsWorkbook } from '../adapters/xlsBiff8Parser';
import { parseXlsbWorkbook } from '../adapters/xlsbParser';
import { buildParquetMarkdown, parseParquetToWorkbook } from '../adapters/parquetAdapter';
import { parseDocxToPayload, parseOdtToPayload, parseRtfToPayload } from '../adapters/wordAdapter';
import { parseLegacyDocToPayload } from '../adapters/docLegacyParser';
import { parseOdpToPayload, parsePptxToPayload } from '../adapters/presentationAdapter';
import { parseLegacyPptToPayload } from '../adapters/pptLegacyParser';
import { parseTarOrGzToPayload } from '../adapters/tarAndGzAdapter';
import { parseEpubToPayload } from '../adapters/epubAdapter';
import { parseIpynbToPayload } from '../adapters/ipynbAdapter';
import { parseEmlToPayload } from '../adapters/emailAdapter';
import { parseCalendarOrVcardToPayload } from '../adapters/calendarAdapter';
import { parseCertificateToPayload } from '../adapters/certAdapter';
import {
  parseSvgToPayload,
  parseTextToPayload,
  parseZipListingToPayload,
  previewZipEntryInMemory,
} from '../adapters/svgAndTextAdapter';
import { DEFAULT_ARCHIVE_LIMITS, type ArchiveGuardLimits } from '../core/archiveGuard';
import { DEFAULT_SPREADSHEET_LIMITS, type SpreadsheetGuardLimits } from '../core/spreadsheetGuard';
import type { ViewerPayload } from '../core/protocol';

export type WorkerRequest =
  | {
      op: 'parseFile';
      kind: 'spreadsheet' | 'word' | 'presentation' | 'svg' | 'archive' | 'epub' | 'notebook' | 'email' | 'cert' | 'text';
      bytes: Uint8Array;
      fileName: string;
      extension: string;
      overrideEncoding?: string;
      libreOfficeAvailable?: boolean;
      archiveLimits?: Partial<ArchiveGuardLimits>;
      sheetLimits?: Partial<SpreadsheetGuardLimits>;
    }
  | {
      op: 'previewZipEntry';
      bytes: Uint8Array;
      entryPath: string;
      archiveLimits?: Partial<ArchiveGuardLimits>;
    };

export interface WorkerParseResponse {
  payload: ViewerPayload;
  sha256Short: string;
  workbook?: ParsedWorkbook;
}

function sha256Short(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 12);
}

async function handleRequest(req: WorkerRequest): Promise<unknown> {
  const archiveLimits: ArchiveGuardLimits = {
    ...DEFAULT_ARCHIVE_LIMITS,
    ...(req.archiveLimits ?? {}),
  };

  if (req.op === 'previewZipEntry') {
    return previewZipEntryInMemory(req.bytes, req.entryPath, archiveLimits);
  }

  const hash = sha256Short(req.bytes);
  const ext = req.extension.toLowerCase();
  const sheetLimits: SpreadsheetGuardLimits = {
    ...DEFAULT_SPREADSHEET_LIMITS,
    ...(req.sheetLimits ?? {}),
  };

  if (req.kind === 'spreadsheet') {
    let workbook: ParsedWorkbook;
    if (ext === '.parquet') {
      workbook = await parseParquetToWorkbook(req.bytes, 500);
      const payload = createSpreadsheetPayload(workbook, req.fileName, hash, 200);
      payload.markdownExport = buildParquetMarkdown(workbook, req.fileName, hash) ?? payload.markdownExport;
      return { payload, sha256Short: hash, workbook } satisfies WorkerParseResponse;
    } else if (ext === '.csv' || ext === '.tsv') {
      workbook = parseDelimitedWorkbook(req.bytes, ext, req.overrideEncoding, sheetLimits);
    } else if (ext === '.ods') {
      workbook = parseOdsWorkbook(req.bytes, archiveLimits, sheetLimits);
    } else if (ext === '.xls') {
      const isZip = req.bytes.byteLength >= 4 && req.bytes[0] === 0x50 && req.bytes[1] === 0x4b;
      workbook = isZip
        ? parseXlsxWorkbook(req.bytes, archiveLimits, sheetLimits)
        : parseXlsWorkbook(req.bytes, sheetLimits, req.overrideEncoding);
    } else if (ext === '.xlsb') {
      workbook = parseXlsbWorkbook(req.bytes, archiveLimits, sheetLimits);
    } else {
      workbook = parseXlsxWorkbook(req.bytes, archiveLimits, sheetLimits);
    }

    const payload = createSpreadsheetPayload(workbook, req.fileName, hash, 200);
    return { payload, sha256Short: hash, workbook } satisfies WorkerParseResponse;
  }

  if (req.kind === 'word') {
    let payload: ViewerPayload;
    if (ext === '.rtf') {
      payload = parseRtfToPayload(req.bytes, req.fileName, hash, req.overrideEncoding);
    } else if (ext === '.odt') {
      payload = parseOdtToPayload(req.bytes, req.fileName, hash, archiveLimits);
    } else if (ext === '.doc') {
      const isZip = req.bytes.byteLength >= 4 && req.bytes[0] === 0x50 && req.bytes[1] === 0x4b;
      payload = isZip
        ? await parseDocxToPayload(req.bytes, req.fileName, hash, archiveLimits)
        : parseLegacyDocToPayload(req.bytes, req.fileName, hash);
    } else {
      payload = await parseDocxToPayload(req.bytes, req.fileName, hash, archiveLimits);
    }
    return { payload, sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'presentation') {
    let payload: ViewerPayload;
    if (ext === '.odp') {
      payload = parseOdpToPayload(req.bytes, req.fileName, Boolean(req.libreOfficeAvailable), hash, archiveLimits);
    } else if (ext === '.ppt') {
      const isZip = req.bytes.byteLength >= 4 && req.bytes[0] === 0x50 && req.bytes[1] === 0x4b;
      payload = isZip
        ? parsePptxToPayload(req.bytes, req.fileName, Boolean(req.libreOfficeAvailable), hash, archiveLimits)
        : parseLegacyPptToPayload(req.bytes, req.fileName, Boolean(req.libreOfficeAvailable), hash);
    } else {
      payload = parsePptxToPayload(req.bytes, req.fileName, Boolean(req.libreOfficeAvailable), hash, archiveLimits);
    }
    return { payload, sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'svg') {
    return { payload: parseSvgToPayload(req.bytes, req.fileName, hash, req.overrideEncoding), sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'archive') {
    const isTarOrGz =
      ext === '.tar' ||
      ext === '.gz' ||
      ext === '.tgz' ||
      (req.bytes.byteLength >= 2 && req.bytes[0] === 0x1f && req.bytes[1] === 0x8b);
    const payload = isTarOrGz
      ? parseTarOrGzToPayload(req.bytes, req.fileName, ext, hash, archiveLimits)
      : parseZipListingToPayload(req.bytes, req.fileName, hash, archiveLimits);
    return { payload, sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'epub') {
    return { payload: parseEpubToPayload(req.bytes, req.fileName, hash, archiveLimits), sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'notebook') {
    return { payload: parseIpynbToPayload(req.bytes, req.fileName, hash), sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'email') {
    const payload =
      ext === '.ics' || ext === '.vcf'
        ? parseCalendarOrVcardToPayload(req.bytes, req.fileName, ext, hash)
        : await parseEmlToPayload(req.bytes, req.fileName, hash);
    return { payload, sha256Short: hash } satisfies WorkerParseResponse;
  }

  if (req.kind === 'cert') {
    return { payload: parseCertificateToPayload(req.bytes, req.fileName, ext, hash), sha256Short: hash } satisfies WorkerParseResponse;
  }

  return { payload: parseTextToPayload(req.bytes, req.fileName, ext, hash, req.overrideEncoding), sha256Short: hash } satisfies WorkerParseResponse;
}

if (parentPort) {
  parentPort.on('message', async (req: WorkerRequest) => {
    try {
      const result = await handleRequest(req);
      parentPort?.postMessage({ ok: true, result });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      parentPort?.postMessage({ ok: false, error: error.message, errorName: error.name });
    }
  });
}
