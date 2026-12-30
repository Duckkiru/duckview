// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import type { SvgPayload } from '../../core/protocol';
import { searchLinesInText } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';

interface Props {
  payload: SvgPayload;
  canEdit: boolean;
}

export default function SvgViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'preview' | 'raw'>('preview');
  const [xmlDraft, setXmlDraft] = useState(payload.rawXml);
  const [query, setQuery] = useState('');
  const [matchExact, setMatchExact] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [filterLines, setFilterLines] = useState(false);

  useEffect(() => {
    setXmlDraft(payload.rawXml);
    setQuery('');
  }, [payload]);

  useEffect(() => {
    if (canEdit) {
      setTab('raw');
    }
  }, [canEdit]);

  const search = useMemo(
    () => searchLinesInText(xmlDraft, query, { matchExact, useRegex }),
    [xmlDraft, query, matchExact, useRegex],
  );

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-sheet-bar">
        <button
          className={`ufv-btn ${tab === 'preview' ? 'ufv-btn-active' : ''}`}
          onClick={() => setTab('preview')}
        >
          {t('svg.safePreview')}
        </button>
        <button
          className={`ufv-btn ${tab === 'raw' ? 'ufv-btn-active' : ''}`}
          onClick={() => setTab('raw')}
        >
          {canEdit
            ? t('svg.editXml', { encoding: payload.encoding })
            : t('svg.rawXml', { encoding: payload.encoding })}
        </button>
        {tab === 'raw' && !canEdit && (
          <>
            <span className="ufv-divider" />
            <SearchBar
              bindCtrlF
              query={query}
              onQueryChange={setQuery}
              matchExact={matchExact}
              onToggleExact={() => setMatchExact((v) => !v)}
              useRegex={useRegex}
              onToggleRegex={() => setUseRegex((v) => !v)}
              matchCount={query.trim() ? search.matchingLineIndices.length : undefined}
              error={search.error}
              trailing={
                <button
                  type="button"
                  className={`ufv-btn ufv-btn-ghost ${filterLines ? 'ufv-btn-active' : ''}`}
                  title={t('search.filterLinesTitle')}
                  onClick={() => setFilterLines((v) => !v)}
                >
                  {t('search.filterLinesBtn')}
                </button>
              }
            />
          </>
        )}
      </div>

      {tab === 'preview' ? (
        <div className="ufv-scroll-body">
          <div className="ufv-svg-stage">
            <img className="ufv-svg-img" src={payload.safeDataUri} alt="SVG Preview" />
          </div>
        </div>
      ) : canEdit ? (
        <textarea
          className="ufv-textarea-full"
          value={xmlDraft}
          onChange={(e) => {
            setXmlDraft(e.target.value);
            getVsCodeApi().postMessage({ type: 'updateTextContent', content: e.target.value });
          }}
        />
      ) : query.trim() ? (
        <div className="ufv-scroll-body">
          <div className="ufv-line-list">
            {(filterLines ? search.matchingLineIndices : search.lines.map((_, idx) => idx)).map((lineIdx) => (
              <div key={lineIdx} className="ufv-line-row">
                <span className="ufv-line-num">{lineIdx + 1}</span>
                <span className="ufv-line-text">
                  <HighlightText
                    text={search.lines[lineIdx]}
                    query={query}
                    matchExact={matchExact}
                    useRegex={useRegex}
                  />
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="ufv-scroll-body">
          <pre className="ufv-code-pre">{payload.rawXml}</pre>
        </div>
      )}
    </div>
  );
}
