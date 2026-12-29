// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import type { WordPayload } from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: WordPayload;
  canEdit: boolean;
}

export default function WordViewer({ payload, canEdit }: Props) {
  const [mode, setMode] = useState<'clean' | 'edit' | 'layout'>('clean');
  const layoutHostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [lazyDocxBase64, setLazyDocxBase64] = useState<string | undefined>(payload.rawDocxBase64);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);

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
    return onHostMessage((msg) => {
      if (msg.type === 'docxLayoutBytes') {
        setLayoutLoading(false);
        if (msg.base64) {
          setLazyDocxBase64(msg.base64);
          setLayoutError(null);
        } else {
          setLayoutError(msg.error ?? 'Không tải được dữ liệu Layout gốc.');
        }
      }
    });
  }, []);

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

  const canShowLayout = Boolean(payload.hasRawDocx || lazyDocxBase64);

  return (
    <div>
      <div className="ufv-sheet-bar">
        <div className="ufv-seg">
          <button
            className={`ufv-seg-btn ${mode === 'clean' ? 'ufv-seg-btn-active' : ''}`}
            onClick={() => setMode('clean')}
          >
            Đọc sạch
          </button>
          {canEdit && (
            <button
              className={`ufv-seg-btn ${mode === 'edit' ? 'ufv-seg-btn-active' : ''}`}
              onClick={() => setMode('edit')}
            >
              Soạn thảo
            </button>
          )}
          {canShowLayout && (
            <button
              className={`ufv-seg-btn ${mode === 'layout' ? 'ufv-seg-btn-active' : ''}`}
              onClick={() => setMode('layout')}
            >
              Layout gốc
            </button>
          )}
        </div>

        {mode === 'edit' && canEdit && (
          <>
            <span className="ufv-divider" />
            <button className="ufv-btn ufv-btn-ghost" title="In đậm" onClick={() => execFmt('bold')}>
              <strong>B</strong>
            </button>
            <button className="ufv-btn ufv-btn-ghost" title="In nghiêng" onClick={() => execFmt('italic')}>
              <em>I</em>
            </button>
            <button className="ufv-btn ufv-btn-ghost" title="Gạch chân" onClick={() => execFmt('underline')}>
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
              + Bảng
            </button>
          </>
        )}
      </div>

      {payload.hasRemoteResources && (
        <div className="ufv-banner">
          <span>
            Blocked {payload.remoteUrlsBlocked.length} external resource(s) to prevent remote tracking pixels.
          </span>
        </div>
      )}

      {mode === 'clean' && (
        <article className="ufv-doc-page" dangerouslySetInnerHTML={{ __html: draftHtml }} />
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
          {layoutLoading && <div className="ufv-center-state">Đang nạp Layout gốc…</div>}
          {layoutError && <div className="ufv-error-box">Layout preview error: {layoutError}</div>}
          <div ref={layoutHostRef} />
        </div>
      )}
    </div>
  );
}
