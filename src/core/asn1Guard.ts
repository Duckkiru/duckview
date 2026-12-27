// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

export interface Asn1GuardLimits {
  maxCertSizeBytes: number;
  maxAsn1Depth: number;
  maxAsn1Elements: number;
}

export const DEFAULT_ASN1_LIMITS: Asn1GuardLimits = {
  maxCertSizeBytes: 2 * 1024 * 1024,
  maxAsn1Depth: 16,
  maxAsn1Elements: 10_000,
};

export class Asn1SecurityError extends Error {
  constructor(
    public readonly code: 'CERT_TOO_LARGE' | 'DEPTH_EXCEEDED' | 'ELEMENTS_EXCEEDED' | 'MALFORMED_TLV',
    message: string,
  ) {
    super(message);
    this.name = 'Asn1SecurityError';
  }
}

interface TlvFrame {
  endOffset: number;
  depth: number;
}

/**
 * Iterative (non-recursive) BER/DER TLV scanner that rejects deeply nested ASN.1 bombs
 * before handing bytes to certificate parsers such as node-forge or @peculiar/x509.
 */
export function assertSafeAsn1Der(
  derBytes: Uint8Array,
  limits: Asn1GuardLimits = DEFAULT_ASN1_LIMITS,
): { maxObservedDepth: number; totalElements: number } {
  if (derBytes.byteLength === 0) {
    throw new Asn1SecurityError('MALFORMED_TLV', 'Empty ASN.1 DER buffer.');
  }
  if (derBytes.byteLength > limits.maxCertSizeBytes) {
    throw new Asn1SecurityError(
      'CERT_TOO_LARGE',
      `Certificate size (${derBytes.byteLength} B) exceeds limit (${limits.maxCertSizeBytes} B).`,
    );
  }

  const stack: TlvFrame[] = [{ endOffset: derBytes.byteLength, depth: 0 }];
  let offset = 0;
  let totalElements = 0;
  let maxObservedDepth = 0;

  while (offset < derBytes.byteLength) {
    while (stack.length > 1 && offset >= stack[stack.length - 1].endOffset) {
      stack.pop();
    }
    const currentFrame = stack[stack.length - 1];
    if (offset >= currentFrame.endOffset) break;

    totalElements++;
    if (totalElements > limits.maxAsn1Elements) {
      throw new Asn1SecurityError(
        'ELEMENTS_EXCEEDED',
        `ASN.1 element count exceeded limit (${limits.maxAsn1Elements}).`,
      );
    }

    const tagByte = derBytes[offset++];
    const isConstructed = (tagByte & 0x20) !== 0;

    // Handle high-tag-number form (bits 1..5 all 1)
    if ((tagByte & 0x1f) === 0x1f) {
      let tagBytes = 0;
      while (offset < currentFrame.endOffset) {
        const b = derBytes[offset++];
        tagBytes++;
        if (tagBytes > 6) {
          throw new Asn1SecurityError('MALFORMED_TLV', 'ASN.1 tag number too long.');
        }
        if ((b & 0x80) === 0) break;
      }
    }

    if (offset >= currentFrame.endOffset) {
      throw new Asn1SecurityError('MALFORMED_TLV', 'Truncated ASN.1 length field.');
    }

    const lenByte = derBytes[offset++];
    let contentLen = 0;
    let isIndefinite = false;

    if (lenByte === 0x80) {
      // BER indefinite length
      isIndefinite = true;
    } else if ((lenByte & 0x80) === 0) {
      contentLen = lenByte;
    } else {
      const numOctets = lenByte & 0x7f;
      if (numOctets === 0 || numOctets > 4 || offset + numOctets > currentFrame.endOffset) {
        throw new Asn1SecurityError('MALFORMED_TLV', 'Invalid or truncated ASN.1 multi-byte length.');
      }
      for (let i = 0; i < numOctets; i++) {
        contentLen = (contentLen << 8) | derBytes[offset++];
      }
    }

    if (isIndefinite) {
      if (!isConstructed) {
        throw new Asn1SecurityError('MALFORMED_TLV', 'Indefinite length on primitive ASN.1 tag.');
      }
      const nextDepth = currentFrame.depth + 1;
      if (nextDepth > limits.maxAsn1Depth) {
        throw new Asn1SecurityError(
          'DEPTH_EXCEEDED',
          `ASN.1 nesting depth (${nextDepth}) exceeds limit (${limits.maxAsn1Depth}).`,
        );
      }
      maxObservedDepth = Math.max(maxObservedDepth, nextDepth);
      stack.push({ endOffset: currentFrame.endOffset, depth: nextDepth });
      continue;
    }

    // Check End-of-Contents (0x00 0x00) for BER indefinite frames
    if (tagByte === 0x00 && lenByte === 0x00 && stack.length > 1) {
      stack.pop();
      continue;
    }

    const contentEnd = offset + contentLen;
    if (contentEnd > currentFrame.endOffset) {
      throw new Asn1SecurityError('MALFORMED_TLV', 'ASN.1 element length exceeds parent bounds.');
    }

    if (isConstructed) {
      const nextDepth = currentFrame.depth + 1;
      if (nextDepth > limits.maxAsn1Depth) {
        throw new Asn1SecurityError(
          'DEPTH_EXCEEDED',
          `ASN.1 nesting depth (${nextDepth}) exceeds limit (${limits.maxAsn1Depth}).`,
        );
      }
      maxObservedDepth = Math.max(maxObservedDepth, nextDepth);
      stack.push({ endOffset: contentEnd, depth: nextDepth });
    } else {
      offset = contentEnd;
    }
  }

  return { maxObservedDepth, totalElements };
}
