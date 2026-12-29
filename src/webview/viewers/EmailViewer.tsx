// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import type { EmailPayload } from '../../core/protocol';
import { useI18n } from '../i18n';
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
  const { t } = useI18n();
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
              {item.start && <div className="ufv-kv"><span>{t('email.start')}</span><span>{item.start}</span></div>}
              {item.end && <div className="ufv-kv"><span>{t('email.end')}</span><span>{item.end}</span></div>}
              {item.location && <div className="ufv-kv"><span>{t('email.location')}</span><span>{item.location}</span></div>}
              {item.email && <div className="ufv-kv"><span>{t('email.email')}</span><span>{item.email}</span></div>}
              {item.phone && <div className="ufv-kv"><span>{t('email.phone')}</span><span>{item.phone}</span></div>}
              {item.organization && <div className="ufv-kv"><span>{t('email.org')}</span><span>{item.organization}</span></div>}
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
        <div className="ufv-kv"><span>{t('email.from')}</span><span>{payload.from || '—'}</span></div>
        <div className="ufv-kv"><span>{t('email.to')}</span><span>{payload.to || '—'}</span></div>
        <div className="ufv-kv"><span>{t('email.date')}</span><span>{payload.date || '—'}</span></div>
      </div>

      {payload.attachments.length > 0 && (
        <div className="ufv-sheet-bar">
          <span className="ufv-meta-muted">{t('email.attachmentsLabel', { count: payload.attachments.length })}</span>
          {payload.attachments.map((att, idx) => (
            <span key={idx} className="ufv-att-chip">
              <span>
                {att.filename} ({Math.max(1, Math.round(att.size / 1024))} KB)
              </span>
              <button
                className="ufv-btn ufv-btn-ghost"
                title={t('email.previewAttTitle')}
                onClick={() =>
                  getVsCodeApi().postMessage({ type: 'requestEmailAttachment', index: idx, mode: 'preview' })
                }
              >
                👁
              </button>
              <button
                className="ufv-btn ufv-btn-ghost"
                title={t('email.saveAttTitle')}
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
              <strong>{t('email.attModalTitle', { name: attPreview.filename })}</strong>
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
              <p className="ufv-meta-muted">{t('email.attTruncated')}</p>
            )}
          </div>
        </div>
      )}

      {payload.blockedRemoteUrls.length > 0 && (
        <div className="ufv-banner">
          <span>{t('email.blockedRemote', { count: payload.blockedRemoteUrls.length })}</span>
        </div>
      )}

      {payload.sanitizedHtml && (
        <div className="ufv-sheet-bar">
          <button
            className={`ufv-btn ${view === 'html' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
            onClick={() => setView('html')}
          >
            {t('email.safeHtml')}
          </button>
          <button
            className={`ufv-btn ${view === 'plain' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
            onClick={() => setView('plain')}
          >
            {t('email.plainText')}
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
