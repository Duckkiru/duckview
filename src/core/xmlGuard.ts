// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { detectAndDecodeBuffer } from './encodingDetector';

export class XmlSecurityError extends Error {
  constructor(
    public readonly code: 'XXE_OR_ENTITY_BLOCKED' | 'DOCTYPE_BLOCKED' | 'INTERNAL_DTD_BLOCKED',
    message: string,
  ) {
    super(message);
    this.name = 'XmlSecurityError';
  }
}

export interface XmlGuardOptions {
  /**
   * When true (e.g. legacy EPUB XHTML), allows benign standard XHTML DOCTYPE without internal DTD subset `[`
   * and without SYSTEM/PUBLIC external file/http entity declarations.
   * Defaults to false (strictly rejects all DOCTYPE, suitable for OOXML & SVG).
   */
  allowBenignXhtmlDoctype?: boolean;
  /** Chunk size used for streaming overlap verification (default 64 KB). */
  chunkSize?: number;
  /** Sliding overlap window across chunk boundaries (minimum 128 chars). */
  overlapChars?: number;
}

const ENTITY_DECL_RE = /<!\s*ENTITY\b/i;
const DOCTYPE_DECL_RE = /<!\s*DOCTYPE\b/i;
const INTERNAL_DTD_SUBSET_RE = /<!\s*DOCTYPE\b[^>]*\[/i;
const EXTERNAL_SYSTEM_PUBLIC_RE = /<!\s*(?:DOCTYPE|ENTITY)\b[^>]*\b(?:SYSTEM|PUBLIC)\s+["'](?:file:|http:|https:|ftp:|php:|expect:|gopher:|jar:|\/|[A-Za-z]:\\)/i;
const BENIGN_XHTML_DOCTYPE_RE = /^<!\s*DOCTYPE\s+html(?:\s+PUBLIC\s+["']-\/\/W3C\/\/DTD\s+XHTML[^"']*["'](?:\s+["']https?:\/\/www\.w3\.org\/TR\/xhtml[^"']*["'])?)?\s*>/i;

/**
 * Scans ALREADY-DECODED XML text in chunks with a sliding overlap window (>= 128 chars)
 * so payloads like `<!ENTITY` split across chunk boundaries cannot evade detection.
 */
export function assertSafeDecodedXml(
  decodedXmlText: string,
  options: XmlGuardOptions = {},
): void {
  const chunkSize = Math.max(256, options.chunkSize ?? 64 * 1024);
  const overlap = Math.max(128, options.overlapChars ?? 256);

  let tail = '';
  for (let pos = 0; pos < decodedXmlText.length; pos += chunkSize) {
    const chunk = decodedXmlText.slice(pos, pos + chunkSize);
    const windowText = tail + chunk;

    if (ENTITY_DECL_RE.test(windowText)) {
      throw new XmlSecurityError(
        'XXE_OR_ENTITY_BLOCKED',
        'Blocked XML containing <!ENTITY declaration (XXE / Billion Laughs protection).',
      );
    }

    if (INTERNAL_DTD_SUBSET_RE.test(windowText)) {
      throw new XmlSecurityError(
        'INTERNAL_DTD_BLOCKED',
        'Blocked XML containing internal DTD subset <!DOCTYPE ... [...]>.',
      );
    }

    if (EXTERNAL_SYSTEM_PUBLIC_RE.test(windowText)) {
      throw new XmlSecurityError(
        'XXE_OR_ENTITY_BLOCKED',
        'Blocked XML containing external SYSTEM/PUBLIC entity URI.',
      );
    }

    if (DOCTYPE_DECL_RE.test(windowText)) {
      if (!options.allowBenignXhtmlDoctype) {
        throw new XmlSecurityError(
          'DOCTYPE_BLOCKED',
          'Blocked XML containing <!DOCTYPE declaration.',
        );
      }
      // Verify every DOCTYPE match in this window matches benign XHTML only
      const doctypeMatch = windowText.match(/<!\s*DOCTYPE\b[^>]*>/gi) ?? [];
      for (const dt of doctypeMatch) {
        if (!BENIGN_XHTML_DOCTYPE_RE.test(dt)) {
          throw new XmlSecurityError(
            'DOCTYPE_BLOCKED',
            'Blocked non-standard <!DOCTYPE> declaration in XHTML.',
          );
        }
      }
    }

    tail = windowText.slice(-overlap);
  }
}

/**
 * Enforces mandatory order: Raw bytes -> encodingDetector (handles UTF-16LE/BE, Shift-JIS, etc.)
 * -> xmlGuard on decoded UTF-8 string.
 */
export function decodeAndValidateXmlBytes(
  rawBytes: Uint8Array,
  options: XmlGuardOptions = {},
  overrideEncoding?: string,
): { text: string; encoding: string } {
  const decoded = detectAndDecodeBuffer(rawBytes, overrideEncoding);
  assertSafeDecodedXml(decoded.text, options);
  return { text: decoded.text, encoding: decoded.encoding };
}
