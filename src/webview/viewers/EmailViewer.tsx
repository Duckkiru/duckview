// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import type { EmailPayload } from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: EmailPayload;
}

interface AttachmentPreviewState {
  filename: string;
  contentType: 'text' | 'image' | 'binary';
  content: string;
  truncated?: boolean;
}

export default function EmailViewer({ payload }: Props) {
  const [view, setView] = useState<'html' | 'plain'>(payload.sanitizedHtml ? 'html' : 'plain');
  const [attPreview, setAttPreview] = useState<AttachmentPreviewState | null>(null);

  useEffect(() => {
    setAttPreview(null);
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'emailAttachmentPreview') {
        setAttPreview({
          filename: msg.filename,
          contentType: msg.contentType,
          content: msg.content,
          truncated: msg.truncated,
        });
      }
    });
  }, []);

  const safeHtml = useMemo(() => {
    if (!payload.sanitizedHtml) return '';
    return DOMPurify.sanitize(payload.sanitizedHtml, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'srcset'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
  }, [payload.sanitizedHtml]);

  if (payload.isCalendarOrContact) {
    return (
      <div className="ufv-doc-container">
        <div className="ufv-sheet-bar">
          <strong>{payload.subject}</strong>
        </div>
        <div className="ufv-card-grid">
          {(payload.calendarItems ?? []).map((item, idx) => (
            <div key={idx} className="ufv-info-card">
              <div className="ufv-ext-pill">{item.kind}</div>
              <h3>{item.title}</h3>
              {item.start && <div className="ufv-kv"><span>Start</span><span>{item.start}</span></div>}
              {item.end && <div className="ufv-kv"><span>End</span><span>{item.end}</span></div>}
              {item.location && <div className="ufv-kv"><span>Location</span><span>{item.location}</span></div>}
              {item.email && <div className="ufv-kv"><span>Email</span><span>{item.email}</span></div>}
              {item.phone && <div className="ufv-kv"><span>Phone</span><span>{item.phone}</span></div>}
              {item.organization && <div className="ufv-kv"><span>Org</span><span>{item.organization}</span></div>}
              {item.description && <p className="ufv-meta-muted">{item.description}</p>}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="ufv-doc-container">
      <div className="ufv-email-header">
        <h2>{payload.subject}</h2>
        <div className="ufv-kv"><span>From</span><span>{payload.from || '—'}</span></div>
        <div className="ufv-kv"><span>To</span><span>{payload.to || '—'}</span></div>
        <div className="ufv-kv"><span>Date</span><span>{payload.date || '—'}</span></div>
      </div>

      {payload.attachments.length > 0 && (
        <div className="ufv-sheet-bar">
          <span className="ufv-meta-muted">Đính kèm ({payload.attachments.length}):</span>
          {payload.attachments.map((att, idx) => (
            <span key={idx} className="ufv-att-chip">
              <span>
                {att.filename} ({Math.max(1, Math.round(att.size / 1024))} KB)
              </span>
              <button
                className="ufv-btn ufv-btn-ghost"
                title="Xem trước tệp đính kèm"
                onClick={() =>
                  getVsCodeApi().postMessage({ type: 'requestEmailAttachment', index: idx, mode: 'preview' })
                }
              >
                👁
              </button>
              <button
                className="ufv-btn ufv-btn-ghost"
                title="Lưu tệp đính kèm ra đĩa…"
                onClick={() =>
                  getVsCodeApi().postMessage({ type: 'requestEmailAttachment', index: idx, mode: 'save' })
                }
              >
                ⬇
              </button>
            </span>
          ))}
        </div>
      )}

      {attPreview && (
        <div className="ufv-modal-backdrop" onClick={() => setAttPreview(null)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ufv-db-section-head">
              <strong>Đính kèm: {attPreview.filename}</strong>
              <button className="ufv-btn ufv-btn-ghost" onClick={() => setAttPreview(null)}>
                ✕
              </button>
            </div>
            {attPreview.contentType === 'image' ? (
              <img className="ufv-svg-img" src={attPreview.content} alt={attPreview.filename} />
            ) : (
              <pre className="ufv-code-pre ufv-enc-pre">{attPreview.content}</pre>
            )}
            {attPreview.truncated && (
              <p className="ufv-meta-muted">Nội dung xem trước đã được cắt ở 256 KB; bấm ⬇ để lưu toàn bộ tệp.</p>
            )}
          </div>
        </div>
      )}

      {payload.blockedRemoteUrls.length > 0 && (
        <div className="ufv-banner">
          <span>
            🛡 Blocked {payload.blockedRemoteUrls.length} remote tracking pixel/image URL(s) to protect privacy.
          </span>
        </div>
      )}

      {payload.sanitizedHtml && (
        <div className="ufv-sheet-bar">
          <button
            className={`ufv-btn ${view === 'html' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
            onClick={() => setView('html')}
          >
            Safe HTML
          </button>
          <button
            className={`ufv-btn ${view === 'plain' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
            onClick={() => setView('plain')}
          >
            Plain Text
          </button>
        </div>
      )}

      {view === 'html' && safeHtml ? (
        <article className="ufv-doc-page" dangerouslySetInnerHTML={{ __html: safeHtml }} />
      ) : (
        <pre className="ufv-doc-page ufv-code-pre">{payload.plainText}</pre>
      )}
    </div>
  );
}
