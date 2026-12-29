// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_STRINGS, resolveUiLocale, tHost } from '../../src/core/hostI18n';
import { WEBVIEW_STRINGS, createI18nValue, formatTemplate } from '../../src/webview/i18n';

function extractPlaceholders(s: string): string[] {
  const matches = s.match(/\{(\w+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('DuckView i18n (EN / VI)', () => {
  it('resolves locale correctly for auto and explicit modes', () => {
    expect(resolveUiLocale('auto', 'vi')).toBe('vi');
    expect(resolveUiLocale('auto', 'vi-VN')).toBe('vi');
    expect(resolveUiLocale('auto', 'VI_vn')).toBe('vi');
    expect(resolveUiLocale('auto', 'en')).toBe('en');
    expect(resolveUiLocale('auto', 'en-US')).toBe('en');
    expect(resolveUiLocale('auto', 'ja')).toBe('en');
    expect(resolveUiLocale('vi', 'en-US')).toBe('vi');
    expect(resolveUiLocale('en', 'vi-VN')).toBe('en');
  });

  it('keeps 100% key and placeholder parity between Webview EN and VI dictionaries', () => {
    const enKeys = Object.keys(WEBVIEW_STRINGS.en).sort();
    const viKeys = Object.keys(WEBVIEW_STRINGS.vi).sort();
    expect(viKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(200);

    for (const key of enKeys) {
      const k = key as keyof typeof WEBVIEW_STRINGS.en;
      const enVal = WEBVIEW_STRINGS.en[k];
      const viVal = WEBVIEW_STRINGS.vi[k];
      expect(enVal.trim().length, `empty en value for ${key}`).toBeGreaterThan(0);
      expect(viVal.trim().length, `empty vi value for ${key}`).toBeGreaterThan(0);
      expect(extractPlaceholders(viVal), `placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });

  it('keeps 100% key and placeholder parity between Host EN and VI dictionaries', () => {
    const enKeys = Object.keys(HOST_STRINGS.en).sort();
    const viKeys = Object.keys(HOST_STRINGS.vi).sort();
    expect(viKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(40);

    for (const key of enKeys) {
      const k = key as keyof typeof HOST_STRINGS.en;
      const enVal = HOST_STRINGS.en[k];
      const viVal = HOST_STRINGS.vi[k];
      expect(enVal.trim().length, `empty host en value for ${key}`).toBeGreaterThan(0);
      expect(viVal.trim().length, `empty host vi value for ${key}`).toBeGreaterThan(0);
      expect(extractPlaceholders(viVal), `host placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });

  it('interpolates variables cleanly in Webview and Host helpers', () => {
    expect(formatTemplate('Hello {name}, {n} items', { name: 'DuckView', n: 3 })).toBe(
      'Hello DuckView, 3 items',
    );
    expect(createI18nValue('en').t('pdf.pageBadge', { page: 2, total: 10 })).toBe('Page 2 / 10');
    expect(createI18nValue('vi').t('pdf.pageBadge', { page: 2, total: 10 })).toBe('Trang 2 / 10');
    expect(tHost('en', 'savedFileMsg', { name: 'data.xlsx', bak: '' })).toBe('Saved data.xlsx.');
    expect(tHost('vi', 'savedFileMsg', { name: 'data.xlsx', bak: tHost('vi', 'savedBakSuffix') })).toBe(
      'Đã lưu data.xlsx (đã tạo sao lưu .bak).',
    );
  });

  it('validates package.nls.json, package.nls.vi.json and all %key% references in package.json', () => {
    const root = join(__dirname, '..', '..');
    const pkgText = readFileSync(join(root, 'package.json'), 'utf8');
    const nlsEn = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8')) as Record<string, string>;
    const nlsVi = JSON.parse(readFileSync(join(root, 'package.nls.vi.json'), 'utf8')) as Record<string, string>;

    const enKeys = Object.keys(nlsEn).sort();
    const viKeys = Object.keys(nlsVi).sort();
    expect(viKeys).toEqual(enKeys);

    for (const key of enKeys) {
      expect(nlsEn[key].trim().length, `empty package.nls.json key ${key}`).toBeGreaterThan(0);
      expect(nlsVi[key].trim().length, `empty package.nls.vi.json key ${key}`).toBeGreaterThan(0);
    }

    const referencedKeys = new Set<string>();
    const re = /"%([a-zA-Z0-9._-]+)%"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(pkgText)) !== null) {
      referencedKeys.add(m[1]);
    }
    expect(referencedKeys.size).toBeGreaterThan(15);

    for (const ref of referencedKeys) {
      expect(ref in nlsEn, `missing ${ref} in package.nls.json`).toBe(true);
      expect(ref in nlsVi, `missing ${ref} in package.nls.vi.json`).toBe(true);
    }
  });
});
