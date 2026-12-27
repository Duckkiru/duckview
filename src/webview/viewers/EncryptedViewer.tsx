// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import type { EncryptedPayload } from '../../core/protocol';

interface Props {
  payload: EncryptedPayload;
  onOpenHex?: () => void;
}

function getEntropyLabel(level: EncryptedPayload['entropyLevel']): string {
  if (level === 'high') return 'Cao (đã mã hóa / nén mạnh)';
  if (level === 'medium') return 'Trung bình';
  return 'Thấp';
}

export default function EncryptedViewer({ payload, onOpenHex }: Props) {
  return (
    <div className="ufv-doc-container">
      <div className="ufv-enc-wrap">
        <div className="ufv-info-card">
          <div className="ufv-sheet-bar ufv-enc-head">
            <span className="ufv-ext-pill ufv-ext-encrypted">{payload.formatLabel}</span>
            <span className={`ufv-badge ${payload.locked ? 'ufv-badge-warn' : ''}`}>
              {payload.locked ? '🔒 Đã mã hóa / Khóa' : 'Không khóa'}
            </span>
            <div className="ufv-spacer" />
            {onOpenHex && (
              <button type="button" className="ufv-btn ufv-btn-primary" onClick={onOpenHex}>
                Mở bằng Hex Viewer
              </button>
            )}
          </div>

          <p className="ufv-enc-summary">{payload.summary}</p>

          <div className="ufv-enc-section">
            <div className="ufv-enc-entropy-head">
              <strong>Chỉ số Shannon Entropy</strong>
              <span className="ufv-meta-muted">
                {payload.entropy.toFixed(3)} / 8.0 ({getEntropyLabel(payload.entropyLevel)})
              </span>
            </div>
            <progress
              className={`ufv-entropy-meter ufv-entropy-${payload.entropyLevel}`}
              value={Number(payload.entropy.toFixed(3))}
              max={8}
            />
          </div>

          <div className="ufv-enc-section">
            {payload.metadata.map((item, idx) => (
              <div key={`${item.label}-${idx}`} className="ufv-kv">
                <span>{item.label}</span>
                <span>{item.value}</span>
              </div>
            ))}
          </div>

          {payload.headerPreview && (
            <div className="ufv-enc-section">
              <div className="ufv-meta-muted ufv-enc-label">Header Preview (đã lọc dữ liệu nhị phân)</div>
              <pre className="ufv-code-pre ufv-enc-pre">{payload.headerPreview}</pre>
            </div>
          )}

          {payload.warnings.length > 0 && (
            <div className="ufv-enc-warnings">
              {payload.warnings.map((warning, idx) => (
                <div key={idx} className="ufv-badge ufv-badge-warn ufv-wrap-badge">
                  {warning}
                </div>
              ))}
            </div>
          )}

          <div className="ufv-meta-muted ufv-enc-note">{payload.securityNote}</div>
        </div>
      </div>
    </div>
  );
}
