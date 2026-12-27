// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { XMLParser, type X2jOptions } from 'fast-xml-parser';
import {
  assertSafeDecodedXml,
  decodeAndValidateXmlBytes,
  type XmlGuardOptions,
} from './xmlGuard';

export interface SafeXmlParseOptions extends XmlGuardOptions {
  ignoreAttributes?: boolean;
  attributeNamePrefix?: string;
  preserveOrder?: boolean;
  overrideEncoding?: string;
}

function buildLockedParser(options: SafeXmlParseOptions): XMLParser {
  const parserOpts: X2jOptions = {
    ignoreAttributes: options.ignoreAttributes ?? false,
    attributeNamePrefix: options.attributeNamePrefix ?? '@_',
    preserveOrder: options.preserveOrder ?? false,
    // Hard-locked entity resolution OFF at parser level (defense-in-depth beyond xmlGuard)
    processEntities: false,
    htmlEntities: false,
    allowBooleanAttributes: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
  };
  return new XMLParser(parserOpts);
}

/**
 * Single authorized XML parse gateway.
 * Always runs: encodingDetector -> xmlGuard (sliding overlap) -> fast-xml-parser (processEntities: false).
 */
export function parseSafeXmlBytes<T = unknown>(
  rawBytes: Uint8Array,
  options: SafeXmlParseOptions = {},
): { parsed: T; text: string; encoding: string } {
  const { text, encoding } = decodeAndValidateXmlBytes(
    rawBytes,
    options,
    options.overrideEncoding,
  );
  const parser = buildLockedParser(options);
  const parsed = parser.parse(text) as T;
  return { parsed, text, encoding };
}

export function parseSafeXmlText<T = unknown>(
  decodedXmlText: string,
  options: SafeXmlParseOptions = {},
): T {
  assertSafeDecodedXml(decodedXmlText, options);
  const parser = buildLockedParser(options);
  return parser.parse(decodedXmlText) as T;
}

/**
 * Validates all XML/RELS parts inside an extracted OOXML/ODF/EPUB package
 * BEFORE handing the archive over to any downstream third-party parser (exceljs, mammoth, docx-preview, pptx).
 */
export function validatePackageXmlEntries(
  files: Record<string, Uint8Array>,
  options: XmlGuardOptions = {},
): void {
  for (const [entryPath, bytes] of Object.entries(files)) {
    const lower = entryPath.toLowerCase();
    if (
      lower.endsWith('.xml') ||
      lower.endsWith('.rels') ||
      lower.endsWith('.svg') ||
      lower.endsWith('.xhtml') ||
      lower.endsWith('.opf') ||
      lower.endsWith('.ncx')
    ) {
      decodeAndValidateXmlBytes(bytes, options);
    }
  }
}

/**
 * Test helper exposing the raw locked parser (bypassing xmlGuard pre-filter)
 * so unit tests can prove the downstream parser itself never expands entities.
 */
export function parseWithLockedParserOnly<T = unknown>(decodedXmlText: string): T {
  const parser = buildLockedParser({});
  return parser.parse(decodedXmlText) as T;
}
