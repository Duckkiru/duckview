// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { createCipheriv, createHmac, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import {
  ArchiveBombError,
  DEFAULT_ARCHIVE_LIMITS,
  isUnsafeArchivePath,
  safeInflateRawWithCounter,
  validateZipHeaders,
  type ArchiveGuardLimits,
  type ZipCentralDirEntry,
} from './archiveGuard';
import type { SecretBuffer } from './secretBuffer';

export type ZipEncryptionMethod = 'none' | 'zipcrypto' | 'aes-128' | 'aes-192' | 'aes-256';

export interface ZipEntryWithEncryption {
  path: string;
  compressedSize: number;
  uncompressedSize: number;
  isDirectory: boolean;
  isEncrypted: boolean;
  encryptionMethod: ZipEncryptionMethod;
}

export class ZipPasswordError extends Error {
  constructor(
    public readonly code:
      | 'MISSING_PASSWORD'
      | 'INVALID_PASSWORD'
      | 'INTEGRITY_FAILED'
      | 'UNSUPPORTED_ENCRYPTION',
    message: string,
  ) {
    super(message);
    this.name = 'ZipPasswordError';
  }
}

interface WinZipAesExtraField {
  vendorVersion: number;
  aesStrength: 1 | 2 | 3;
  actualCompressionMethod: number;
}

interface InternalZipEntry extends ZipCentralDirEntry {
  gpFlags: number;
  crc32: number;
  modTime: number;
  isEncrypted: boolean;
  encryptionMethod: ZipEncryptionMethod;
  aesExtra?: WinZipAesExtraField;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, byte: number): number {
  return (CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
}

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = crc32Update(crc, bytes[i]);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseWinZipAesExtraField(
  bytes: Uint8Array,
  extraStart: number,
  extraLen: number,
): WinZipAesExtraField | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = extraStart;
  const end = Math.min(bytes.byteLength, extraStart + extraLen);

  while (pos + 4 <= end) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    const dataStart = pos + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > end) break;

    if (headerId === 0x9901 && dataSize >= 7) {
      const vendorVersion = view.getUint16(dataStart, true);
      const vendorA = bytes[dataStart + 2];
      const vendorE = bytes[dataStart + 3];
      const aesStrength = bytes[dataStart + 4];
      const actualCompressionMethod = view.getUint16(dataStart + 5, true);

      if (
        vendorA === 0x41 &&
        vendorE === 0x45 &&
        (aesStrength === 1 || aesStrength === 2 || aesStrength === 3)
      ) {
        return {
          vendorVersion,
          aesStrength,
          actualCompressionMethod,
        };
      }
    }

    pos = dataEnd;
  }

  return undefined;
}

function strengthToMethod(strength: 1 | 2 | 3): 'aes-128' | 'aes-192' | 'aes-256' {
  if (strength === 1) return 'aes-128';
  if (strength === 2) return 'aes-192';
  return 'aes-256';
}

function strengthToParams(strength: 1 | 2 | 3): { keyLen: number; saltLen: number } {
  if (strength === 1) return { keyLen: 16, saltLen: 8 };
  if (strength === 2) return { keyLen: 24, saltLen: 12 };
  return { keyLen: 32, saltLen: 16 };
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minEocdSize = 22;
  if (bytes.byteLength < minEocdSize) return -1;
  const searchStart = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - minEocdSize; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

function parseCentralDirectoryDetailed(zipBytes: Uint8Array): InternalZipEntry[] {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  if (zipBytes.byteLength < 22) {
    throw new ArchiveBombError('INVALID_ARCHIVE', 'File is too small to be a valid ZIP archive.');
  }
  const eocdOffset = findEocdOffset(zipBytes, view);
  if (eocdOffset === -1) {
    throw new ArchiveBombError('INVALID_ARCHIVE', 'ZIP End of Central Directory signature not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > zipBytes.byteLength) {
    throw new ArchiveBombError('INVALID_ARCHIVE', 'ZIP Central Directory bounds exceed file length.');
  }

  const entries: InternalZipEntry[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (pos + 46 <= cdEnd && entries.length < totalEntries + 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) {
      break;
    }

    const gpFlags = view.getUint16(pos + 8, true);
    const compressionMethod = view.getUint16(pos + 10, true);
    const modTime = view.getUint16(pos + 12, true);
    const crc32 = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const externalAttr = view.getUint32(pos + 38, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    const extraEnd = nameEnd + extraLen;
    if (nameEnd > zipBytes.byteLength || extraEnd > zipBytes.byteLength) {
      throw new ArchiveBombError('INVALID_ARCHIVE', 'ZIP entry metadata exceeds archive bounds.');
    }

    const path = decoder.decode(zipBytes.subarray(nameStart, nameEnd));
    const unixMode = (externalAttr >>> 16) & 0xffff;
    const isSymlink = (unixMode & 0o170000) === 0o120000;
    const isDirectory = path.endsWith('/') || (unixMode & 0o170000) === 0o040000;
    const isEncrypted = (gpFlags & 0x0001) !== 0;
    const aesExtra = parseWinZipAesExtraField(zipBytes, nameEnd, extraLen);

    let encryptionMethod: ZipEncryptionMethod = 'none';
    if (isEncrypted) {
      if (aesExtra) {
        encryptionMethod = strengthToMethod(aesExtra.aesStrength);
      } else {
        encryptionMethod = 'zipcrypto';
      }
    }

    entries.push({
      path,
      compressedSize,
      uncompressedSize,
      compressionMethod,
      localHeaderOffset,
      isDirectory,
      isSymlink,
      gpFlags,
      crc32,
      modTime,
      isEncrypted,
      encryptionMethod,
      aesExtra,
    });

    pos = extraEnd + commentLen;
  }

  return entries;
}

/**
 * Inspects the ZIP Central Directory general purpose bit flag (bit 0) without decompressing.
 */
export function hasEncryptedZipEntries(zipBytes: Uint8Array): boolean {
  if (zipBytes.byteLength < 22) return false;
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const eocdOffset = findEocdOffset(zipBytes, view);
  if (eocdOffset === -1) return false;

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > zipBytes.byteLength) return false;

  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let seen = 0;

  while (pos + 46 <= cdEnd && seen < totalEntries + 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const gpFlags = view.getUint16(pos + 8, true);
    if ((gpFlags & 0x0001) !== 0) return true;

    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    pos += 46 + nameLen + extraLen + commentLen;
    seen++;
  }

  return false;
}

/**
 * Lists all ZIP entries along with detected encryption metadata (ZipCrypto or WinZip AES-128/192/256).
 */
export function listZipEntriesWithEncryption(zipBytes: Uint8Array): ZipEntryWithEncryption[] {
  return parseCentralDirectoryDetailed(zipBytes).map((entry) => ({
    path: entry.path,
    compressedSize: entry.compressedSize,
    uncompressedSize: entry.uncompressedSize,
    isDirectory: entry.isDirectory,
    isEncrypted: entry.isEncrypted,
    encryptionMethod: entry.encryptionMethod,
  }));
}

function decryptZipCryptoPayload(
  rawSlice: Uint8Array,
  passwordBytes: Uint8Array,
  expectedCheckByte: number,
): Uint8Array {
  if (rawSlice.byteLength < 12) {
    throw new ZipPasswordError('INVALID_PASSWORD', 'Encrypted ZipCrypto entry is truncated or invalid.');
  }

  let key0 = 0x12345678;
  let key1 = 0x23456789;
  let key2 = 0x34567890;

  const updateKeys = (byte: number): void => {
    key0 = crc32Update(key0, byte);
    key1 = (key1 + (key0 & 0xff)) >>> 0;
    key1 = (Math.imul(key1, 134775813) + 1) >>> 0;
    key2 = crc32Update(key2, key1 >>> 24);
  };

  const decryptByte = (): number => {
    const temp = ((key2 & 0xffff) | 2) >>> 0;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  };

  const header = new Uint8Array(12);
  let decryptedPayload: Uint8Array | null = null;
  try {
    for (let i = 0; i < passwordBytes.byteLength; i++) {
      updateKeys(passwordBytes[i]);
    }

    for (let i = 0; i < 12; i++) {
      const plain = (rawSlice[i] ^ decryptByte()) & 0xff;
      header[i] = plain;
      updateKeys(plain);
    }

    if (header[11] !== (expectedCheckByte & 0xff)) {
      throw new ZipPasswordError('INVALID_PASSWORD', 'Invalid password for ZipCrypto-encrypted ZIP entry.');
    }

    const payloadLen = rawSlice.byteLength - 12;
    decryptedPayload = new Uint8Array(payloadLen);
    for (let i = 0; i < payloadLen; i++) {
      const plain = (rawSlice[12 + i] ^ decryptByte()) & 0xff;
      decryptedPayload[i] = plain;
      updateKeys(plain);
    }
    return decryptedPayload;
  } catch (err) {
    if (decryptedPayload) decryptedPayload.fill(0);
    throw err;
  } finally {
    header.fill(0);
    key0 = 0;
    key1 = 0;
    key2 = 0;
  }
}

function incrementLittleEndianCounter(counter: Uint8Array): void {
  for (let i = 0; i < counter.byteLength; i++) {
    const next = (counter[i] + 1) & 0xff;
    counter[i] = next;
    if (next !== 0) break;
  }
}

function decryptWinZipAesCtr(ciphertext: Uint8Array, encKey: Uint8Array): Uint8Array {
  const keyBits = encKey.byteLength * 8;
  const counter = new Uint8Array(16);
  counter[0] = 1; // WinZip AES-CTR uses a little-endian 128-bit counter starting at 1

  const out = new Uint8Array(ciphertext.byteLength);
  const cipher = createCipheriv(`aes-${keyBits}-ecb`, encKey, null);
  cipher.setAutoPadding(false);

  try {
    let offset = 0;
    while (offset < ciphertext.byteLength) {
      const keystream = cipher.update(counter);
      const blockLen = Math.min(16, ciphertext.byteLength - offset);
      for (let i = 0; i < blockLen; i++) {
        out[offset + i] = ciphertext[offset + i] ^ keystream[i];
      }
      keystream.fill(0);
      incrementLittleEndianCounter(counter);
      offset += blockLen;
    }
    return out;
  } catch (err) {
    out.fill(0);
    throw err;
  } finally {
    counter.fill(0);
    try {
      const tail = cipher.final();
      tail.fill(0);
    } catch {
      // Ignore cipher finalization errors during cleanup
    }
  }
}

function decryptWinZipAesPayload(
  rawSlice: Uint8Array,
  passwordBytes: Uint8Array,
  aesExtra: WinZipAesExtraField,
): Uint8Array {
  if (aesExtra.vendorVersion !== 1 && aesExtra.vendorVersion !== 2) {
    throw new ZipPasswordError(
      'UNSUPPORTED_ENCRYPTION',
      `Unsupported WinZip AES vendor version: AE-${aesExtra.vendorVersion}.`,
    );
  }

  const { keyLen, saltLen } = strengthToParams(aesExtra.aesStrength);
  const minLen = saltLen + 2 + 10;
  if (rawSlice.byteLength < minLen) {
    throw new ZipPasswordError('INVALID_PASSWORD', 'AES-encrypted ZIP entry payload is truncated or invalid.');
  }

  const salt = rawSlice.subarray(0, saltLen);
  const pwVerify = rawSlice.subarray(saltLen, saltLen + 2);
  const ciphertextEnd = rawSlice.byteLength - 10;
  const ciphertext = rawSlice.subarray(saltLen + 2, ciphertextEnd);
  const authTag = rawSlice.subarray(ciphertextEnd);

  const derived = pbkdf2Sync(passwordBytes, salt, 1000, 2 * keyLen + 2, 'sha1');
  const encKey = derived.subarray(0, keyLen);
  const hmacKey = derived.subarray(keyLen, 2 * keyLen);
  const derivedPwVerify = derived.subarray(2 * keyLen, 2 * keyLen + 2);
  let fullTag: Buffer | null = null;

  try {
    if (!timingSafeEqual(pwVerify, derivedPwVerify)) {
      throw new ZipPasswordError('INVALID_PASSWORD', 'Invalid password for AES-encrypted ZIP entry.');
    }

    const hmac = createHmac('sha1', hmacKey);
    hmac.update(ciphertext);
    fullTag = hmac.digest();
    const expectedTag = fullTag.subarray(0, 10);

    if (!timingSafeEqual(authTag, expectedTag)) {
      throw new ZipPasswordError(
        'INTEGRITY_FAILED',
        'AES authentication tag mismatch: wrong password or tampered entry data.',
      );
    }

    return decryptWinZipAesCtr(ciphertext, encKey);
  } finally {
    if (fullTag) fullTag.fill(0);
    encKey.fill(0);
    hmacKey.fill(0);
    derivedPwVerify.fill(0);
    derived.fill(0);
  }
}

function inflateOrCopyEntry(
  data: Uint8Array,
  compressionMethod: number,
  entryPath: string,
  limits: ArchiveGuardLimits,
  isEncrypted: boolean,
): Uint8Array {
  if (compressionMethod === 0) {
    if (data.byteLength > limits.maxSingleEntryBytes) {
      throw new ArchiveBombError(
        'ENTRY_SIZE_EXCEEDED',
        `Entry "${entryPath}" exceeds maximum allowed size (${limits.maxSingleEntryBytes} B).`,
      );
    }
    return data.slice();
  }

  if (compressionMethod === 8) {
    try {
      return safeInflateRawWithCounter(data, limits.maxSingleEntryBytes, limits.maxRatio);
    } catch (err) {
      if (err instanceof ArchiveBombError) throw err;
      if (isEncrypted) {
        throw new ZipPasswordError(
          'INVALID_PASSWORD',
          'Failed to decompress decrypted entry: invalid password or corrupted stream.',
        );
      }
      throw new ArchiveBombError('INVALID_ARCHIVE', `Failed to decompress entry "${entryPath}".`);
    }
  }

  throw new ZipPasswordError(
    'UNSUPPORTED_ENCRYPTION',
    `Unsupported ZIP compression method (${compressionMethod}) for "${entryPath}".`,
  );
}

/**
 * Decrypts and decompresses a single ZIP entry in memory.
 * Supports standard PKWARE ZipCrypto and WinZip AES-128 / AES-192 / AES-256 (AE-1 / AE-2).
 * Always zeroes the provided SecretBuffer and derived key material in `finally`.
 */
export async function decryptAndUnzipEntry(
  zipBytes: Uint8Array,
  entryPath: string,
  password: SecretBuffer,
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<Uint8Array> {
  return password.useOnce((passwordBytes) => {
    if (isUnsafeArchivePath(entryPath)) {
      throw new ArchiveBombError('PATH_TRAVERSAL', `Blocked unsafe archive entry path: ${entryPath}`);
    }

    const entries = parseCentralDirectoryDetailed(zipBytes);
    validateZipHeaders(entries, limits, 0);

    const entry = entries.find((item) => item.path === entryPath);
    if (!entry) {
      throw new ArchiveBombError('INVALID_ARCHIVE', `Entry "${entryPath}" not found in ZIP archive.`);
    }
    if (entry.isDirectory) {
      return new Uint8Array(0);
    }

    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    const lho = entry.localHeaderOffset;
    if (lho + 30 > zipBytes.byteLength || view.getUint32(lho, true) !== 0x04034b50) {
      throw new ArchiveBombError('INVALID_ARCHIVE', `Invalid local file header for "${entry.path}".`);
    }

    const localGpFlags = view.getUint16(lho + 6, true);
    const localModTime = view.getUint16(lho + 10, true);
    const localCrc32 = view.getUint32(lho + 14, true);
    const localNameLen = view.getUint16(lho + 26, true);
    const localExtraLen = view.getUint16(lho + 28, true);
    const localExtraStart = lho + 30 + localNameLen;
    const dataStart = localExtraStart + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;

    if (dataEnd > zipBytes.byteLength) {
      throw new ArchiveBombError('INVALID_ARCHIVE', `Compressed data bounds invalid for "${entry.path}".`);
    }

    const rawSlice = zipBytes.subarray(dataStart, dataEnd);

    if (!entry.isEncrypted) {
      return inflateOrCopyEntry(rawSlice, entry.compressionMethod, entry.path, limits, false);
    }

    if (passwordBytes.byteLength === 0) {
      throw new ZipPasswordError('MISSING_PASSWORD', 'A password is required to decrypt this ZIP entry.');
    }

    const aesExtra = entry.aesExtra ?? parseWinZipAesExtraField(zipBytes, localExtraStart, localExtraLen);

    if (aesExtra) {
      const decrypted = decryptWinZipAesPayload(rawSlice, passwordBytes, aesExtra);
      try {
        const output = inflateOrCopyEntry(
          decrypted,
          aesExtra.actualCompressionMethod,
          entry.path,
          limits,
          true,
        );
        if (aesExtra.vendorVersion === 1 && entry.crc32 !== 0 && computeCrc32(output) !== entry.crc32) {
          output.fill(0);
          throw new ZipPasswordError(
            'INTEGRITY_FAILED',
            'Decrypted entry CRC-32 mismatch: data may be corrupted or tampered.',
          );
        }
        return output;
      } finally {
        decrypted.fill(0);
      }
    }

    // Standard PKWARE ZipCrypto
    const effectiveFlags = entry.gpFlags | localGpFlags;
    const useModTime = (effectiveFlags & 0x0008) !== 0;
    const modTime = localModTime !== 0 ? localModTime : entry.modTime;
    const crcForCheck = localCrc32 !== 0 ? localCrc32 : entry.crc32;
    const expectedCheckByte = useModTime ? (modTime >>> 8) & 0xff : (crcForCheck >>> 24) & 0xff;

    const decrypted = decryptZipCryptoPayload(rawSlice, passwordBytes, expectedCheckByte);
    try {
      const output = inflateOrCopyEntry(decrypted, entry.compressionMethod, entry.path, limits, true);
      if (entry.crc32 !== 0 && computeCrc32(output) !== entry.crc32) {
        output.fill(0);
        throw new ZipPasswordError(
          'INVALID_PASSWORD',
          'Failed to decrypt ZipCrypto entry: invalid password or corrupted data.',
        );
      }
      return output;
    } finally {
      decrypted.fill(0);
    }
  });
}
