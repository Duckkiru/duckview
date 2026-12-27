// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import type { EmailPayload } from '../../core/protocol';

interface Props {
  payload: EmailPayload;
}

export default function EmailViewer({ payload }: Props) {
  const [view, setView] = useState<'html' | 'plain'>(payload.sanitizedHtml ? 'html' : 'plain');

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
          <span className="ufv-meta-muted">Attachments:</span>
          {payload.attachments.map((att, idx) => (
            <span key={idx} className="ufv-badge">
              {att.filename} ({Math.max(1, Math.round(att.size / 1024))} KB)
            </span>
          ))}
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
