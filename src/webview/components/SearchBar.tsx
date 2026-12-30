// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './Icons';
import { useI18n } from '../i18n';

interface SearchBarProps {
  query: string;
  onQueryChange: (next: string) => void;
  placeholder?: string;
  matchExact?: boolean;
  onToggleExact?: () => void;
  useRegex?: boolean;
  onToggleRegex?: () => void;
  /** Total match count (undefined = hide counter) */
  matchCount?: number;
  /** 0-based active match index when navigating */
  activeMatch?: number;
  onPrev?: () => void;
  onNext?: () => void;
  error?: string;
  /** Bind Ctrl+F globally to focus this search bar */
  bindCtrlF?: boolean;
  /** Optional compact size for sidebars */
  compact?: boolean;
  /** Optional leading slot (e.g. column selector) */
  leading?: ReactNode;
  /** Optional trailing slot (e.g. Filter Lines toggle) */
  trailing?: ReactNode;
}

export function SearchBar({
  query,
  onQueryChange,
  placeholder,
  matchExact,
  onToggleExact,
  useRegex,
  onToggleRegex,
  matchCount,
  activeMatch,
  onPrev,
  onNext,
  error,
  bindCtrlF = false,
  compact = false,
  leading,
  trailing,
}: SearchBarProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!bindCtrlF) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bindCtrlF]);

  const hasQuery = query.trim().length > 0;

  return (
    <div className={`ufv-searchbar ${compact ? 'ufv-searchbar-compact' : ''}`}>
      {leading}

      <div className={`ufv-unified-searchbox ${compact ? 'ufv-unified-searchbox-full' : ''}`}>
        <input
          ref={inputRef}
          className="ufv-searchbox-input"
          value={query}
          placeholder={placeholder ?? t('search.placeholder')}
          title={t('search.smartHelpTitle')}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onQueryChange('');
              inputRef.current?.blur();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev?.();
              else onNext?.();
            }
          }}
        />
        {query && (
          <button
            type="button"
            className="ufv-searchbox-btn"
            title={t('sheet.filterClearTitle')}
            onClick={() => onQueryChange('')}
          >
            <Icon name="close" />
          </button>
        )}
        {onToggleExact && (
          <button
            type="button"
            className={`ufv-searchbox-btn ${matchExact ? 'ufv-searchbox-btn-active' : ''}`}
            title={t('sheet.filterExactTitle')}
            onClick={onToggleExact}
          >
            Aa
          </button>
        )}
        {onToggleRegex && (
          <button
            type="button"
            className={`ufv-searchbox-btn ${useRegex ? 'ufv-searchbox-btn-active' : ''}`}
            title={t('sheet.filterRegexTitle')}
            onClick={onToggleRegex}
          >
            .*
          </button>
        )}
      </div>

      {hasQuery && error && (
        <span className="ufv-field-error ufv-inline-icon">
          <Icon name="alert" />
          <span>{error}</span>
        </span>
      )}

      {hasQuery && !error && matchCount !== undefined && (
        <span className="ufv-badge">
          {activeMatch !== undefined && matchCount > 0
            ? `${activeMatch + 1} / ${matchCount}`
            : t('search.matchCount', { count: matchCount })}
        </span>
      )}

      {hasQuery && !error && onPrev && onNext && (matchCount ?? 0) > 0 && (
        <div className="ufv-seg ufv-nav-seg">
          <button
            type="button"
            className="ufv-seg-btn"
            title={t('search.prevMatchTitle')}
            onClick={onPrev}
          >
            ‹
          </button>
          <button
            type="button"
            className="ufv-seg-btn"
            title={t('search.nextMatchTitle')}
            onClick={onNext}
          >
            ›
          </button>
        </div>
      )}

      {trailing}
    </div>
  );
}
