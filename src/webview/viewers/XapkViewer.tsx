// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { XapkEntryCategory, XapkPayload } from '../../core/protocol';
import { compileSmartMatcher } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: XapkPayload;
  onOpenHex?: () => void;
}

type ActiveTab = 'overview' | 'files';

const CATEGORY_FILTERS: Array<{ key: 'all' | XapkEntryCategory; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'manifest', label: 'Manifest' },
  { key: 'apk', label: 'APK' },
  { key: 'obb', label: 'OBB' },
  { key: 'dex', label: 'DEX' },
  { key: 'res', label: 'Res' },
  { key: 'native', label: 'Native' },
  { key: 'asset', label: 'Asset' },
  { key: 'signature', label: 'Sig' },
];

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function isSafeImageDataUri(uri: string | undefined): uri is string {
  return Boolean(uri && /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(uri));
}

export default function XapkViewer({ payload, onOpenHex }: Props) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [filter, setFilter] = useState('');
  const [filterExact, setFilterExact] = useState(false);
  const [filterRegex, setFilterRegex] = useState(false);
  const [previewQuery, setPreviewQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | XapkEntryCategory>('all');
  const [showAllPermissions, setShowAllPermissions] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    entryPath: string;
    contentType: 'text' | 'image' | 'binary';
    content: string;
    truncated?: boolean;
  } | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    setSelectedPath(null);
    setPreview(null);
    activeRequestIdRef.current = null;
    setShowAllPermissions(false);
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'archiveFilePreview') {
        if (activeRequestIdRef.current && msg.requestId !== activeRequestIdRef.current) {
          return;
        }
        setPreview({
          entryPath: msg.entryPath,
          contentType: msg.contentType,
          content: msg.content,
          truncated: msg.truncated,
        });
      }
    });
  }, []);

  const openEntry = (entryPath: string) => {
    const requestId = `xapk-${entryPath}-${Date.now()}`;
    activeRequestIdRef.current = requestId;
    setSelectedPath(entryPath);
    setPreview(null);
    getVsCodeApi().postMessage({
      type: 'requestArchiveEntry',
      requestId,
      entryPath,
    });
  };

  const { filteredEntries, filterError } = useMemo(() => {
    const trimmed = filter.trim();
    const byCat = payload.entries.filter(
      (entry) => categoryFilter === 'all' || entry.category === categoryFilter,
    );
    if (!trimmed) return { filteredEntries: byCat, filterError: undefined as string | undefined };
    const matcher = compileSmartMatcher(trimmed, { matchExact: filterExact, useRegex: filterRegex });
    if (matcher.error) return { filteredEntries: [], filterError: matcher.error };
    return { filteredEntries: byCat.filter((e) => matcher.test(e.path)), filterError: undefined };
  }, [payload.entries, filter, filterExact, filterRegex, categoryFilter]);

  const selectedEntry = useMemo(
    () => (selectedPath ? payload.entries.find((e) => e.path === selectedPath) ?? null : null),
    [payload.entries, selectedPath],
  );

  const visiblePermissions = showAllPermissions
    ? payload.permissions
    : payload.permissions.slice(0, 20);

  const arscEntries = Object.entries(payload.arscMetadata);
  const safeIcon = isSafeImageDataUri(payload.iconDataUri) ? payload.iconDataUri : undefined;

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-sheet-bar">
        <span className="ufv-ext-pill">{payload.packageFormat.toUpperCase()}</span>
        <button
          className={`ufv-btn ${activeTab === 'overview' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
          onClick={() => setActiveTab('overview')}
        >
          {t('common.overview')}
        </button>
        <button
          className={`ufv-btn ${activeTab === 'files' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
          onClick={() => setActiveTab('files')}
        >
          {t('xapk.archiveTreeTab', { count: payload.entries.length })}
        </button>
        {payload.hasEncryptedEntries && (
          <span className="ufv-badge ufv-badge-warn">
            {t('xapk.encryptedBadge', { count: payload.encryptedEntryCount })}
          </span>
        )}
        {payload.hasBinaryAndroidManifest && (
          <span className="ufv-badge">{t('xapk.binaryManifestBadge')}</span>
        )}
        {payload.hasDexFiles && (
          <span className="ufv-badge">{payload.dexCount} DEX</span>
        )}
        <div className="ufv-spacer" />
        {onOpenHex && (
          <button className="ufv-btn ufv-btn-ghost" onClick={onOpenHex}>
            {t('common.openHex')}
          </button>
        )}
      </div>

      {activeTab === 'overview' ? (
        <div className="ufv-scroll-body">
          <div className="ufv-card-grid">
          <div className="ufv-info-card">
            <div className="ufv-card-head">
              <div className="ufv-sheet-bar">
                {safeIcon && (
                  <img
                    className="ufv-svg-img"
                    src={safeIcon}
                    alt={payload.appName ?? payload.packageName ?? 'App icon'}
                    width={48}
                    height={48}
                  />
                )}
                <div>
                  <strong>{payload.appName ?? payload.packageName ?? t('xapk.defaultTitle')}</strong>
                  {payload.packageName && (
                    <div className="ufv-meta-muted">{payload.packageName}</div>
                  )}
                </div>
                <div className="ufv-spacer" />
                <span className="ufv-ext-pill">{payload.packageFormat.toUpperCase()}</span>
              </div>
            </div>

            {payload.manifestWarning && (
              <div className="ufv-badge ufv-badge-warn">{payload.manifestWarning}</div>
            )}

            <div className="ufv-kv">
              <span>{t('xapk.packageId')}</span>
              <span>{payload.packageName ?? '—'}</span>
            </div>
            <div className="ufv-kv">
              <span>{t('xapk.version')}</span>
              <span>
                {payload.versionName ?? '—'}
                {payload.versionCode ? ` (${payload.versionCode})` : ''}
              </span>
            </div>
            <div className="ufv-kv">
              <span>{t('xapk.sdkLevels')}</span>
              <span>
                {t('xapk.sdkValue', { min: payload.minSdk ?? '—', target: payload.targetSdk ?? '—' })}
              </span>
            </div>
            <div className="ufv-kv">
              <span>{t('xapk.archiveSize')}</span>
              <span>{formatBytes(payload.totalSize)}</span>
            </div>
            {payload.declaredTotalSize !== undefined && (
              <div className="ufv-kv">
                <span>{t('xapk.declaredSize')}</span>
                <span>{formatBytes(payload.declaredTotalSize)}</span>
              </div>
            )}
            <div className="ufv-kv">
              <span>{t('xapk.uncompressedEntries')}</span>
              <span>
                {t('xapk.entriesCount', {
                  size: formatBytes(payload.totalUncompressed),
                  count: payload.entries.length,
                })}
              </span>
            </div>
            {payload.nativeAbis.length > 0 && (
              <div className="ufv-kv">
                <span>{t('xapk.nativeAbis')}</span>
                <span>{payload.nativeAbis.join(', ')}</span>
              </div>
            )}
            {payload.locales.length > 0 && (
              <div className="ufv-kv">
                <span>{t('xapk.locales')}</span>
                <span>{payload.locales.slice(0, 16).join(', ')}{payload.locales.length > 16 ? ` (+${payload.locales.length - 16})` : ''}</span>
              </div>
            )}
            {arscEntries.map(([key, value]) => (
              <div key={key} className="ufv-kv">
                <span>{key}</span>
                <span>{value}</span>
              </div>
            ))}
          </div>

          <div className="ufv-info-card">
            <div className="ufv-card-head">
              <strong>{t('xapk.permissionsHeading', { count: payload.permissions.length })}</strong>
            </div>
            {payload.permissions.length === 0 ? (
              <p className="ufv-meta-muted">{t('xapk.noPermissions')}</p>
            ) : (
              <div>
                <div className="ufv-sheet-bar">
                  {visiblePermissions.map((perm) => (
                    <span key={perm} className="ufv-badge">
                      {perm}
                    </span>
                  ))}
                </div>
                {payload.permissions.length > 20 && (
                  <button
                    className="ufv-btn ufv-btn-ghost"
                    onClick={() => setShowAllPermissions((prev) => !prev)}
                  >
                    {showAllPermissions
                      ? t('xapk.showFewerPerms')
                      : t('xapk.showAllPerms', { count: payload.permissions.length })}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="ufv-info-card">
            <div className="ufv-card-head">
              <strong>{t('xapk.splitApksHeading', { count: payload.splitApks.length })}</strong>
            </div>
            {payload.splitApks.length === 0 ? (
              <p className="ufv-meta-muted">{t('xapk.noSplitApks')}</p>
            ) : (
              payload.splitApks.map((split) => (
                <div key={`${split.id}-${split.file}`} className="ufv-kv">
                  <span>{split.id}</span>
                  <span>
                    {split.file}
                    {split.size !== undefined ? ` (${formatBytes(split.size)})` : ''}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="ufv-info-card">
            <div className="ufv-card-head">
              <strong>{t('xapk.obbHeading', { count: payload.expansions.length })}</strong>
            </div>
            {payload.expansions.length === 0 ? (
              <p className="ufv-meta-muted">{t('xapk.noObb')}</p>
            ) : (
              payload.expansions.map((obb) => (
                <div key={`${obb.id}-${obb.file}`} className="ufv-kv">
                  <span>{obb.id}</span>
                  <span>
                    {obb.file}
                    {obb.installPath ?? obb.installLocation
                      ? ` → ${obb.installPath ?? obb.installLocation}`
                      : ''}
                    {obb.size !== undefined ? ` (${formatBytes(obb.size)})` : ''}
                  </span>
                </div>
              ))
            )}
          </div>

          {(payload.warnings.length > 0 ||
            payload.hasEncryptedEntries ||
            payload.hasBinaryAndroidManifest ||
            payload.hasDexFiles) && (
            <div className="ufv-info-card">
              <div className="ufv-card-head">
                <strong>{t('xapk.notesHeading')}</strong>
              </div>
              {payload.warnings.map((w, i) => (
                <div key={i} className="ufv-kv">
                  <span className="ufv-badge ufv-badge-warn">{t('xapk.noteTag')}</span>
                  <span>{w}</span>
                </div>
              ))}
              {payload.warnings.length === 0 && (
                <p className="ufv-meta-muted">{t('xapk.safeInspectNote')}</p>
              )}
            </div>
          )}
          </div>
        </div>
      ) : (
        <div className="ufv-split">
          <div className="ufv-list-pane">
            <div className="ufv-sheet-bar">
              <SearchBar
                compact
                bindCtrlF
                query={filter}
                onQueryChange={setFilter}
                placeholder={t('xapk.filterPlaceholder')}
                matchExact={filterExact}
                onToggleExact={() => setFilterExact((v) => !v)}
                useRegex={filterRegex}
                onToggleRegex={() => setFilterRegex((v) => !v)}
                matchCount={filter.trim() ? filteredEntries.length : undefined}
                error={filterError}
              />
            </div>
            <div className="ufv-sheet-bar">
              {CATEGORY_FILTERS.map((cat) => (
                <button
                  key={cat.key}
                  className={`ufv-btn ${categoryFilter === cat.key ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
                  onClick={() => setCategoryFilter(cat.key)}
                >
                  {cat.key === 'all' ? t('xapk.catAll') : cat.label}
                </button>
              ))}
            </div>
            <div className="ufv-list-scroll">
              {filteredEntries.map((entry) => (
                <button
                  key={entry.path}
                  className={`ufv-entry-btn ${selectedPath === entry.path ? 'ufv-btn-active' : ''}`}
                  disabled={entry.isDirectory}
                  onClick={() => openEntry(entry.path)}
                >
                  <span>
                    {entry.isEncrypted ? '[ENC] ' : ''}
                    <HighlightText text={entry.path} query={filter} matchExact={filterExact} useRegex={filterRegex} />
                  </span>
                  <span className="ufv-badge">{formatBytes(entry.uncompressedSize)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="ufv-preview-pane">
            {!selectedPath && (
              <div className="ufv-preview-scroll">
                <p className="ufv-meta-muted">{t('xapk.selectPrompt')}</p>
              </div>
            )}
            {selectedPath && (
              <div className="ufv-sheet-bar">
                <strong>{selectedPath}</strong>
                {selectedEntry?.isEncrypted && (
                  <span className="ufv-badge ufv-badge-warn">{t('xapk.encryptedTag')}</span>
                )}
                {selectedEntry && (
                  <span className="ufv-badge">{formatBytes(selectedEntry.uncompressedSize)}</span>
                )}
                <div className="ufv-spacer" />
                {onOpenHex && (
                  <button className="ufv-btn ufv-btn-ghost" onClick={onOpenHex}>
                    {t('xapk.hexViewBtn')}
                  </button>
                )}
              </div>
            )}
            {selectedPath && !preview && (
              <div className="ufv-preview-scroll">
                <p className="ufv-meta-muted">{t('xapk.inspecting', { path: selectedPath })}</p>
              </div>
            )}
            {preview && (
              preview.contentType === 'image' && isSafeImageDataUri(preview.content) ? (
                <div className="ufv-preview-scroll">
                  {preview.truncated && (
                    <div className="ufv-badge ufv-badge-warn">{t('xapk.truncatedWarn')}</div>
                  )}
                  <img className="ufv-svg-img" src={preview.content} alt={preview.entryPath} />
                </div>
              ) : (
                <>
                  <div className="ufv-sheet-bar">
                    <SearchBar
                      query={previewQuery}
                      onQueryChange={setPreviewQuery}
                      placeholder={t('search.previewPlaceholder')}
                    />
                    {preview.truncated && (
                      <span className="ufv-badge ufv-badge-warn">{t('xapk.truncatedWarn')}</span>
                    )}
                  </div>
                  <div className="ufv-preview-scroll">
                    <pre className="ufv-code-pre">
                      <HighlightText text={preview.content} query={previewQuery} />
                    </pre>
                  </div>
                </>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
