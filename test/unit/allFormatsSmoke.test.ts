// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getCspProfileForViewer, predictInitialCspKind } from '../../src/core/csp';
import { detectFileFormat } from '../../src/core/formatDetector';
import { parseSqlDump } from '../../src/adapters/sqlDumpParser';
import { parseSvgToPayload, parseTextToPayload } from '../../src/adapters/svgAndTextAdapter';
import { parseIpynbToPayload } from '../../src/adapters/ipynbAdapter';
import { inspectEncryptedFile } from '../../src/adapters/encryptedAdapter';
import { parseCalendarOrVcardToPayload } from '../../src/adapters/calendarAdapter';
import { parseRtfToPayload } from '../../src/adapters/wordAdapter';
import { createPdfPayload } from '../../src/adapters/pdfAdapter';
import { createSqlitePayload } from '../../src/adapters/sqliteAdapter';
import { createMediaPayload } from '../../src/adapters/mediaAdapter';
import { shouldReportExternalFileChange } from '../../src/core/fileAccessor';
import type { ViewerKind } from '../../src/core/protocol';

const ROOT = join(__dirname, '..', '..');

describe('All 18 formats stability, CSP alignment & activationEvents', () => {
  it('registers every customEditor and command in package.json activationEvents', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      activationEvents: string[];
      contributes: {
        customEditors: Array<{ viewType: string }>;
        commands: Array<{ command: string }>;
      };
    };

    const events = new Set(pkg.activationEvents);
    for (const editor of pkg.contributes.customEditors) {
      expect(events.has(`onCustomEditor:${editor.viewType}`), `missing activationEvent for ${editor.viewType}`).toBe(true);
    }
    for (const cmd of pkg.contributes.commands) {
      expect(events.has(`onCommand:${cmd.command}`), `missing activationEvent for ${cmd.command}`).toBe(true);
    }
  });

  it('predicts exact initial CSP profile on frame 1 for every major extension (no unnecessary HTML reload)', async () => {
    const samples: Array<{ file: string; head: Uint8Array; expected: ViewerKind }> = [
      { file: 'sheet.xlsx', head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), expected: 'spreadsheet' },
      { file: 'data.csv', head: Buffer.from('a,b\n1,2\n'), expected: 'spreadsheet' },
      { file: 'doc.docx', head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), expected: 'word' },
      { file: 'legacy.rtf', head: Buffer.from('{\\rtf1 Hello}'), expected: 'word' },
      { file: 'deck.pptx', head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), expected: 'presentation' },
      { file: 'manual.pdf', head: Buffer.from('%PDF-1.7\n'), expected: 'pdf' },
      { file: 'icon.svg', head: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), expected: 'svg' },
      { file: 'bundle.zip', head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), expected: 'archive' },
      { file: 'app.xapk', head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), expected: 'xapk' },
      { file: 'store.sqlite', head: Buffer.from('SQLite format 3\0'), expected: 'sqlite' },
      { file: 'daklak_lite.sql', head: Buffer.from('CREATE TABLE provinces (id INT);'), expected: 'sqlDump' },
      { file: 'book.epub', head: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), expected: 'epub' },
      { file: 'nb.ipynb', head: Buffer.from('{"nbformat":4,"cells":[]}'), expected: 'notebook' },
      { file: 'photo.png', head: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), expected: 'media' },
      { file: 'font.ttf', head: new Uint8Array([0x00, 0x01, 0x00, 0x00]), expected: 'font' },
      { file: 'mail.eml', head: Buffer.from('From: a@b.com\r\nSubject: Hi\r\n\r\nBody'), expected: 'email' },
      { file: 'cert.pem', head: Buffer.from('-----BEGIN CERTIFICATE-----'), expected: 'cert' },
      { file: 'secret.age', head: Buffer.from('age-encryption.org/v1\n'), expected: 'encrypted' },
      { file: 'notes.txt', head: Buffer.from('Xin chào Đắk Lắk'), expected: 'text' },
      { file: 'blob.bin', head: new Uint8Array([0x00, 0x01, 0x02, 0x00, 0xff]), expected: 'hex' },
    ];

    for (const s of samples) {
      const detected = await detectFileFormat(s.file, s.head);
      expect(detected.viewerKind, `viewerKind mismatch for ${s.file}`).toBe(s.expected);
      const predicted = predictInitialCspKind(s.file);
      expect(
        getCspProfileForViewer(predicted),
        `CSP profile mismatch on frame 1 for ${s.file}`,
      ).toEqual(getCspProfileForViewer(detected.viewerKind));
    }
  });

  it('enforces zero inline style={{ attributes in all strict-CSP viewers', () => {
    const strictFiles = [
      'src/webview/App.tsx',
      'src/webview/components/Icons.tsx',
      'src/webview/components/SearchBar.tsx',
      'src/webview/components/HighlightText.tsx',
      'src/webview/viewers/SpreadsheetViewer.tsx',
      'src/webview/viewers/SqliteViewer.tsx',
      'src/webview/viewers/SqlDumpViewer.tsx',
      'src/webview/viewers/ErdDesigner.tsx',
      'src/webview/viewers/PdfViewer.tsx',
      'src/webview/viewers/SvgViewer.tsx',
      'src/webview/viewers/ArchiveViewer.tsx',
      'src/webview/viewers/XapkViewer.tsx',
      'src/webview/viewers/EncryptedViewer.tsx',
      'src/webview/viewers/FontViewer.tsx',
      'src/webview/viewers/MediaViewer.tsx',
      'src/webview/viewers/CertViewer.tsx',
      'src/webview/viewers/PresentationViewer.tsx',
      'src/webview/viewers/TextViewer.tsx',
      'src/webview/viewers/HexViewer.tsx',
    ];

    for (const rel of strictFiles) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `Found forbidden inline style={{ in strict-CSP file ${rel}`).not.toMatch(/style=\{\{/);
    }
  });

  it('smoke-tests SQL Dump (Vietnamese UTF-8), Text, SVG, RTF, Notebook, Calendar, Encrypted, PDF, SQLite & Media adapters', async () => {
    const sqlBytes = Buffer.from(
      "CREATE TABLE `provinces` (`id` INT PRIMARY KEY, `name` VARCHAR(100));\nINSERT INTO `provinces` VALUES (66, 'Tỉnh Đắk Lắk');\n",
      'utf8',
    );
    const sql = parseSqlDump(sqlBytes, 'daklak_lite.sql');
    expect(sql.kind).toBe('sqlDump');
    expect(sql.tables).toHaveLength(1);
    expect(sql.tables[0].sampleRows[0]?.[1]).toBe('Tỉnh Đắk Lắk');

    expect(parseTextToPayload(Buffer.from('Hello Đắk Lắk'), 'a.txt', '.txt').kind).toBe('text');
    expect(parseSvgToPayload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'a.svg').kind).toBe('svg');
    expect(parseRtfToPayload(Buffer.from('{\\rtf1\\ansi Hello}'), 'a.rtf').kind).toBe('word');
    expect(
      parseIpynbToPayload(Buffer.from(JSON.stringify({ nbformat: 4, cells: [{ cell_type: 'markdown', source: ['# Hi'] }] })), 'a.ipynb').kind,
    ).toBe('notebook');
    expect(
      parseCalendarOrVcardToPayload(
        Buffer.from('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Test\r\nEND:VEVENT\r\nEND:VCALENDAR'),
        'a.ics',
        '.ics',
      ).kind,
    ).toBe('email');
    expect(inspectEncryptedFile(Buffer.from('age-encryption.org/v1\n'), 'a.age', '.age').kind).toBe('encrypted');
    expect(createPdfPayload({ pdfWebviewUri: 'vscode-webview://a.pdf', fileSize: 1024, fileName: 'a.pdf' }).kind).toBe('pdf');
    expect(createSqlitePayload({ headerBytes: Buffer.from('SQLite format 3\0'), fileSize: 4096 }).kind).toBe('sqlite');
    expect((await createMediaPayload({ mediaKind: 'image', mimeType: 'image/png', webviewUri: 'vscode-webview://a.png', fileSize: 100 })).kind).toBe('media');
  });

  it('ignores spurious fs.watch events when size and mtimeMs did not genuinely change', () => {
    const initial = { size: 50200, mtimeMs: 1_798_640_000_000 };
    expect(shouldReportExternalFileChange(initial, undefined, undefined, 0, 2_000)).toBe(false);
    expect(shouldReportExternalFileChange(initial, initial, undefined, 0, 2_000)).toBe(false);
    expect(
      shouldReportExternalFileChange({ size: 50200, mtimeMs: initial.mtimeMs + 12 }, initial, undefined, 0, 2_000),
    ).toBe(false);

    const saved = { size: 51000, mtimeMs: initial.mtimeMs + 5_000 };
    expect(shouldReportExternalFileChange(saved, initial, saved, 10_000, 10_200)).toBe(false);
    expect(
      shouldReportExternalFileChange({ size: 51000, mtimeMs: saved.mtimeMs + 400 }, initial, saved, 10_000, 10_400),
    ).toBe(false);

    expect(
      shouldReportExternalFileChange({ size: 50200, mtimeMs: initial.mtimeMs + 2_000 }, initial, undefined, 0, 20_000),
    ).toBe(true);
    expect(
      shouldReportExternalFileChange({ size: 50500, mtimeMs: initial.mtimeMs }, initial, undefined, 0, 20_000),
    ).toBe(true);
  });
});
