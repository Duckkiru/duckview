// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import type { PresentationPayload, PresentationSlide } from '../../core/protocol';
import { compileSmartMatcher } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';

interface Props {
  payload: PresentationPayload;
  canEdit: boolean;
}

export default function PresentationViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [slides, setSlides] = useState<PresentationSlide[]>(payload.slides);
  const [selected, setSelected] = useState(0);
  const [editMode, setEditMode] = useState(false);
  const [presentMode, setPresentMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchExact, setSearchExact] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [hitCursor, setHitCursor] = useState(0);

  useEffect(() => {
    setSlides(payload.slides);
    setSelected(0);
    setSearchQuery('');
    setHitCursor(0);
  }, [payload]);

  useEffect(() => {
    setEditMode(canEdit);
  }, [canEdit]);

  const { matchedSlideIndices, searchError } = useMemo(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return { matchedSlideIndices: [] as number[], searchError: undefined as string | undefined };
    const matcher = compileSmartMatcher(trimmed, { matchExact: searchExact, useRegex: searchRegex });
    if (matcher.error) return { matchedSlideIndices: [], searchError: matcher.error };
    const hits: number[] = [];
    for (let i = 0; i < slides.length; i++) {
      const s = slides[i];
      const hay = `${s.title}\x1f${s.texts.join('\x1f')}\x1f${s.notes}`;
      if (matcher.test(hay)) hits.push(i);
    }
    return { matchedSlideIndices: hits, searchError: undefined };
  }, [slides, searchQuery, searchExact, searchRegex]);

  const matchedSlideSet = useMemo(() => new Set(matchedSlideIndices), [matchedSlideIndices]);

  useEffect(() => {
    if (!presentMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresentMode(false);
      else if (e.key === 'ArrowRight' || e.key === ' ') {
        setSelected((i) => Math.min(slides.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        setSelected((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [presentMode, slides.length]);

  const commitSlides = (next: PresentationSlide[], nextSelected = selected) => {
    const reindexed = next.map((s, idx) => ({ ...s, index: idx + 1 }));
    setSlides(reindexed);
    setSelected(Math.max(0, Math.min(reindexed.length - 1, nextSelected)));
    getVsCodeApi().postMessage({ type: 'updatePresentationSlides', slides: reindexed });
  };

  const slide = slides[selected];

  const updateCurrentSlide = (patch: Partial<PresentationSlide>) => {
    if (!slide || !canEdit) return;
    const next = slides.map((s, idx) => (idx === selected ? { ...s, ...patch } : s));
    commitSlides(next, selected);
  };

  const addSlide = () => {
    const inserted: PresentationSlide = {
      index: selected + 2,
      title: `Slide ${slides.length + 1}`,
      texts: [t('pres.newBullet')],
      notes: '',
      images: [],
    };
    const next = [...slides];
    next.splice(selected + 1, 0, inserted);
    commitSlides(next, selected + 1);
    setEditMode(true);
  };

  const duplicateSlide = () => {
    if (!slide) return;
    const copy: PresentationSlide = {
      ...slide,
      texts: [...slide.texts],
      images: slide.images.map((im) => ({ ...im })),
    };
    const next = [...slides];
    next.splice(selected + 1, 0, copy);
    commitSlides(next, selected + 1);
  };

  const deleteSlide = () => {
    if (slides.length <= 1) return;
    const next = slides.filter((_, idx) => idx !== selected);
    commitSlides(next, Math.max(0, selected - 1));
  };

  const moveSlide = (delta: -1 | 1) => {
    const target = selected + delta;
    if (target < 0 || target >= slides.length) return;
    const next = [...slides];
    const [item] = next.splice(selected, 1);
    next.splice(target, 0, item);
    commitSlides(next, target);
  };

  const handleImageUpload = (file: File | null) => {
    if (!file || !slide || !canEdit) return;
    if (file.size > 4 * 1024 * 1024) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        updateCurrentSlide({
          images: [...slide.images, { dataUri: reader.result, alt: file.name }],
        });
      }
    };
    reader.readAsDataURL(file);
  };

  if (presentMode && slide) {
    return (
      <div className="ufv-present-overlay">
        <div className="ufv-sheet-bar">
          <span className="ufv-badge">
            {t('pres.presentBadge', { idx: slide.index, total: slides.length })}
          </span>
          <div className="ufv-spacer" />
          <button className="ufv-btn" onClick={() => setSelected((i) => Math.max(0, i - 1))}>
            {t('common.prev')}
          </button>
          <button className="ufv-btn" onClick={() => setSelected((i) => Math.min(slides.length - 1, i + 1))}>
            {t('common.next')}
          </button>
          <button className="ufv-btn ufv-btn-primary" onClick={() => setPresentMode(false)}>
            {t('pres.exitPresent')}
          </button>
        </div>
        <div className="ufv-present-stage">
          <h1 className="ufv-present-title">{slide.title}</h1>
          <ul className="ufv-present-list">
            {slide.texts.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
          {slide.images.length > 0 && (
            <div className="ufv-slide-images">
              {slide.images.map((img, i) => (
                <img key={i} src={img.dataUri} alt={img.alt} />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="ufv-pres-layout">
      <aside className="ufv-pres-sidebar">
        <div className="ufv-sheet-bar">
          {canEdit && (
            <button className="ufv-btn ufv-btn-primary" onClick={addSlide}>
              {t('pres.addSlideBtn')}
            </button>
          )}
          {slides.length > 0 && (
            <button className="ufv-btn" onClick={() => setPresentMode(true)}>
              {t('pres.presentBtn')}
            </button>
          )}
        </div>
        {payload.libreOfficeAvailable && (
          <button
            className="ufv-btn"
            onClick={() => getVsCodeApi().postMessage({ type: 'requestLibreOfficeRender' })}
          >
            {t('pres.renderLibreOffice')}
          </button>
        )}
        <SearchBar
          compact
          bindCtrlF
          query={searchQuery}
          onQueryChange={(q) => {
            setSearchQuery(q);
            setHitCursor(0);
          }}
          placeholder={t('search.slidesPlaceholder')}
          matchExact={searchExact}
          onToggleExact={() => setSearchExact((v) => !v)}
          useRegex={searchRegex}
          onToggleRegex={() => setSearchRegex((v) => !v)}
          matchCount={searchQuery.trim() ? matchedSlideIndices.length : undefined}
          activeMatch={matchedSlideIndices.length > 0 ? hitCursor % matchedSlideIndices.length : undefined}
          error={searchError}
          onPrev={() => {
            if (matchedSlideIndices.length === 0) return;
            const next = (hitCursor - 1 + matchedSlideIndices.length) % matchedSlideIndices.length;
            setHitCursor(next);
            setSelected(matchedSlideIndices[next]);
          }}
          onNext={() => {
            if (matchedSlideIndices.length === 0) return;
            const next = (hitCursor + 1) % matchedSlideIndices.length;
            setHitCursor(next);
            setSelected(matchedSlideIndices[next]);
          }}
        />
        <div className="ufv-pres-sidebar-list">
          <p className="ufv-badge">{t('pres.slidesCount', { count: slides.length })}</p>
          {slides.map((s, idx) => {
            if (searchQuery.trim() && !searchError && !matchedSlideSet.has(idx)) return null;
            return (
              <button
                key={`${s.index}-${idx}`}
                className={`ufv-slide-thumb ${idx === selected ? 'ufv-slide-thumb-active' : ''}`}
                onClick={() => setSelected(idx)}
              >
                <strong>#{s.index}</strong>{' '}
                <HighlightText
                  text={s.title.slice(0, 48)}
                  query={searchQuery}
                  matchExact={searchExact}
                  useRegex={searchRegex}
                />
              </button>
            );
          })}
        </div>
      </aside>

      <main className="ufv-slide-stage">
        {!slide ? (
          <div className="ufv-center-state">
            <p>{t('pres.noSlides')}</p>
            {canEdit && (
              <button className="ufv-btn ufv-btn-primary" onClick={addSlide}>
                {t('pres.createFirstSlide')}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="ufv-sheet-bar">
              <button className="ufv-btn" disabled={selected <= 0} onClick={() => setSelected((i) => i - 1)}>
                {t('common.prev')}
              </button>
              <span className="ufv-badge">
                {t('pres.slideBadge', { idx: slide.index, total: slides.length })}
              </span>
              <button
                className="ufv-btn"
                disabled={selected >= slides.length - 1}
                onClick={() => setSelected((i) => i + 1)}
              >
                {t('common.next')}
              </button>
              {canEdit && (
                <>
                  <button
                    className={`ufv-btn ${editMode ? 'ufv-btn-active' : ''}`}
                    onClick={() => setEditMode((v) => !v)}
                  >
                    {editMode ? t('pres.doneEditing') : t('pres.editSlide')}
                  </button>
                  <button className="ufv-btn" onClick={duplicateSlide}>
                    {t('pres.duplicate')}
                  </button>
                  <button className="ufv-btn" disabled={selected <= 0} onClick={() => moveSlide(-1)}>
                    ↑
                  </button>
                  <button className="ufv-btn" disabled={selected >= slides.length - 1} onClick={() => moveSlide(1)}>
                    ↓
                  </button>
                  <button
                    className="ufv-btn ufv-btn-danger"
                    disabled={slides.length <= 1}
                    onClick={deleteSlide}
                  >
                    {t('pres.deleteSlide')}
                  </button>
                </>
              )}
            </div>

            {editMode && canEdit ? (
              <section className="ufv-slide-card">
                <label>
                  <strong>{t('pres.slideTitleLabel')}</strong>
                  <input
                    className="ufv-input ufv-formula-input"
                    value={slide.title}
                    onChange={(e) => updateCurrentSlide({ title: e.target.value })}
                  />
                </label>
                <p>
                  <strong>{t('pres.bulletsLabel')}</strong>
                </p>
                <textarea
                  className="ufv-textarea"
                  value={slide.texts.join('\n')}
                  onChange={(e) =>
                    updateCurrentSlide({
                      texts: e.target.value.split('\n').filter((l) => l.length > 0),
                    })
                  }
                />
                <p>
                  <strong>{t('pres.notesLabel')}</strong>
                </p>
                <textarea
                  className="ufv-textarea"
                  value={slide.notes}
                  onChange={(e) => updateCurrentSlide({ notes: e.target.value })}
                />
                <div className="ufv-sheet-bar">
                  <label className="ufv-btn">
                    {t('pres.addImageBtn')}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      hidden
                      onChange={(e) => handleImageUpload(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>
                {slide.images.length > 0 && (
                  <div className="ufv-slide-images">
                    {slide.images.map((img, i) => (
                      <div key={i}>
                        <img src={img.dataUri} alt={img.alt} />
                        <div>
                          <button
                            className="ufv-btn ufv-btn-danger"
                            onClick={() =>
                              updateCurrentSlide({
                                images: slide.images.filter((_, idx) => idx !== i),
                              })
                            }
                          >
                            {t('pres.removeImageBtn')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : (
              <>
                <section className="ufv-slide-card">
                  <h2>
                    <HighlightText text={slide.title} query={searchQuery} matchExact={searchExact} useRegex={searchRegex} />
                  </h2>
                  {slide.texts.length > 0 && (
                    <ul>
                      {slide.texts.map((txt, i) => (
                        <li key={i}>
                          <HighlightText text={txt} query={searchQuery} matchExact={searchExact} useRegex={searchRegex} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {slide.images.length > 0 && (
                    <div className="ufv-slide-images">
                      {slide.images.map((img, i) => (
                        <img key={i} src={img.dataUri} alt={img.alt} />
                      ))}
                    </div>
                  )}
                </section>
                {slide.notes && (
                  <section className="ufv-notes-box">
                    <strong>{t('pres.notesLabel')}</strong>
                    <div>
                      <HighlightText text={slide.notes} query={searchQuery} matchExact={searchExact} useRegex={searchRegex} />
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
