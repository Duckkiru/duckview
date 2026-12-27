// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import PostalMime from 'postal-mime';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { EmailPayload, HiddenTextSegment } from '../core/protocol';
import { sanitizeUntrustedHtml } from '../core/sanitizer';

function detectHiddenEmailHtml(rawHtml: string): HiddenTextSegment[] {
  const hidden: HiddenTextSegment[] = [];
  // Detect display:none / visibility:hidden / font-size:0 spans or divs
  const hiddenStyleRe = /<([a-z0-9]+)\b[^>]*style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|font-size\s*:\s*0(?:px|pt|em|rem)?)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = hiddenStyleRe.exec(rawHtml)) !== null) {
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) {
      hidden.push({
        location: `<${m[1]} style="hidden">`,
        reason: 'CSS-hidden HTML text in email',
        text: text.slice(0, 500),
      });
    }
  }
  return hidden;
}

export async function parseEmlToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
): Promise<EmailPayload> {
  const email = await PostalMime.parse(bytes);
  const warnings: string[] = [];

  const from = email.from ? `${email.from.name ? `${email.from.name} ` : ''}<${email.from.address ?? ''}>` : '';
  const to = (email.to ?? [])
    .map((addr) => `${addr.name ? `${addr.name} ` : ''}<${addr.address ?? ''}>`)
    .join(', ');
  const subject = email.subject ?? '(No subject)';
  const date = email.date ?? '';

  const rawHtml = email.html ?? '';
  const hiddenSegments = rawHtml ? detectHiddenEmailHtml(rawHtml) : [];
  const sanitized = rawHtml
    ? sanitizeUntrustedHtml(rawHtml, { allowRemoteResources: false })
    : { html: '', blockedRemoteUrls: [] as string[] };

  if (sanitized.blockedRemoteUrls.length > 0) {
    warnings.push(
      `Blocked ${sanitized.blockedRemoteUrls.length} remote tracking pixel/image URL(s) by default.`,
    );
  }
  if (hiddenSegments.length > 0) {
    warnings.push(`Detected ${hiddenSegments.length} CSS-hidden text segment(s) in email body.`);
  }

  const attachments = (email.attachments ?? []).map((att) => ({
    filename: att.filename || 'attachment.bin',
    mimeType: att.mimeType || 'application/octet-stream',
    size: typeof att.content === 'string' ? att.content.length : att.content.byteLength,
  }));

  const plainBody =
    email.text ||
    sanitized.html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  return {
    kind: 'email',
    isCalendarOrContact: false,
    subject,
    from,
    to,
    date,
    sanitizedHtml: sanitized.html,
    plainText: plainBody,
    blockedRemoteUrls: sanitized.blockedRemoteUrls,
    attachments,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'eml',
      sha256Short,
      bodyMarkdown:
        `**From:** ${escapeUntrustedMarkdownText(from)}\n` +
        `**To:** ${escapeUntrustedMarkdownText(to)}\n` +
        `**Date:** ${escapeUntrustedMarkdownText(date)}\n` +
        `**Subject:** ${escapeUntrustedMarkdownText(subject)}\n\n` +
        escapeUntrustedMarkdownText(plainBody),
      hiddenSegments,
      includeHidden: false,
    }),
  };
}
