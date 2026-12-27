// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { extname } from 'node:path';
import {
  DEFAULT_ARCHIVE_LIMITS,
  inspectZipCentralDirectory,
  safeUnzipEntries,
  validateZipHeaders,
  type ArchiveGuardLimits,
} from '../core/archiveGuard';
import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { ArchivePayload, HiddenTextSegment, SvgPayload, TextPayload } from '../core/protocol';
import { buildSafeSvgImgDataUri } from '../core/sanitizer';
import { assertSafeDecodedXml, decodeAndValidateXmlBytes } from '../core/xmlGuard';
import { listZipEntriesWithEncryption } from '../core/zipDecrypt';

export function parseSvgToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
  overrideEncoding?: string,
): SvgPayload {
  // Mandatory order: decode encoding first -> xmlGuard on decoded UTF-8 text
  const { text: rawXml, encoding } = decodeAndValidateXmlBytes(bytes, {}, overrideEncoding);

  // Extract non-rendered metadata tags (<desc>, <title>, <metadata>) as hidden text for prompt injection defense
  const hiddenSegments: HiddenTextSegment[] = [];
  for (const tag of ['desc', 'title', 'metadata']) {
    const re = new RegExp(`<\\s*${tag}\\b[^>]*>([\\s\\S]*?)<\\s*\\/\\s*${tag}\\s*>`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(rawXml)) !== null) {
      const inner = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (inner) {
        hiddenSegments.push({
          location: `<${tag}>`,
          reason: `Non-visual SVG <${tag}> node`,
          text: inner,
        });
      }
    }
  }

  // Visible <text> elements only
  const visibleTexts: string[] = [];
  const textRe = /<\s*text\b[^>]*>([\s\S]*?)<\s*\/\s*text\s*>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = textRe.exec(rawXml)) !== null) {
    const clean = tm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean) visibleTexts.push(clean);
  }

  const safeDataUri = buildSafeSvgImgDataUri(rawXml);
  const warnings: string[] = [];
  if (hiddenSegments.length > 0) {
    warnings.push(`SVG contains ${hiddenSegments.length} metadata/desc/title node(s) isolated in Markdown export.`);
  }

  return {
    kind: 'svg',
    safeDataUri,
    rawXml,
    encoding,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'svg',
      sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(
        visibleTexts.length > 0 ? visibleTexts.join('\n') : '(SVG graphic with no visible <text> elements)',
      ),
      hiddenSegments,
      includeHidden: false,
    }),
  };
}

export function parseZipListingToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): ArchivePayload {
  const entries = inspectZipCentralDirectory(bytes);
  validateZipHeaders(entries, archiveLimits, 0);

  let encEntries: ReturnType<typeof listZipEntriesWithEncryption> = [];
  try {
    encEntries = listZipEntriesWithEncryption(bytes);
  } catch {
    // Fallback to plain metadata if encryption header inspection fails
  }
  const encMap = new Map(encEntries.map((e) => [e.path, e]));

  let totalCompressed = 0;
  let totalUncompressed = 0;
  let hasEncryptedEntries = false;
  for (const e of entries) {
    totalCompressed += e.compressedSize;
    totalUncompressed += e.uncompressedSize;
    if (encMap.get(e.path)?.isEncrypted) hasEncryptedEntries = true;
  }

  const mdLines = entries
    .slice(0, 500)
    .map(
      (e) =>
        `- \`${escapeUntrustedMarkdownText(e.path)}\`${encMap.get(e.path)?.isEncrypted ? ' 🔒' : ''} (${e.uncompressedSize} B uncompressed, ${e.compressedSize} B compressed)`,
    );

  const warnings: string[] = [];
  if (hasEncryptedEntries) {
    warnings.push('Archive contains password-encrypted entries (ZipCrypto / WinZip AES). Enter password to preview in memory.');
  }
  if (entries.length > 500) {
    warnings.push(`Showing full tree (${entries.length} entries); Markdown lists first 500.`);
  }

  return {
    kind: 'archive',
    entries: entries.map((e) => {
      const enc = encMap.get(e.path);
      return {
        path: e.path,
        compressedSize: e.compressedSize,
        uncompressedSize: e.uncompressedSize,
        isDirectory: e.isDirectory,
        isEncrypted: enc?.isEncrypted ?? false,
        encryptionMethod: enc?.encryptionMethod ?? 'none',
      };
    }),
    totalCompressed,
    totalUncompressed,
    hasEncryptedEntries,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'zip-archive',
      sha256Short,
      bodyMarkdown: mdLines.join('\n'),
    }),
  };
}

export function previewZipEntryInMemory(
  zipBytes: Uint8Array,
  entryPath: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): { contentType: 'text' | 'image' | 'binary'; content: string; truncated: boolean } {
  const { files } = safeUnzipEntries(zipBytes, archiveLimits, (p) => p === entryPath);
  const data = files[entryPath];
  if (!data) {
    throw new Error(`Archive entry not found: ${entryPath}`);
  }

  const ext = extname(entryPath).toLowerCase();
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

  // Heuristic check if binary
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
      content: `Binary entry (${data.byteLength} bytes).`,
      truncated,
    };
  }

  const { text } = detectAndDecodeBuffer(slice);
  return { contentType: 'text', content: text, truncated };
}

export function parseTextToPayload(
  bytes: Uint8Array,
  fileName: string,
  extension: string,
  sha256Short?: string,
  overrideEncoding?: string,
  maxBytes = 2 * 1024 * 1024,
): TextPayload {
  const truncated = bytes.byteLength > maxBytes;
  const slice = truncated ? bytes.subarray(0, maxBytes) : bytes;
  const { text, encoding } = detectAndDecodeBuffer(slice, overrideEncoding);
  const warnings: string[] = [];

  if (extension === '.xml' || extension === '.rels' || extension === '.xhtml') {
    assertSafeDecodedXml(text);
  }
  if (truncated) {
    warnings.push(`Text preview truncated to ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }

  const lineCount = text.length === 0 ? 0 : text.split(/\r?\n/).length;
  return {
    kind: 'text',
    content: text,
    encoding,
    lineCount,
    truncated,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: `text (${encoding})`,
      sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(text.slice(0, 100_000)),
    }),
  };
}
