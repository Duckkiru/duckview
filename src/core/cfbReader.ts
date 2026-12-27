// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

/**
 * Hardened OLE2 Compound File Binary (CFB / application/x-cfb) reader
 * for native offline parsing of legacy .xls (BIFF8/BIFF5), .doc, and .ppt containers.
 * Enforces cycle guards and strict output size caps against malformed/malicious files.
 */

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const MAXREGSECT = 0xfffffffa;

export interface CfbStreamEntry {
  name: string;
  objectType: number;
  startSector: number;
  size: number;
}

export class CfbFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CfbFormatError';
  }
}

export function isCfbHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== CFB_MAGIC[i]) return false;
  }
  return true;
}

export class CfbReader {
  private readonly view: DataView;
  private readonly sectorSize: number;
  private readonly miniSectorSize: number;
  private readonly miniCutoff: number;
  private readonly fat: Uint32Array;
  private readonly miniFat: Uint32Array;
  private readonly entries: CfbStreamEntry[];
  private miniStream: Uint8Array | null = null;

  constructor(private readonly bytes: Uint8Array, private readonly maxStreamBytes = 64 * 1024 * 1024) {
    if (bytes.byteLength < 512 || !isCfbHeader(bytes)) {
      throw new CfbFormatError('Not a valid OLE2 Compound File Binary (CFB) container.');
    }
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    const sectorShift = this.view.getUint16(0x1e, true);
    const miniShift = this.view.getUint16(0x20, true);
    if (sectorShift < 9 || sectorShift > 12 || miniShift < 4 || miniShift > sectorShift) {
      throw new CfbFormatError(`Unsupported CFB sector shift (${sectorShift}/${miniShift}).`);
    }
    this.sectorSize = 1 << sectorShift;
    this.miniSectorSize = 1 << miniShift;
    this.miniCutoff = this.view.getUint32(0x38, true) || 4096;

    const firstDirSector = this.view.getUint32(0x30, true);
    const firstMiniFatSector = this.view.getUint32(0x3c, true);
    const numMiniFatSectors = this.view.getUint32(0x40, true);
    const firstDifatSector = this.view.getUint32(0x44, true);
    const numDifatSectors = this.view.getUint32(0x48, true);

    const fatSectorIds = this.readDifat(firstDifatSector, numDifatSectors);
    this.fat = this.readFatTable(fatSectorIds);
    this.miniFat = this.readMiniFatTable(firstMiniFatSector, numMiniFatSectors);
    this.entries = this.readDirectoryEntries(firstDirSector);
  }

  private sectorOffset(sectorId: number): number {
    return (sectorId + 1) * this.sectorSize;
  }

  private readDifat(firstDifatSector: number, numDifatSectors: number): number[] {
    const fatSectors: number[] = [];
    // 109 initial DIFAT entries in header at 0x4C
    for (let i = 0; i < 109; i++) {
      const sid = this.view.getUint32(0x4c + i * 4, true);
      if (sid === FREESECT || sid === ENDOFCHAIN) break;
      if (sid <= MAXREGSECT) fatSectors.push(sid);
    }

    let difatSec = firstDifatSector;
    const visited = new Set<number>();
    const entriesPerSector = this.sectorSize / 4 - 1;

    for (let count = 0; count < numDifatSectors && difatSec <= MAXREGSECT; count++) {
      if (visited.has(difatSec)) {
        throw new CfbFormatError('Cycle detected in CFB DIFAT chain.');
      }
      visited.add(difatSec);
      const off = this.sectorOffset(difatSec);
      if (off + this.sectorSize > this.bytes.byteLength) break;

      for (let i = 0; i < entriesPerSector; i++) {
        const sid = this.view.getUint32(off + i * 4, true);
        if (sid === FREESECT || sid === ENDOFCHAIN) break;
        if (sid <= MAXREGSECT) fatSectors.push(sid);
      }
      difatSec = this.view.getUint32(off + entriesPerSector * 4, true);
    }

    return fatSectors;
  }

  private readFatTable(fatSectorIds: number[]): Uint32Array {
    const intsPerSector = this.sectorSize / 4;
    const total = fatSectorIds.length * intsPerSector;
    const table = new Uint32Array(total);
    let idx = 0;

    for (const sid of fatSectorIds) {
      const off = this.sectorOffset(sid);
      if (off + this.sectorSize > this.bytes.byteLength) {
        idx += intsPerSector;
        continue;
      }
      for (let i = 0; i < intsPerSector; i++) {
        table[idx++] = this.view.getUint32(off + i * 4, true);
      }
    }
    return table;
  }

  private readMiniFatTable(firstSector: number, expectedSectors: number): Uint32Array {
    if (expectedSectors === 0 || firstSector > MAXREGSECT) {
      return new Uint32Array(0);
    }
    const raw = this.readChain(firstSector, Math.min(expectedSectors * this.sectorSize, this.maxStreamBytes));
    const count = Math.floor(raw.byteLength / 4);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = dv.getUint32(i * 4, true);
    }
    return out;
  }

  private readChain(startSector: number, expectedLength?: number): Uint8Array {
    const chunks: Uint8Array[] = [];
    const visited = new Set<number>();
    let sec = startSector;
    let total = 0;
    const hardCap = Math.min(expectedLength ?? this.maxStreamBytes, this.maxStreamBytes);

    while (sec <= MAXREGSECT) {
      if (visited.has(sec)) {
        throw new CfbFormatError('Cycle detected in CFB FAT sector chain.');
      }
      visited.add(sec);

      const off = this.sectorOffset(sec);
      if (off >= this.bytes.byteLength) break;

      const available = Math.min(this.sectorSize, this.bytes.byteLength - off);
      const take = Math.min(available, hardCap - total);
      if (take > 0) {
        chunks.push(this.bytes.subarray(off, off + take));
        total += take;
      }
      if (total >= hardCap) break;

      if (sec >= this.fat.length) break;
      sec = this.fat[sec];
    }

    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return out;
  }

  private readDirectoryEntries(firstDirSector: number): CfbStreamEntry[] {
    const dirBytes = this.readChain(firstDirSector, 8 * 1024 * 1024);
    const dv = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
    const entries: CfbStreamEntry[] = [];

    for (let off = 0; off + 128 <= dirBytes.byteLength; off += 128) {
      const nameByteLen = dv.getUint16(off + 0x40, true);
      const objectType = dv.getUint8(off + 0x42);
      if (objectType === 0 || nameByteLen < 2 || nameByteLen > 64) continue;

      // UTF-16LE null-terminated name
      const charCount = Math.max(0, Math.floor(nameByteLen / 2) - 1);
      let name = '';
      for (let i = 0; i < charCount; i++) {
        name += String.fromCharCode(dv.getUint16(off + i * 2, true));
      }

      const startSector = dv.getUint32(off + 0x74, true);
      const sizeLow = dv.getUint32(off + 0x78, true);
      const sizeHigh = this.sectorSize >= 4096 ? dv.getUint32(off + 0x7c, true) : 0;
      const size = sizeLow + sizeHigh * 0x100000000;

      entries.push({ name, objectType, startSector, size });
    }
    return entries;
  }

  private getMiniStream(): Uint8Array {
    if (this.miniStream) return this.miniStream;
    const root = this.entries.find((e) => e.objectType === 5);
    if (!root || root.startSector > MAXREGSECT || root.size === 0) {
      this.miniStream = new Uint8Array(0);
      return this.miniStream;
    }
    this.miniStream = this.readChain(root.startSector, Math.min(root.size, this.maxStreamBytes));
    return this.miniStream;
  }

  listStreams(): CfbStreamEntry[] {
    return this.entries.filter((e) => e.objectType === 2);
  }

  getStream(nameCaseInsensitive: string): Uint8Array | null {
    const target = nameCaseInsensitive.toLowerCase();
    const entry = this.entries.find((e) => e.objectType === 2 && e.name.toLowerCase() === target);
    if (!entry) return null;
    if (entry.size === 0) return new Uint8Array(0);
    if (entry.size > this.maxStreamBytes) {
      throw new CfbFormatError(`CFB stream "${entry.name}" (${entry.size} B) exceeds safe limit.`);
    }

    if (entry.size < this.miniCutoff && this.miniFat.length > 0 && this.getMiniStream().byteLength > 0) {
      return this.readMiniChain(entry.startSector, entry.size);
    }
    return this.readChain(entry.startSector, entry.size);
  }

  private readMiniChain(startMiniSector: number, size: number): Uint8Array {
    const miniStream = this.getMiniStream();
    const out = new Uint8Array(size);
    const visited = new Set<number>();
    let sec = startMiniSector;
    let written = 0;

    while (sec <= MAXREGSECT && written < size) {
      if (visited.has(sec)) {
        throw new CfbFormatError('Cycle detected in CFB MiniFAT chain.');
      }
      visited.add(sec);

      const off = sec * this.miniSectorSize;
      if (off >= miniStream.byteLength) break;

      const take = Math.min(this.miniSectorSize, size - written, miniStream.byteLength - off);
      out.set(miniStream.subarray(off, off + take), written);
      written += take;

      if (sec >= this.miniFat.length) break;
      sec = this.miniFat[sec];
    }

    return out.subarray(0, written);
  }
}
