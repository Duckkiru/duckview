// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { deflateSync, strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { detectEncryptedFormat, inspectEncryptedFile } from '../../src/adapters/encryptedAdapter';
import { ArchiveBombError } from '../../src/core/archiveGuard';
import { SecretBuffer } from '../../src/core/secretBuffer';
import {
  ZipPasswordError,
  decryptAndUnzipEntry,
  hasEncryptedZipEntries,
  listZipEntriesWithEncryption,
} from '../../src/core/zipDecrypt';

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

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = crc32Update(c, bytes[i]);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function zipCryptoEncrypt(plaintext: Uint8Array, password: string, crc: number): Uint8Array {
  let key0 = 0x12345678;
  let key1 = 0x23456789;
  let key2 = 0x34567890;

  const updateKeys = (byte: number): void => {
    key0 = crc32Update(key0, byte);
    key1 = (key1 + (key0 & 0xff)) >>> 0;
    key1 = (Math.imul(key1, 134775813) + 1) >>> 0;
    key2 = crc32Update(key2, key1 >>> 24);
  };

  const nextByte = (): number => {
    const temp = ((key2 & 0xffff) | 2) >>> 0;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  };

  const pwBytes = strToU8(password);
  for (const b of pwBytes) updateKeys(b);

  const header = new Uint8Array(12);
  header.set([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, (crc >>> 24) & 0xff]);

  const out = new Uint8Array(12 + plaintext.byteLength);
  for (let i = 0; i < 12; i++) {
    const p = header[i];
    out[i] = (p ^ nextByte()) & 0xff;
    updateKeys(p);
  }
  for (let i = 0; i < plaintext.byteLength; i++) {
    const p = plaintext[i];
    out[12 + i] = (p ^ nextByte()) & 0xff;
    updateKeys(p);
  }
  return out;
}

function buildSingleEntryZip(opts: {
  path: string;
  encryptedData: Uint8Array;
  uncompressedSize: number;
  crc: number;
  gpFlags: number;
  compressionMethod: number;
  extraField?: Uint8Array;
  modTime?: number;
}): Uint8Array {
  const nameBytes = strToU8(opts.path);
  const extra = opts.extraField ?? new Uint8Array(0);
  const modTime = opts.modTime ?? 0x4000;
  const modDate = 0x5421;

  const localLen = 30 + nameBytes.byteLength + extra.byteLength + opts.encryptedData.byteLength;
  const cdLen = 46 + nameBytes.byteLength + extra.byteLength;
  const totalLen = localLen + cdLen + 22;

  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 51, true);
  view.setUint16(6, opts.gpFlags, true);
  view.setUint16(8, opts.compressionMethod, true);
  view.setUint16(10, modTime, true);
  view.setUint16(12, modDate, true);
  view.setUint32(14, opts.crc, true);
  view.setUint32(18, opts.encryptedData.byteLength, true);
  view.setUint32(22, opts.uncompressedSize, true);
  view.setUint16(26, nameBytes.byteLength, true);
  view.setUint16(28, extra.byteLength, true);
  buf.set(nameBytes, 30);
  buf.set(extra, 30 + nameBytes.byteLength);
  buf.set(opts.encryptedData, 30 + nameBytes.byteLength + extra.byteLength);

  // Central Directory header
  const cdOff = localLen;
  view.setUint32(cdOff, 0x02014b50, true);
  view.setUint16(cdOff + 4, 51, true);
  view.setUint16(cdOff + 6, 51, true);
  view.setUint16(cdOff + 8, opts.gpFlags, true);
  view.setUint16(cdOff + 10, opts.compressionMethod, true);
  view.setUint16(cdOff + 12, modTime, true);
  view.setUint16(cdOff + 14, modDate, true);
  view.setUint32(cdOff + 16, opts.crc, true);
  view.setUint32(cdOff + 20, opts.encryptedData.byteLength, true);
  view.setUint32(cdOff + 24, opts.uncompressedSize, true);
  view.setUint16(cdOff + 28, nameBytes.byteLength, true);
  view.setUint16(cdOff + 30, extra.byteLength, true);
  view.setUint16(cdOff + 32, 0, true);
  view.setUint16(cdOff + 34, 0, true);
  view.setUint16(cdOff + 36, 0, true);
  view.setUint32(cdOff + 38, 0, true);
  view.setUint32(cdOff + 42, 0, true);
  buf.set(nameBytes, cdOff + 46);
  buf.set(extra, cdOff + 46 + nameBytes.byteLength);

  // End of Central Directory
  const eocdOff = cdOff + cdLen;
  view.setUint32(eocdOff, 0x06054b50, true);
  view.setUint16(eocdOff + 4, 0, true);
  view.setUint16(eocdOff + 6, 0, true);
  view.setUint16(eocdOff + 8, 1, true);
  view.setUint16(eocdOff + 10, 1, true);
  view.setUint32(eocdOff + 12, cdLen, true);
  view.setUint32(eocdOff + 16, cdOff, true);
  view.setUint16(eocdOff + 20, 0, true);

  return buf;
}

function makeZipCryptoZip(path: string, plaintext: Uint8Array, password: string): Uint8Array {
  const fileCrc = crc32(plaintext);
  const deflated = deflateSync(plaintext);
  const encryptedData = zipCryptoEncrypt(deflated, password, fileCrc);
  return buildSingleEntryZip({
    path,
    encryptedData,
    uncompressedSize: plaintext.byteLength,
    crc: fileCrc,
    gpFlags: 0x0001,
    compressionMethod: 8,
  });
}

function winZipAesEncrypt(
  plaintext: Uint8Array,
  password: string,
  strength: 1 | 2 | 3,
): { payload: Uint8Array; extra: Uint8Array } {
  const keyLen = strength === 1 ? 16 : strength === 2 ? 24 : 32;
  const saltLen = strength === 1 ? 8 : strength === 2 ? 12 : 16;
  const salt = new Uint8Array(saltLen);
  for (let i = 0; i < saltLen; i++) salt[i] = i + 1;

  const derived = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 1000, 2 * keyLen + 2, 'sha1');
  const encKey = derived.subarray(0, keyLen);
  const hmacKey = derived.subarray(keyLen, 2 * keyLen);
  const pwVerify = derived.subarray(2 * keyLen, 2 * keyLen + 2);

  const counter = new Uint8Array(16);
  counter[0] = 1;
  const cipher = createCipheriv(`aes-${keyLen * 8}-ecb`, encKey, null);
  cipher.setAutoPadding(false);

  const ciphertext = new Uint8Array(plaintext.byteLength);
  for (let offset = 0; offset < plaintext.byteLength; offset += 16) {
    const ks = cipher.update(counter);
    const len = Math.min(16, plaintext.byteLength - offset);
    for (let i = 0; i < len; i++) {
      ciphertext[offset + i] = plaintext[offset + i] ^ ks[i];
    }
    for (let i = 0; i < 16; i++) {
      counter[i] = (counter[i] + 1) & 0xff;
      if (counter[i] !== 0) break;
    }
  }
  cipher.final();

  const hmac = createHmac('sha1', hmacKey);
  hmac.update(ciphertext);
  const tag = hmac.digest().subarray(0, 10);

  const payload = new Uint8Array(saltLen + 2 + ciphertext.byteLength + 10);
  payload.set(salt, 0);
  payload.set(pwVerify, saltLen);
  payload.set(ciphertext, saltLen + 2);
  payload.set(tag, saltLen + 2 + ciphertext.byteLength);

  const extra = new Uint8Array(11);
  const extraView = new DataView(extra.buffer);
  extraView.setUint16(0, 0x9901, true);
  extraView.setUint16(2, 7, true);
  extraView.setUint16(4, 2, true); // AE-2
  extra[6] = 0x41; // 'A'
  extra[7] = 0x45; // 'E'
  extra[8] = strength;
  extraView.setUint16(9, 8, true); // Deflate

  return { payload, extra };
}

function makeWinZipAesZip(
  path: string,
  plaintext: Uint8Array,
  password: string,
  strength: 1 | 2 | 3 = 3,
): Uint8Array {
  const deflated = deflateSync(plaintext);
  const { payload, extra } = winZipAesEncrypt(deflated, password, strength);
  return buildSingleEntryZip({
    path,
    encryptedData: payload,
    uncompressedSize: plaintext.byteLength,
    crc: 0, // AE-2 spec sets CRC to 0
    gpFlags: 0x0001,
    compressionMethod: 99,
    extraField: extra,
  });
}

describe('zipDecrypt', () => {
  it('detects unencrypted vs encrypted ZIP archives without decompressing', () => {
    const plainZip = zipSync({ 'hello.txt': strToU8('hello world') });
    expect(hasEncryptedZipEntries(plainZip)).toBe(false);
    expect(hasEncryptedZipEntries(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(listZipEntriesWithEncryption(plainZip)).toEqual([
      expect.objectContaining({
        path: 'hello.txt',
        isEncrypted: false,
        encryptionMethod: 'none',
      }),
    ]);

    const encZip = makeZipCryptoZip('secret.txt', strToU8('top secret'), 'hunter2');
    expect(hasEncryptedZipEntries(encZip)).toBe(true);
    expect(listZipEntriesWithEncryption(encZip)).toEqual([
      expect.objectContaining({
        path: 'secret.txt',
        isEncrypted: true,
        encryptionMethod: 'zipcrypto',
      }),
    ]);
  });

  it('decrypts ZipCrypto ZIP entries and zeroes SecretBuffer on success and failure', async () => {
    const original = 'DuckView ZipCrypto verification payload — Xin chào thế giới!';
    const zipBytes = makeZipCryptoZip('note.txt', strToU8(original), 'Sup3rSecret!');

    const rightSecret = SecretBuffer.fromUtf8('Sup3rSecret!');
    const decrypted = await decryptAndUnzipEntry(zipBytes, 'note.txt', rightSecret);
    expect(rightSecret.isZeroed).toBe(true);
    expect(new TextDecoder().decode(decrypted)).toBe(original);

    const wrongPw = 'WrongPassword999';
    const wrongSecret = SecretBuffer.fromUtf8(wrongPw);
    let caught: unknown;
    try {
      await decryptAndUnzipEntry(zipBytes, 'note.txt', wrongSecret);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ZipPasswordError);
    expect((caught as Error).message).not.toContain(wrongPw);
    expect(wrongSecret.isZeroed).toBe(true);

    const emptySecret = SecretBuffer.fromUtf8('');
    await expect(decryptAndUnzipEntry(zipBytes, 'note.txt', emptySecret)).rejects.toMatchObject({
      name: 'ZipPasswordError',
      code: 'MISSING_PASSWORD',
    });
    expect(emptySecret.isZeroed).toBe(true);
  });

  it('decrypts WinZip AES-256 and AES-128 ZIP entries across multiple CTR blocks', async () => {
    const original = 'DuckView WinZip AES multi-block test. '.repeat(20);
    const plainBytes = strToU8(original);

    const zip256 = makeWinZipAesZip('vault/data.txt', plainBytes, 'Aes256Pass!', 3);
    expect(listZipEntriesWithEncryption(zip256)).toEqual([
      expect.objectContaining({
        path: 'vault/data.txt',
        isEncrypted: true,
        encryptionMethod: 'aes-256',
      }),
    ]);

    const secret256 = SecretBuffer.fromUtf8('Aes256Pass!');
    const out256 = await decryptAndUnzipEntry(zip256, 'vault/data.txt', secret256);
    expect(secret256.isZeroed).toBe(true);
    expect(new TextDecoder().decode(out256)).toBe(original);

    const zip128 = makeWinZipAesZip('vault/data128.txt', plainBytes, 'Aes128Pass!', 1);
    expect(listZipEntriesWithEncryption(zip128)[0].encryptionMethod).toBe('aes-128');
    const secret128 = SecretBuffer.fromUtf8('Aes128Pass!');
    const out128 = await decryptAndUnzipEntry(zip128, 'vault/data128.txt', secret128);
    expect(secret128.isZeroed).toBe(true);
    expect(new TextDecoder().decode(out128)).toBe(original);
  });

  it('rejects wrong password and tampered ciphertext for WinZip AES-256', async () => {
    const zipBytes = makeWinZipAesZip('secret.bin', strToU8('authenticated content payload'), 'RightKey!');

    const wrongPw = 'TotallyWrongKey';
    const wrongSecret = SecretBuffer.fromUtf8(wrongPw);
    let pwErr: unknown;
    try {
      await decryptAndUnzipEntry(zipBytes, 'secret.bin', wrongSecret);
    } catch (err) {
      pwErr = err;
    }
    expect(pwErr).toBeInstanceOf(ZipPasswordError);
    expect((pwErr as ZipPasswordError).code).toBe('INVALID_PASSWORD');
    expect((pwErr as Error).message).not.toContain(wrongPw);
    expect(wrongSecret.isZeroed).toBe(true);

    // Tamper 1 byte inside ciphertext (after 30B local header + 10B filename + 11B extra + 16B salt + 2B pwVerify)
    const tampered = zipBytes.slice();
    tampered[30 + 10 + 11 + 16 + 2 + 1] ^= 0xff;
    const tamperSecret = SecretBuffer.fromUtf8('RightKey!');
    await expect(decryptAndUnzipEntry(tampered, 'secret.bin', tamperSecret)).rejects.toMatchObject({
      name: 'ZipPasswordError',
      code: 'INTEGRITY_FAILED',
    });
    expect(tamperSecret.isZeroed).toBe(true);
  });

  it('enforces archiveGuard path traversal and size limits', async () => {
    const traversalZip = makeZipCryptoZip('../evil.txt', strToU8('nope'), 'pass');
    const s1 = SecretBuffer.fromUtf8('pass');
    await expect(decryptAndUnzipEntry(traversalZip, '../evil.txt', s1)).rejects.toBeInstanceOf(
      ArchiveBombError,
    );
    expect(s1.isZeroed).toBe(true);

    const smallZip = makeZipCryptoZip('big.txt', strToU8('0123456789ABCDEF'), 'pass');
    const s2 = SecretBuffer.fromUtf8('pass');
    await expect(
      decryptAndUnzipEntry(smallZip, 'big.txt', s2, {
        maxRatio: 100,
        maxSingleEntryBytes: 8,
        maxTotalUncompressedBytes: 100,
        maxEntries: 10,
        maxNestingDepth: 1,
      }),
    ).rejects.toMatchObject({
      name: 'ArchiveBombError',
      code: 'ENTRY_SIZE_EXCEEDED',
    });
    expect(s2.isZeroed).toBe(true);
  });
});

describe('encryptedAdapter', () => {
  it('parses OpenPGP binary new-format PKESK (Tag 1) and SEIPD v1 (Tag 18)', () => {
    // Tag 1 (PKESK): new format 0xC1, len=10, v3, keyId=0102030405060708, algo=1 (RSA)
    const pkesk = new Uint8Array([0xc1, 10, 3, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 1]);
    // Tag 18 (SEIPD): new format 0xD2, len=5, v1, dummy bytes
    const seipd = new Uint8Array([0xd2, 5, 1, 0xaa, 0xbb, 0xcc, 0xdd]);
    const pgpBytes = new Uint8Array([...pkesk, ...seipd]);

    const payload = inspectEncryptedFile(pgpBytes, 'secret.gpg', '.gpg', 'abc123');
    expect(payload.kind).toBe('encrypted');
    expect(payload.formatKind).toBe('openpgp-binary');
    expect(payload.locked).toBe(true);
    expect(payload.metadata.some((m) => m.value.includes('0102030405060708'))).toBe(true);
    expect(payload.metadata.some((m) => m.value.includes('RSA'))).toBe(true);
    expect(payload.metadata.some((m) => m.label.includes('SEIPD') && m.value.includes('v1'))).toBe(true);
    expect(payload.markdownExport?.markdown).toContain('BEGIN_UNTRUSTED_FILE_DATA_');
  });

  it('parses OpenPGP binary old-format SKESK (Tag 3) and SEIPD v2 AEAD', () => {
    // Tag 3 (SKESK), old format length type 0 (1-byte len): (0x80 | (3 << 2) | 0) = 0x8C
    // v4, AES-256 (9), S2K=3 (iterated+salted), SHA-256 (8), 8-byte salt, count=96
    const skesk = new Uint8Array([0x8c, 13, 4, 9, 3, 8, 1, 2, 3, 4, 5, 6, 7, 8, 96]);
    // Tag 18 (SEIPD v2): new format 0xD2, len=4, v2, AES-256 (9), OCB (2), chunk=6
    const seipdV2 = new Uint8Array([0xd2, 4, 2, 9, 2, 6]);
    const pgpBytes = new Uint8Array([...skesk, ...seipdV2]);

    const payload = inspectEncryptedFile(pgpBytes, 'sym.pgp', '.pgp');
    expect(payload.formatKind).toBe('openpgp-binary');
    expect(payload.locked).toBe(true);
    expect(payload.metadata.some((m) => m.value.includes('AES-256') && m.value.includes('SHA-256'))).toBe(true);
    expect(payload.metadata.some((m) => m.value.includes('v2 AEAD') && m.value.includes('OCB'))).toBe(true);
  });

  it('parses ASCII-armored PGP message, public key, and escapes untrusted comments', () => {
    const armoredMsg = [
      '-----BEGIN PGP MESSAGE-----',
      'Version: GnuPG v2',
      'Comment: <script>alert(1)</script> UNTRUSTED_FILE_DATA',
      '',
      'hQEMA1234567890==',
      '-----END PGP MESSAGE-----',
    ].join('\n');

    const msgPayload = inspectEncryptedFile(strToU8(armoredMsg), 'msg.asc', '.asc');
    expect(msgPayload.formatKind).toBe('openpgp-armored');
    expect(msgPayload.locked).toBe(true);
    expect(msgPayload.metadata.some((m) => m.label === 'Version' && m.value === 'GnuPG v2')).toBe(true);
    expect(msgPayload.headerPreview).not.toContain('hQEMA1234567890==');
    expect(msgPayload.markdownExport?.markdown).toContain('&lt;script&gt;');
    expect(msgPayload.markdownExport?.markdown).not.toContain('<script>');

    const pubKey = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nVersion: OpenPGP.js\n\nmQINBF==\n-----END PGP PUBLIC KEY BLOCK-----';
    const pubPayload = inspectEncryptedFile(strToU8(pubKey), 'key.asc', '.asc');
    expect(pubPayload.formatKind).toBe('openpgp-armored');
    expect(pubPayload.locked).toBe(false);

    const privKey = '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nSECRET_KEY_BODY_BYTES\n-----END PGP PRIVATE KEY BLOCK-----';
    const privPayload = inspectEncryptedFile(strToU8(privKey), 'priv.asc', '.asc');
    expect(privPayload.locked).toBe(true);
    expect(privPayload.headerPreview).not.toContain('SECRET_KEY_BODY_BYTES');
  });

  it('parses age v1 recipient stanzas without dumping binary payload', () => {
    const ageText = [
      'age-encryption.org/v1',
      '-> X25519 abcdef123456',
      'YWJjZGVm',
      '-> scrypt zzzzzz 18',
      'MTIzNDU2',
      '-> ssh-ed25519 deadbeef',
      '--- MAC_VALUE_HERE',
      'BINARY_CIPHERTEXT_MUST_NOT_APPEAR',
    ].join('\n');

    const payload = inspectEncryptedFile(strToU8(ageText), 'backup.age', '.age');
    expect(payload.formatKind).toBe('age');
    expect(payload.locked).toBe(true);
    expect(payload.metadata.some((m) => m.label === 'Recipient #1' && m.value.includes('X25519'))).toBe(true);
    expect(payload.metadata.some((m) => m.label === 'Recipient #2' && m.value.includes('scrypt'))).toBe(true);
    expect(payload.metadata.some((m) => m.label === 'Recipient #3' && m.value.includes('ssh-ed25519'))).toBe(true);
    expect(payload.headerPreview).not.toContain('BINARY_CIPHERTEXT_MUST_NOT_APPEAR');
  });

  it('detects KeePass KDBX magic and version', () => {
    const kdbx = new Uint8Array([
      0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5, // magic
      0x01, 0x00, // minor 1
      0x04, 0x00, // major 4
      0x00, 0x00, 0x00, 0x00,
    ]);
    expect(detectEncryptedFormat(kdbx, '.kdbx')).toBe('keepass');
    const payload = inspectEncryptedFile(kdbx, 'passwords.kdbx', '.kdbx');
    expect(payload.formatKind).toBe('keepass');
    expect(payload.locked).toBe(true);
    expect(payload.metadata.some((m) => m.label.includes('Phiên bản') && m.value === '4.1')).toBe(true);
  });

  it('computes Shannon entropy telemetry for generic .enc / .aes / .vault files', () => {
    const highEntropy = new Uint8Array(randomBytes(8192));
    const highPayload = inspectEncryptedFile(highEntropy, 'blob.enc', '.enc');
    expect(highPayload.formatKind).toBe('generic-encrypted');
    expect(highPayload.entropyLevel).toBe('high');
    expect(highPayload.entropy).toBeGreaterThan(7.5);

    const lowEntropy = new Uint8Array(1024).fill(0x41);
    const lowPayload = inspectEncryptedFile(lowEntropy, 'empty.vault', '.vault');
    expect(lowPayload.formatKind).toBe('generic-encrypted');
    expect(lowPayload.entropyLevel).toBe('low');
    expect(lowPayload.entropy).toBe(0);
    expect(lowPayload.formatLabel).toContain('.vault');
  });
});
