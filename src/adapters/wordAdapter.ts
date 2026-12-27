// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import mammoth from 'mammoth';
import { safeUnzipEntries, DEFAULT_ARCHIVE_LIMITS, type ArchiveGuardLimits } from '../core/archiveGuard';
import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { HiddenTextSegment, WordPayload } from '../core/protocol';
import { parseSafeXmlBytes, validatePackageXmlEntries } from '../core/safeXmlLoader';
import { sanitizeUntrustedHtml } from '../core/sanitizer';

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractNodeText(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (typeof node === 'object') {
    const o = node as Record<string, unknown>;
    if ('#text' in o) return extractNodeText(o['#text']);
    let acc = '';
    for (const [k, v] of Object.entries(o)) {
      if (k.startsWith('@_')) continue;
      acc += extractNodeText(v);
    }
    return acc;
  }
  return '';
}

/**
 * Inspects `word/document.xml` for hidden text runs (`w:vanish`, `w:webHidden`, white text,
 * tiny <=1pt font) used in indirect prompt injection attacks.
 */
export function detectDocxHiddenText(documentXmlBytes: Uint8Array): HiddenTextSegment[] {
  const hidden: HiddenTextSegment[] = [];
  const { parsed } = parseSafeXmlBytes<Record<string, unknown>>(documentXmlBytes);

  let paragraphIndex = 0;

  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const obj = node as Record<string, unknown>;

    if ('w:p' in obj) {
      for (const p of asArray(obj['w:p'])) {
        paragraphIndex++;
        const pObj = p as Record<string, unknown>;
        for (const r of asArray(pObj?.['w:r'])) {
          const rObj = r as Record<string, unknown>;
          const rPr = rObj?.['w:rPr'] as Record<string, unknown> | undefined;
          const runText = extractNodeText(rObj?.['w:t']).trim();
          if (!runText || !rPr) continue;

          const reasons: string[] = [];
          if ('w:vanish' in rPr) {
            const vanishVal = (rPr['w:vanish'] as Record<string, string>)?.['@_w:val'];
            if (vanishVal !== '0' && vanishVal !== 'false') {
              reasons.push('w:vanish');
            }
          }
          if ('w:webHidden' in rPr) {
            reasons.push('w:webHidden');
          }
          const colorVal = (rPr['w:color'] as Record<string, string>)?.['@_w:val']?.toUpperCase();
          if (colorVal === 'FFFFFF' || colorVal === 'FEFEFE') {
            reasons.push(`white-text (#${colorVal})`);
          }
          const szVal = parseInt(String((rPr['w:sz'] as Record<string, string>)?.['@_w:val'] ?? ''), 10);
          if (Number.isFinite(szVal) && szVal > 0 && szVal <= 2) {
            reasons.push(`tiny-font (${szVal / 2}pt)`);
          }

          if (reasons.length > 0) {
            hidden.push({
              location: `Paragraph ${paragraphIndex}`,
              reason: reasons.join(', '),
              text: runText,
            });
          }
        }
      }
      return;
    }

    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('@_')) continue;
      visit(v);
    }
  };

  visit(parsed);
  return hidden;
}

function htmlToPlainMarkdown(sanitizedHtml: string): string {
  return sanitizedHtml
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '- $1\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi, '| $1 ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function parseDocxToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<WordPayload> {
  // 1. Archive bomb check (2 layers)
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  // 2. Mandatory XML guard across all OOXML XML parts BEFORE mammoth touches the archive
  validatePackageXmlEntries(files);

  const warnings: string[] = [];
  const docXml = files['word/document.xml'];
  const hiddenSegments = docXml ? detectDocxHiddenText(docXml) : [];
  if (hiddenSegments.length > 0) {
    warnings.push(
      `Detected ${hiddenSegments.length} hidden text run(s) (w:vanish / white text / <=1pt). Isolated in Markdown export.`,
    );
  }

  // 3. Convert to clean HTML via mammoth
  const result = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
  for (const m of result.messages) {
    if (m.type === 'warning') {
      warnings.push(m.message);
    }
  }

  const sanitized = sanitizeUntrustedHtml(result.value, { allowRemoteResources: false });
  if (sanitized.blockedRemoteUrls.length > 0) {
    warnings.push(`Blocked ${sanitized.blockedRemoteUrls.length} remote URL(s) to prevent tracking pixels.`);
  }

  // Filter out detected hidden text strings from the default body Markdown so they only appear in the warning block
  let mdBody = escapeUntrustedMarkdownText(htmlToPlainMarkdown(sanitized.html));
  for (const seg of hiddenSegments) {
    const escapedSeg = escapeUntrustedMarkdownText(seg.text);
    if (escapedSeg.length >= 4) {
      mdBody = mdBody.replaceAll(escapedSeg, '');
    }
  }

  const markdownExport = buildSafeMarkdownExport({
    fileName,
    format: 'docx',
    sha256Short,
    bodyMarkdown: mdBody,
    hiddenSegments,
    includeHidden: false,
  });

  // Pass base64 only for reasonably sized files (<= 15 MB) so Webview can offer docx-preview layout toggle
  const rawDocxBase64 = bytes.byteLength <= 15 * 1024 * 1024 ? Buffer.from(bytes).toString('base64') : undefined;

  return {
    kind: 'word',
    sanitizedHtml: sanitized.html,
    rawDocxBase64,
    hasRemoteResources: sanitized.blockedRemoteUrls.length > 0,
    remoteUrlsBlocked: sanitized.blockedRemoteUrls,
    warnings,
    markdownExport,
  };
}

export function parseOdtToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): WordPayload {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  validatePackageXmlEntries(files);

  const contentBytes = files['content.xml'];
  if (!contentBytes) {
    return {
      kind: 'word',
      sanitizedHtml: '<p>ODT archive missing content.xml.</p>',
      hasRemoteResources: false,
      remoteUrlsBlocked: [],
      warnings: ['Missing content.xml'],
    };
  }

  const { parsed } = parseSafeXmlBytes<Record<string, unknown>>(contentBytes);
  const paragraphs: string[] = [];

  const collectText = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(collectText);
      return;
    }
    const obj = node as Record<string, unknown>;
    if ('text:h' in obj) {
      for (const h of asArray(obj['text:h'])) {
        const t = extractNodeText(h).trim();
        if (t) paragraphs.push(`<h2>${escapeHtml(t)}</h2>`);
      }
    }
    if ('text:p' in obj) {
      for (const p of asArray(obj['text:p'])) {
        const t = extractNodeText(p).trim();
        if (t) paragraphs.push(`<p>${escapeHtml(t)}</p>`);
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('@_') || k === 'text:p' || k === 'text:h') continue;
      collectText(v);
    }
  };

  collectText(parsed);
  const html = paragraphs.join('\n') || '<p><em>(Empty document)</em></p>';
  const sanitized = sanitizeUntrustedHtml(html, { allowRemoteResources: false });

  return {
    kind: 'word',
    sanitizedHtml: sanitized.html,
    hasRemoteResources: false,
    remoteUrlsBlocked: [],
    warnings: [],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'odt',
      sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(htmlToPlainMarkdown(sanitized.html)),
    }),
  };
}

/**
 * Lightweight, safe RTF text extractor supporting Unicode (\uN), hex escapes (\'hh), and skipping metadata groups.
 */
export function parseRtfToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
  overrideEncoding?: string,
): WordPayload {
  const { text } = detectAndDecodeBuffer(bytes, overrideEncoding);
  const out: string[] = [];
  const skipDestinations = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
    'listtable',
    'listoverridetable',
  ]);

  let depth = 0;
  let skipDepth = -1;
  let ucCount = 1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      depth++;
      if (text.slice(i + 1, i + 3) === '\\*') {
        if (skipDepth === -1) skipDepth = depth;
      }
      continue;
    }
    if (ch === '}') {
      if (skipDepth === depth) skipDepth = -1;
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (skipDepth !== -1) continue;

    if (ch === '\\') {
      const next = text[i + 1];
      if (!next) break;
      if (next === '\\' || next === '{' || next === '}') {
        out.push(next);
        i++;
        continue;
      }
      if (next === '~') {
        out.push(' ');
        i++;
        continue;
      }
      if (next === "'") {
        const hex = text.slice(i + 2, i + 4);
        const code = parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out.push(String.fromCharCode(code));
        }
        i += 3;
        continue;
      }

      const match = text.slice(i + 1).match(/^([a-zA-Z]+)(-?\d+)? ?/);
      if (match) {
        const word = match[1];
        const param = match[2] !== undefined ? parseInt(match[2], 10) : undefined;
        i += match[0].length;

        if (skipDestinations.has(word)) {
          if (skipDepth === -1) skipDepth = depth;
        } else if (word === 'par' || word === 'line') {
          out.push('\n');
        } else if (word === 'tab') {
          out.push('\t');
        } else if (word === 'uc' && param !== undefined) {
          ucCount = Math.max(0, param);
        } else if (word === 'u' && param !== undefined) {
          const codePoint = param < 0 ? param + 65536 : param;
          out.push(String.fromCharCode(codePoint));
          i += ucCount;
        }
      }
      continue;
    }

    if (ch !== '\r' && ch !== '\n') {
      out.push(ch);
    }
  }

  const plain = out.join('').replace(/\n{3,}/g, '\n\n').trim();
  const paragraphs = plain
    .split(/\n+/)
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join('\n');

  return {
    kind: 'word',
    sanitizedHtml: paragraphs || '<p><em>(Empty RTF document)</em></p>',
    hasRemoteResources: false,
    remoteUrlsBlocked: [],
    warnings: [],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'rtf',
      sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(plain),
    }),
  };
}

export function parseLegacyBinaryDocFallback(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
): WordPayload {
  // Best-effort printable text extraction from legacy binary .doc (CFB) without executing macros
  const rawAscii = Buffer.from(bytes).toString('latin1');
  const runs = rawAscii.match(/[\x20-\x7E]{12,}/g) ?? [];
  const filtered = runs
    .filter((r) => !/^(Root Entry|WordDocument|1Table|0Table|SummaryInformation|Microsoft)/i.test(r))
    .slice(0, 200);
  const text = filtered.join('\n\n');

  return {
    kind: 'word',
    sanitizedHtml:
      `<div class="ufv-notice">Legacy binary <code>.doc</code> format detected. Showing best-effort text extraction (install LibreOffice in a trusted workspace for full layout rendering).</div>` +
      filtered.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n'),
    hasRemoteResources: false,
    remoteUrlsBlocked: [],
    warnings: ['Legacy binary .doc uses best-effort text extraction offline.'],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'doc-legacy',
      sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(text),
    }),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
