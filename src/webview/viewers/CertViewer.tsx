// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import type { CertPayload } from '../../core/protocol';

interface Props {
  payload: CertPayload;
}

export default function CertViewer({ payload }: Props) {
  return (
    <div className="ufv-doc-container">
      {payload.isPkcs12 ? (
        <div className="ufv-doc-page">
          <h3>PKCS#12 / PFX Container</h3>
          <p>{payload.rawPreview}</p>
        </div>
      ) : (
        <div className="ufv-card-grid">
          {payload.certificates.map((cert, idx) => (
            <div key={idx} className="ufv-info-card">
              <div className="ufv-sheet-bar">
                <strong>Certificate #{idx + 1}</strong>
                <div className="ufv-spacer" />
                <span className={`ufv-badge ${cert.isExpired ? 'ufv-badge-warn' : ''}`}>
                  {cert.isExpired ? 'EXPIRED' : `Valid (${cert.daysRemaining ?? '?'}d left)`}
                </span>
              </div>
              <div className="ufv-kv"><span>Subject</span><span>{cert.subject}</span></div>
              <div className="ufv-kv"><span>Issuer</span><span>{cert.issuer}</span></div>
              <div className="ufv-kv"><span>Valid From</span><span>{cert.validFrom}</span></div>
              <div className="ufv-kv"><span>Valid To</span><span>{cert.validTo}</span></div>
              <div className="ufv-kv"><span>Serial</span><span>{cert.serialNumber}</span></div>
              <div className="ufv-kv"><span>Key Type</span><span>{cert.publicKeyType}</span></div>
              <div className="ufv-kv"><span>SHA-256</span><span>{cert.fingerprint256}</span></div>
              {cert.subjectAltName && (
                <div className="ufv-kv"><span>SAN</span><span>{cert.subjectAltName}</span></div>
              )}
            </div>
          ))}
        </div>
      )}

      {payload.rawPreview && !payload.isPkcs12 && (
        <details className="ufv-doc-page">
          <summary>Raw PEM</summary>
          <pre className="ufv-code-pre">{payload.rawPreview}</pre>
        </details>
      )}
    </div>
  );
}
