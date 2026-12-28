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
import { inspectEncryptedFile } from '../adapters/encryptedAdapter';
import { parseSqlDump } from '../adapters/sqlDumpParser';
import { parseXapkToPayload, previewXapkEntry } from '../adapters/xapkAdapter';
import {
  parseSvgToPayload,
  parseTextToPayload,
  parseZipListingToPayload,
  previewZipEntryInMemory,
} from '../adapters/svgAndTextAdapter';
import { DEFAULT_ARCHIVE_LIMITS, type ArchiveGuardLimits } from '../core/archiveGuard';
import { SecretBuffer } from '../core/secretBuffer';
import { DEFAULT_SPREADSHEET_LIMITS, type SpreadsheetGuardLimits } from '../core/spreadsheetGuard';
import {
  ZipPasswordError,
  decryptAndUnzipEntry,
  listZipEntriesWithEncryption,
} from '../core/zipDecrypt';
import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeSvgImgDataUri } from '../core/sanitizer';
import { decodeAndValidateXmlBytes } from '../core/xmlGuard';
import { extname } from 'node:path';
import type { ViewerPayload } from '../core/protocol';

export type WorkerRequest =
  | {
      op: 'parseFile';
      kind: 'spreadsheet' | 'word' | 'presentation' | 'svg' | 'archive' | 'xapk' | 'sqlDump' | 'epub' | 'notebook' | 'email' | 'cert' | 'encrypted' | 'text';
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
      isXapk?: boolean;
      passwordBytes?: Uint8Array;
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
    if (req.isXapk) {
      return previewXapkEntry(req.bytes, req.entryPath, archiveLimits);
    }

    // Check if entry is password-encrypted before plain unzip
    let entryMeta: ReturnType<typeof listZipEntriesWithEncryption>[number] | undefined;
    try {
      entryMeta = listZipEntriesWithEncryption(req.bytes).find((e) => e.path === req.entryPath);
    } catch {
      entryMeta = undefined;
    }

    if (entryMeta?.isEncrypted) {
      if (!req.passwordBytes || req.passwordBytes.byteLength === 0) {
        return {
          contentType: 'binary',
          content: `Entry "${req.entryPath}" is encrypted (${entryMeta.encryptionMethod}). Enter password to decrypt in memory.`,
          truncated: false,
          passwordRequired: true,
        };
      }

      const secret = new SecretBuffer(req.passwordBytes);
      req.passwordBytes.fill(0);
      try {
        const data = await decryptAndUnzipEntry(req.bytes, req.entryPath, secret, archiveLimits);
        const ext = extname(req.entryPath).toLowerCase();
        if (ext === '.svg') {
          const { text } = decodeAndValidateXmlBytes(data);
          return { contentType: 'image', content: buildSafeSvgImgDataUri(text), truncated: false };
        }
        const imgMime: Record<string, string> = {
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gif': 'image/gif',
          '.webp': 'image/webp',
        };
        if (imgMime[ext] && data.byteLength <= 5 * 1024 * 1024) {
          return {
            contentType: 'image',
            content: `data:${imgMime[ext]};base64,${Buffer.from(data).toString('base64')}`,
            truncated: false,
          };
        }
        const maxPreview = 256 * 1024;
        const truncated = data.byteLength > maxPreview;
        const slice = truncated ? data.subarray(0, maxPreview) : data;
        let hasNull = false;
        for (let i = 0; i < Math.min(slice.byteLength, 512); i++) {
          if (slice[i] === 0) {
            hasNull = true;
            break;
          }
        }
        if (hasNull && !(slice[0] === 0xff && slice[1] === 0xfe) && !(slice[0] === 0xfe && slice[1] === 0xff)) {
          return {
            contentType: 'binary',
            content: `Decrypted binary entry (${data.byteLength} bytes).`,
            truncated,
          };
        }
        const { text } = detectAndDecodeBuffer(slice);
        return { contentType: 'text', content: text, truncated };
      } catch (err) {
        if (err instanceof ZipPasswordError) {
          return {
            contentType: 'binary',
            content: err.message,
            truncated: false,
            passwordRequired: true,
            wrongPassword: true,
          };
        }
        throw err;
      } finally {
        secret.zeroOut();
      }
    }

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

  if (req.kind === 'sqlDump') {
    return {
      payload: parseSqlDump(req.bytes, req.fileName, hash),
      sha256Short: hash,
    } satisfies WorkerParseResponse;
  }

  if (req.kind === 'xapk') {
    return {
      payload: parseXapkToPayload(req.bytes, req.fileName, ext, hash, archiveLimits),
      sha256Short: hash,
    } satisfies WorkerParseResponse;
  }

  if (req.kind === 'encrypted') {
    return {
      payload: inspectEncryptedFile(req.bytes, req.fileName, ext, hash),
      sha256Short: hash,
    } satisfies WorkerParseResponse;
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
