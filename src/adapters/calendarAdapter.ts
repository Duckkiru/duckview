// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { CalendarEventItem, EmailPayload } from '../core/protocol';

function unfoldIcalLines(raw: string): string[] {
  return raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
}

function unescapeVValue(v: string): string {
  return v
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

export function parseCalendarOrVcardToPayload(
  bytes: Uint8Array,
  fileName: string,
  extension: string,
  sha256Short?: string,
): EmailPayload {
  const { text } = detectAndDecodeBuffer(bytes);
  const lines = unfoldIcalLines(text);
  const items: CalendarEventItem[] = [];
  let current: CalendarEventItem | null = null;

  for (const line of lines) {
    if (/^BEGIN:(VEVENT|VCARD)$/i.test(line)) {
      current = { kind: line.toUpperCase().includes('VCARD') ? 'contact' : 'event', title: '(Untitled)' };
      continue;
    }
    if (/^END:(VEVENT|VCARD)$/i.test(line)) {
      if (current) items.push(current);
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const rawKey = line.slice(0, colonIdx).split(';')[0].toUpperCase();
    const val = unescapeVValue(line.slice(colonIdx + 1));

    if (rawKey === 'SUMMARY' || rawKey === 'FN') current.title = val;
    else if (rawKey === 'DTSTART') current.start = val;
    else if (rawKey === 'DTEND') current.end = val;
    else if (rawKey === 'LOCATION' || rawKey === 'ADR') current.location = val;
    else if (rawKey === 'DESCRIPTION' || rawKey === 'NOTE') current.description = val;
    else if (rawKey === 'EMAIL') current.email = val;
    else if (rawKey === 'TEL') current.phone = val;
    else if (rawKey === 'ORG') current.organization = val;
  }

  const md = items
    .map(
      (it) =>
        `### ${it.kind === 'contact' ? 'Contact' : 'Event'}: ${escapeUntrustedMarkdownText(it.title)}\n` +
        (it.start ? `- **Start:** ${it.start}\n` : '') +
        (it.end ? `- **End:** ${it.end}\n` : '') +
        (it.location ? `- **Location:** ${escapeUntrustedMarkdownText(it.location)}\n` : '') +
        (it.email ? `- **Email:** ${escapeUntrustedMarkdownText(it.email)}\n` : '') +
        (it.phone ? `- **Phone:** ${escapeUntrustedMarkdownText(it.phone)}\n` : '') +
        (it.organization ? `- **Org:** ${escapeUntrustedMarkdownText(it.organization)}\n` : '') +
        (it.description ? `\n${escapeUntrustedMarkdownText(it.description)}` : ''),
    )
    .join('\n\n');

  return {
    kind: 'email',
    isCalendarOrContact: true,
    subject: `${extension === '.vcf' ? 'Contacts' : 'Calendar'} (${items.length} item${items.length === 1 ? '' : 's'})`,
    from: '',
    to: '',
    date: '',
    sanitizedHtml: '',
    plainText: '',
    blockedRemoteUrls: [],
    attachments: [],
    calendarItems: items,
    warnings: [],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: extension.replace(/^\./, ''),
      sha256Short,
      bodyMarkdown: md,
    }),
  };
}
