// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useRef, useState } from 'react';
import type { PdfPayload } from '../../core/protocol';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: PdfPayload;
  canEdit: boolean;
}

export default function PdfViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<{
    destroy: () => Promise<void>;
    numPages: number;
    getPage: (n: number) => Promise<unknown>;
  } | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.25);
  const [error, setError] = useState<string | null>(null);
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [passwordWrong, setPasswordWrong] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const passwordCallbackRef = useRef<((pw: string) => void) | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: { promise: Promise<unknown>; destroy: () => Promise<void> } | null = null;

    const cleanupPdf = () => {
      const doc = pdfDocRef.current;
      pdfDocRef.current = null;
      if (doc) void doc.destroy();
      if (loadingTask) void loadingTask.destroy();
    };

    const unsubDispose = onHostMessage((msg) => {
      if (msg.type === 'dispose') cleanupPdf();
    });

    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        const workerMeta = document.querySelector('meta[name="ufv-pdf-worker"]')?.getAttribute('content');
        if (workerMeta) {
          pdfjs.GlobalWorkerOptions.workerSrc = workerMeta;
        }

        let source: Record<string, unknown>;
        if (payload.pdfBase64) {
          const bin = atob(payload.pdfBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          source = { data: bytes };
        } else if (payload.pdfWebviewUri) {
          source = { url: payload.pdfWebviewUri };
        } else {
          setError(t('pdf.sourceUnavailable'));
          return;
        }

        const task = pdfjs.getDocument({
          ...source,
          isEvalSupported: false,
          enableXfa: false,
          disableAutoFetch: true,
        } as Parameters<typeof pdfjs.getDocument>[0]);
        task.onPassword = (updatePassword: (password: string) => void, reason: number) => {
          passwordCallbackRef.current = updatePassword;
          setPasswordNeeded(true);
          setPasswordWrong(reason === 2); // PasswordResponses.INCORRECT_PASSWORD === 2
        };
        loadingTask = task as unknown as { promise: Promise<unknown>; destroy: () => Promise<void> };

        const doc = (await task.promise) as unknown as {
          destroy: () => Promise<void>;
          numPages: number;
          getPage: (n: number) => Promise<unknown>;
        };
        if (cancelled) {
          await doc.destroy();
          return;
        }
        pdfDocRef.current = doc;
        passwordCallbackRef.current = null;
        setPasswordNeeded(false);
        setPasswordWrong(false);
        setNumPages(doc.numPages);
        setPageNum((prev) => Math.min(Math.max(1, prev), doc.numPages));
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      unsubDispose();
      cleanupPdf();
    };
  }, [payload]);

  useEffect(() => {
    let cancelled = false;
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages === 0) return;

    (async () => {
      try {
        const page = (await doc.getPage(pageNum)) as {
          getViewport: (o: { scale: number }) => { width: number; height: number };
          render: (o: {
            canvasContext: CanvasRenderingContext2D;
            viewport: unknown;
            canvas: HTMLCanvasElement;
          }) => { promise: Promise<void> };
        };
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pageNum, numPages, scale]);

  const sendPdfEdit = (
    op: 'rotate' | 'delete' | 'move' | 'annotate' | 'extract',
    extra?: { deltaDegrees?: 90 | -90 | 180; toIndex?: number; text?: string },
  ) => {
    getVsCodeApi().postMessage({
      type: 'pdfEdit',
      op,
      pageIndex: pageNum - 1,
      ...extra,
    });
  };

  const submitPdfPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordCallbackRef.current || !passwordInput) return;
    const pw = passwordInput;
    setPasswordInput(''); // Clear from state immediately
    passwordCallbackRef.current(pw);
  };

  if (passwordNeeded) {
    return (
      <div className="ufv-center-state">
        <div className="ufv-info-card ufv-pw-card">
          <h3>{t('pdf.pwHeading')}</h3>
          <p className="ufv-meta-muted">{t('pdf.pwNote')}</p>
          {passwordWrong && <div className="ufv-error-box">{t('pdf.pwWrong')}</div>}
          <form className="ufv-pw-form" onSubmit={submitPdfPassword}>
            <input
              type="password"
              className="ufv-input ufv-formula-input"
              autoFocus
              placeholder={t('pdf.pwPlaceholder')}
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
            />
            <button type="submit" className="ufv-btn ufv-btn-primary">
              {t('pdf.pwSubmit')}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="ufv-center-state">
        <div className="ufv-error-box">{t('pdf.renderError', { err: error })}</div>
      </div>
    );
  }

  const canModifyPdf =
    canEdit &&
    numPages > 0 &&
    (Boolean(payload.pdfBase64) || (Boolean(payload.pdfWebviewUri) && payload.fileSize <= 25 * 1024 * 1024));

  return (
    <div>
      <div className="ufv-sheet-bar">
        <button className="ufv-btn" disabled={pageNum <= 1} onClick={() => setPageNum((p) => p - 1)}>
          {t('common.prev')}
        </button>
        <span className="ufv-badge">
          {t('pdf.pageBadge', { page: pageNum, total: numPages || '…' })}
        </span>
        <button className="ufv-btn" disabled={pageNum >= numPages} onClick={() => setPageNum((p) => p + 1)}>
          {t('common.next')}
        </button>
        <button className="ufv-btn" onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}>
          -
        </button>
        <span className="ufv-badge">{Math.round(scale * 100)}%</span>
        <button className="ufv-btn" onClick={() => setScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))))}>
          +
        </button>

        {canModifyPdf && (
          <>
            <span className="ufv-badge">|</span>
            <button className="ufv-btn" onClick={() => sendPdfEdit('rotate', { deltaDegrees: 90 })}>
              {t('pdf.rotateBtn')}
            </button>
            <button
              className="ufv-btn"
              disabled={pageNum <= 1}
              onClick={() => sendPdfEdit('move', { toIndex: pageNum - 2 })}
            >
              {t('pdf.moveLeftBtn')}
            </button>
            <button
              className="ufv-btn"
              disabled={pageNum >= numPages}
              onClick={() => sendPdfEdit('move', { toIndex: pageNum })}
            >
              {t('pdf.moveRightBtn')}
            </button>
            <button
              className="ufv-btn"
              onClick={() => {
                const text = window.prompt(t('pdf.notePrompt'));
                if (text) sendPdfEdit('annotate', { text });
              }}
            >
              {t('pdf.noteBtn')}
            </button>
            <button className="ufv-btn" onClick={() => sendPdfEdit('extract')}>
              {t('pdf.extractBtn')}
            </button>
            <button
              className="ufv-btn ufv-btn-danger"
              disabled={numPages <= 1}
              onClick={() => {
                if (window.confirm(t('pdf.deleteConfirm', { page: pageNum }))) sendPdfEdit('delete');
              }}
            >
              {t('pdf.deleteBtn')}
            </button>
          </>
        )}
        <span className="ufv-badge">{t('pdf.securityBadge')}</span>
      </div>
      <div className="ufv-pdf-canvas-wrap">
        <canvas ref={canvasRef} className="ufv-pdf-canvas" />
      </div>
    </div>
  );
}
