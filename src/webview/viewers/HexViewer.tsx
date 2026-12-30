// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { HexChunkData, HexPayload } from '../../core/protocol';
import { compileSmartMatcher } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { Icon } from '../components/Icons';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: HexPayload;
  canEdit: boolean;
}

const CHUNK_LEN = 16 * 1024;

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export default function HexViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [chunk, setChunk] = useState<HexChunkData>(payload.initialChunk);
  const [jumpInput, setJumpInput] = useState('0x0');
  const [selectedLocalIdx, setSelectedLocalIdx] = useState(0);
  const [tab, setTab] = useState<'hex' | 'strings'>('hex');
  const [editMode, setEditMode] = useState(false);
  const [hexByteInput, setHexByteInput] = useState('');
  const [patchedBytes, setPatchedBytes] = useState<Map<number, number>>(new Map());
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMode, setSearchMode] = useState<'text' | 'hex'>('text');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchMatches, setSearchMatches] = useState<number[]>([]);
  const [matchLength, setMatchLength] = useState(0);
  const [matchIdx, setMatchIdx] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [pendingSelectOffset, setPendingSelectOffset] = useState<number | null>(null);
  const [stringsQuery, setStringsQuery] = useState('');
  const [stringsExact, setStringsExact] = useState(false);
  const [stringsRegex, setStringsRegex] = useState(false);
  const hexSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && tab === 'hex') {
        e.preventDefault();
        hexSearchInputRef.current?.focus();
        hexSearchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);

  useEffect(() => {
    setChunk(payload.initialChunk);
    setSelectedLocalIdx(0);
    setPatchedBytes(new Map());
  }, [payload]);

  useEffect(() => {
    setEditMode(canEdit);
  }, [canEdit]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'hexChunk') {
        setChunk(msg.chunk);
        setSelectedLocalIdx((prev) => {
          if (pendingSelectOffset !== null && pendingSelectOffset >= msg.chunk.offset) {
            return Math.max(0, pendingSelectOffset - msg.chunk.offset);
          }
          return prev === 0 ? 0 : 0;
        });
        setPendingSelectOffset(null);
      } else if (msg.type === 'hexSearchResult') {
        setSearching(false);
        if (msg.error) {
          setSearchError(msg.error);
          setSearchMatches([]);
        } else {
          setSearchError(null);
          setSearchMatches(msg.matches);
          setMatchLength(msg.patternLength);
          setMatchIdx(0);
          if (msg.matches.length > 0) {
            const first = msg.matches[0];
            setPendingSelectOffset(first);
            const aligned = Math.floor(first / 16) * 16;
            getVsCodeApi().postMessage({
              type: 'requestHexChunk',
              requestId: `hex-match-${first}-${Date.now()}`,
              offset: aligned,
              length: CHUNK_LEN,
            });
          }
        }
      } else if (msg.type === 'saved') {
        setPatchedBytes(new Map());
      }
    });
  }, [pendingSelectOffset]);

  const bytes = useMemo(() => {
    const raw = base64ToBytes(chunk.bytesBase64);
    if (patchedBytes.size === 0) return raw;
    const copy = new Uint8Array(raw);
    for (const [absOff, b] of patchedBytes.entries()) {
      const local = absOff - chunk.offset;
      if (local >= 0 && local < copy.length) copy[local] = b;
    }
    return copy;
  }, [chunk.bytesBase64, chunk.offset, patchedBytes]);

  useEffect(() => {
    if (selectedLocalIdx < bytes.length) {
      setHexByteInput(bytes[selectedLocalIdx].toString(16).padStart(2, '0').toUpperCase());
    }
  }, [selectedLocalIdx, bytes]);

  const requestOffset = (nextOffset: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, payload.totalSize - 16), Math.floor(nextOffset / 16) * 16));
    getVsCodeApi().postMessage({
      type: 'requestHexChunk',
      requestId: `hex-${clamped}-${Date.now()}`,
      offset: clamped,
      length: CHUNK_LEN,
    });
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim() || searching) return;
    setSearching(true);
    setSearchError(null);
    getVsCodeApi().postMessage({
      type: 'requestHexSearch',
      requestId: `hex-find-${Date.now()}`,
      query: searchQuery.trim(),
      mode: searchMode,
      caseInsensitive: searchMode === 'text' && !searchCaseSensitive,
      startOffset: 0,
    });
  };

  const { filteredStrings, stringsError } = useMemo(() => {
    const trimmed = stringsQuery.trim();
    if (!trimmed) return { filteredStrings: payload.stringsSample, stringsError: undefined as string | undefined };
    const matcher = compileSmartMatcher(trimmed, { matchExact: stringsExact, useRegex: stringsRegex });
    if (matcher.error) return { filteredStrings: [], stringsError: matcher.error };
    return { filteredStrings: payload.stringsSample.filter((s) => matcher.test(s)), stringsError: undefined };
  }, [payload.stringsSample, stringsQuery, stringsExact, stringsRegex]);

  const activeMatchStart = searchMatches.length > 0 ? searchMatches[matchIdx] : -1;
  const activeMatchEnd = activeMatchStart >= 0 && matchLength > 0 ? activeMatchStart + matchLength : -1;

  const jumpToMatch = (nextIdx: number) => {
    if (searchMatches.length === 0) return;
    const wrapped = (nextIdx + searchMatches.length) % searchMatches.length;
    setMatchIdx(wrapped);
    const off = searchMatches[wrapped];
    setPendingSelectOffset(off);
    requestOffset(off);
  };

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = jumpInput.trim();
    const parsed = raw.startsWith('0x') || raw.startsWith('0X') ? parseInt(raw.slice(2), 16) : parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      requestOffset(parsed);
    }
  };

  const applySingleByteEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMode || !canEdit || selectedLocalIdx >= bytes.length) return;
    const val = parseInt(hexByteInput.trim(), 16);
    if (!Number.isFinite(val) || val < 0 || val > 255) return;
    const absOffset = chunk.offset + selectedLocalIdx;
    const nextMap = new Map(patchedBytes);
    nextMap.set(absOffset, val);
    setPatchedBytes(nextMap);
    getVsCodeApi().postMessage({ type: 'hexPatch', patches: [{ offset: absOffset, byte: val }] });
  };

  const rows = useMemo(() => {
    const list: Array<{ offsetHex: string; startIdx: number; slice: Uint8Array; ascii: string }> = [];
    for (let i = 0; i < bytes.length; i += 16) {
      const slice = bytes.subarray(i, Math.min(bytes.length, i + 16));
      const offsetHex = (chunk.offset + i).toString(16).padStart(8, '0').toUpperCase();
      let ascii = '';
      for (let j = 0; j < 16; j++) {
        if (j < slice.length) {
          const b = slice[j];
          ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
        } else {
          ascii += ' ';
        }
      }
      list.push({ offsetHex, startIdx: i, slice, ascii });
    }
    return list;
  }, [bytes, chunk.offset]);

  const inspector = useMemo(() => {
    if (bytes.length === 0 || selectedLocalIdx >= bytes.length) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const rem = bytes.length - selectedLocalIdx;
    return {
      offset: `0x${(chunk.offset + selectedLocalIdx).toString(16).toUpperCase()}`,
      uint8: view.getUint8(selectedLocalIdx),
      int8: view.getInt8(selectedLocalIdx),
      uint16LE: rem >= 2 ? view.getUint16(selectedLocalIdx, true) : '—',
      uint32LE: rem >= 4 ? view.getUint32(selectedLocalIdx, true) : '—',
      float32LE: rem >= 4 ? view.getFloat32(selectedLocalIdx, true).toPrecision(6) : '—',
    };
  }, [bytes, chunk.offset, selectedLocalIdx]);

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-sheet-bar">
        <button className={`ufv-btn ${tab === 'hex' ? 'ufv-btn-active' : ''}`} onClick={() => setTab('hex')}>
          {t('hex.tabHex')}
        </button>
        <button className={`ufv-btn ${tab === 'strings' ? 'ufv-btn-active' : ''}`} onClick={() => setTab('strings')}>
          {t('hex.tabStrings', { count: payload.stringsSample.length })}
        </button>
        {canEdit && (
          <button
            className={`ufv-btn ${editMode ? 'ufv-btn-danger' : ''}`}
            onClick={() => setEditMode((v) => !v)}
          >
            {editMode ? t('hex.editOn') : t('hex.editOff')}
          </button>
        )}
        <form onSubmit={handleJump}>
          <input
            className="ufv-input"
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder={t('hex.jumpPlaceholder')}
          />{' '}
          <button className="ufv-btn" type="submit">
            {t('hex.jumpBtn')}
          </button>
        </form>
        <button
          className="ufv-btn"
          disabled={chunk.offset <= 0}
          onClick={() => requestOffset(Math.max(0, chunk.offset - CHUNK_LEN))}
        >
          {t('hex.prev16')}
        </button>
        <button
          className="ufv-btn"
          disabled={chunk.offset + CHUNK_LEN >= payload.totalSize}
          onClick={() => requestOffset(chunk.offset + CHUNK_LEN)}
        >
          {t('hex.next16')}
        </button>
        <span className="ufv-badge">
          Offset 0x{chunk.offset.toString(16).toUpperCase()} / {payload.totalSize.toLocaleString()} B
        </span>
      </div>

      {tab === 'hex' && (
        <div className="ufv-sheet-bar">
          <form className="ufv-pw-form" onSubmit={handleSearch}>
            <select
              className="ufv-select"
              value={searchMode}
              onChange={(e) => setSearchMode(e.target.value as 'text' | 'hex')}
            >
              <option value="text">Text</option>
              <option value="hex">Hex</option>
            </select>
            <div className="ufv-search-wrap">
              <input
                ref={hexSearchInputRef}
                className="ufv-input ufv-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    setSearchMatches([]);
                    setMatchLength(0);
                    setSearchError(null);
                  }
                }}
                placeholder={searchMode === 'hex' ? t('hex.searchPlaceholderHex') : t('hex.searchPlaceholderText')}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="ufv-search-clear"
                  title={t('sheet.filterClearTitle')}
                  onClick={() => {
                    setSearchQuery('');
                    setSearchMatches([]);
                    setMatchLength(0);
                    setSearchError(null);
                  }}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
            {searchMode === 'text' && (
              <button
                type="button"
                className={`ufv-btn ufv-btn-ghost ${searchCaseSensitive ? 'ufv-btn-active' : ''}`}
                title={t('search.hexCaseTitle')}
                onClick={() => setSearchCaseSensitive((v) => !v)}
              >
                Aa
              </button>
            )}
            <button className="ufv-btn ufv-btn-primary" type="submit" disabled={searching}>
              {searching ? t('common.searching') : t('common.search')}
            </button>
          </form>
          {searchMatches.length > 0 && (
            <>
              <span className="ufv-meta-muted">
                {t('hex.matchSummary', {
                  idx: matchIdx + 1,
                  total: searchMatches.length,
                  offset: searchMatches[matchIdx].toString(16).toUpperCase(),
                })}
              </span>
              <button className="ufv-btn ufv-btn-ghost" onClick={() => jumpToMatch(matchIdx - 1)}>
                ‹
              </button>
              <button className="ufv-btn ufv-btn-ghost" onClick={() => jumpToMatch(matchIdx + 1)}>
                ›
              </button>
            </>
          )}
          {searchError && <span className="ufv-field-error">{searchError}</span>}
        </div>
      )}

      {tab === 'strings' ? (
        <div className="ufv-db-browse">
          <div className="ufv-sheet-bar">
            <SearchBar
              bindCtrlF
              query={stringsQuery}
              onQueryChange={setStringsQuery}
              placeholder={t('search.stringsPlaceholder')}
              matchExact={stringsExact}
              onToggleExact={() => setStringsExact((v) => !v)}
              useRegex={stringsRegex}
              onToggleRegex={() => setStringsRegex((v) => !v)}
              matchCount={stringsQuery.trim() ? filteredStrings.length : undefined}
              error={stringsError}
            />
          </div>
          <div className="ufv-scroll-body">
            <pre className="ufv-code-pre">
              {filteredStrings.length > 0 ? (
                <HighlightText
                  text={filteredStrings.join('\n')}
                  query={stringsQuery}
                  matchExact={stringsExact}
                  useRegex={stringsRegex}
                />
              ) : (
                t('hex.noStrings')
              )}
            </pre>
          </div>
        </div>
      ) : (
        <div className="ufv-hex-layout">
          <div className="ufv-hex-dump">
            {rows.map((r) => (
              <div key={r.offsetHex} className="ufv-hex-row">
                <span className="ufv-hex-offset">{r.offsetHex}</span>
                <span>
                  {Array.from(r.slice).map((b, j) => {
                    const localIdx = r.startIdx + j;
                    const absOff = chunk.offset + localIdx;
                    const isSel = localIdx === selectedLocalIdx;
                    const isDirty = patchedBytes.has(absOff);
                    const isMatchByte = activeMatchStart >= 0 && absOff >= activeMatchStart && absOff < activeMatchEnd;
                    return (
                      <span
                        key={j}
                        className={`ufv-hex-byte ${isSel ? 'ufv-hex-byte-selected' : ''} ${isDirty ? 'ufv-hex-byte-dirty' : ''} ${isMatchByte && !isSel ? 'ufv-hex-byte-match' : ''}`}
                        onClick={() => setSelectedLocalIdx(localIdx)}
                      >
                        {b.toString(16).padStart(2, '0').toUpperCase()}
                        {j === 7 ? '  ' : ' '}
                      </span>
                    );
                  })}
                </span>
                <span>{r.ascii}</span>
              </div>
            ))}
          </div>

          <aside className="ufv-hex-inspector">
            <h4>{t('hex.inspectorHeading')}</h4>
            {inspector ? (
              <>
                <div className="ufv-kv"><span>Offset</span><span>{inspector.offset}</span></div>
                <div className="ufv-kv"><span>uint8</span><span>{inspector.uint8}</span></div>
                <div className="ufv-kv"><span>int8</span><span>{inspector.int8}</span></div>
                <div className="ufv-kv"><span>uint16 LE</span><span>{inspector.uint16LE}</span></div>
                <div className="ufv-kv"><span>uint32 LE</span><span>{inspector.uint32LE}</span></div>
                <div className="ufv-kv"><span>float32 LE</span><span>{inspector.float32LE}</span></div>

                {editMode && canEdit && (
                  <form onSubmit={applySingleByteEdit}>
                    <h4>{t('hex.patchHeading', { offset: inspector.offset })}</h4>
                    <input
                      className="ufv-input"
                      maxLength={2}
                      value={hexByteInput}
                      onChange={(e) => setHexByteInput(e.target.value)}
                      placeholder="00..FF"
                    />{' '}
                    <button className="ufv-btn ufv-btn-primary" type="submit">
                      {t('hex.patchBtn')}
                    </button>
                  </form>
                )}
              </>
            ) : (
              <p>{t('hex.emptyFile')}</p>
            )}
            <h4>{t('hex.telemetryHeading')}</h4>
            <div className="ufv-kv">
              <span>{t('hex.entropyLabel')}</span>
              <span>{payload.entropy ?? '—'} / 8.0</span>
            </div>
            <div className="ufv-kv">
              <span>{t('hex.totalSize')}</span>
              <span>{payload.totalSize.toLocaleString()} B</span>
            </div>
            {patchedBytes.size > 0 && (
              <div className="ufv-kv">
                <span>{t('hex.pendingPatches')}</span>
                <span>{t('hex.pendingPatchesVal', { count: patchedBytes.size })}</span>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
