// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { extname } from 'node:path';
import { safeUnzipEntries, DEFAULT_ARCHIVE_LIMITS, type ArchiveGuardLimits } from '../core/archiveGuard';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { PresentationPayload, PresentationSlide } from '../core/protocol';
import { parseSafeXmlBytes, validatePackageXmlEntries } from '../core/safeXmlLoader';
import { buildSafeSvgImgDataUri } from '../core/sanitizer';

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function collectAllTagTexts(node: unknown, tagName: string, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectAllTagTexts(item, tagName, out);
    return out;
  }
  const obj = node as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('@_')) continue;
    if (k === tagName) {
      for (const hit of asArray(v)) {
        if (typeof hit === 'string' || typeof hit === 'number') {
          out.push(String(hit));
        } else if (hit && typeof hit === 'object' && '#text' in (hit as Record<string, unknown>)) {
          out.push(String((hit as Record<string, unknown>)['#text']));
        }
      }
    } else {
      collectAllTagTexts(v, tagName, out);
    }
  }
  return out;
}

function extractParagraphsFromPptxXml(parsed: unknown): string[] {
  const paragraphs: string[] = [];

  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const obj = node as Record<string, unknown>;
    if ('a:p' in obj) {
      for (const p of asArray(obj['a:p'])) {
        const runs = collectAllTagTexts(p, 'a:t');
        const line = runs.join('').trim();
        if (line) paragraphs.push(line);
      }
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('@_')) continue;
      visit(v);
    }
  };

  visit(parsed);
  return paragraphs;
}

function mediaBytesToSafeDataUri(filePath: string, bytes: Uint8Array): string | null {
  const ext = extname(filePath).toLowerCase();
  if (bytes.byteLength > 5 * 1024 * 1024) return null; // Avoid huge inline media bloat
  if (ext === '.svg') {
    const svgText = Buffer.from(bytes).toString('utf8');
    return buildSafeSvgImgDataUri(svgText);
  }
  const mimeMap: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
  };
  const mime = mimeMap[ext];
  if (!mime) return null;
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

export function parsePptxToPayload(
  bytes: Uint8Array,
  fileName: string,
  libreOfficeAvailable: boolean,
  sha256Short?: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): PresentationPayload {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  // Mandatory XML guard across all slides, notes, rels, and embedded SVGs
  validatePackageXmlEntries(files);

  const warnings: string[] = [];

  // Sort slide XMLs numerically (slide1.xml, slide2.xml, ..., slide10.xml)
  const slidePaths = Object.keys(files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = parseInt(a.match(/slide(\d+)\.xml$/i)?.[1] ?? '0', 10);
      const nb = parseInt(b.match(/slide(\d+)\.xml$/i)?.[1] ?? '0', 10);
      return na - nb;
    });

  const slides: PresentationSlide[] = [];

  for (let idx = 0; idx < slidePaths.length; idx++) {
    const slidePath = slidePaths[idx];
    const slideNum = slidePath.match(/slide(\d+)\.xml$/i)?.[1] ?? String(idx + 1);
    const { parsed } = parseSafeXmlBytes<Record<string, unknown>>(files[slidePath]);
    const texts = extractParagraphsFromPptxXml(parsed);
    const title = texts[0] ?? `Slide ${idx + 1}`;
    const bodyTexts = texts.slice(1);

    // Resolve rels for notes and media images
    let notes = '';
    const images: Array<{ dataUri: string; alt: string }> = [];
    const relsPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`;
    const relsBytes = files[relsPath];
    if (relsBytes) {
      const { parsed: relsParsed } = parseSafeXmlBytes<{
        Relationships?: { Relationship?: unknown };
      }>(relsBytes);
      for (const rel of asArray(relsParsed.Relationships?.Relationship)) {
        const rec = rel as Record<string, string>;
        const target = rec['@_Target'] ?? '';
        const type = rec['@_Type'] ?? '';
        const normalizedTarget = target.replace(/^(\.\.\/)+/, 'ppt/');

        if (type.includes('/notesSlide') && files[normalizedTarget]) {
          const { parsed: notesParsed } = parseSafeXmlBytes<Record<string, unknown>>(
            files[normalizedTarget],
          );
          notes = extractParagraphsFromPptxXml(notesParsed).join('\n');
        } else if (type.includes('/image') && files[normalizedTarget]) {
          const uri = mediaBytesToSafeDataUri(normalizedTarget, files[normalizedTarget]);
          if (uri) {
            images.push({ dataUri: uri, alt: normalizedTarget.split('/').pop() ?? 'slide-image' });
          }
        }
      }
    }

    slides.push({
      index: idx + 1,
      title,
      texts: bodyTexts,
      notes,
      images,
    });
  }

  const mdSections = slides.map((s) => {
    const lines = [`## Slide ${s.index}: ${escapeUntrustedMarkdownText(s.title)}`];
    for (const line of s.texts) {
      lines.push(`- ${escapeUntrustedMarkdownText(line)}`);
    }
    if (s.notes) {
      lines.push('');
      lines.push(`> **Speaker Notes:** ${escapeUntrustedMarkdownText(s.notes)}`);
    }
    return lines.join('\n');
  });

  return {
    kind: 'presentation',
    slides,
    libreOfficeAvailable,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'pptx',
      sha256Short,
      bodyMarkdown: mdSections.join('\n\n'),
    }),
  };
}

export function parseOdpToPayload(
  bytes: Uint8Array,
  fileName: string,
  libreOfficeAvailable: boolean,
  sha256Short?: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): PresentationPayload {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  validatePackageXmlEntries(files);

  const contentBytes = files['content.xml'];
  if (!contentBytes) {
    return {
      kind: 'presentation',
      slides: [],
      libreOfficeAvailable,
      warnings: ['ODP archive missing content.xml.'],
    };
  }

  const { parsed } = parseSafeXmlBytes<{
    'office:document-content'?: {
      'office:body'?: {
        'office:presentation'?: {
          'draw:page'?: unknown;
        };
      };
    };
  }>(contentBytes);

  const pages = asArray(
    parsed['office:document-content']?.['office:body']?.['office:presentation']?.['draw:page'],
  );

  const slides: PresentationSlide[] = pages.map((page, idx) => {
    const pObj = page as Record<string, unknown>;
    const allTexts = collectAllTagTexts(pObj, 'text:p').map((t) => t.trim()).filter(Boolean);
    const title = String(pObj['@_draw:name'] || allTexts[0] || `Slide ${idx + 1}`);
    const body = allTexts.length > 0 && allTexts[0] === title ? allTexts.slice(1) : allTexts;
    const notesObj = pObj['presentation:notes'];
    const notes = notesObj ? collectAllTagTexts(notesObj, 'text:p').join('\n').trim() : '';
    return {
      index: idx + 1,
      title,
      texts: body,
      notes,
      images: [],
    };
  });

  return {
    kind: 'presentation',
    slides,
    libreOfficeAvailable,
    warnings: [],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'odp',
      sha256Short,
      bodyMarkdown: slides
        .map(
          (s) =>
            `## Slide ${s.index}: ${escapeUntrustedMarkdownText(s.title)}\n` +
            s.texts.map((t) => `- ${escapeUntrustedMarkdownText(t)}`).join('\n') +
            (s.notes ? `\n\n> **Notes:** ${escapeUntrustedMarkdownText(s.notes)}` : ''),
        )
        .join('\n\n'),
    }),
  };
}
