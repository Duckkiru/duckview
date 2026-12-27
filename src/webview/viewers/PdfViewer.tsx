// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState } from 'react';
import type { PdfPayload } from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: PdfPayload;
  canEdit: boolean;
}

export default function PdfViewer({ payload, canEdit }: Props) {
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
          setError('PDF source unavailable.');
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
          <h3>🔒 PDF được bảo vệ bằng mật khẩu</h3>
          <p className="ufv-meta-muted">
            Mật khẩu chỉ dùng tạm trong bộ nhớ để mở file PDF này và không bao giờ lưu lại.
          </p>
          {passwordWrong && <div className="ufv-error-box">Mật khẩu không đúng. Vui lòng thử lại.</div>}
          <form className="ufv-pw-form" onSubmit={submitPdfPassword}>
            <input
              type="password"
              className="ufv-input ufv-formula-input"
              autoFocus
              placeholder="Nhập mật khẩu PDF…"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
            />
            <button type="submit" className="ufv-btn ufv-btn-primary">
              Mở khóa PDF
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="ufv-center-state">
        <div className="ufv-error-box">PDF render error: {error}</div>
      </div>
    );
  }

  return (
    <div>
      <div className="ufv-sheet-bar">
        <button className="ufv-btn" disabled={pageNum <= 1} onClick={() => setPageNum((p) => p - 1)}>
          Prev
        </button>
        <span className="ufv-badge">
          Page {pageNum} / {numPages || '…'}
        </span>
        <button className="ufv-btn" disabled={pageNum >= numPages} onClick={() => setPageNum((p) => p + 1)}>
          Next
        </button>
        <button className="ufv-btn" onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}>
          -
        </button>
        <span className="ufv-badge">{Math.round(scale * 100)}%</span>
        <button className="ufv-btn" onClick={() => setScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))))}>
          +
        </button>

        {canEdit && Boolean(payload.pdfBase64) && numPages > 0 && (
          <>
            <span className="ufv-badge">|</span>
            <button className="ufv-btn" onClick={() => sendPdfEdit('rotate', { deltaDegrees: 90 })}>
              ↻ Rotate 90°
            </button>
            <button
              className="ufv-btn"
              disabled={pageNum <= 1}
              onClick={() => sendPdfEdit('move', { toIndex: pageNum - 2 })}
            >
              ← Move Left
            </button>
            <button
              className="ufv-btn"
              disabled={pageNum >= numPages}
              onClick={() => sendPdfEdit('move', { toIndex: pageNum })}
            >
              Move Right →
            </button>
            <button
              className="ufv-btn"
              onClick={() => {
                const text = window.prompt('Add red text note to top of this page:');
                if (text) sendPdfEdit('annotate', { text });
              }}
            >
              + Note
            </button>
            <button className="ufv-btn" onClick={() => sendPdfEdit('extract')}>
              Extract Page
            </button>
            <button
              className="ufv-btn ufv-btn-danger"
              disabled={numPages <= 1}
              onClick={() => {
                if (window.confirm(`Delete page ${pageNum}?`)) sendPdfEdit('delete');
              }}
            >
              Delete Page
            </button>
          </>
        )}
        <span className="ufv-badge">Scripting: OFF · XFA: OFF</span>
      </div>
      <div className="ufv-pdf-canvas-wrap">
        <canvas ref={canvasRef} className="ufv-pdf-canvas" />
      </div>
    </div>
  );
}
