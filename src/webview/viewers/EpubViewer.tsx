// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import type { EpubPayload } from '../../core/protocol';
import { useI18n } from '../i18n';

interface Props {
  payload: EpubPayload;
}

export default function EpubViewer({ payload }: Props) {
  const { t } = useI18n();
  const [chapterIdx, setChapterIdx] = useState(0);
  const [fontSize, setFontSize] = useState(15);
  const chapter = payload.chapters[chapterIdx];

  useEffect(() => {
    setChapterIdx(0);
  }, [payload]);

  const sanitizedChapter = useMemo(() => {
    if (!chapter) return '';
    return DOMPurify.sanitize(chapter.sanitizedHtml, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'srcset'],
      ALLOW_UNKNOWN_PROTOCOLS: false,
    });
  }, [chapter]);

  // Sandboxed iframe srcDoc (allow-same-origin ONLY, NO allow-scripts!)
  const srcDoc = useMemo(() => {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      body { font-family: Georgia, "Times New Roman", serif; font-size: ${fontSize}px; line-height: 1.75; margin: 28px auto; max-width: 720px; padding: 0 24px; color: #1f2328; background: #ffffff; }
      img { max-width: 100%; height: auto; }
      h1, h2, h3 { line-height: 1.3; }
    </style></head><body>${sanitizedChapter}</body></html>`;
  }, [sanitizedChapter, fontSize]);

  return (
    <div className="ufv-pres-layout">
      <aside className="ufv-pres-sidebar">
        <div className="ufv-card-head">
          <div className="ufv-title">{payload.title}</div>
          {payload.author && <div className="ufv-meta-muted">{payload.author}</div>}
        </div>
        <div className="ufv-meta-muted">{t('epub.chaptersHeading', { count: payload.chapters.length })}</div>
        {payload.chapters.map((ch, idx) => (
          <button
            key={`${ch.index}-${idx}`}
            className={`ufv-slide-thumb ${idx === chapterIdx ? 'ufv-slide-thumb-active' : ''}`}
            onClick={() => setChapterIdx(idx)}
          >
            <strong>#{ch.index}</strong> {ch.title.slice(0, 42)}
          </button>
        ))}
      </aside>

      <main className="ufv-epub-main">
        <div className="ufv-sheet-bar">
          <button className="ufv-btn ufv-btn-ghost" disabled={chapterIdx <= 0} onClick={() => setChapterIdx((i) => i - 1)}>
            ‹ {t('common.prev')}
          </button>
          <span className="ufv-meta-muted">
            {chapter ? `${chapter.index} / ${payload.chapters.length} — ${chapter.title}` : t('epub.empty')}
          </span>
          <button
            className="ufv-btn ufv-btn-ghost"
            disabled={chapterIdx >= payload.chapters.length - 1}
            onClick={() => setChapterIdx((i) => i + 1)}
          >
            {t('common.next')} ›
          </button>
          <div className="ufv-spacer" />
          <button className="ufv-btn ufv-btn-ghost" onClick={() => setFontSize((s) => Math.max(12, s - 1))}>
            A−
          </button>
          <span className="ufv-meta-muted">{fontSize}px</span>
          <button className="ufv-btn ufv-btn-ghost" onClick={() => setFontSize((s) => Math.min(24, s + 1))}>
            A+
          </button>
          <span className="ufv-badge">{t('epub.sandboxBadge')}</span>
        </div>

        {chapter ? (
          <iframe
            className="ufv-epub-frame"
            title={chapter.title}
            sandbox="allow-same-origin"
            srcDoc={srcDoc}
          />
        ) : (
          <div className="ufv-center-state">{t('epub.noChapters')}</div>
        )}
      </main>
    </div>
  );
}
