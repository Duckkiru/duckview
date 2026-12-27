// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import {
  ArchiveBombError,
  DEFAULT_ARCHIVE_LIMITS,
  inspectZipCentralDirectory,
  isUnsafeArchivePath,
  safeInflateRawWithCounter,
  safeUnzipEntries,
  validateZipHeaders,
  type ArchiveGuardLimits,
  type ZipCentralDirEntry,
} from '../core/archiveGuard';
import { detectAndDecodeBuffer } from '../core/encodingDetector';
import {
  buildSafeMarkdownExport,
  escapeMarkdownTableCell,
  escapeUntrustedMarkdownText,
} from '../core/markdownExporter';
import type { SafeMarkdownExport } from '../core/protocol';

export type XapkPackageFormat = 'xapk' | 'apkm' | 'apks' | 'aab' | 'apk';

export type XapkEntryCategory =
  | 'manifest'
  | 'apk'
  | 'obb'
  | 'dex'
  | 'res'
  | 'native'
  | 'asset'
  | 'signature'
  | 'icon'
  | 'other';

export interface XapkSplitInfo {
  id: string;
  file: string;
  size?: number;
}

export interface XapkObbInfo {
  file: string;
  id: string;
  installLocation?: string;
  installPath?: string;
  size?: number;
}

export interface XapkEntryInfo {
  path: string;
  compressedSize: number;
  uncompressedSize: number;
  isDirectory: boolean;
  isEncrypted: boolean;
  category: XapkEntryCategory;
}

export interface XapkPayload {
  kind: 'xapk';
  packageFormat: XapkPackageFormat;
  appName?: string;
  packageName?: string;
  versionName?: string;
  versionCode?: string;
  minSdk?: string;
  targetSdk?: string;
  totalSize: number;
  declaredTotalSize?: number;
  iconDataUri?: string;
  permissions: string[];
  splitApks: XapkSplitInfo[];
  expansions: XapkObbInfo[];
  locales: string[];
  nativeAbis: string[];
  arscMetadata: Record<string, string>;
  entries: XapkEntryInfo[];
  totalCompressed: number;
  totalUncompressed: number;
  hasEncryptedEntries: boolean;
  encryptedEntryCount: number;
  hasBinaryAndroidManifest: boolean;
  hasDexFiles: boolean;
  dexCount: number;
  manifestWarning?: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface XapkPreviewResult {
  contentType: 'text' | 'image' | 'binary';
  content: string;
  truncated: boolean;
}

const MAX_MANIFEST_BYTES = 1 * 1024 * 1024;
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_TEXT_BYTES = 256 * 1024;
const MAX_PREVIEW_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PERMISSIONS = 500;
const MAX_LOCALES = 200;
const MAX_MARKDOWN_ENTRIES = 500;
const MAX_AXML_PEEK_BYTES = 512 * 1024;

const PREVIEW_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const BINARY_EXTENSIONS = new Set([
  '.dex',
  '.arsc',
  '.so',
  '.apk',
  '.obb',
  '.rsa',
  '.dsa',
  '.ec',
  '.sf',
  '.pb',
  '.class',
  '.zip',
  '.jar',
  '.bin',
  '.dat',
  '.otf',
  '.ttf',
  '.woff',
  '.woff2',
  '.mp3',
  '.mp4',
  '.ogg',
  '.wav',
  '.webm',
  '.flac',
  '.aac',
  '.ico',
  '.bmp',
]);

function getLowerExt(filePath: string): string {
  const base = filePath.split(/[/\\]/).pop() ?? filePath;
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

function getBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function detectImageMimeByMagic(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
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
    return 'image/webp';
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif';
  }
  return null;
}

function isBinaryAxml(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x03 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x08 &&
    bytes[3] === 0x00
  );
}

function findEncryptedEntryPaths(zipBytes: Uint8Array): Set<string> {
  const encrypted = new Set<string>();
  const minEocdSize = 22;
  if (zipBytes.byteLength < minEocdSize) {
    return encrypted;
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const searchStart = Math.max(0, zipBytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = zipBytes.byteLength - minEocdSize; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    return encrypted;
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > zipBytes.byteLength) {
    return encrypted;
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let count = 0;

  while (pos + 46 <= cdEnd && count < totalEntries + 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) {
      break;
    }
    const gpFlag = view.getUint16(pos + 8, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > zipBytes.byteLength) {
      break;
    }
    if ((gpFlag & 0x0001) !== 0) {
      encrypted.add(decoder.decode(zipBytes.subarray(nameStart, nameEnd)));
    }
    pos = nameEnd + extraLen + commentLen;
    count++;
  }

  return encrypted;
}

function classifyEntry(entryPath: string): XapkEntryCategory {
  const normalized = entryPath.replace(/\\/g, '/').toLowerCase();
  const base = getBaseName(normalized);
  const ext = getLowerExt(base);

  if (
    normalized === 'manifest.json' ||
    normalized === 'info.json' ||
    base === 'androidmanifest.xml' ||
    normalized === 'toc.pb' ||
    normalized === 'bundleconfig.pb'
  ) {
    return 'manifest';
  }
  if (normalized === 'icon.png' || normalized === 'icon.jpg' || normalized === 'icon.webp') {
    return 'icon';
  }
  if (ext === '.apk') {
    return 'apk';
  }
  if (ext === '.obb' || normalized.includes('android/obb/')) {
    return 'obb';
  }
  if (ext === '.dex') {
    return 'dex';
  }
  if (
    normalized.startsWith('meta-inf/') &&
    (ext === '.rsa' || ext === '.dsa' || ext === '.ec' || ext === '.sf' || ext === '.mf')
  ) {
    return 'signature';
  }
  if (ext === '.so' || /(^|\/)lib\/[^/]+\//.test(normalized)) {
    return 'native';
  }
  if (normalized.startsWith('res/') || normalized.includes('/res/') || base === 'resources.arsc') {
    return 'res';
  }
  if (normalized.startsWith('assets/') || normalized.includes('/assets/')) {
    return 'asset';
  }
  return 'other';
}

function resolvePackageFormat(
  fileName: string,
  extension: string | undefined,
  entries: ZipCentralDirEntry[],
): XapkPackageFormat {
  const ext = (extension || getLowerExt(fileName)).toLowerCase();
  if (ext === '.xapk') return 'xapk';
  if (ext === '.apkm') return 'apkm';
  if (ext === '.apks') return 'apks';
  if (ext === '.aab') return 'aab';
  if (ext === '.apk') return 'apk';

  const names = new Set(entries.map((e) => e.path.replace(/\\/g, '/').toLowerCase()));
  if (names.has('manifest.json')) return 'xapk';
  if (names.has('info.json')) return 'apkm';
  if (names.has('bundleconfig.pb') || names.has('base/manifest/androidmanifest.xml')) return 'aab';
  if (names.has('toc.pb')) return 'apks';
  if (names.has('androidmanifest.xml')) return 'apk';
  return 'xapk';
}

function safeString(val: unknown): string | undefined {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  return undefined;
}

function safeNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return val;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function safeStringArray(val: unknown, maxItems: number): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    const s = safeString(item);
    if (s) {
      out.push(s);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function safeExtractSmallEntry(
  zipBytes: Uint8Array,
  entry: ZipCentralDirEntry,
  encryptedPaths: Set<string>,
  limits: ArchiveGuardLimits,
  maxBytes: number,
): Uint8Array | null {
  if (entry.isDirectory) return null;
  if (encryptedPaths.has(entry.path)) return null;
  if (entry.uncompressedSize > maxBytes) return null;

  const entryCap = Math.min(limits.maxSingleEntryBytes, maxBytes);
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const lho = entry.localHeaderOffset;
  if (lho + 30 > zipBytes.byteLength || view.getUint32(lho, true) !== 0x04034b50) {
    throw new ArchiveBombError('INVALID_ARCHIVE', `Invalid local file header for "${entry.path}".`);
  }
  const localNameLen = view.getUint16(lho + 26, true);
  const localExtraLen = view.getUint16(lho + 28, true);
  const dataStart = lho + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > zipBytes.byteLength) {
    throw new ArchiveBombError('INVALID_ARCHIVE', `Compressed data bounds invalid for "${entry.path}".`);
  }

  const rawSlice = zipBytes.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) {
    if (rawSlice.byteLength > entryCap) {
      throw new ArchiveBombError('ENTRY_SIZE_EXCEEDED', `Stored entry "${entry.path}" exceeds safe limit.`);
    }
    return rawSlice.slice();
  }
  if (entry.compressionMethod === 8) {
    return safeInflateRawWithCounter(rawSlice, entryCap, limits.maxRatio);
  }

  const { files } = safeUnzipEntries(zipBytes, limits, (p) => p === entry.path);
  const extracted = files[entry.path];
  if (!extracted) return null;
  if (extracted.byteLength > entryCap) {
    throw new ArchiveBombError('STREAM_SIZE_MISMATCH', `Entry "${entry.path}" exceeded safe size cap.`);
  }
  return extracted;
}

function parseJsonObject(bytes: Uint8Array): Record<string, unknown> {
  const { text } = detectAndDecodeBuffer(bytes);
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Metadata JSON root must be an object.');
  }
  return parsed as Record<string, unknown>;
}

function extractNativeAbisFromEntries(entries: XapkEntryInfo[]): string[] {
  const abis = new Set<string>();
  for (const e of entries) {
    const normalized = e.path.replace(/\\/g, '/');
    const match = /(?:^|\/)lib\/([^/]+)\//.exec(normalized);
    if (match?.[1]) {
      abis.add(match[1]);
    }
  }
  return Array.from(abis).sort();
}

function buildXapkMarkdown(payload: Omit<XapkPayload, 'markdownExport'>, fileName: string, sha256Short?: string): SafeMarkdownExport {
  const lines: string[] = [];
  lines.push(`## Android App Package (${payload.packageFormat.toUpperCase()})`);
  lines.push('');

  if (payload.appName) lines.push(`- **App Name:** ${escapeUntrustedMarkdownText(payload.appName)}`);
  if (payload.packageName) lines.push(`- **Package ID:** \`${escapeUntrustedMarkdownText(payload.packageName)}\``);
  if (payload.versionName || payload.versionCode) {
    const ver = [payload.versionName, payload.versionCode ? `(code ${payload.versionCode})` : '']
      .filter(Boolean)
      .join(' ');
    lines.push(`- **Version:** ${escapeUntrustedMarkdownText(ver)}`);
  }
  if (payload.minSdk || payload.targetSdk) {
    lines.push(
      `- **SDK:** min ${escapeUntrustedMarkdownText(payload.minSdk ?? '?')} / target ${escapeUntrustedMarkdownText(payload.targetSdk ?? '?')}`,
    );
  }
  lines.push(`- **Archive Size:** ${payload.totalSize} B (uncompressed entries: ${payload.totalUncompressed} B)`);
  if (payload.declaredTotalSize !== undefined) {
    lines.push(`- **Declared Total Size:** ${payload.declaredTotalSize} B`);
  }
  lines.push(`- **Entries:** ${payload.entries.length}`);

  if (payload.hasEncryptedEntries) {
    lines.push(`- **Encryption:** ${payload.encryptedEntryCount} encrypted entry/entries detected (ZIP flag bit 0)`);
  }
  if (payload.hasBinaryAndroidManifest) {
    lines.push('- **Manifest Notice:** Contains binary `AndroidManifest.xml` (AXML/proto); not decompiled.');
  }
  if (payload.hasDexFiles) {
    lines.push(`- **DEX Notice:** Contains ${payload.dexCount} \`.dex\` bytecode file(s); not decompiled.`);
  }

  if (payload.permissions.length > 0) {
    lines.push('');
    lines.push(`### Permissions (${payload.permissions.length})`);
    for (const perm of payload.permissions.slice(0, 100)) {
      lines.push(`- \`${escapeUntrustedMarkdownText(perm)}\``);
    }
    if (payload.permissions.length > 100) {
      lines.push(`- _…and ${payload.permissions.length - 100} more permission(s)._`);
    }
  }

  if (payload.splitApks.length > 0) {
    lines.push('');
    lines.push(`### Split APKs (${payload.splitApks.length})`);
    lines.push('| ID | File | Size (B) |');
    lines.push('| --- | --- | ---: |');
    for (const sp of payload.splitApks.slice(0, 100)) {
      lines.push(
        `| ${escapeMarkdownTableCell(sp.id)} | \`${escapeMarkdownTableCell(sp.file)}\` | ${sp.size ?? '?'} |`,
      );
    }
  }

  if (payload.expansions.length > 0) {
    lines.push('');
    lines.push(`### OBB Expansions (${payload.expansions.length})`);
    lines.push('| ID | File | Location | Size (B) |');
    lines.push('| --- | --- | --- | ---: |');
    for (const obb of payload.expansions.slice(0, 50)) {
      lines.push(
        `| ${escapeMarkdownTableCell(obb.id)} | \`${escapeMarkdownTableCell(obb.file)}\` | ${escapeMarkdownTableCell(obb.installPath ?? obb.installLocation ?? '')} | ${obb.size ?? '?'} |`,
      );
    }
  }

  const arscKeys = Object.keys(payload.arscMetadata);
  if (arscKeys.length > 0) {
    lines.push('');
    lines.push('### Metadata');
    for (const key of arscKeys.slice(0, 50)) {
      lines.push(`- **${escapeUntrustedMarkdownText(key)}:** ${escapeUntrustedMarkdownText(payload.arscMetadata[key])}`);
    }
  }

  if (payload.warnings.length > 0) {
    lines.push('');
    lines.push('### Warnings');
    for (const w of payload.warnings) {
      lines.push(`- ${escapeUntrustedMarkdownText(w)}`);
    }
  }

  lines.push('');
  lines.push(`### Archive Entries (${Math.min(payload.entries.length, MAX_MARKDOWN_ENTRIES)} / ${payload.entries.length})`);
  for (const e of payload.entries.slice(0, MAX_MARKDOWN_ENTRIES)) {
    const flags = e.isEncrypted ? ' [ENCRYPTED]' : '';
    lines.push(`- \`${escapeUntrustedMarkdownText(e.path)}\`${flags} (${e.uncompressedSize} B)`);
  }
  if (payload.entries.length > MAX_MARKDOWN_ENTRIES) {
    lines.push(`- _…and ${payload.entries.length - MAX_MARKDOWN_ENTRIES} more entries omitted._`);
  }

  return buildSafeMarkdownExport({
    fileName,
    format: payload.packageFormat,
    sha256Short,
    bodyMarkdown: lines.join('\n'),
  });
}

function findEntryCaseInsensitive(
  entries: ZipCentralDirEntry[],
  targetLowerPath: string,
): ZipCentralDirEntry | undefined {
  return entries.find((e) => !e.isDirectory && e.path.replace(/\\/g, '/').toLowerCase() === targetLowerPath);
}

export function parseXapkToPayload(
  bytes: Uint8Array,
  fileName: string,
  extension?: string,
  sha256Short?: string,
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): XapkPayload {
  const rawEntries = inspectZipCentralDirectory(bytes);
  validateZipHeaders(rawEntries, limits, 0);

  const encryptedPaths = findEncryptedEntryPaths(bytes);
  const packageFormat = resolvePackageFormat(fileName, extension, rawEntries);

  let totalCompressed = 0;
  let totalUncompressed = 0;
  let encryptedEntryCount = 0;
  let dexCount = 0;
  const entrySizeByPath = new Map<string, number>();

  const entries: XapkEntryInfo[] = rawEntries.map((e) => {
    const isEncrypted = encryptedPaths.has(e.path);
    const category = classifyEntry(e.path);
    totalCompressed += e.compressedSize;
    totalUncompressed += e.uncompressedSize;
    if (isEncrypted) encryptedEntryCount++;
    if (!e.isDirectory && category === 'dex') dexCount++;
    entrySizeByPath.set(e.path.replace(/\\/g, '/'), e.uncompressedSize);
    return {
      path: e.path,
      compressedSize: e.compressedSize,
      uncompressedSize: e.uncompressedSize,
      isDirectory: e.isDirectory,
      isEncrypted,
      category,
    };
  });

  const warnings: string[] = [];
  let manifestWarning: string | undefined;
  let appName: string | undefined;
  let packageName: string | undefined;
  let versionName: string | undefined;
  let versionCode: string | undefined;
  let minSdk: string | undefined;
  let targetSdk: string | undefined;
  let declaredTotalSize: number | undefined;
  let permissions: string[] = [];
  let splitApks: XapkSplitInfo[] = [];
  let expansions: XapkObbInfo[] = [];
  let locales: string[] = [];
  let nativeAbis: string[] = extractNativeAbisFromEntries(entries);
  const arscMetadata: Record<string, string> = {};

  if (packageFormat === 'xapk') {
    const manifestEntry = findEntryCaseInsensitive(rawEntries, 'manifest.json');
    if (!manifestEntry) {
      manifestWarning = 'Missing manifest.json inside .xapk archive; showing raw archive contents.';
      warnings.push(manifestWarning);
    } else if (encryptedPaths.has(manifestEntry.path)) {
      manifestWarning = 'manifest.json is encrypted (ZIP flag bit 0) and could not be parsed.';
      warnings.push(manifestWarning);
    } else if (manifestEntry.uncompressedSize > MAX_MANIFEST_BYTES) {
      manifestWarning = `manifest.json exceeds ${MAX_MANIFEST_BYTES} B safety limit and was skipped.`;
      warnings.push(manifestWarning);
    } else {
      const data = safeExtractSmallEntry(bytes, manifestEntry, encryptedPaths, limits, MAX_MANIFEST_BYTES);
      if (data) {
        try {
          const json = parseJsonObject(data);
          appName = safeString(json.name) ?? safeString(json.label);
          packageName = safeString(json.package_name);
          versionName = safeString(json.version_name);
          versionCode = safeString(json.version_code);
          minSdk = safeString(json.min_sdk_version);
          targetSdk = safeString(json.target_sdk_version);
          declaredTotalSize = safeNumber(json.total_size);
          permissions = safeStringArray(json.permissions, MAX_PERMISSIONS);
          locales = safeStringArray(json.locales_config ?? json.locales, MAX_LOCALES);

          const xapkVersion = safeString(json.xapk_version);
          if (xapkVersion) arscMetadata['XAPK Version'] = xapkVersion;

          if (Array.isArray(json.split_configs)) {
            const configs = safeStringArray(json.split_configs, 100);
            if (configs.length > 0) {
              arscMetadata['Split Configs'] = configs.join(', ');
            }
          }

          if (Array.isArray(json.split_apks)) {
            for (const rawSplit of json.split_apks.slice(0, 200)) {
              if (!rawSplit || typeof rawSplit !== 'object') continue;
              const obj = rawSplit as Record<string, unknown>;
              const file = safeString(obj.file);
              const id = safeString(obj.id) ?? file ?? 'split';
              if (!file) continue;
              splitApks.push({
                id,
                file,
                size: safeNumber(obj.size) ?? entrySizeByPath.get(file.replace(/\\/g, '/')),
              });
            }
          }

          if (Array.isArray(json.expansions)) {
            for (const rawExp of json.expansions.slice(0, 100)) {
              if (!rawExp || typeof rawExp !== 'object') continue;
              const obj = rawExp as Record<string, unknown>;
              const file = safeString(obj.file);
              if (!file) continue;
              expansions.push({
                id: safeString(obj.id) ?? getBaseName(file),
                file,
                installLocation: safeString(obj.install_location),
                installPath: safeString(obj.install_path),
                size: safeNumber(obj.size) ?? entrySizeByPath.get(file.replace(/\\/g, '/')),
              });
            }
          }
        } catch (err) {
          if (err instanceof ArchiveBombError) throw err;
          manifestWarning = `Corrupt or invalid manifest.json (${err instanceof Error ? err.message : 'parse error'}); showing raw archive contents.`;
          warnings.push(manifestWarning);
        }
      }
    }
  } else if (packageFormat === 'apkm') {
    const infoEntry = findEntryCaseInsensitive(rawEntries, 'info.json');
    if (!infoEntry) {
      manifestWarning = 'Missing info.json inside .apkm archive; showing raw archive contents.';
      warnings.push(manifestWarning);
    } else if (encryptedPaths.has(infoEntry.path)) {
      manifestWarning = 'info.json is encrypted (ZIP flag bit 0) and could not be parsed.';
      warnings.push(manifestWarning);
    } else if (infoEntry.uncompressedSize > MAX_MANIFEST_BYTES) {
      manifestWarning = `info.json exceeds ${MAX_MANIFEST_BYTES} B safety limit and was skipped.`;
      warnings.push(manifestWarning);
    } else {
      const data = safeExtractSmallEntry(bytes, infoEntry, encryptedPaths, limits, MAX_MANIFEST_BYTES);
      if (data) {
        try {
          const json = parseJsonObject(data);
          appName = safeString(json.app_name) ?? safeString(json.label);
          packageName = safeString(json.pname) ?? safeString(json.package_name);
          versionName = safeString(json.versionname) ?? safeString(json.version_name);
          versionCode = safeString(json.versioncode) ?? safeString(json.version_code);
          minSdk = safeString(json.min_api) ?? safeString(json.min_sdk_version);
          targetSdk = safeString(json.target_api) ?? safeString(json.target_sdk_version);
          declaredTotalSize = safeNumber(json.total_size);
          permissions = safeStringArray(json.permissions, MAX_PERMISSIONS);

          const apkmLocales = safeStringArray(json.locales ?? json.arsc, MAX_LOCALES);
          if (apkmLocales.length > 0) locales = apkmLocales;

          const arscFlag = safeString(json.arsc_config) ?? safeString(json.arsc_version);
          if (arscFlag) arscMetadata['ARSC'] = arscFlag;
          const apkmVer = safeString(json.apkm_version);
          if (apkmVer) arscMetadata['APKM Version'] = apkmVer;
          const releaseTitle = safeString(json.release_title);
          if (releaseTitle) arscMetadata['Release'] = releaseTitle;

          if (Array.isArray(json.arches) || Array.isArray(json.abis)) {
            const arches = safeStringArray(json.arches ?? json.abis, 20);
            if (arches.length > 0) {
              nativeAbis = Array.from(new Set([...nativeAbis, ...arches])).sort();
            }
          }
          if (Array.isArray(json.densities)) {
            const densities = safeStringArray(json.densities, 30);
            if (densities.length > 0) {
              arscMetadata['Densities'] = densities.join(', ');
            }
          }
          if (Array.isArray(json.split_apks)) {
            for (const rawSplit of json.split_apks.slice(0, 200)) {
              if (!rawSplit || typeof rawSplit !== 'object') continue;
              const obj = rawSplit as Record<string, unknown>;
              const file = safeString(obj.file);
              if (!file) continue;
              splitApks.push({
                id: safeString(obj.id) ?? file,
                file,
                size: safeNumber(obj.size) ?? entrySizeByPath.get(file.replace(/\\/g, '/')),
              });
            }
          }
          if (Array.isArray(json.arsc) && typeof json.arsc[0] === 'string') {
            arscMetadata['ARSC Splits'] = safeStringArray(json.arsc, 50).join(', ');
          } else if (json.arsc && typeof json.arsc === 'object' && !Array.isArray(json.arsc)) {
            for (const [k, v] of Object.entries(json.arsc as Record<string, unknown>).slice(0, 20)) {
              const sv = safeString(v);
              if (sv) arscMetadata[`arsc.${k}`] = sv;
            }
          }
        } catch (err) {
          if (err instanceof ArchiveBombError) throw err;
          manifestWarning = `Corrupt or invalid info.json (${err instanceof Error ? err.message : 'parse error'}); showing raw archive contents.`;
          warnings.push(manifestWarning);
        }
      }
    }
  }

  // Fallback discovery of split APKs and OBB expansions from ZIP entry tree
  if (splitApks.length === 0) {
    splitApks = entries
      .filter((e) => !e.isDirectory && e.category === 'apk')
      .slice(0, 200)
      .map((e) => ({
        id: getBaseName(e.path).replace(/\.apk$/i, ''),
        file: e.path,
        size: e.uncompressedSize,
      }));
  }

  if (expansions.length === 0) {
    expansions = entries
      .filter((e) => !e.isDirectory && e.category === 'obb')
      .slice(0, 100)
      .map((e) => ({
        id: getBaseName(e.path),
        file: e.path,
        size: e.uncompressedSize,
      }));
  }

  // Extract icon.png safely (strict <= 2 MB cap + magic-byte check)
  let iconDataUri: string | undefined;
  const iconCandidates = ['icon.png', 'icon.webp', 'icon.jpg'];
  for (const candidate of iconCandidates) {
    const iconEntry = findEntryCaseInsensitive(rawEntries, candidate);
    if (!iconEntry) continue;
    if (encryptedPaths.has(iconEntry.path)) {
      warnings.push(`${iconEntry.path} is encrypted and could not be previewed.`);
      break;
    }
    if (iconEntry.uncompressedSize > MAX_ICON_BYTES) {
      warnings.push(`${iconEntry.path} exceeds 2 MB icon cap (${iconEntry.uncompressedSize} B) and was skipped.`);
      break;
    }
    const iconBytes = safeExtractSmallEntry(bytes, iconEntry, encryptedPaths, limits, MAX_ICON_BYTES);
    if (iconBytes) {
      const detectedMime = detectImageMimeByMagic(iconBytes);
      if (detectedMime) {
        iconDataUri = `data:${detectedMime};base64,${bytesToBase64(iconBytes)}`;
      } else {
        warnings.push(`${iconEntry.path} does not have valid PNG/JPEG/WEBP magic bytes and was skipped.`);
      }
    }
    break;
  }

  // Detect binary AndroidManifest.xml (AXML or protobuf manifest inside AAB)
  const androidManifestEntry = rawEntries.find((e) => {
    if (e.isDirectory) return false;
    const base = getBaseName(e.path).toLowerCase();
    return base === 'androidmanifest.xml';
  });
  let hasBinaryAndroidManifest = false;
  if (androidManifestEntry) {
    if (
      !encryptedPaths.has(androidManifestEntry.path) &&
      androidManifestEntry.uncompressedSize <= MAX_AXML_PEEK_BYTES
    ) {
      const manifestBytes = safeExtractSmallEntry(
        bytes,
        androidManifestEntry,
        encryptedPaths,
        limits,
        MAX_AXML_PEEK_BYTES,
      );
      if (manifestBytes) {
        const startsLikeXml =
          manifestBytes.byteLength >= 5 &&
          ((manifestBytes[0] === 0x3c && manifestBytes[1] === 0x3f) ||
            (manifestBytes[0] === 0x3c && manifestBytes[1] === 0x6d));
        hasBinaryAndroidManifest = isBinaryAxml(manifestBytes) || !startsLikeXml;
      } else {
        hasBinaryAndroidManifest = true;
      }
    } else {
      hasBinaryAndroidManifest = true;
    }
  }

  const hasDexFiles = dexCount > 0;
  const hasEncryptedEntries = encryptedEntryCount > 0;

  if (hasEncryptedEntries) {
    warnings.push(
      `Archive contains ${encryptedEntryCount} encrypted entry/entries (ZIP flag bit 0). Encrypted contents are listed without decryption.`,
    );
  }
  if (hasBinaryAndroidManifest) {
    warnings.push(
      'Contains binary AndroidManifest.xml (AXML/protobuf). DuckView does not decompile binary Android manifests.',
    );
  }
  if (hasDexFiles) {
    warnings.push(
      `Contains ${dexCount} Dalvik bytecode (.dex) file(s). DuckView lists bytecode entries without fake decompilation.`,
    );
  }
  if (
    declaredTotalSize !== undefined &&
    totalUncompressed > 0 &&
    Math.abs(declaredTotalSize - totalUncompressed) > Math.max(1024 * 1024, totalUncompressed * 0.25)
  ) {
    warnings.push(
      `Manifest declared total_size (${declaredTotalSize} B) differs from archive uncompressed total (${totalUncompressed} B).`,
    );
  }

  const basePayload: Omit<XapkPayload, 'markdownExport'> = {
    kind: 'xapk',
    packageFormat,
    appName,
    packageName,
    versionName,
    versionCode,
    minSdk,
    targetSdk,
    totalSize: bytes.byteLength,
    declaredTotalSize,
    iconDataUri,
    permissions,
    splitApks,
    expansions,
    locales,
    nativeAbis,
    arscMetadata,
    entries,
    totalCompressed,
    totalUncompressed,
    hasEncryptedEntries,
    encryptedEntryCount,
    hasBinaryAndroidManifest,
    hasDexFiles,
    dexCount,
    manifestWarning,
    warnings,
  };

  return {
    ...basePayload,
    markdownExport: buildXapkMarkdown(basePayload, fileName, sha256Short),
  };
}

export function previewXapkEntry(
  bytes: Uint8Array,
  entryPath: string,
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): XapkPreviewResult {
  if (isUnsafeArchivePath(entryPath)) {
    throw new ArchiveBombError('PATH_TRAVERSAL', `Blocked unsafe archive entry path: ${entryPath}`);
  }

  const rawEntries = inspectZipCentralDirectory(bytes);
  validateZipHeaders(rawEntries, limits, 0);

  const encryptedPaths = findEncryptedEntryPaths(bytes);
  if (encryptedPaths.has(entryPath)) {
    return {
      contentType: 'binary',
      content: `Encrypted entry "${entryPath}" (${getBaseName(entryPath)}). ZIP general purpose bit flag 0 is set; decrypt externally or open in Hex Viewer.`,
      truncated: false,
    };
  }

  const { files } = safeUnzipEntries(bytes, limits, (p) => p === entryPath);
  const data = files[entryPath];
  if (!data) {
    throw new Error(`Archive entry not found: ${entryPath}`);
  }

  const ext = getLowerExt(entryPath);
  const imgMime = PREVIEW_IMAGE_MIME[ext];
  if (imgMime) {
    if (data.byteLength > MAX_PREVIEW_IMAGE_BYTES) {
      return {
        contentType: 'binary',
        content: `Image entry "${entryPath}" (${data.byteLength} bytes) exceeds 5 MB inline preview limit.`,
        truncated: true,
      };
    }
    const verifiedMime = detectImageMimeByMagic(data);
    if (!verifiedMime) {
      return {
        contentType: 'binary',
        content: `Entry "${entryPath}" (${data.byteLength} bytes) does not match a valid image signature.`,
        truncated: false,
      };
    }
    return {
      contentType: 'image',
      content: `data:${verifiedMime};base64,${bytesToBase64(data)}`,
      truncated: false,
    };
  }

  if (getBaseName(entryPath).toLowerCase() === 'androidmanifest.xml' && isBinaryAxml(data)) {
    return {
      contentType: 'binary',
      content: `Binary AndroidManifest.xml (AXML format, ${data.byteLength} bytes). DuckView does not decompile AXML bytecode; open in Hex Viewer to inspect raw bytes.`,
      truncated: false,
    };
  }

  if (BINARY_EXTENSIONS.has(ext)) {
    const label =
      ext === '.dex'
        ? 'Dalvik bytecode (.dex)'
        : ext === '.arsc'
          ? 'Compiled Android resources (.arsc)'
          : ext === '.apk'
            ? 'Embedded APK package'
            : ext === '.obb'
              ? 'OBB expansion data'
              : `Binary entry (${ext})`;
    return {
      contentType: 'binary',
      content: `${label} — ${data.byteLength} bytes. No decompilation performed.`,
      truncated: false,
    };
  }

  const truncated = data.byteLength > MAX_PREVIEW_TEXT_BYTES;
  const slice = truncated ? data.subarray(0, MAX_PREVIEW_TEXT_BYTES) : data;

  let hasNull = false;
  const probeLen = Math.min(slice.byteLength, 512);
  for (let i = 0; i < probeLen; i++) {
    if (slice[i] === 0) {
      hasNull = true;
      break;
    }
  }
  const hasUtf16Bom =
    slice.byteLength >= 2 &&
    ((slice[0] === 0xff && slice[1] === 0xfe) || (slice[0] === 0xfe && slice[1] === 0xff));
  if (hasNull && !hasUtf16Bom) {
    return {
      contentType: 'binary',
      content: `Binary entry (${data.byteLength} bytes).`,
      truncated,
    };
  }

  const { text } = detectAndDecodeBuffer(slice);
  return {
    contentType: 'text',
    content: text,
    truncated,
  };
}
