// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { X509Certificate } from 'node:crypto';
import { assertSafeAsn1Der } from '../core/asn1Guard';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { CertInfo, CertPayload } from '../core/protocol';

function certToInfo(x509: X509Certificate): CertInfo {
  const validToMs = Date.parse(x509.validTo);
  const now = Date.now();
  const isExpired = Number.isFinite(validToMs) && validToMs < now;
  const daysRemaining = Number.isFinite(validToMs)
    ? Math.ceil((validToMs - now) / 86_400_000)
    : undefined;

  return {
    subject: x509.subject,
    issuer: x509.issuer,
    validFrom: x509.validFrom,
    validTo: x509.validTo,
    serialNumber: x509.serialNumber,
    fingerprint256: x509.fingerprint256,
    subjectAltName: x509.subjectAltName,
    publicKeyType: x509.publicKey.asymmetricKeyType ?? 'unknown',
    isExpired,
    daysRemaining,
  };
}

export function parseCertificateToPayload(
  bytes: Uint8Array,
  fileName: string,
  extension: string,
  sha256Short?: string,
): CertPayload {
  const warnings: string[] = [];

  if (extension === '.p12' || extension === '.pfx') {
    const depthCheck = assertSafeAsn1Der(bytes);
    return {
      kind: 'cert',
      certificates: [],
      isPkcs12: true,
      rawPreview: `PKCS#12 / PFX container (${bytes.byteLength} bytes, ASN.1 depth: ${depthCheck.maxObservedDepth}, elements: ${depthCheck.totalElements}). Password-protected contents are not persisted or logged.`,
      warnings: ['PKCS#12 / PFX validated against ASN.1 depth bomb. Use openssl CLI for password decryption if needed.'],
      markdownExport: buildSafeMarkdownExport({
        fileName,
        format: 'pkcs12',
        sha256Short,
        bodyMarkdown: `PKCS#12 container (${bytes.byteLength} bytes, ASN.1 depth ${depthCheck.maxObservedDepth}).`,
      }),
    };
  }

  const certs: CertInfo[] = [];
  const textCandidate = Buffer.from(bytes).toString('utf8');
  const pemBlocks = textCandidate.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);

  if (pemBlocks && pemBlocks.length > 0) {
    for (const block of pemBlocks.slice(0, 20)) {
      const b64 = block
        .replace(/-----BEGIN CERTIFICATE-----/, '')
        .replace(/-----END CERTIFICATE-----/, '')
        .replace(/\s+/g, '');
      const derBytes = new Uint8Array(Buffer.from(b64, 'base64'));
      // Mandatory iterative ASN.1 depth bomb guard before passing to X.509 parser
      assertSafeAsn1Der(derBytes);
      certs.push(certToInfo(new X509Certificate(block)));
    }
  } else {
    // Raw binary DER certificate
    assertSafeAsn1Der(bytes);
    certs.push(certToInfo(new X509Certificate(Buffer.from(bytes))));
  }

  const md = certs
    .map(
      (c, i) =>
        `### Certificate #${i + 1}\n` +
        `- **Subject:** ${escapeUntrustedMarkdownText(c.subject)}\n` +
        `- **Issuer:** ${escapeUntrustedMarkdownText(c.issuer)}\n` +
        `- **Valid:** ${c.validFrom} → ${c.validTo} (${c.isExpired ? 'EXPIRED' : `${c.daysRemaining ?? '?'} days left`})\n` +
        `- **SHA-256:** \`${c.fingerprint256}\``,
    )
    .join('\n\n');

  return {
    kind: 'cert',
    certificates: certs,
    isPkcs12: false,
    rawPreview: pemBlocks ? textCandidate.slice(0, 8000) : undefined,
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'x509-cert',
      sha256Short,
      bodyMarkdown: md,
    }),
  };
}
