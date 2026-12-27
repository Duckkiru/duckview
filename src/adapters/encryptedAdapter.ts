// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { buildSafeMarkdownExport, escapeMarkdownTableCell, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { SafeMarkdownExport } from '../core/protocol';
import { computeSampleEntropy } from './hexAdapter';

export type EncryptedFormatKind =
  | 'openpgp-binary'
  | 'openpgp-armored'
  | 'age'
  | 'keepass'
  | 'generic-encrypted';

export interface EncryptedMetadataItem {
  label: string;
  value: string;
}

export interface EncryptedPayload {
  kind: 'encrypted';
  formatKind: EncryptedFormatKind;
  formatLabel: string;
  locked: boolean;
  fileSize: number;
  entropy: number;
  entropyLevel: 'high' | 'medium' | 'low';
  summary: string;
  metadata: EncryptedMetadataItem[];
  headerPreview?: string;
  securityNote: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

const KEEPASS_KDBX_MAGIC = new Uint8Array([0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5]);
const KEEPASS_KDB_MAGIC = new Uint8Array([0x03, 0xd9, 0xa2, 0x9a, 0x65, 0xfb, 0x4b, 0xb5]);
const AGE_HEADER_PREFIX = 'age-encryption.org/v1';

const PGP_ARMOR_REGEX = /^[\s\uFEFF]*-----BEGIN PGP (MESSAGE|PUBLIC KEY BLOCK|PRIVATE KEY BLOCK|SIGNATURE|SIGNED MESSAGE)-----/;

const PGP_PK_ALGOS: Record<number, string> = {
  1: 'RSA (Encrypt or Sign)',
  2: 'RSA (Encrypt-Only)',
  3: 'RSA (Sign-Only)',
  16: 'Elgamal (Encrypt-Only)',
  17: 'DSA',
  18: 'ECDH',
  19: 'ECDSA',
  22: 'EdDSA (Legacy)',
  25: 'X25519',
  26: 'X448',
  27: 'Ed25519',
  28: 'Ed448',
};

const PGP_SYM_ALGOS: Record<number, string> = {
  0: 'Plaintext',
  1: 'IDEA',
  2: 'Triple-DES',
  3: 'CAST5',
  4: 'Blowfish',
  7: 'AES-128',
  8: 'AES-192',
  9: 'AES-256',
  10: 'Twofish-256',
  11: 'Camellia-128',
  12: 'Camellia-192',
  13: 'Camellia-256',
};

const PGP_HASH_ALGOS: Record<number, string> = {
  1: 'MD5',
  2: 'SHA-1',
  3: 'RIPEMD-160',
  8: 'SHA-256',
  9: 'SHA-384',
  10: 'SHA-512',
  11: 'SHA-224',
  12: 'SHA3-256',
  14: 'SHA3-512',
};

const PGP_AEAD_ALGOS: Record<number, string> = {
  1: 'EAX',
  2: 'OCB',
  3: 'GCM',
};

const PGP_TAG_NAMES: Record<number, string> = {
  1: 'PKESK (Public-Key Encrypted Session Key)',
  2: 'Signature',
  3: 'SKESK (Symmetric-Key Encrypted Session Key)',
  4: 'One-Pass Signature',
  5: 'Secret-Key',
  6: 'Public-Key',
  7: 'Secret-Subkey',
  8: 'Compressed Data',
  9: 'Symmetrically Encrypted Data',
  10: 'Marker',
  11: 'Literal Data',
  12: 'Trust',
  13: 'User ID',
  14: 'Public-Subkey',
  17: 'User Attribute',
  18: 'SEIPD (Sym. Encrypted & Integrity Protected Data)',
  19: 'MDC (Modification Detection Code)',
  20: 'AEAD Encrypted Data',
};

const ENCRYPTED_SECURITY_NOTE =
  'DuckView không lưu trữ mật khẩu, không gửi khóa ra bên ngoài và không cố bẻ khóa hay vượt qua cơ chế mã hóa. Bạn có thể mở file ở chế độ Hex theo từng khối để kiểm tra cấu trúc nhị phân.';

function startsWithBytes(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.byteLength < prefix.byteLength) return false;
  for (let i = 0; i < prefix.byteLength; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function toHexUpper(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return out;
}

function decodeAsciiSample(bytes: Uint8Array, maxBytes: number): string {
  const slice = bytes.subarray(0, Math.min(bytes.byteLength, maxBytes));
  return new TextDecoder('utf-8', { fatal: false }).decode(slice);
}

function classifyEntropy(entropy: number): 'high' | 'medium' | 'low' {
  if (entropy >= 7.5) return 'high';
  if (entropy >= 5.5) return 'medium';
  return 'low';
}

function decodeS2kCount(coded: number): number {
  return (16 + (coded & 15)) << ((coded >> 4) + 6);
}

interface OpenPgpPacketHeader {
  tag: number;
  bodyStart: number;
  bodyEnd: number;
  nextOffset: number;
  partial: boolean;
}

function readOpenPgpPacketHeader(bytes: Uint8Array, offset: number): OpenPgpPacketHeader | null {
  if (offset >= bytes.byteLength) return null;
  const tagByte = bytes[offset];
  if ((tagByte & 0x80) === 0) return null;

  const isNewFormat = (tagByte & 0x40) !== 0;
  let tag: number;
  let bodyStart: number;
  let bodyLen: number;
  let partial = false;

  if (isNewFormat) {
    tag = tagByte & 0x3f;
    if (tag === 0 || offset + 1 >= bytes.byteLength) return null;
    const first = bytes[offset + 1];
    if (first < 192) {
      bodyLen = first;
      bodyStart = offset + 2;
    } else if (first < 224) {
      if (offset + 2 >= bytes.byteLength) return null;
      bodyLen = ((first - 192) << 8) + bytes[offset + 2] + 192;
      bodyStart = offset + 3;
    } else if (first === 255) {
      if (offset + 5 >= bytes.byteLength) return null;
      bodyLen =
        ((bytes[offset + 2] << 24) >>> 0) +
        (bytes[offset + 3] << 16) +
        (bytes[offset + 4] << 8) +
        bytes[offset + 5];
      bodyStart = offset + 6;
    } else {
      bodyLen = 1 << (first & 0x1f);
      bodyStart = offset + 2;
      partial = true;
    }
  } else {
    tag = (tagByte >> 2) & 0x0f;
    if (tag === 0) return null;
    const lengthType = tagByte & 0x03;
    if (lengthType === 0) {
      if (offset + 1 >= bytes.byteLength) return null;
      bodyLen = bytes[offset + 1];
      bodyStart = offset + 2;
    } else if (lengthType === 1) {
      if (offset + 2 >= bytes.byteLength) return null;
      bodyLen = (bytes[offset + 1] << 8) + bytes[offset + 2];
      bodyStart = offset + 3;
    } else if (lengthType === 2) {
      if (offset + 4 >= bytes.byteLength) return null;
      bodyLen =
        ((bytes[offset + 1] << 24) >>> 0) +
        (bytes[offset + 2] << 16) +
        (bytes[offset + 3] << 8) +
        bytes[offset + 4];
      bodyStart = offset + 5;
    } else {
      bodyStart = offset + 1;
      bodyLen = bytes.byteLength - bodyStart;
      partial = true;
    }
  }

  if (bodyStart > bytes.byteLength) return null;
  const clampedEnd = Math.min(bytes.byteLength, bodyStart + bodyLen);
  const nextOffset = partial ? bytes.byteLength : clampedEnd;

  return {
    tag,
    bodyStart,
    bodyEnd: clampedEnd,
    nextOffset,
    partial,
  };
}

function parseOpenPgpBinary(bytes: Uint8Array): {
  metadata: EncryptedMetadataItem[];
  summary: string;
  locked: boolean;
  warnings: string[];
} {
  const metadata: EncryptedMetadataItem[] = [];
  const warnings: string[] = [];
  const tagsSeen: string[] = [];
  let hasEncryptedPayload = false;
  let hasPrivateKey = false;
  let offset = 0;

  for (let i = 0; i < 16 && offset < bytes.byteLength; i++) {
    const pkt = readOpenPgpPacketHeader(bytes, offset);
    if (!pkt) {
      if (i === 0) {
        warnings.push('Không thể đọc header packet OpenPGP đầu tiên.');
      }
      break;
    }

    const tagName = PGP_TAG_NAMES[pkt.tag] ?? `Tag ${pkt.tag}`;
    tagsSeen.push(tagName);
    const body = bytes.subarray(pkt.bodyStart, pkt.bodyEnd);

    if (pkt.tag === 1) {
      hasEncryptedPayload = true;
      if (body.byteLength >= 10 && body[0] === 3) {
        const keyId = toHexUpper(body.subarray(1, 9));
        const pkAlgo = PGP_PK_ALGOS[body[9]] ?? `Algorithm #${body[9]}`;
        metadata.push({ label: 'PKESK (Tag 1)', value: `v3 — Key ID: ${keyId} (${pkAlgo})` });
      } else if (body.byteLength >= 3 && body[0] === 6) {
        const keyInfoLen = body[1];
        const algoIdx = 2 + keyInfoLen;
        const pkAlgo =
          algoIdx < body.byteLength ? (PGP_PK_ALGOS[body[algoIdx]] ?? `Algorithm #${body[algoIdx]}`) : 'Unknown';
        const keyFingerprint =
          keyInfoLen > 1 && 3 + Math.min(keyInfoLen - 1, 8) <= body.byteLength
            ? toHexUpper(body.subarray(3, 3 + Math.min(keyInfoLen - 1, 8)))
            : 'N/A';
        metadata.push({ label: 'PKESK (Tag 1)', value: `v6 — Key: ${keyFingerprint}… (${pkAlgo})` });
      } else {
        metadata.push({ label: 'PKESK (Tag 1)', value: `Body ${body.byteLength} B` });
      }
    } else if (pkt.tag === 3) {
      hasEncryptedPayload = true;
      if (body.byteLength >= 3 && body[0] === 4) {
        const cipher = PGP_SYM_ALGOS[body[1]] ?? `Cipher #${body[1]}`;
        const s2kType = body[2];
        let s2kDesc = `S2K type ${s2kType}`;
        if (s2kType === 0 && body.byteLength >= 4) {
          const hash = PGP_HASH_ALGOS[body[3]] ?? `Hash #${body[3]}`;
          s2kDesc = `Simple S2K (${hash})`;
        } else if (s2kType === 1 && body.byteLength >= 12) {
          const hash = PGP_HASH_ALGOS[body[3]] ?? `Hash #${body[3]}`;
          s2kDesc = `Salted S2K (${hash})`;
        } else if (s2kType === 3 && body.byteLength >= 13) {
          const hash = PGP_HASH_ALGOS[body[3]] ?? `Hash #${body[3]}`;
          const count = decodeS2kCount(body[12]);
          s2kDesc = `Iterated+Salted S2K (${hash}, count=${count.toLocaleString('en-US')})`;
        }
        metadata.push({ label: 'SKESK (Tag 3)', value: `v4 — ${cipher}, ${s2kDesc}` });
      } else if (body.byteLength >= 3 && (body[0] === 5 || body[0] === 6)) {
        const cipher = PGP_SYM_ALGOS[body[1]] ?? `Cipher #${body[1]}`;
        const aead = PGP_AEAD_ALGOS[body[2]] ?? `AEAD #${body[2]}`;
        metadata.push({ label: 'SKESK (Tag 3)', value: `v${body[0]} — ${cipher} / ${aead}` });
      } else {
        metadata.push({ label: 'SKESK (Tag 3)', value: `Body ${body.byteLength} B` });
      }
    } else if (pkt.tag === 18) {
      hasEncryptedPayload = true;
      if (body.byteLength >= 1) {
        const version = body[0];
        if (version === 1) {
          metadata.push({ label: 'SEIPD (Tag 18)', value: 'v1 (CFB + SHA-1 MDC)' });
        } else if (version === 2 && body.byteLength >= 4) {
          const cipher = PGP_SYM_ALGOS[body[1]] ?? `Cipher #${body[1]}`;
          const aead = PGP_AEAD_ALGOS[body[2]] ?? `AEAD #${body[2]}`;
          metadata.push({ label: 'SEIPD (Tag 18)', value: `v2 AEAD (${cipher} / ${aead}, chunk=2^${body[3] + 6})` });
        } else {
          metadata.push({ label: 'SEIPD (Tag 18)', value: `v${version}` });
        }
      }
    } else if (pkt.tag === 5 || pkt.tag === 7) {
      hasPrivateKey = true;
    } else if (pkt.tag === 9 || pkt.tag === 20) {
      hasEncryptedPayload = true;
    }

    if (pkt.partial || pkt.nextOffset <= offset) {
      break;
    }
    offset = pkt.nextOffset;
  }

  if (tagsSeen.length > 0) {
    metadata.unshift({ label: 'Packet đầu tiên', value: tagsSeen.slice(0, 6).join(' → ') });
  }

  const locked = hasEncryptedPayload || hasPrivateKey || tagsSeen.length === 0;
  const summary = hasEncryptedPayload
    ? 'Dữ liệu OpenPGP nhị phân đã được mã hóa. Cần khóa bí mật (private key) hoặc mật khẩu tương ứng để giải mã bằng GPG/OpenPGP client.'
    : hasPrivateKey
      ? 'File chứa khóa bí mật OpenPGP nhị phân. Chỉ nên quản lý bằng công cụ GPG tin cậy.'
      : 'File OpenPGP nhị phân (khóa công khai hoặc chữ ký số). Đã phân tích an toàn phần header packet.';

  return { metadata, summary, locked, warnings };
}

function parseOpenPgpArmored(bytes: Uint8Array): {
  metadata: EncryptedMetadataItem[];
  headerPreview: string;
  summary: string;
  locked: boolean;
} {
  const sample = decodeAsciiSample(bytes, 8192);
  const lines = sample.split(/\r?\n/);
  const metadata: EncryptedMetadataItem[] = [];
  const previewLines: string[] = [];

  let armorType = 'UNKNOWN';
  let started = false;
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const line = lines[i].trimEnd();
    if (!started) {
      const m = line.match(/^-----BEGIN PGP (MESSAGE|PUBLIC KEY BLOCK|PRIVATE KEY BLOCK|SIGNATURE|SIGNED MESSAGE)-----/);
      if (m) {
        armorType = m[1];
        started = true;
        previewLines.push(line);
      }
      continue;
    }
    if (line.trim() === '') break;
    previewLines.push(line);
    const kvMatch = line.match(/^([A-Za-z][A-Za-z0-9-]{0,31}):\s*(.+)$/);
    if (kvMatch) {
      metadata.push({ label: kvMatch[1], value: kvMatch[2].slice(0, 200) });
    }
  }

  metadata.unshift({ label: 'Armor Header', value: `PGP ${armorType}` });

  const locked = armorType === 'MESSAGE' || armorType === 'PRIVATE KEY BLOCK';
  const summary =
    armorType === 'MESSAGE'
      ? 'Thông điệp OpenPGP mã hóa dạng ASCII-armored. Nội dung payload được bảo vệ và không thể xem trước nếu thiếu khóa giải mã.'
      : armorType === 'PRIVATE KEY BLOCK'
        ? 'Khối khóa bí mật OpenPGP (ASCII-armored). DuckView ẩn phần thân khóa để tránh lộ thông tin nhạy cảm.'
        : armorType === 'PUBLIC KEY BLOCK'
          ? 'Khối khóa công khai OpenPGP (ASCII-armored). Đã trích xuất header an toàn.'
          : 'Dữ liệu chữ ký / thông điệp ký OpenPGP dạng ASCII-armored.';

  return {
    metadata,
    headerPreview: previewLines.join('\n'),
    summary,
    locked,
  };
}

function parseAgeHeader(bytes: Uint8Array): {
  metadata: EncryptedMetadataItem[];
  headerPreview: string;
  summary: string;
} {
  const sample = decodeAsciiSample(bytes, 64 * 1024);
  const lines = sample.split(/\r?\n/);
  const metadata: EncryptedMetadataItem[] = [];
  const previewLines: string[] = [];
  const stanzaTypes: string[] = [];
  let hasScrypt = false;

  for (let i = 0; i < Math.min(lines.length, 256); i++) {
    const line = lines[i];
    if (line.startsWith('---')) {
      previewLines.push('--- [binary encrypted payload omitted] ---');
      break;
    }
    previewLines.push(line.slice(0, 200));
    if (line.startsWith('-> ')) {
      const parts = line.slice(3).trim().split(/\s+/);
      const stanzaType = parts[0] || 'unknown';
      stanzaTypes.push(stanzaType);
      if (stanzaType === 'scrypt') hasScrypt = true;
      metadata.push({
        label: `Recipient #${stanzaTypes.length}`,
        value: stanzaType + (parts.length > 1 ? ` (${parts.slice(1).join(' ').slice(0, 80)})` : ''),
      });
    }
  }

  metadata.unshift({ label: 'Phiên bản age', value: AGE_HEADER_PREFIX });
  metadata.splice(1, 0, { label: 'Số recipient stanzas', value: String(stanzaTypes.length) });
  if (hasScrypt) {
    metadata.push({ label: 'Chế độ khóa', value: 'Passphrase (scrypt)' });
  }

  const uniqueTypes = Array.from(new Set(stanzaTypes));
  const summary = hasScrypt
    ? 'File được mã hóa bằng công cụ age (v1) sử dụng mật khẩu (scrypt). Cần công cụ `age -d` để giải mã.'
    : `File được mã hóa bằng công cụ age (v1) với ${stanzaTypes.length} recipient stanza (${uniqueTypes.join(', ') || 'unknown'}).`;

  return {
    metadata,
    headerPreview: previewLines.slice(0, 40).join('\n'),
    summary,
  };
}

function parseKeePassHeader(bytes: Uint8Array): {
  metadata: EncryptedMetadataItem[];
  summary: string;
} {
  const isKdbx = startsWithBytes(bytes, KEEPASS_KDBX_MAGIC);
  const metadata: EncryptedMetadataItem[] = [
    { label: 'Chữ ký (Magic)', value: isKdbx ? '03 D9 A2 9A 67 FB 4B B5 (KDBX)' : '03 D9 A2 9A 65 FB 4B B5 (KDB)' },
  ];

  if (bytes.byteLength >= 12) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const minor = view.getUint16(8, true);
    const major = view.getUint16(10, true);
    metadata.push({ label: 'Phiên bản định dạng', value: `${major}.${minor}` });
  }

  return {
    metadata,
    summary: isKdbx
      ? 'Cơ sở dữ liệu mật khẩu KeePass (KDBX) đã được mã hóa. Sử dụng ứng dụng KeePass / KeePassXC để mở khóa bằng master password hoặc key file.'
      : 'Cơ sở dữ liệu mật khẩu KeePass thế hệ cũ (KDB). Sử dụng ứng dụng KeePass để mở khóa.',
  };
}

function looksLikeOpenPgpBinary(bytes: Uint8Array, extension: string): boolean {
  const ext = extension.toLowerCase();
  if (ext === '.gpg' || ext === '.pgp') return true;
  if (bytes.byteLength < 4) return false;
  const pkt = readOpenPgpPacketHeader(bytes, 0);
  if (!pkt) return false;
  return pkt.tag === 1 || pkt.tag === 3 || pkt.tag === 18;
}

export function detectEncryptedFormat(bytes: Uint8Array, extension: string): EncryptedFormatKind {
  const ext = extension.toLowerCase();
  if (startsWithBytes(bytes, KEEPASS_KDBX_MAGIC) || startsWithBytes(bytes, KEEPASS_KDB_MAGIC) || ext === '.kdbx') {
    return 'keepass';
  }

  const headText = decodeAsciiSample(bytes, 512);
  if (headText.startsWith(AGE_HEADER_PREFIX + '\n') || headText.startsWith(AGE_HEADER_PREFIX + '\r\n')) {
    return 'age';
  }
  if (PGP_ARMOR_REGEX.test(headText)) {
    return 'openpgp-armored';
  }
  if (looksLikeOpenPgpBinary(bytes, ext)) {
    return 'openpgp-binary';
  }
  return 'generic-encrypted';
}

function genericFormatLabel(extension: string): string {
  const ext = extension.toLowerCase();
  if (ext === '.aes') return 'AES Encrypted File (.aes)';
  if (ext === '.vault') return 'Encrypted Vault (.vault)';
  if (ext === '.enc') return 'Encrypted Data (.enc)';
  return 'Encrypted / High-Entropy Binary';
}

/**
 * Safely inspects encrypted containers and key/ciphertext files without cracking or modifying data.
 */
export function inspectEncryptedFile(
  bytes: Uint8Array,
  fileName: string,
  extension: string,
  sha256Short?: string,
): EncryptedPayload {
  const sampleLen = Math.min(bytes.byteLength, 16 * 1024);
  const entropy = computeSampleEntropy(bytes.subarray(0, sampleLen));
  const entropyLevel = classifyEntropy(entropy);
  const formatKind = detectEncryptedFormat(bytes, extension);

  let formatLabel = '';
  let locked = true;
  let summary = '';
  let metadata: EncryptedMetadataItem[] = [];
  let headerPreview: string | undefined;
  const warnings: string[] = [];

  if (formatKind === 'keepass') {
    formatLabel = 'KeePass Database';
    const parsed = parseKeePassHeader(bytes);
    metadata = parsed.metadata;
    summary = parsed.summary;
  } else if (formatKind === 'age') {
    formatLabel = 'age Encrypted (v1)';
    const parsed = parseAgeHeader(bytes);
    metadata = parsed.metadata;
    headerPreview = parsed.headerPreview;
    summary = parsed.summary;
  } else if (formatKind === 'openpgp-armored') {
    formatLabel = 'OpenPGP ASCII-Armored';
    const parsed = parseOpenPgpArmored(bytes);
    metadata = parsed.metadata;
    headerPreview = parsed.headerPreview;
    summary = parsed.summary;
    locked = parsed.locked;
  } else if (formatKind === 'openpgp-binary') {
    formatLabel = 'OpenPGP Binary';
    const parsed = parseOpenPgpBinary(bytes);
    metadata = parsed.metadata;
    summary = parsed.summary;
    locked = parsed.locked;
    warnings.push(...parsed.warnings);
  } else {
    formatLabel = genericFormatLabel(extension);
    const entropyDesc =
      entropyLevel === 'high'
        ? 'Entropy rất cao (đặc trưng của dữ liệu mã hóa mạnh hoặc nén chặt).'
        : entropyLevel === 'medium'
          ? 'Entropy trung bình (có thể chứa header rõ kèm payload mã hóa/nén).'
          : 'Entropy thấp (dữ liệu có cấu trúc lặp hoặc chưa mã hóa hoàn toàn).';
    metadata = [
      { label: 'Phần mở rộng', value: extension || '(none)' },
      { label: 'Đánh giá entropy', value: `${entropy.toFixed(3)} / 8.0 (${entropyLevel})` },
    ];
    summary = `File được nhận diện là container mã hóa hoặc nhị phân không xác định. ${entropyDesc}`;
  }

  metadata.push({ label: 'Kích thước file', value: `${bytes.byteLength.toLocaleString('en-US')} bytes` });
  metadata.push({ label: 'Mẫu entropy', value: `${entropy.toFixed(3)} / 8.0 (mẫu ${sampleLen.toLocaleString('en-US')} B)` });

  const mdLines: string[] = [
    `### ${escapeUntrustedMarkdownText(formatLabel)}`,
    `- **Trạng thái:** ${locked ? 'Đã mã hóa / Khóa' : 'Không khóa (Public/Signature)'}`,
    `- **Kích thước:** ${bytes.byteLength} bytes`,
    `- **Entropy mẫu:** ${entropy.toFixed(3)} / 8.0 (${entropyLevel})`,
    '',
    escapeUntrustedMarkdownText(summary),
    '',
    '| Thuộc tính | Giá trị |',
    '| --- | --- |',
    ...metadata.map(
      (item) => `| ${escapeMarkdownTableCell(item.label)} | ${escapeMarkdownTableCell(item.value)} |`,
    ),
  ];

  if (headerPreview) {
    mdLines.push('', '#### Header Preview', '```text', escapeUntrustedMarkdownText(headerPreview), '```');
  }

  return {
    kind: 'encrypted',
    formatKind,
    formatLabel,
    locked,
    fileSize: bytes.byteLength,
    entropy,
    entropyLevel,
    summary,
    metadata,
    headerPreview,
    securityNote: ENCRYPTED_SECURITY_NOTE,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: formatKind,
      sha256Short,
      bodyMarkdown: mdLines.join('\n'),
    }),
  };
}
