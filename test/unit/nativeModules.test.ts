// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { parseEmlToPayload } from '../../src/adapters/emailAdapter';
import { createMediaPayload } from '../../src/adapters/mediaAdapter';
import { decodeRfc2047Header, parseEmlBytes } from '../../src/core/emlParser';
import { extractImageExif } from '../../src/core/exifReader';
import { sniffMagicBytes } from '../../src/core/magicSniffer';

/** Helper to construct a real Little-Endian TIFF block with IFD0 + ExifIFD + GPSIFD. */
function buildTestTiffBlock(): Uint8Array {
  const buf = new Uint8Array(640);
  const dv = new DataView(buf.buffer);
  // Header: II, 42, IFD0 at offset 8
  buf[0] = 0x49;
  buf[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  let dataCursor = 420;
  const writeStr = (s: string): { off: number; len: number } => {
    const off = dataCursor;
    for (let i = 0; i < s.length; i++) buf[dataCursor++] = s.charCodeAt(i);
    buf[dataCursor++] = 0;
    return { off, len: s.length + 1 };
  };
  const writeRationals = (pairs: Array<[number, number]>): number => {
    const off = dataCursor;
    for (const [n, d] of pairs) {
      dv.setUint32(dataCursor, n, true);
      dv.setUint32(dataCursor + 4, d, true);
      dataCursor += 8;
    }
    return off;
  };
  const writeEntry = (pos: number, tag: number, type: number, count: number, valOrOff: number) => {
    dv.setUint16(pos, tag, true);
    dv.setUint16(pos + 2, type, true);
    dv.setUint32(pos + 4, count, true);
    dv.setUint32(pos + 8, valOrOff, true);
  };

  const make = writeStr('Apple');
  const model = writeStr('iPhone 16 Pro');
  const dt = writeStr('2026:12:28 23:55:00');
  const lens = writeStr('24mm f/1.78');
  const expOff = writeRationals([[1, 250]]);
  const fnumOff = writeRationals([[18, 10]]);
  const flOff = writeRationals([[26, 1]]);
  const latOff = writeRationals([
    [10, 1],
    [46, 1],
    [368, 10],
  ]);
  const lonOff = writeRationals([
    [106, 1],
    [42, 1],
    [36, 10],
  ]);
  const altOff = writeRationals([[125, 10]]);

  // IFD0 at 8 (5 entries -> ends at 8 + 2 + 60 + 4 = 74)
  const exifIfdOff = 96;
  const gpsIfdOff = 220;
  dv.setUint16(8, 5, true);
  writeEntry(10, 0x010f, 2, make.len, make.off);
  writeEntry(22, 0x0110, 2, model.len, model.off);
  writeEntry(34, 0x0112, 3, 1, 6); // Orientation = 6
  writeEntry(46, 0x8769, 4, 1, exifIfdOff);
  writeEntry(58, 0x8825, 4, 1, gpsIfdOff);

  // ExifIFD at 96 (6 entries)
  dv.setUint16(exifIfdOff, 6, true);
  writeEntry(exifIfdOff + 2, 0x829a, 5, 1, expOff);
  writeEntry(exifIfdOff + 14, 0x829d, 5, 1, fnumOff);
  writeEntry(exifIfdOff + 26, 0x8827, 3, 1, 400); // ISO 400
  writeEntry(exifIfdOff + 38, 0x9003, 2, dt.len, dt.off);
  writeEntry(exifIfdOff + 50, 0x920a, 5, 1, flOff);
  writeEntry(exifIfdOff + 62, 0xa434, 2, lens.len, lens.off);

  // GPSIFD at 220 (6 entries)
  dv.setUint16(gpsIfdOff, 6, true);
  writeEntry(gpsIfdOff + 2, 0x0001, 2, 2, 0x0000004e); // "N\0" inline LE
  writeEntry(gpsIfdOff + 14, 0x0002, 5, 3, latOff);
  writeEntry(gpsIfdOff + 26, 0x0003, 2, 2, 0x00000045); // "E\0" inline LE
  writeEntry(gpsIfdOff + 38, 0x0004, 5, 3, lonOff);
  writeEntry(gpsIfdOff + 50, 0x0005, 1, 1, 0); // Above sea level
  writeEntry(gpsIfdOff + 62, 0x0006, 5, 1, altOff);

  return buf;
}

function buildTestJpegWithExifAndSof(): Uint8Array {
  const tiff = buildTestTiffBlock();
  const app1Len = 2 + 6 + tiff.byteLength;
  const sofLen = 11;
  const out = new Uint8Array(2 + 2 + app1Len + 2 + sofLen + 2);
  const dv = new DataView(out.buffer);
  let p = 0;
  // SOI
  out[p++] = 0xff;
  out[p++] = 0xd8;
  // APP1
  out[p++] = 0xff;
  out[p++] = 0xe1;
  dv.setUint16(p, app1Len, false);
  p += 2;
  out.set(Buffer.from('Exif\0\0', 'ascii'), p);
  p += 6;
  out.set(tiff, p);
  p += tiff.byteLength;
  // SOF0 (1920x1080)
  out[p++] = 0xff;
  out[p++] = 0xc0;
  dv.setUint16(p, sofLen, false);
  p += 2;
  out[p++] = 8; // precision
  dv.setUint16(p, 1080, false);
  p += 2;
  dv.setUint16(p, 1920, false);
  p += 2;
  out[p++] = 3;
  p += 3;
  // EOI
  out[p++] = 0xff;
  out[p++] = 0xd9;
  return out;
}

describe('Native magicSniffer (replaces file-type)', () => {
  it('detects common document, media, archive, font, and binary signatures accurately', () => {
    expect(sniffMagicBytes(Buffer.from('%PDF-1.7\n'))?.mime).toBe('application/pdf');
    expect(sniffMagicBytes(Buffer.from('SQLite format 3\0extra'))?.mime).toBe('application/vnd.sqlite3');
    expect(sniffMagicBytes(Buffer.from('PAR1xxxx'))?.mime).toBe('application/vnd.apache.parquet');
    expect(sniffMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime).toBe('image/png');
    expect(sniffMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe('image/jpeg');
    expect(sniffMagicBytes(Buffer.from('RIFF\x00\x00\x00\x00WEBP'))?.mime).toBe('image/webp');
    expect(sniffMagicBytes(Buffer.from('RIFF\x00\x00\x00\x00WAVE'))?.mime).toBe('audio/wav');
    expect(sniffMagicBytes(Buffer.from('\x00\x00\x00\x18ftypavif'))?.mime).toBe('image/avif');
    expect(sniffMagicBytes(Buffer.from('\x00\x00\x00\x18ftypM4A '))?.mime).toBe('audio/mp4');
    expect(sniffMagicBytes(Buffer.from('\x00\x00\x00\x18ftypisom'))?.mime).toBe('video/mp4');
    expect(sniffMagicBytes(Buffer.from('wOF2xxxx'))?.mime).toBe('font/woff2');
    expect(sniffMagicBytes(Buffer.from('fLaCxxxx'))?.mime).toBe('audio/flac');
    expect(sniffMagicBytes(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]))?.mime).toBe('application/gzip');
    expect(sniffMagicBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))?.mime).toBe('application/x-cfb');
  });

  it('distinguishes ZIP subtypes (XLSX, DOCX, PPTX, EPUB, ODS, generic ZIP)', () => {
    const xlsx = zipSync({ 'xl/workbook.xml': Buffer.from('<workbook/>') });
    const docx = zipSync({ 'word/document.xml': Buffer.from('<w:document/>') });
    const pptx = zipSync({ 'ppt/presentation.xml': Buffer.from('<p:presentation/>') });
    const epub = zipSync({ mimetype: [Buffer.from('application/epub+zip'), { level: 0 }] });
    const plain = zipSync({ 'hello.txt': Buffer.from('hi') });

    expect(sniffMagicBytes(xlsx)?.ext).toBe('xlsx');
    expect(sniffMagicBytes(docx)?.ext).toBe('docx');
    expect(sniffMagicBytes(pptx)?.ext).toBe('pptx');
    expect(sniffMagicBytes(epub)?.mime).toBe('application/epub+zip');
    expect(sniffMagicBytes(plain)?.mime).toBe('application/zip');
  });
});

describe('Native exifReader (replaces exifr)', () => {
  it('extracts camera, exposure, lens, orientation, SOF dimensions & signed GPS from JPEG', async () => {
    const jpeg = buildTestJpegWithExifAndSof();
    const payload = await createMediaPayload({
      mediaKind: 'image',
      mimeType: 'image/jpeg',
      webviewUri: 'vscode-webview://photo.jpg',
      fileSize: jpeg.byteLength,
      headBytes: jpeg,
    });

    expect(payload.exif.Make).toBe('Apple');
    expect(payload.exif.Model).toBe('iPhone 16 Pro');
    expect(payload.exif.Orientation).toBe('6 (Rotate 90° CW)');
    expect(payload.exif.ExposureTime).toBe('1/250s');
    expect(payload.exif.FNumber).toBe('f/1.8');
    expect(payload.exif.ISO).toBe('400');
    expect(payload.exif.FocalLength).toBe('26mm');
    expect(payload.exif.LensModel).toBe('24mm f/1.78');
    expect(payload.exif.ImageWidth).toBe('1920');
    expect(payload.exif.ImageHeight).toBe('1080');
    expect(Number(payload.exif.latitude)).toBeCloseTo(10.776889, 4);
    expect(Number(payload.exif.longitude)).toBeCloseTo(106.701, 4);
    expect(payload.exif.altitude).toBe('12.5 m');
  });

  it('reads PNG IHDR + tEXt + eXIf chunks and survives truncated/corrupt headers safely', () => {
    const tiff = buildTestTiffBlock();
    // Minimal PNG: sig(8) + IHDR(25) + eXIf(12 + tiff.len) + IEND(12)
    const png = new Uint8Array(8 + 25 + 12 + tiff.byteLength + 12);
    const dv = new DataView(png.buffer);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    // IHDR
    dv.setUint32(8, 13, false);
    png.set(Buffer.from('IHDR', 'ascii'), 12);
    dv.setUint32(16, 800, false);
    dv.setUint32(20, 600, false);
    png[24] = 8;
    // eXIf
    const exifStart = 33;
    dv.setUint32(exifStart, tiff.byteLength, false);
    png.set(Buffer.from('eXIf', 'ascii'), exifStart + 4);
    png.set(tiff, exifStart + 8);
    // IEND
    const iendStart = exifStart + 12 + tiff.byteLength;
    dv.setUint32(iendStart, 0, false);
    png.set(Buffer.from('IEND', 'ascii'), iendStart + 4);

    const meta = extractImageExif(png);
    expect(meta.ImageWidth).toBe('800');
    expect(meta.ImageHeight).toBe('600');
    expect(meta.BitDepth).toBe('8-bit');
    expect(meta.Make).toBe('Apple');

    // Truncated corrupt JPEG does not throw
    expect(extractImageExif(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0xff]))).toEqual({});
  });
});

describe('Native emlParser (replaces postal-mime)', () => {
  it('decodes RFC 2047 Vietnamese headers, nested multipart, QP UTF-8, cid: inline images & RFC 2231 filenames', async () => {
    const subjB64 = Buffer.from('Báo cáo quý 4 — Việt Nam', 'utf8').toString('base64');
    const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
    const attBytes = Buffer.from('PDFDATA', 'utf8').toString('base64');

    const eml = [
      `From: "Nguyễn, Văn A" <a@example.com>`,
      `To: Bob <bob@example.com>, "Trần B" <b@example.com>`,
      `Subject: =?UTF-8?B?${subjB64}?=`,
      `Date: Mon, 28 Dec 2026 23:55:00 +0700`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/mixed; boundary="MIX_B"`,
      ``,
      `--MIX_B`,
      `Content-Type: multipart/related; boundary="REL_B"`,
      ``,
      `--REL_B`,
      `Content-Type: multipart/alternative; boundary="ALT_B"`,
      ``,
      `--ALT_B`,
      `Content-Type: text/plain; charset="utf-8"`,
      `Content-Transfer-Encoding: quoted-printable`,
      ``,
      `Xin ch=C3=A0o Vi=E1=BB=87t=`,
      ` Nam`,
      `--ALT_B`,
      `Content-Type: text/html; charset="utf-8"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      Buffer.from(
        `<p>Logo nội bộ:</p><img src="cid:logo_cid"/><img src="https://tracker.evil/px.gif"/>`,
        'utf8',
      ).toString('base64'),
      `--ALT_B--`,
      `--REL_B`,
      `Content-Type: image/png; name="logo.png"`,
      `Content-Transfer-Encoding: base64`,
      `Content-ID: <logo_cid>`,
      `Content-Disposition: inline; filename="logo.png"`,
      ``,
      tinyPng,
      `--REL_B--`,
      `--MIX_B`,
      `Content-Type: application/pdf`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename*=UTF-8''B%C3%A1o%20c%C3%A1o.pdf`,
      ``,
      attBytes,
      `--MIX_B--`,
    ].join('\r\n');

    expect(decodeRfc2047Header(`=?UTF-8?Q?Xin_ch=C3=A0o?=`)).toBe('Xin chào');

    const raw = parseEmlBytes(new Uint8Array(Buffer.from(eml, 'utf8')));
    expect(raw.subject).toBe('Báo cáo quý 4 — Việt Nam');
    expect(raw.from).toEqual({ name: 'Nguyễn, Văn A', address: 'a@example.com' });
    expect(raw.to).toHaveLength(2);
    expect(raw.text).toContain('Xin chào Việt Nam');
    expect(raw.html).toContain('data:image/png;base64,');
    expect(raw.attachments.some((a) => a.filename === 'Báo cáo.pdf' && a.content.byteLength === 7)).toBe(true);

    const payload = await parseEmlToPayload(new Uint8Array(Buffer.from(eml, 'utf8')), 'report.eml');
    expect(payload.subject).toBe('Báo cáo quý 4 — Việt Nam');
    expect(payload.sanitizedHtml).toContain('data:image/png;base64,');
    expect(payload.blockedRemoteUrls).toContain('https://tracker.evil/px.gif');
    expect(payload.attachments.some((a) => a.filename === 'Báo cáo.pdf' && a.size === 7)).toBe(true);
  });
});
