// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

const MAX_IFD_ENTRIES = 256;

const ORIENTATION_LABELS: Record<number, string> = {
  1: '1 (Normal)',
  2: '2 (Flip Horizontal)',
  3: '3 (Rotate 180°)',
  4: '4 (Flip Vertical)',
  5: '5 (Transpose)',
  6: '6 (Rotate 90° CW)',
  7: '7 (Transverse)',
  8: '8 (Rotate 270° CW)',
};

const TIFF_TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8, // DOUBLE
};

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  rawValueOffset: number;
  inlineOffset: number;
}

function readAsciiZ(bytes: Uint8Array, start: number, maxLen: number): string {
  const end = Math.min(bytes.byteLength, start + maxLen);
  let out = '';
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    if (b === 0) break;
    if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
  }
  return out.trim();
}

function readTiffIfd(
  bytes: Uint8Array,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean,
): IfdEntry[] {
  const absOffset = tiffStart + ifdOffset;
  if (absOffset < tiffStart || absOffset + 2 > bytes.byteLength) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(MAX_IFD_ENTRIES, dv.getUint16(absOffset, littleEndian));
  const entries: IfdEntry[] = [];

  for (let i = 0; i < count; i++) {
    const entryPos = absOffset + 2 + i * 12;
    if (entryPos + 12 > bytes.byteLength) break;
    const tag = dv.getUint16(entryPos, littleEndian);
    const type = dv.getUint16(entryPos + 2, littleEndian);
    const valCount = dv.getUint32(entryPos + 4, littleEndian);
    const rawValueOffset = dv.getUint32(entryPos + 8, littleEndian);
    entries.push({ tag, type, count: valCount, rawValueOffset, inlineOffset: entryPos + 8 });
  }
  return entries;
}

function resolveEntryOffset(
  entry: IfdEntry,
  tiffStart: number,
  bytesLen: number,
): { offset: number; byteLen: number } | null {
  const unitSize = TIFF_TYPE_SIZES[entry.type];
  if (!unitSize || entry.count === 0 || entry.count > 4096) return null;
  const totalBytes = unitSize * entry.count;
  const offset = totalBytes <= 4 ? entry.inlineOffset : tiffStart + entry.rawValueOffset;
  if (offset < 0 || offset + totalBytes > bytesLen) return null;
  return { offset, byteLen: totalBytes };
}

function readTagString(
  bytes: Uint8Array,
  tiffStart: number,
  entry: IfdEntry,
): string | undefined {
  const loc = resolveEntryOffset(entry, tiffStart, bytes.byteLength);
  if (!loc) return undefined;
  const s = readAsciiZ(bytes, loc.offset, loc.byteLen);
  return s.length > 0 ? s : undefined;
}

function readTagNumber(
  bytes: Uint8Array,
  tiffStart: number,
  entry: IfdEntry,
  littleEndian: boolean,
): number | undefined {
  const loc = resolveEntryOffset(entry, tiffStart, bytes.byteLength);
  if (!loc) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (entry.type) {
    case 1:
      return dv.getUint8(loc.offset);
    case 3:
      return dv.getUint16(loc.offset, littleEndian);
    case 4:
      return dv.getUint32(loc.offset, littleEndian);
    case 5: {
      const num = dv.getUint32(loc.offset, littleEndian);
      const den = dv.getUint32(loc.offset + 4, littleEndian);
      return den !== 0 ? num / den : undefined;
    }
    case 8:
      return dv.getInt16(loc.offset, littleEndian);
    case 9:
      return dv.getInt32(loc.offset, littleEndian);
    case 10: {
      const num = dv.getInt32(loc.offset, littleEndian);
      const den = dv.getInt32(loc.offset + 4, littleEndian);
      return den !== 0 ? num / den : undefined;
    }
    default:
      return undefined;
  }
}

function readTagRationals(
  bytes: Uint8Array,
  tiffStart: number,
  entry: IfdEntry,
  littleEndian: boolean,
): number[] | undefined {
  if (entry.type !== 5 && entry.type !== 10) return undefined;
  const loc = resolveEntryOffset(entry, tiffStart, bytes.byteLength);
  if (!loc) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];
  for (let i = 0; i < entry.count; i++) {
    const pos = loc.offset + i * 8;
    const num = entry.type === 5 ? dv.getUint32(pos, littleEndian) : dv.getInt32(pos, littleEndian);
    const den = entry.type === 5 ? dv.getUint32(pos + 4, littleEndian) : dv.getInt32(pos + 4, littleEndian);
    if (den === 0) return undefined;
    out.push(num / den);
  }
  return out;
}

function formatExposure(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return String(val);
  if (val < 1) {
    const denom = Math.round(1 / val);
    return denom > 1 ? `1/${denom}s` : `${val.toFixed(3)}s`;
  }
  return `${Number(val.toFixed(2))}s`;
}

function parseTiffBlock(bytes: Uint8Array, tiffStart: number, out: Record<string, string>): void {
  if (tiffStart + 8 > bytes.byteLength) return;
  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) {
    littleEndian = true; // II
  } else if (b0 === 0x4d && b1 === 0x4d) {
    littleEndian = false; // MM
  } else {
    return;
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(tiffStart + 2, littleEndian) !== 42) return;
  const ifd0Offset = dv.getUint32(tiffStart + 4, littleEndian);

  let exifIfdOffset: number | undefined;
  let gpsIfdOffset: number | undefined;

  const ifd0 = readTiffIfd(bytes, tiffStart, ifd0Offset, littleEndian);
  for (const e of ifd0) {
    switch (e.tag) {
      case 0x0100: {
        const v = readTagNumber(bytes, tiffStart, e, littleEndian);
        if (v !== undefined) out.ImageWidth = String(Math.round(v));
        break;
      }
      case 0x0101: {
        const v = readTagNumber(bytes, tiffStart, e, littleEndian);
        if (v !== undefined) out.ImageHeight = String(Math.round(v));
        break;
      }
      case 0x010f: {
        const s = readTagString(bytes, tiffStart, e);
        if (s) out.Make = s;
        break;
      }
      case 0x0110: {
        const s = readTagString(bytes, tiffStart, e);
        if (s) out.Model = s;
        break;
      }
      case 0x0112: {
        const v = readTagNumber(bytes, tiffStart, e, littleEndian);
        if (v !== undefined) out.Orientation = ORIENTATION_LABELS[v] ?? String(v);
        break;
      }
      case 0x0131: {
        const s = readTagString(bytes, tiffStart, e);
        if (s) out.Software = s;
        break;
      }
      case 0x0132: {
        const s = readTagString(bytes, tiffStart, e);
        if (s && !out.DateTimeOriginal) out.DateTime = s;
        break;
      }
      case 0x013b: {
        const s = readTagString(bytes, tiffStart, e);
        if (s) out.Artist = s;
        break;
      }
      case 0x8298: {
        const s = readTagString(bytes, tiffStart, e);
        if (s) out.Copyright = s;
        break;
      }
      case 0x8769:
        exifIfdOffset = readTagNumber(bytes, tiffStart, e, littleEndian);
        break;
      case 0x8825:
        gpsIfdOffset = readTagNumber(bytes, tiffStart, e, littleEndian);
        break;
    }
  }

  if (exifIfdOffset !== undefined && exifIfdOffset > 0) {
    const exifEntries = readTiffIfd(bytes, tiffStart, exifIfdOffset, littleEndian);
    for (const e of exifEntries) {
      switch (e.tag) {
        case 0x829a: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.ExposureTime = formatExposure(v);
          break;
        }
        case 0x829d: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.FNumber = `f/${Number(v.toFixed(1))}`;
          break;
        }
        case 0x8827: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.ISO = String(Math.round(v));
          break;
        }
        case 0x9003: {
          const s = readTagString(bytes, tiffStart, e);
          if (s) out.DateTimeOriginal = s;
          break;
        }
        case 0x920a: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.FocalLength = `${Number(v.toFixed(1))}mm`;
          break;
        }
        case 0xa002: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.ExifImageWidth = String(Math.round(v));
          break;
        }
        case 0xa003: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.ExifImageHeight = String(Math.round(v));
          break;
        }
        case 0xa405: {
          const v = readTagNumber(bytes, tiffStart, e, littleEndian);
          if (v !== undefined) out.FocalLength35mm = `${Math.round(v)}mm`;
          break;
        }
        case 0xa434: {
          const s = readTagString(bytes, tiffStart, e);
          if (s) out.LensModel = s;
          break;
        }
      }
    }
  }

  if (gpsIfdOffset !== undefined && gpsIfdOffset > 0) {
    const gpsEntries = readTiffIfd(bytes, tiffStart, gpsIfdOffset, littleEndian);
    let latRef = 'N';
    let lonRef = 'E';
    let altRef = 0;
    let latDms: number[] | undefined;
    let lonDms: number[] | undefined;
    let altVal: number | undefined;

    for (const e of gpsEntries) {
      switch (e.tag) {
        case 0x0001:
          latRef = readTagString(bytes, tiffStart, e) ?? 'N';
          break;
        case 0x0002:
          latDms = readTagRationals(bytes, tiffStart, e, littleEndian);
          break;
        case 0x0003:
          lonRef = readTagString(bytes, tiffStart, e) ?? 'E';
          break;
        case 0x0004:
          lonDms = readTagRationals(bytes, tiffStart, e, littleEndian);
          break;
        case 0x0005:
          altRef = readTagNumber(bytes, tiffStart, e, littleEndian) ?? 0;
          break;
        case 0x0006:
          altVal = readTagNumber(bytes, tiffStart, e, littleEndian);
          break;
      }
    }

    if (latDms && latDms.length >= 3) {
      let dec = latDms[0] + latDms[1] / 60 + latDms[2] / 3600;
      if (latRef.toUpperCase() === 'S') dec = -dec;
      if (Number.isFinite(dec)) out.latitude = dec.toFixed(6);
    }
    if (lonDms && lonDms.length >= 3) {
      let dec = lonDms[0] + lonDms[1] / 60 + lonDms[2] / 3600;
      if (lonRef.toUpperCase() === 'W') dec = -dec;
      if (Number.isFinite(dec)) out.longitude = dec.toFixed(6);
    }
    if (altVal !== undefined && Number.isFinite(altVal)) {
      const signedAlt = altRef === 1 ? -altVal : altVal;
      out.altitude = `${Number(signedAlt.toFixed(1))} m`;
    }
  }
}

function parseJpegMetadata(bytes: Uint8Array, out: Record<string, string>): void {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2;
  while (pos + 4 <= bytes.byteLength) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.byteLength && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.byteLength) break;
    const marker = bytes[pos++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
    if (marker >= 0xd0 && marker <= 0xd8) continue;
    if (pos + 2 > bytes.byteLength) break;
    const segLen = dv.getUint16(pos, false);
    if (segLen < 2 || pos + segLen > bytes.byteLength) break;

    // APP1 Exif\0\0
    if (
      marker === 0xe1 &&
      segLen >= 16 &&
      bytes[pos + 2] === 0x45 &&
      bytes[pos + 3] === 0x78 &&
      bytes[pos + 4] === 0x69 &&
      bytes[pos + 5] === 0x66 &&
      bytes[pos + 6] === 0x00 &&
      bytes[pos + 7] === 0x00
    ) {
      parseTiffBlock(bytes, pos + 8, out);
    }

    // SOF0 / SOF1 / SOF2 frame dimensions
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 9) {
      const height = dv.getUint16(pos + 3, false);
      const width = dv.getUint16(pos + 5, false);
      if (width > 0 && !out.ImageWidth) out.ImageWidth = String(width);
      if (height > 0 && !out.ImageHeight) out.ImageHeight = String(height);
    }

    pos += segLen;
  }
}

function parsePngMetadata(bytes: Uint8Array, out: Record<string, string>): void {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 12 <= bytes.byteLength) {
    const chunkLen = dv.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const dataStart = pos + 8;
    if (dataStart + chunkLen + 4 > bytes.byteLength) break;

    if (type === 'IHDR' && chunkLen >= 13) {
      out.ImageWidth = String(dv.getUint32(dataStart, false));
      out.ImageHeight = String(dv.getUint32(dataStart + 4, false));
      out.BitDepth = `${bytes[dataStart + 8]}-bit`;
    } else if (type === 'eXIf' && chunkLen >= 8) {
      parseTiffBlock(bytes, dataStart, out);
    } else if (type === 'tEXt' && chunkLen > 2 && chunkLen <= 1024) {
      const nul = bytes.indexOf(0, dataStart);
      if (nul > dataStart && nul < dataStart + chunkLen) {
        const key = readAsciiZ(bytes, dataStart, nul - dataStart);
        const val = readAsciiZ(bytes, nul + 1, dataStart + chunkLen - nul - 1);
        if (['Software', 'Author', 'Description', 'Creation Time'].includes(key) && val) {
          out[key] = val;
        }
      }
    } else if (type === 'IEND') {
      break;
    }

    pos = dataStart + chunkLen + 4;
  }
}

function parseWebpMetadata(bytes: Uint8Array, out: Record<string, string>): void {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const fourcc = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const chunkSize = dv.getUint32(pos + 4, true);
    const dataStart = pos + 8;
    if (dataStart + chunkSize > bytes.byteLength) break;

    if (fourcc === 'VP8X' && chunkSize >= 10) {
      const w = 1 + (bytes[dataStart + 4] | (bytes[dataStart + 5] << 8) | (bytes[dataStart + 6] << 16));
      const h = 1 + (bytes[dataStart + 7] | (bytes[dataStart + 8] << 8) | (bytes[dataStart + 9] << 16));
      out.ImageWidth = String(w);
      out.ImageHeight = String(h);
    } else if (fourcc === 'VP8 ' && chunkSize >= 10 && bytes[dataStart + 3] === 0x9d && bytes[dataStart + 4] === 0x01 && bytes[dataStart + 5] === 0x2a) {
      out.ImageWidth = String(dv.getUint16(dataStart + 6, true) & 0x3fff);
      out.ImageHeight = String(dv.getUint16(dataStart + 8, true) & 0x3fff);
    } else if (fourcc === 'VP8L' && chunkSize >= 5 && bytes[dataStart] === 0x2f) {
      const bits = dv.getUint32(dataStart + 1, true);
      out.ImageWidth = String((bits & 0x3fff) + 1);
      out.ImageHeight = String(((bits >> 14) & 0x3fff) + 1);
    } else if (fourcc === 'EXIF' && chunkSize >= 8) {
      const tiffOffset =
        bytes[dataStart] === 0x45 && bytes[dataStart + 1] === 0x78 ? dataStart + 6 : dataStart;
      parseTiffBlock(bytes, tiffOffset, out);
    }

    pos = dataStart + chunkSize + (chunkSize & 1);
  }
}

function extractXmpFields(bytes: Uint8Array, out: Record<string, string>): void {
  // Scan bounded header slice (<= 64 KB) for embedded XMP packet safely without XML entity parsing
  const scanLen = Math.min(bytes.byteLength, 65_536);
  const latin = Buffer.from(bytes.subarray(0, scanLen)).toString('utf8');
  const start = latin.indexOf('<x:xmpmeta');
  if (start === -1) return;
  const end = latin.indexOf('</x:xmpmeta>', start);
  const packet = end !== -1 ? latin.slice(start, end + 12) : latin.slice(start, start + 16_384);

  const pickTag = (pattern: RegExp): string | undefined => {
    const m = packet.match(pattern);
    const val = m?.[1]?.replace(/<[^>]+>/g, '').trim();
    return val && val.length > 0 ? val.slice(0, 200) : undefined;
  };

  const title = pickTag(/<dc:title\b[^>]*>[\s\S]*?<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/i);
  const creator = pickTag(/<dc:creator\b[^>]*>[\s\S]*?<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/i);
  const rating = pickTag(/<xmp:Rating>([^<]+)<\/xmp:Rating>/i) ?? pickTag(/\bxmp:Rating="([^"]+)"/i);
  const tool = pickTag(/<xmp:CreatorTool>([^<]+)<\/xmp:CreatorTool>/i) ?? pickTag(/\bxmp:CreatorTool="([^"]+)"/i);
  const city = pickTag(/<photoshop:City>([^<]+)<\/photoshop:City>/i) ?? pickTag(/\bphotoshop:City="([^"]+)"/i);
  const country = pickTag(/<photoshop:Country>([^<]+)<\/photoshop:Country>/i) ?? pickTag(/\bphotoshop:Country="([^"]+)"/i);

  if (title) out.XmpTitle = title;
  if (creator && !out.Artist) out.XmpCreator = creator;
  if (rating) out.XmpRating = `${rating}★`;
  if (tool && !out.Software) out.XmpCreatorTool = tool;
  if (city || country) out.XmpLocation = [city, country].filter(Boolean).join(', ');
}

/**
 * Pure zero-dependency image metadata & EXIF/XMP/GPS reader replacing `exifr`.
 * Supports JPEG (EXIF + SOF dimensions + XMP), PNG (IHDR + eXIf + tEXt + XMP), WebP (VP8/VP8L/VP8X + EXIF + XMP), and TIFF.
 */
export function extractImageExif(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  if (bytes.byteLength < 8) return out;

  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    parseJpegMetadata(bytes, out);
    extractXmpFields(bytes, out);
    return out;
  }

  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    parsePngMetadata(bytes, out);
    extractXmpFields(bytes, out);
    return out;
  }

  // WebP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    parseWebpMetadata(bytes, out);
    extractXmpFields(bytes, out);
    return out;
  }

  // Raw TIFF
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    parseTiffBlock(bytes, 0, out);
  }

  return out;
}
