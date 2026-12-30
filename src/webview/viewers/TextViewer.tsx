// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { TextPayload } from '../../core/protocol';
import { searchLinesInText } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';

interface Props {
  payload: TextPayload;
  canEdit: boolean;
}

const ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'win1252', 'win1258', 'shiftjis', 'euc-jp', 'gbk', 'big5'];

export default function TextViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [editMode, setEditMode] = useState(false);
  const [draft, setDraft] = useState(payload.content);
  const [query, setQuery] = useState('');
  const [matchExact, setMatchExact] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [filterLines, setFilterLines] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const activeLineRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraft(payload.content);
    setQuery('');
    setActiveIdx(0);
  }, [payload]);

  useEffect(() => {
    setEditMode(Boolean(canEdit && !payload.truncated));
  }, [canEdit, payload.truncated]);

  const search = useMemo(
    () => searchLinesInText(draft, query, { matchExact, useRegex }),
    [draft, query, matchExact, useRegex],
  );

  const activeLineIndex =
    search.matchingLineIndices.length > 0
      ? search.matchingLineIndices[activeIdx % search.matchingLineIndices.length]
      : -1;

  useEffect(() => {
    if (query.trim() && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [activeLineIndex, query]);

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-sheet-bar">
        <span className="ufv-badge">{t('text.linesBadge', { count: payload.lineCount })}</span>
        <label>
          {t('text.encodingLabel')}{' '}
          <select
            className="ufv-select"
            value={payload.encoding}
            onChange={(e) =>
              getVsCodeApi().postMessage({
                type: 'requestReload',
                forceEncoding: e.target.value,
              })
            }
          >
            {ENCODINGS.map((enc) => (
              <option key={enc} value={enc}>
                {enc}
              </option>
            ))}
          </select>
        </label>
        {canEdit && !payload.truncated && (
          <button
            className={`ufv-btn ${editMode ? 'ufv-btn-active' : ''}`}
            onClick={() => setEditMode((v) => !v)}
          >
            {editMode ? t('text.viewMode') : t('text.editText')}
          </button>
        )}
        <span className="ufv-divider" />
        <SearchBar
          bindCtrlF
          query={query}
          onQueryChange={(q) => {
            setQuery(q);
            setActiveIdx(0);
          }}
          matchExact={matchExact}
          onToggleExact={() => setMatchExact((v) => !v)}
          useRegex={useRegex}
          onToggleRegex={() => setUseRegex((v) => !v)}
          matchCount={query.trim() ? search.matchingLineIndices.length : undefined}
          activeMatch={
            search.matchingLineIndices.length > 0
              ? activeIdx % search.matchingLineIndices.length
              : undefined
          }
          onPrev={() =>
            setActiveIdx((i) =>
              search.matchingLineIndices.length > 0
                ? (i - 1 + search.matchingLineIndices.length) % search.matchingLineIndices.length
                : 0,
            )
          }
          onNext={() =>
            setActiveIdx((i) =>
              search.matchingLineIndices.length > 0
                ? (i + 1) % search.matchingLineIndices.length
                : 0,
            )
          }
          error={search.error}
          trailing={
            !editMode && (
              <button
                type="button"
                className={`ufv-btn ufv-btn-ghost ${filterLines ? 'ufv-btn-active' : ''}`}
                title={t('search.filterLinesTitle')}
                onClick={() => setFilterLines((v) => !v)}
              >
                {t('search.filterLinesBtn')}
              </button>
            )
          }
        />
      </div>

      {editMode && canEdit ? (
        <textarea
          className="ufv-textarea-full"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            getVsCodeApi().postMessage({ type: 'updateTextContent', content: e.target.value });
          }}
        />
      ) : query.trim() ? (
        <div className="ufv-scroll-body">
          <div className="ufv-line-list">
            {(filterLines ? search.matchingLineIndices : search.lines.map((_, idx) => idx)).map((lineIdx) => {
              const isActive = lineIdx === activeLineIndex;
              return (
                <div
                  key={lineIdx}
                  ref={isActive ? activeLineRef : undefined}
                  className="ufv-line-row"
                >
                  <span className="ufv-line-num">{lineIdx + 1}</span>
                  <span className="ufv-line-text">
                    <HighlightText
                      text={search.lines[lineIdx]}
                      query={query}
                      matchExact={matchExact}
                      useRegex={useRegex}
                      activeMatchIndex={isActive ? 0 : -1}
                    />
                  </span>
                </div>
              );
            })}
            {search.matchingLineIndices.length === 0 && (
              <div className="ufv-center-state">
                <span>{t('sheet.filterNoMatches', { query: query.trim() })}</span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="ufv-scroll-body">
          <pre className="ufv-code-pre">{draft}</pre>
        </div>
      )}
    </div>
  );
}
