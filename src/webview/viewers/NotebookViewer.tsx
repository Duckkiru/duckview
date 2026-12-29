// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import DOMPurify from 'dompurify';
import type { NotebookPayload } from '../../core/protocol';
import { useI18n } from '../i18n';

interface Props {
  payload: NotebookPayload;
}

export default function NotebookViewer({ payload }: Props) {
  const { t } = useI18n();
  return (
    <div className="ufv-doc-container">
      <div className="ufv-sheet-bar">
        <span className="ufv-badge">{t('nb.kernelBadge', { kernel: payload.kernel })}</span>
        <span className="ufv-meta-muted">{t('nb.cellsCount', { count: payload.cells.length })}</span>
      </div>

      <div className="ufv-nb-list">
        {payload.cells.map((cell, idx) => (
          <div key={idx} className={`ufv-nb-cell ufv-nb-${cell.cellType}`}>
            <div className="ufv-nb-gutter">
              {cell.cellType === 'code' ? `[${cell.executionCount ?? ' '}]` : cell.cellType === 'markdown' ? 'MD' : 'RAW'}
            </div>
            <div className="ufv-nb-content">
              <pre className={cell.cellType === 'code' ? 'ufv-nb-code' : 'ufv-nb-md'}>{cell.source}</pre>

              {cell.outputs.length > 0 && (
                <div className="ufv-nb-outputs">
                  {cell.outputs.map((out, oIdx) => {
                    if (out.kind === 'image') {
                      return <img key={oIdx} className="ufv-nb-img" src={out.content} alt="Notebook output" />;
                    }
                    if (out.kind === 'html') {
                      const clean = DOMPurify.sanitize(out.content, {
                        FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
                        FORBID_ATTR: ['onerror', 'onload', 'onclick'],
                      });
                      return (
                        <div
                          key={oIdx}
                          className="ufv-nb-html"
                          dangerouslySetInnerHTML={{ __html: clean }}
                        />
                      );
                    }
                    if (out.kind === 'error') {
                      return (
                        <pre key={oIdx} className="ufv-error-box">
                          {out.content}
                        </pre>
                      );
                    }
                    return (
                      <pre key={oIdx} className="ufv-nb-stdout">
                        {out.content}
                      </pre>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
