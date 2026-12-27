// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseXapkToPayload, previewXapkEntry } from '../../src/adapters/xapkAdapter';
import { ArchiveBombError } from '../../src/core/archiveGuard';
import {
  buildForgedHeaderZipBombBytes,
  buildPathTraversalZipBytes,
  buildZipBombBytes,
} from '../generators/dynamicFixtures';

// Valid minimal 1x1 PNG bytes
const MINIMAL_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

// Minimal binary Android XML (AXML) header magic
const FAKE_AXML = new Uint8Array([0x03, 0x00, 0x08, 0x00, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x1c, 0x00]);

const enc = new TextEncoder();

function buildZipWithEncryptedFlag(entryName: string, data: Uint8Array): Uint8Array {
  const zipped = zipSync({ [entryName]: [data, { level: 0 }] });
  const copy = new Uint8Array(zipped);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  // Set GP flag bit 0 in local header (offset 6)
  if (view.getUint32(0, true) === 0x04034b50) {
    view.setUint16(6, view.getUint16(6, true) | 0x0001, true);
  }
  // Find Central Directory header and set GP flag bit 0 (offset +8)
  for (let i = 0; i <= copy.byteLength - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint16(i + 8, view.getUint16(i + 8, true) | 0x0001, true);
    }
  }
  return copy;
}

describe('xapkAdapter — .xapk / .apkm / .apks / .aab / .apk', () => {
  it('parses .xapk with manifest.json, icon.png, split APKs, OBB expansions, and safe Markdown export', () => {
    const manifest = {
      xapk_version: 2,
      package_name: 'com.example.duckgame',
      name: 'Duck Game <script>alert(1)</script> ```system',
      version_name: '2.4.1',
      version_code: '241',
      min_sdk_version: '24',
      target_sdk_version: '35',
      total_size: 4096,
      permissions: ['android.permission.INTERNET', 'android.permission.CAMERA'],
      split_configs: ['config.arm64_v8a', 'config.en'],
      split_apks: [
        { file: 'com.example.duckgame.apk', id: 'base' },
        { file: 'config.arm64_v8a.apk', id: 'config.arm64_v8a' },
      ],
      expansions: [
        {
          file: 'Android/obb/com.example.duckgame/main.241.com.example.duckgame.obb',
          install_location: 'EXTERNAL_STORAGE',
          install_path: 'Android/obb/com.example.duckgame/main.241.com.example.duckgame.obb',
          id: 'main',
        },
      ],
    };

    const zipBytes = zipSync({
      'manifest.json': enc.encode(JSON.stringify(manifest)),
      'icon.png': [MINIMAL_PNG, { level: 0 }],
      'com.example.duckgame.apk': [new Uint8Array(64), { level: 0 }],
      'config.arm64_v8a.apk': [new Uint8Array(32), { level: 0 }],
      'Android/obb/com.example.duckgame/main.241.com.example.duckgame.obb': [
        new Uint8Array(128),
        { level: 0 },
      ],
    });

    const payload = parseXapkToPayload(zipBytes, 'duckgame.xapk', '.xapk', 'deadbeef');

    expect(payload.kind).toBe('xapk');
    expect(payload.packageFormat).toBe('xapk');
    expect(payload.packageName).toBe('com.example.duckgame');
    expect(payload.appName).toContain('Duck Game');
    expect(payload.versionName).toBe('2.4.1');
    expect(payload.versionCode).toBe('241');
    expect(payload.minSdk).toBe('24');
    expect(payload.targetSdk).toBe('35');
    expect(payload.declaredTotalSize).toBe(4096);
    expect(payload.totalSize).toBe(zipBytes.byteLength);
    expect(payload.permissions).toEqual(['android.permission.INTERNET', 'android.permission.CAMERA']);
    expect(payload.splitApks).toHaveLength(2);
    expect(payload.splitApks[0]).toMatchObject({ id: 'base', file: 'com.example.duckgame.apk', size: 64 });
    expect(payload.expansions).toHaveLength(1);
    expect(payload.expansions[0]).toMatchObject({
      id: 'main',
      installLocation: 'EXTERNAL_STORAGE',
      size: 128,
    });
    expect(payload.iconDataUri?.startsWith('data:image/png;base64,')).toBe(true);
    expect(payload.hasEncryptedEntries).toBe(false);
    expect(payload.manifestWarning).toBeUndefined();

    // Verify safe Markdown export boundary & escaping
    const md = payload.markdownExport!;
    expect(md.markdown).toContain(`<<<BEGIN_UNTRUSTED_FILE_DATA_${md.fenceId}>>>`);
    expect(md.markdown).toContain(`<<<END_UNTRUSTED_FILE_DATA_${md.fenceId}>>>`);
    expect(md.markdown).not.toContain('<script>');
    expect(md.markdown).not.toContain('```system');
    expect(md.markdown).toContain('com.example.duckgame');
  });

  it('parses .apkm with info.json and icon.png', () => {
    const info = {
      apkm_version: 2,
      app_name: 'Sample Bundle',
      pname: 'org.example.bundle',
      versionname: '1.0.0',
      versioncode: 100,
      min_api: 26,
      target_api: 34,
      arches: ['arm64-v8a', 'armeabi-v7a'],
      densities: ['xxhdpi', 'xxxhdpi'],
      arsc: ['en', 'vi'],
      arsc_config: 'split',
    };

    const zipBytes = zipSync({
      'info.json': enc.encode(JSON.stringify(info)),
      'icon.png': [MINIMAL_PNG, { level: 0 }],
      'base.apk': [new Uint8Array(100), { level: 0 }],
      'split_config.vi.apk': [new Uint8Array(40), { level: 0 }],
    });

    const payload = parseXapkToPayload(zipBytes, 'sample.apkm', '.apkm');

    expect(payload.packageFormat).toBe('apkm');
    expect(payload.appName).toBe('Sample Bundle');
    expect(payload.packageName).toBe('org.example.bundle');
    expect(payload.versionName).toBe('1.0.0');
    expect(payload.versionCode).toBe('100');
    expect(payload.minSdk).toBe('26');
    expect(payload.targetSdk).toBe('34');
    expect(payload.nativeAbis).toEqual(['arm64-v8a', 'armeabi-v7a']);
    expect(payload.locales).toEqual(['en', 'vi']);
    expect(payload.arscMetadata['ARSC']).toBe('split');
    expect(payload.arscMetadata['Densities']).toBe('xxhdpi, xxxhdpi');
    expect(payload.splitApks).toHaveLength(2);
    expect(payload.iconDataUri?.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('lists .apk / .aab / .apks safely and flags binary AXML AndroidManifest.xml and .dex files', () => {
    const apkBytes = zipSync({
      'AndroidManifest.xml': [FAKE_AXML, { level: 0 }],
      'classes.dex': [new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00]), { level: 0 }],
      'classes2.dex': [new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x39, 0x00]), { level: 0 }],
      'lib/arm64-v8a/libnative.so': [new Uint8Array(16), { level: 0 }],
      'res/values/strings.xml': [new Uint8Array(16), { level: 0 }],
      'META-INF/CERT.RSA': [new Uint8Array(16), { level: 0 }],
    });

    const apkPayload = parseXapkToPayload(apkBytes, 'app.apk', '.apk');
    expect(apkPayload.packageFormat).toBe('apk');
    expect(apkPayload.hasBinaryAndroidManifest).toBe(true);
    expect(apkPayload.hasDexFiles).toBe(true);
    expect(apkPayload.dexCount).toBe(2);
    expect(apkPayload.nativeAbis).toEqual(['arm64-v8a']);
    expect(apkPayload.warnings.some((w) => w.includes('AXML'))).toBe(true);
    expect(apkPayload.warnings.some((w) => w.includes('.dex'))).toBe(true);
    expect(apkPayload.entries.find((e) => e.path === 'META-INF/CERT.RSA')?.category).toBe('signature');

    const aabBytes = zipSync({
      'BundleConfig.pb': [new Uint8Array([0x08, 0x01]), { level: 0 }],
      'base/manifest/AndroidManifest.xml': [new Uint8Array([0x0a, 0x08, 0x6d, 0x61, 0x6e, 0x69]), { level: 0 }],
      'base/dex/classes.dex': [new Uint8Array(16), { level: 0 }],
    });
    const aabPayload = parseXapkToPayload(aabBytes, 'release.aab', '.aab');
    expect(aabPayload.packageFormat).toBe('aab');
    expect(aabPayload.hasBinaryAndroidManifest).toBe(true);
    expect(aabPayload.hasDexFiles).toBe(true);

    const apksBytes = zipSync({
      'toc.pb': [new Uint8Array([0x0a, 0x02]), { level: 0 }],
      'splits/base-master.apk': [new Uint8Array(32), { level: 0 }],
      'splits/base-en.apk': [new Uint8Array(16), { level: 0 }],
    });
    const apksPayload = parseXapkToPayload(apksBytes, 'bundle.apks', '.apks');
    expect(apksPayload.packageFormat).toBe('apks');
    expect(apksPayload.splitApks).toHaveLength(2);
  });

  it('handles missing/corrupt manifest.json, missing info.json, and spoofed/oversized icon gracefully', () => {
    const missingManifest = zipSync({
      'base.apk': [new Uint8Array(20), { level: 0 }],
    });
    const p1 = parseXapkToPayload(missingManifest, 'no-manifest.xapk', '.xapk');
    expect(p1.manifestWarning).toMatch(/missing manifest\.json/i);
    expect(p1.splitApks).toHaveLength(1);

    const corruptManifest = zipSync({
      'manifest.json': enc.encode('{ not valid json !!!'),
      'icon.png': enc.encode('<svg onload="alert(1)"></svg>'),
    });
    const p2 = parseXapkToPayload(corruptManifest, 'corrupt.xapk', '.xapk');
    expect(p2.manifestWarning).toMatch(/corrupt|invalid/i);
    expect(p2.iconDataUri).toBeUndefined();
    expect(p2.warnings.some((w) => w.includes('magic bytes'))).toBe(true);

    const oversizedIcon = new Uint8Array(2 * 1024 * 1024 + 10);
    oversizedIcon.set(MINIMAL_PNG, 0);
    const bigIconZip = zipSync({
      'info.json': enc.encode(JSON.stringify({ app_name: 'BigIcon' })),
      'icon.png': [oversizedIcon, { level: 0 }],
    });
    const p3 = parseXapkToPayload(bigIconZip, 'big.apkm', '.apkm');
    expect(p3.appName).toBe('BigIcon');
    expect(p3.iconDataUri).toBeUndefined();
    expect(p3.warnings.some((w) => w.includes('2 MB'))).toBe(true);
  });

  it('detects encrypted ZIP entries (general purpose bit flag bit 0)', () => {
    const encZip = buildZipWithEncryptedFlag('secret.txt', enc.encode('hidden'));
    const payload = parseXapkToPayload(encZip, 'locked.xapk', '.xapk');
    expect(payload.hasEncryptedEntries).toBe(true);
    expect(payload.encryptedEntryCount).toBe(1);
    expect(payload.entries[0].isEncrypted).toBe(true);
    expect(payload.warnings.some((w) => w.toLowerCase().includes('encrypted'))).toBe(true);

    const preview = previewXapkEntry(encZip, 'secret.txt');
    expect(preview.contentType).toBe('binary');
    expect(preview.content).toMatch(/encrypted/i);
  });

  it('rejects path traversal and zip bombs (Layer 1 & Layer 2)', () => {
    const traversalZip = buildPathTraversalZipBytes();
    expect(() => parseXapkToPayload(traversalZip, 'evil.xapk', '.xapk')).toThrow(ArchiveBombError);
    expect(() => previewXapkEntry(traversalZip, '../etc/passwd')).toThrow(ArchiveBombError);

    const bombZip = buildZipBombBytes(2 * 1024 * 1024);
    expect(() => parseXapkToPayload(bombZip, 'bomb.xapk', '.xapk')).toThrow(ArchiveBombError);

    const forgedBomb = buildForgedHeaderZipBombBytes();
    expect(() => previewXapkEntry(forgedBomb, 'forged.txt')).toThrow(ArchiveBombError);
  });

  it('previews text, images, binary AXML/DEX, and enforces size caps in previewXapkEntry', () => {
    const bigText = 'A'.repeat(300 * 1024);
    const bigImg = new Uint8Array(5 * 1024 * 1024 + 32);
    bigImg.set(MINIMAL_PNG, 0);

    const zipBytes = zipSync({
      'manifest.json': enc.encode('{"name":"Demo"}'),
      'icon.png': [MINIMAL_PNG, { level: 0 }],
      'large.txt': [enc.encode(bigText), { level: 0 }],
      'huge.png': [bigImg, { level: 0 }],
      'AndroidManifest.xml': [FAKE_AXML, { level: 0 }],
      'classes.dex': [new Uint8Array([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00]), { level: 0 }],
    });

    const textPrev = previewXapkEntry(zipBytes, 'manifest.json');
    expect(textPrev.contentType).toBe('text');
    expect(textPrev.truncated).toBe(false);
    expect(textPrev.content).toContain('"Demo"');

    const truncPrev = previewXapkEntry(zipBytes, 'large.txt');
    expect(truncPrev.contentType).toBe('text');
    expect(truncPrev.truncated).toBe(true);
    expect(truncPrev.content.length).toBe(256 * 1024);

    const imgPrev = previewXapkEntry(zipBytes, 'icon.png');
    expect(imgPrev.contentType).toBe('image');
    expect(imgPrev.content.startsWith('data:image/png;base64,')).toBe(true);
    expect(imgPrev.truncated).toBe(false);

    const hugeImgPrev = previewXapkEntry(zipBytes, 'huge.png');
    expect(hugeImgPrev.contentType).toBe('binary');
    expect(hugeImgPrev.truncated).toBe(true);
    expect(hugeImgPrev.content).toContain('5 MB');

    const axmlPrev = previewXapkEntry(zipBytes, 'AndroidManifest.xml');
    expect(axmlPrev.contentType).toBe('binary');
    expect(axmlPrev.content).toContain('AXML');

    const dexPrev = previewXapkEntry(zipBytes, 'classes.dex');
    expect(dexPrev.contentType).toBe('binary');
    expect(dexPrev.content).toContain('.dex');
  });
});
