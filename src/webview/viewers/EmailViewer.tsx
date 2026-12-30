// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import type { EmailPayload } from '../../core/protocol';
import { compileSafeRegex, compileSmartMatcher, findTextHighlightRanges } from '../../core/textSearch';
import { HighlightText, applyDomHighlights } from '../components/HighlightText';
import { Icon } from '../components/Icons';
import { SearchBar } from '../components/SearchBar';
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
  const [query, setQuery] = useState('');
  const [matchExact, setMatchExact] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [htmlMatchCount, setHtmlMatchCount] = useState(0);
  const [activeMatch, setActiveMatch] = useState(0);
  const htmlArticleRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setAttPreview(null);
    setQuery('');
    setActiveMatch(0);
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

  const regexErr = useMemo(() => {
    if (!useRegex || !query.trim()) return undefined;
    return compileSafeRegex(query, matchExact).error;
  }, [query, matchExact, useRegex]);

  const plainMatchCount = useMemo(() => {
    if (!query.trim() || regexErr || view !== 'plain') return 0;
    return findTextHighlightRanges(payload.plainText, query, { matchExact, useRegex }).length;
  }, [payload.plainText, query, matchExact, useRegex, regexErr, view]);

  useEffect(() => {
    if (payload.isCalendarOrContact || view !== 'html' || !safeHtml) return;
    if (regexErr) {
      setHtmlMatchCount(0);
      return;
    }
    const total = applyDomHighlights(
      htmlArticleRef.current,
      query,
      { matchExact, useRegex },
      activeMatch,
    );
    setHtmlMatchCount(total);
  }, [payload.isCalendarOrContact, view, safeHtml, query, matchExact, useRegex, activeMatch, regexErr]);

  const filteredCalendarItems = useMemo(() => {
    const items = payload.calendarItems ?? [];
    if (!query.trim()) return items;
    const matcher = compileSmartMatcher(query, { matchExact, useRegex });
    if (matcher.error) return [];
    return items.filter((item) =>
      matcher.test(
        [item.title, item.location, item.email, item.phone, item.organization, item.description, item.start, item.end]
          .filter(Boolean)
          .join('\x1f'),
      ),
    );
  }, [payload.calendarItems, query, matchExact, useRegex]);

  if (payload.isCalendarOrContact) {
    return (
      <div className="ufv-sheet-root">
        <div className="ufv-sheet-bar">
          <strong>{payload.subject}</strong>
          <span className="ufv-spacer" />
          <SearchBar
            bindCtrlF
            query={query}
            onQueryChange={setQuery}
            placeholder={t('search.emailPlaceholder')}
            matchExact={matchExact}
            onToggleExact={() => setMatchExact((v) => !v)}
            useRegex={useRegex}
            onToggleRegex={() => setUseRegex((v) => !v)}
            matchCount={query.trim() ? filteredCalendarItems.length : undefined}
            error={regexErr}
          />
        </div>
        <div className="ufv-scroll-body">
          <div className="ufv-card-grid">
            {filteredCalendarItems.map((item, idx) => (
              <div key={idx} className="ufv-info-card">
                <div className="ufv-ext-pill">{item.kind}</div>
                <h3><HighlightText text={item.title} query={query} matchExact={matchExact} useRegex={useRegex} /></h3>
                {item.start && <div className="ufv-kv"><span>{t('email.start')}</span><span>{item.start}</span></div>}
                {item.end && <div className="ufv-kv"><span>{t('email.end')}</span><span>{item.end}</span></div>}
                {item.location && <div className="ufv-kv"><span>{t('email.location')}</span><span><HighlightText text={item.location} query={query} matchExact={matchExact} useRegex={useRegex} /></span></div>}
                {item.email && <div className="ufv-kv"><span>{t('email.email')}</span><span><HighlightText text={item.email} query={query} matchExact={matchExact} useRegex={useRegex} /></span></div>}
                {item.phone && <div className="ufv-kv"><span>{t('email.phone')}</span><span><HighlightText text={item.phone} query={query} matchExact={matchExact} useRegex={useRegex} /></span></div>}
                {item.organization && <div className="ufv-kv"><span>{t('email.org')}</span><span><HighlightText text={item.organization} query={query} matchExact={matchExact} useRegex={useRegex} /></span></div>}
                {item.description && <p className="ufv-meta-muted"><HighlightText text={item.description} query={query} matchExact={matchExact} useRegex={useRegex} /></p>}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const activeTotal = view === 'html' && safeHtml ? htmlMatchCount : plainMatchCount;

  return (
    <div className="ufv-sheet-root">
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
                type="button"
                className="ufv-btn ufv-btn-ghost"
                title={t('email.previewAttTitle')}
                onClick={() =>
                  getVsCodeApi().postMessage({ type: 'requestEmailAttachment', index: idx, mode: 'preview' })
                }
              >
                <Icon name="eye" />
              </button>
              <button
                type="button"
                className="ufv-btn ufv-btn-ghost"
                title={t('email.saveAttTitle')}
                onClick={() =>
                  getVsCodeApi().postMessage({ type: 'requestEmailAttachment', index: idx, mode: 'save' })
                }
              >
                <Icon name="download" />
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
              <button type="button" className="ufv-btn ufv-btn-ghost" onClick={() => setAttPreview(null)}>
                <Icon name="close" />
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

      <div className="ufv-sheet-bar">
        {payload.sanitizedHtml && (
          <>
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
          </>
        )}
        <span className="ufv-spacer" />
        <SearchBar
          bindCtrlF
          query={query}
          onQueryChange={(q) => {
            setQuery(q);
            setActiveMatch(0);
          }}
          placeholder={t('search.emailPlaceholder')}
          matchExact={matchExact}
          onToggleExact={() => setMatchExact((v) => !v)}
          useRegex={useRegex}
          onToggleRegex={() => setUseRegex((v) => !v)}
          matchCount={query.trim() ? activeTotal : undefined}
          activeMatch={activeTotal > 0 ? activeMatch % activeTotal : undefined}
          onPrev={() => setActiveMatch((i) => (activeTotal > 0 ? (i - 1 + activeTotal) % activeTotal : 0))}
          onNext={() => setActiveMatch((i) => (activeTotal > 0 ? (i + 1) % activeTotal : 0))}
          error={regexErr}
        />
      </div>

      <div className="ufv-scroll-body">
        {view === 'html' && safeHtml ? (
          <article ref={htmlArticleRef} className="ufv-doc-page" dangerouslySetInnerHTML={{ __html: safeHtml }} />
        ) : (
          <pre className="ufv-doc-page ufv-code-pre">
            <HighlightText
              text={payload.plainText}
              query={query}
              matchExact={matchExact}
              useRegex={useRegex}
              activeMatchIndex={activeTotal > 0 ? activeMatch % activeTotal : -1}
            />
          </pre>
        )}
      </div>
    </div>
  );
}
