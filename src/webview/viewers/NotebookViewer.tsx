// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import type { NotebookPayload } from '../../core/protocol';
import { compileSmartMatcher } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';

interface Props {
  payload: NotebookPayload;
}

export default function NotebookViewer({ payload }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [matchExact, setMatchExact] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [matchedOnly, setMatchedOnly] = useState(false);

  const { matchedIndices, searchError } = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return { matchedIndices: new Set<number>(), searchError: undefined as string | undefined };
    const matcher = compileSmartMatcher(trimmed, { matchExact, useRegex });
    if (matcher.error) return { matchedIndices: new Set<number>(), searchError: matcher.error };
    const set = new Set<number>();
    payload.cells.forEach((cell, idx) => {
      const outputText = cell.outputs
        .filter((o) => o.kind !== 'image')
        .map((o) => o.content)
        .join('\x1f');
      if (matcher.test(`${cell.source}\x1f${outputText}`)) {
        set.add(idx);
      }
    });
    return { matchedIndices: set, searchError: undefined };
  }, [payload.cells, query, matchExact, useRegex]);

  const visibleCells = useMemo(
    () =>
      payload.cells
        .map((cell, idx) => ({ cell, idx }))
        .filter(({ idx }) => !(query.trim() && matchedOnly && !searchError && !matchedIndices.has(idx))),
    [payload.cells, query, matchedOnly, searchError, matchedIndices],
  );

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-sheet-bar">
        <span className="ufv-badge">{t('nb.kernelBadge', { kernel: payload.kernel })}</span>
        <span className="ufv-meta-muted">{t('nb.cellsCount', { count: payload.cells.length })}</span>
        <span className="ufv-spacer" />
        <SearchBar
          bindCtrlF
          query={query}
          onQueryChange={setQuery}
          placeholder={t('search.notebookPlaceholder')}
          matchExact={matchExact}
          onToggleExact={() => setMatchExact((v) => !v)}
          useRegex={useRegex}
          onToggleRegex={() => setUseRegex((v) => !v)}
          matchCount={query.trim() ? matchedIndices.size : undefined}
          error={searchError}
          trailing={
            <button
              type="button"
              className={`ufv-btn ufv-btn-ghost ${matchedOnly ? 'ufv-btn-active' : ''}`}
              title={t('search.filterCellsTitle')}
              onClick={() => setMatchedOnly((v) => !v)}
            >
              {t('search.filterCellsBtn')}
            </button>
          }
        />
      </div>

      <div className="ufv-scroll-body">
        <div className="ufv-nb-list">
        {visibleCells.map(({ cell, idx }) => (
          <div key={idx} className={`ufv-nb-cell ufv-nb-${cell.cellType}`}>
            <div className="ufv-nb-gutter">
              {cell.cellType === 'code' ? `[${cell.executionCount ?? ' '}]` : cell.cellType === 'markdown' ? 'MD' : 'RAW'}
            </div>
            <div className="ufv-nb-content">
              <pre className={cell.cellType === 'code' ? 'ufv-nb-code' : 'ufv-nb-md'}>
                <HighlightText text={cell.source} query={query} matchExact={matchExact} useRegex={useRegex} />
              </pre>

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
                          <HighlightText text={out.content} query={query} matchExact={matchExact} useRegex={useRegex} />
                        </pre>
                      );
                    }
                    return (
                      <pre key={oIdx} className="ufv-nb-stdout">
                        <HighlightText text={out.content} query={query} matchExact={matchExact} useRegex={useRegex} />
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
    </div>
  );
}
