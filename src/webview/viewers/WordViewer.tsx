// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import type { WordPayload } from '../../core/protocol';
import { compileSafeRegex } from '../../core/textSearch';
import { applyDomHighlights } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: WordPayload;
  canEdit: boolean;
}

export default function WordViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'clean' | 'edit' | 'layout'>('clean');
  const layoutHostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const cleanArticleRef = useRef<HTMLElement | null>(null);
  const [lazyDocxBase64, setLazyDocxBase64] = useState<string | undefined>(payload.rawDocxBase64);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [findQuery, setFindQuery] = useState('');
  const [findExact, setFindExact] = useState(false);
  const [findRegex, setFindRegex] = useState(false);
  const [findCount, setFindCount] = useState(0);
  const [findActive, setFindActive] = useState(0);

  const cleanHtml = useMemo(() => {
    return DOMPurify.sanitize(payload.sanitizedHtml, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'srcset'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
  }, [payload.sanitizedHtml]);

  const [draftHtml, setDraftHtml] = useState(cleanHtml);

  useEffect(() => {
    setDraftHtml(cleanHtml);
    setLazyDocxBase64(payload.rawDocxBase64);
    setLayoutError(null);
  }, [cleanHtml, payload.rawDocxBase64]);

  useEffect(() => {
    if (canEdit) {
      setMode('edit');
    } else {
      setMode((prev) => (prev === 'edit' ? 'clean' : prev));
    }
  }, [canEdit]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'docxLayoutBytes') {
        setLayoutLoading(false);
        if (msg.base64) {
          setLazyDocxBase64(msg.base64);
          setLayoutError(null);
        } else {
          setLayoutError(msg.error ?? t('word.loadLayoutErr'));
        }
      }
    });
  }, [t]);

  useEffect(() => {
    if (mode === 'edit' && editorRef.current && editorRef.current.innerHTML !== draftHtml) {
      editorRef.current.innerHTML = draftHtml;
    }
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    if (mode !== 'layout' || !layoutHostRef.current) return;

    if (!lazyDocxBase64) {
      setLayoutLoading(true);
      setLayoutError(null);
      getVsCodeApi().postMessage({ type: 'requestDocxLayout' });
      return;
    }

    const host = layoutHostRef.current;
    host.innerHTML = '';
    setLayoutError(null);

    (async () => {
      try {
        const docxPreview = await import('docx-preview');
        if (cancelled) return;
        const bin = atob(lazyDocxBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await docxPreview.renderAsync(bytes.buffer, host, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          useBase64URL: true,
        });
      } catch (err) {
        if (!cancelled) {
          setLayoutError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      host.innerHTML = '';
    };
  }, [mode, lazyDocxBase64]);

  const syncEditorToHost = () => {
    if (!editorRef.current) return;
    const safe = DOMPurify.sanitize(editorRef.current.innerHTML, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'srcset'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
    setDraftHtml(safe);
    getVsCodeApi().postMessage({ type: 'updateWordHtml', html: safe });
  };

  const execFmt = (cmd: string, value?: string) => {
    if (!canEdit || !editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(cmd, false, value);
    syncEditorToHost();
  };

  const insertTable = () => {
    if (!canEdit || !editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(
      'insertHTML',
      false,
      '<table><tbody><tr><th>Header 1</th><th>Header 2</th><th>Header 3</th></tr><tr><td>Cell 1</td><td>Cell 2</td><td>Cell 3</td></tr></tbody></table><p></p>',
    );
    syncEditorToHost();
  };

  const findRegexErr = useMemo(() => {
    if (!findRegex || !findQuery.trim()) return undefined;
    return compileSafeRegex(findQuery, findExact).error;
  }, [findQuery, findExact, findRegex]);

  useEffect(() => {
    if (mode !== 'clean') return;
    if (findRegexErr) {
      setFindCount(0);
      return;
    }
    const total = applyDomHighlights(
      cleanArticleRef.current,
      findQuery,
      { matchExact: findExact, useRegex: findRegex },
      findActive,
    );
    setFindCount(total);
  }, [mode, draftHtml, findQuery, findExact, findRegex, findActive, findRegexErr]);

  const canShowLayout = Boolean(payload.hasRawDocx || lazyDocxBase64);

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-sheet-bar">
        <div className="ufv-seg">
          <button
            className={`ufv-seg-btn ${mode === 'clean' ? 'ufv-seg-btn-active' : ''}`}
            onClick={() => setMode('clean')}
          >
            {t('word.cleanTab')}
          </button>
          {canEdit && (
            <button
              className={`ufv-seg-btn ${mode === 'edit' ? 'ufv-seg-btn-active' : ''}`}
              onClick={() => setMode('edit')}
            >
              {t('word.editTab')}
            </button>
          )}
          {canShowLayout && (
            <button
              className={`ufv-seg-btn ${mode === 'layout' ? 'ufv-seg-btn-active' : ''}`}
              onClick={() => setMode('layout')}
            >
              {t('word.layoutTab')}
            </button>
          )}
        </div>

        {mode === 'edit' && canEdit && (
          <>
            <span className="ufv-divider" />
            <button className="ufv-btn ufv-btn-ghost" title={t('word.boldTitle')} onClick={() => execFmt('bold')}>
              <strong>B</strong>
            </button>
            <button className="ufv-btn ufv-btn-ghost" title={t('word.italicTitle')} onClick={() => execFmt('italic')}>
              <em>I</em>
            </button>
            <button className="ufv-btn ufv-btn-ghost" title={t('word.underlineTitle')} onClick={() => execFmt('underline')}>
              <u>U</u>
            </button>
            <span className="ufv-divider" />
            <button className="ufv-btn ufv-btn-ghost" onClick={() => execFmt('formatBlock', 'H1')}>
              H1
            </button>
            <button className="ufv-btn ufv-btn-ghost" onClick={() => execFmt('formatBlock', 'H2')}>
              H2
            </button>
            <button className="ufv-btn ufv-btn-ghost" onClick={() => execFmt('formatBlock', 'P')}>
              P
            </button>
            <span className="ufv-divider" />
            <button className="ufv-btn ufv-btn-ghost" onClick={() => execFmt('insertUnorderedList')}>
              • List
            </button>
            <button className="ufv-btn ufv-btn-ghost" onClick={insertTable}>
              {t('word.addTableBtn')}
            </button>
          </>
        )}
        {mode === 'clean' && (
          <>
            <span className="ufv-spacer" />
            <SearchBar
              bindCtrlF
              query={findQuery}
              onQueryChange={(q) => {
                setFindQuery(q);
                setFindActive(0);
              }}
              placeholder={t('search.wordPlaceholder')}
              matchExact={findExact}
              onToggleExact={() => setFindExact((v) => !v)}
              useRegex={findRegex}
              onToggleRegex={() => setFindRegex((v) => !v)}
              matchCount={findQuery.trim() ? findCount : undefined}
              activeMatch={findCount > 0 ? findActive % findCount : undefined}
              onPrev={() => setFindActive((i) => (findCount > 0 ? (i - 1 + findCount) % findCount : 0))}
              onNext={() => setFindActive((i) => (findCount > 0 ? (i + 1) % findCount : 0))}
              error={findRegexErr}
            />
          </>
        )}
      </div>

      {payload.hasRemoteResources && (
        <div className="ufv-banner">
          <span>{t('word.blockedRemote', { count: payload.remoteUrlsBlocked.length })}</span>
        </div>
      )}

      <div className="ufv-scroll-body">
        {mode === 'clean' && (
          <article ref={cleanArticleRef} className="ufv-doc-page" dangerouslySetInnerHTML={{ __html: draftHtml }} />
        )}

        {mode === 'edit' && (
          <div
            ref={editorRef}
            className="ufv-doc-page ufv-word-editable"
            contentEditable={canEdit}
            suppressContentEditableWarning
            onInput={syncEditorToHost}
          />
        )}

        {mode === 'layout' && (
          <div className="ufv-docx-layout-host">
            {layoutLoading && <div className="ufv-center-state">{t('word.loadingLayout')}</div>}
            {layoutError && <div className="ufv-error-box">{t('word.layoutError', { err: layoutError })}</div>}
            <div ref={layoutHostRef} />
          </div>
        )}
      </div>
    </div>
  );
}
