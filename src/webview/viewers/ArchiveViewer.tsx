// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import type { ArchiveEntryInfo, ArchivePayload } from '../../core/protocol';
import { compileSmartMatcher, searchLinesInText } from '../../core/textSearch';
import { DialogModal, useDialogModal } from '../components/DialogModal';
import { HighlightText } from '../components/HighlightText';
import { Icon } from '../components/Icons';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: ArchivePayload;
  canEdit: boolean;
}

export default function ArchiveViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const { dialog, setDialog, closeDialog } = useDialogModal();
  const [entriesList, setEntriesList] = useState<ArchiveEntryInfo[]>(payload.entries);
  const [filter, setFilter] = useState('');
  const [filterExact, setFilterExact] = useState(false);
  const [filterRegex, setFilterRegex] = useState(false);
  const [previewQuery, setPreviewQuery] = useState('');
  const [previewFilterLines, setPreviewFilterLines] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [preview, setPreview] = useState<{
    entryPath: string;
    contentType: 'text' | 'image' | 'binary';
    content: string;
    truncated?: boolean;
    passwordRequired?: boolean;
    wrongPassword?: boolean;
  } | null>(null);

  useEffect(() => {
    setEntriesList(payload.entries);
    setSelectedPath(null);
    setPreview(null);
    setPasswordInput('');
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'archiveFilePreview') {
        setPreview({
          entryPath: msg.entryPath,
          contentType: msg.contentType,
          content: msg.content,
          truncated: msg.truncated,
          passwordRequired: msg.passwordRequired,
          wrongPassword: msg.wrongPassword,
        });
      } else if (msg.type === 'archiveUpdated') {
        setEntriesList(msg.entries);
        setSelectedPath(null);
        setPreview(null);
      }
    });
  }, []);

  const openEntry = (entryPath: string, password?: string) => {
    setSelectedPath(entryPath);
    setPreview(null);
    setPreviewQuery('');
    getVsCodeApi().postMessage({
      type: 'requestArchiveEntry',
      requestId: `${entryPath}-${Date.now()}`,
      entryPath,
      password,
    });
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPath || !passwordInput) return;
    const pw = passwordInput;
    setPasswordInput(''); // Clear immediately from React state
    openEntry(selectedPath, pw);
  };

  const { entries, filterError } = useMemo(() => {
    const trimmed = filter.trim();
    if (!trimmed) return { entries: entriesList, filterError: undefined as string | undefined };
    const matcher = compileSmartMatcher(trimmed, { matchExact: filterExact, useRegex: filterRegex });
    if (matcher.error) return { entries: [], filterError: matcher.error };
    return { entries: entriesList.filter((e) => matcher.test(e.path)), filterError: undefined };
  }, [entriesList, filter, filterExact, filterRegex]);

  const previewSearch = useMemo(() => {
    if (!preview || preview.contentType === 'image' || !previewQuery.trim()) return null;
    return searchLinesInText(preview.content, previewQuery);
  }, [preview, previewQuery]);

  return (
    <div className="ufv-split">
      <div className="ufv-list-pane">
        <div className="ufv-sheet-bar">
          <SearchBar
            compact
            bindCtrlF
            query={filter}
            onQueryChange={setFilter}
            placeholder={t('archive.filterPlaceholder')}
            matchExact={filterExact}
            onToggleExact={() => setFilterExact((v) => !v)}
            useRegex={filterRegex}
            onToggleRegex={() => setFilterRegex((v) => !v)}
            matchCount={filter.trim() ? entries.length : undefined}
            error={filterError}
          />
        </div>
        <div className="ufv-sheet-bar">
          <span className="ufv-badge">{entries.length}</span>
          {canEdit && (
            <button
              className="ufv-btn ufv-btn-primary"
              onClick={() => getVsCodeApi().postMessage({ type: 'archiveMutate', op: 'addFromDisk' })}
            >
              {t('archive.addFileBtn')}
            </button>
          )}
          <button
            className="ufv-btn"
            onClick={() => getVsCodeApi().postMessage({ type: 'archiveMutate', op: 'extractAll' })}
          >
            {t('archive.extractAllBtn')}
          </button>
        </div>

        <div className="ufv-list-scroll">
          {entries.map((entry) => (
            <button
              key={entry.path}
              className={`ufv-entry-btn ${selectedPath === entry.path ? 'ufv-btn-active' : ''}`}
              disabled={entry.isDirectory}
              onClick={() => openEntry(entry.path)}
            >
              <span className="ufv-inline-icon">
                {entry.isEncrypted && <Icon name="lock" />}
                <HighlightText text={entry.path} query={filter} matchExact={filterExact} useRegex={filterRegex} />
              </span>
              <span className="ufv-badge">
                {entry.isEncrypted && entry.encryptionMethod && entry.encryptionMethod !== 'none'
                  ? `${entry.encryptionMethod.toUpperCase()} · `
                  : ''}
                {formatBytes(entry.uncompressedSize)}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="ufv-preview-pane">
        {!selectedPath && (
          <div className="ufv-preview-scroll">
            <p className="ufv-meta-muted">{t('archive.selectPrompt')}</p>
          </div>
        )}
        {selectedPath && (
          <div className="ufv-sheet-bar">
            <strong>{selectedPath}</strong>
            <div className="ufv-spacer" />
            <button
              className="ufv-btn"
              onClick={() =>
                getVsCodeApi().postMessage({
                  type: 'archiveMutate',
                  op: 'extractEntry',
                  entryPath: selectedPath,
                })
              }
            >
              {t('archive.extractBtn')}
            </button>
            {canEdit && (
              <>
                <button
                  className="ufv-btn ufv-btn-ghost"
                  onClick={() =>
                    setDialog({
                      kind: 'prompt',
                      title: t('archive.renamePrompt'),
                      defaultValue: selectedPath,
                      confirmLabel: t('common.rename'),
                      cancelLabel: t('common.cancel'),
                      onConfirm: (next) => {
                        if (next && next !== selectedPath) {
                          getVsCodeApi().postMessage({
                            type: 'archiveMutate',
                            op: 'rename',
                            entryPath: selectedPath,
                            newPath: next,
                          });
                        }
                      },
                    })
                  }
                >
                  {t('common.rename')}
                </button>
                <button
                  className="ufv-btn ufv-btn-ghost ufv-btn-danger"
                  onClick={() =>
                    setDialog({
                      kind: 'confirm',
                      title: t('common.delete'),
                      message: t('archive.deleteConfirm', { path: selectedPath }),
                      confirmLabel: t('common.delete'),
                      cancelLabel: t('common.cancel'),
                      danger: true,
                      onConfirm: () => {
                        getVsCodeApi().postMessage({
                          type: 'archiveMutate',
                          op: 'delete',
                          entryPath: selectedPath,
                        });
                      },
                    })
                  }
                >
                  {t('common.delete')}
                </button>
              </>
            )}
          </div>
        )}
        {selectedPath && !preview && (
          <div className="ufv-preview-scroll">
            <p className="ufv-meta-muted">{t('archive.opening', { path: selectedPath })}</p>
          </div>
        )}

        {preview?.passwordRequired && (
          <div className="ufv-preview-scroll">
            <div className="ufv-info-card ufv-pw-card">
              <h4>{t('archive.pwHeading')}</h4>
              <p className="ufv-meta-muted">{t('archive.pwNote')}</p>
              {preview.wrongPassword && (
                <div className="ufv-error-box">{t('archive.pwWrong')}</div>
              )}
              <form className="ufv-pw-form" onSubmit={handlePasswordSubmit}>
                <input
                  type="password"
                  className="ufv-input ufv-formula-input"
                  autoFocus
                  placeholder={t('archive.pwPlaceholder')}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                />
                <button type="submit" className="ufv-btn ufv-btn-primary">
                  {t('archive.pwSubmit')}
                </button>
              </form>
            </div>
          </div>
        )}

        {preview && !preview.passwordRequired && (
          preview.contentType === 'image' ? (
            <div className="ufv-preview-scroll">
              <img className="ufv-svg-img" src={preview.content} alt={preview.entryPath} />
            </div>
          ) : (
            <>
              <div className="ufv-sheet-bar">
                <SearchBar
                  query={previewQuery}
                  onQueryChange={setPreviewQuery}
                  placeholder={t('search.previewPlaceholder')}
                  matchCount={previewSearch ? previewSearch.matchingLineIndices.length : undefined}
                  trailing={
                    <button
                      type="button"
                      className={`ufv-btn ufv-btn-ghost ${previewFilterLines ? 'ufv-btn-active' : ''}`}
                      title={t('search.filterLinesTitle')}
                      onClick={() => setPreviewFilterLines((v) => !v)}
                    >
                      {t('search.filterLinesBtn')}
                    </button>
                  }
                />
              </div>
              <div className="ufv-preview-scroll">
                {previewSearch ? (
                  <div className="ufv-line-list">
                    {(previewFilterLines
                      ? previewSearch.matchingLineIndices
                      : previewSearch.lines.map((_, idx) => idx)
                    ).map((lineIdx) => (
                      <div key={lineIdx} className="ufv-line-row">
                        <span className="ufv-line-num">{lineIdx + 1}</span>
                        <span className="ufv-line-text">
                          <HighlightText text={previewSearch.lines[lineIdx]} query={previewQuery} />
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre className="ufv-code-pre">{preview.content}</pre>
                )}
              </div>
            </>
          )
        )}
      </div>
      <DialogModal state={dialog} onClose={closeDialog} />
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
