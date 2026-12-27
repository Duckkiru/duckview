// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { dirname, posix } from 'node:path';
import { DEFAULT_ARCHIVE_LIMITS, safeUnzipEntries, type ArchiveGuardLimits } from '../core/archiveGuard';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { EpubChapter, EpubPayload } from '../core/protocol';
import { parseSafeXmlBytes, validatePackageXmlEntries } from '../core/safeXmlLoader';
import { sanitizeUntrustedHtml } from '../core/sanitizer';

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function resolveOpfPath(opfPath: string, href: string): string {
  const dir = dirname(opfPath).replace(/\\/g, '/');
  const joined = dir === '.' ? href : posix.join(dir, href);
  return decodeURIComponent(joined.replace(/^\/+/, ''));
}

export function parseEpubToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): EpubPayload {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  // Allow benign standard XHTML DOCTYPE in legacy EPUBs while still blocking <!ENTITY and internal DTD subsets
  validatePackageXmlEntries(files, { allowBenignXhtmlDoctype: true });

  const warnings: string[] = [];
  let title = fileName.replace(/\.epub$/i, '');
  let author = '';
  const chapters: EpubChapter[] = [];

  const containerBytes = files['META-INF/container.xml'];
  let opfPath = 'OEBPS/content.opf';

  if (containerBytes) {
    const { parsed } = parseSafeXmlBytes<{
      container?: { rootfiles?: { rootfile?: unknown } };
    }>(containerBytes, { allowBenignXhtmlDoctype: true });
    const rootfiles = asArray(parsed.container?.rootfiles?.rootfile);
    const first = rootfiles[0] as Record<string, string> | undefined;
    if (first?.['@_full-path']) {
      opfPath = first['@_full-path'];
    }
  } else {
    const foundOpf = Object.keys(files).find((k) => k.toLowerCase().endsWith('.opf'));
    if (foundOpf) opfPath = foundOpf;
  }

  const opfBytes = files[opfPath];
  const orderedPaths: string[] = [];

  if (opfBytes) {
    const { parsed } = parseSafeXmlBytes<Record<string, unknown>>(opfBytes, {
      allowBenignXhtmlDoctype: true,
    });
    const pkg = (parsed.package ?? parsed['opf:package']) as Record<string, unknown> | undefined;
    const meta = (pkg?.metadata ?? pkg?.['opf:metadata']) as Record<string, unknown> | undefined;
    const dcTitle = meta?.['dc:title'];
    const dcCreator = meta?.['dc:creator'];

    if (typeof dcTitle === 'string') title = dcTitle;
    else if (dcTitle && typeof dcTitle === 'object' && '#text' in (dcTitle as Record<string, unknown>)) {
      title = String((dcTitle as Record<string, unknown>)['#text']);
    }
    if (typeof dcCreator === 'string') author = dcCreator;
    else if (dcCreator && typeof dcCreator === 'object' && '#text' in (dcCreator as Record<string, unknown>)) {
      author = String((dcCreator as Record<string, unknown>)['#text']);
    }

    const manifest = (pkg?.manifest ?? pkg?.['opf:manifest']) as Record<string, unknown> | undefined;
    const idToHref = new Map<string, string>();
    for (const item of asArray(manifest?.item ?? manifest?.['opf:item'])) {
      const rec = item as Record<string, string>;
      if (rec['@_id'] && rec['@_href']) {
        idToHref.set(rec['@_id'], resolveOpfPath(opfPath, rec['@_href']));
      }
    }

    const spine = (pkg?.spine ?? pkg?.['opf:spine']) as Record<string, unknown> | undefined;
    for (const itemRef of asArray(spine?.itemref ?? spine?.['opf:itemref'])) {
      const rec = itemRef as Record<string, string>;
      const target = rec['@_idref'] ? idToHref.get(rec['@_idref']) : undefined;
      if (target) orderedPaths.push(target);
    }
  }

  if (orderedPaths.length === 0) {
    const fallbackHtml = Object.keys(files)
      .filter((k) => /\.(xhtml|html|htm)$/i.test(k))
      .sort();
    orderedPaths.push(...fallbackHtml);
  }

  let blockedRemoteTotal = 0;
  for (let i = 0; i < Math.min(orderedPaths.length, 150); i++) {
    const chPath = orderedPaths[i];
    const chBytes = files[chPath];
    if (!chBytes) continue;

    const rawXhtml = Buffer.from(chBytes).toString('utf8');
    const bodyMatch = rawXhtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    const bodyInner = bodyMatch ? bodyMatch[1] : rawXhtml;
    const titleMatch = bodyInner.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const chTitle = titleMatch
      ? titleMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      : `Chapter ${chapters.length + 1}`;

    const sanitized = sanitizeUntrustedHtml(bodyInner, { allowRemoteResources: false });
    blockedRemoteTotal += sanitized.blockedRemoteUrls.length;

    chapters.push({
      index: chapters.length + 1,
      title: chTitle || `Chapter ${chapters.length + 1}`,
      sanitizedHtml: sanitized.html,
    });
  }

  if (blockedRemoteTotal > 0) {
    warnings.push(`Blocked ${blockedRemoteTotal} remote URL(s) inside EPUB chapters.`);
  }

  const mdSample = chapters
    .slice(0, 10)
    .map(
      (c) =>
        `## ${escapeUntrustedMarkdownText(c.title)}\n\n` +
        escapeUntrustedMarkdownText(
          c.sanitizedHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4000),
        ),
    )
    .join('\n\n');

  return {
    kind: 'epub',
    title,
    author,
    chapters,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'epub',
      sha256Short,
      bodyMarkdown: `# ${escapeUntrustedMarkdownText(title)}\n${author ? `_Author: ${escapeUntrustedMarkdownText(author)}_\n` : ''}\n${mdSample}`,
    }),
  };
}
