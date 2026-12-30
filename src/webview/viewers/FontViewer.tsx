// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import type { FontPayload } from '../../core/protocol';
import { foldVietnameseAccents } from '../../core/textSearch';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';

interface Props {
  payload: FontPayload;
}

export default function FontViewer({ payload }: Props) {
  const { t } = useI18n();
  const [sampleText, setSampleText] = useState(
    'The quick brown fox jumps over the lazy dog · Tiếng Việt: Ă Â Đ Ê Ô Ơ Ư 0123456789',
  );
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [glyphQuery, setGlyphQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    let addedFace: FontFace | null = null;
    setLoaded(false);
    setError(null);
    const face = new FontFace('ufv-preview-font', `url("${payload.fontUri}")`);
    face
      .load()
      .then((loadedFace) => {
        if (cancelled) return;
        addedFace = loadedFace;
        document.fonts.add(loadedFace);
        setLoaded(true);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
      if (addedFace) {
        document.fonts.delete(addedFace);
      }
    };
  }, [payload.fontUri]);

  const metaEntries = Object.entries(payload.meta);

  const filteredGlyphs = useMemo(() => {
    const q = glyphQuery.trim();
    if (!q) return payload.glyphs;
    const folded = foldVietnameseAccents(q);
    const upper = q.toUpperCase();
    return payload.glyphs.filter((ch) => {
      const hex = `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
      return ch === q || foldVietnameseAccents(ch).includes(folded) || hex.includes(upper);
    });
  }, [payload.glyphs, glyphQuery]);

  return (
    <div className="ufv-split-right">
      <main className="ufv-preview-pane">
        <div className="ufv-sheet-bar">
          <strong>{payload.familyName}</strong>
          <div className="ufv-spacer" />
          <input
            className="ufv-input ufv-formula-input"
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            placeholder={t('font.samplePlaceholder')}
          />
        </div>

        <div className="ufv-preview-scroll">
          {error && <div className="ufv-error-box">{t('font.loadError', { err: error })}</div>}

          <div className={`ufv-font-samples ${loaded ? 'ufv-font-loaded' : ''}`}>
            {[14, 18, 24, 32, 48].map((sz) => (
              <div key={sz} className="ufv-font-row">
                <span className="ufv-meta-muted">{sz}px</span>
                <span className={`ufv-font-sz-${sz}`}>{sampleText}</span>
              </div>
            ))}
          </div>

          {payload.glyphs.length > 0 && (
            <div className="ufv-glyph-section">
              <div className="ufv-db-section-head">
                <h4>{t('font.glyphHeading', { count: filteredGlyphs.length })}</h4>
                <SearchBar
                  bindCtrlF
                  query={glyphQuery}
                  onQueryChange={setGlyphQuery}
                  placeholder={t('search.fontGlyphPlaceholder')}
                  matchCount={glyphQuery.trim() ? filteredGlyphs.length : undefined}
                />
              </div>
              <div className={`ufv-glyph-grid ${loaded ? 'ufv-font-loaded' : ''}`}>
                {filteredGlyphs.map((ch, idx) => (
                  <div key={idx} className="ufv-glyph-cell" title={`U+${ch.codePointAt(0)?.toString(16).toUpperCase()}`}>
                    {ch}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </main>

      <aside className="ufv-hex-inspector">
        <h4>{t('font.metaHeading')}</h4>
        <div className="ufv-kv"><span>{t('font.fileSize')}</span><span>{payload.fileSize.toLocaleString()} B</span></div>
        {metaEntries.map(([k, v]) => (
          <div key={k} className="ufv-kv">
            <span>{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </aside>
    </div>
  );
}
