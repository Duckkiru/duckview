// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import type { CertPayload } from '../../core/protocol';
import { useI18n } from '../i18n';

interface Props {
  payload: CertPayload;
}

export default function CertViewer({ payload }: Props) {
  const { t } = useI18n();
  return (
    <div className="ufv-doc-container">
      {payload.isPkcs12 ? (
        <div className="ufv-doc-page">
          <h3>{t('cert.pkcs12Heading')}</h3>
          <p>{payload.rawPreview}</p>
        </div>
      ) : (
        <div className="ufv-card-grid">
          {payload.certificates.map((cert, idx) => (
            <div key={idx} className="ufv-info-card">
              <div className="ufv-card-title-row">
                <strong>{t('cert.certNumber', { num: idx + 1 })}</strong>
                <div className="ufv-spacer" />
                <span className={`ufv-badge ${cert.isExpired ? 'ufv-badge-warn' : ''}`}>
                  {cert.isExpired
                    ? t('cert.expired')
                    : t('cert.validDays', { days: cert.daysRemaining ?? '?' })}
                </span>
              </div>
              <div className="ufv-kv"><span>{t('cert.subject')}</span><span>{cert.subject}</span></div>
              <div className="ufv-kv"><span>{t('cert.issuer')}</span><span>{cert.issuer}</span></div>
              <div className="ufv-kv"><span>{t('cert.validFrom')}</span><span>{cert.validFrom}</span></div>
              <div className="ufv-kv"><span>{t('cert.validTo')}</span><span>{cert.validTo}</span></div>
              <div className="ufv-kv"><span>{t('cert.serial')}</span><span>{cert.serialNumber}</span></div>
              <div className="ufv-kv"><span>{t('cert.keyType')}</span><span>{cert.publicKeyType}</span></div>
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
          <summary>{t('cert.rawPem')}</summary>
          <pre className="ufv-code-pre">{payload.rawPreview}</pre>
        </details>
      )}
    </div>
  );
}
