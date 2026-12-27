// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useEffect, useMemo, useRef, useState } from 'react';
import type { XapkEntryCategory, XapkPayload } from '../../core/protocol';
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
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [filter, setFilter] = useState('');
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

  const filteredEntries = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return payload.entries.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (q && !entry.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [payload.entries, filter, categoryFilter]);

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
    <div className="ufv-doc-container">
      <div className="ufv-sheet-bar">
        <span className="ufv-ext-pill">{payload.packageFormat.toUpperCase()}</span>
        <button
          className={`ufv-btn ${activeTab === 'overview' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
          onClick={() => setActiveTab('overview')}
        >
          Overview
        </button>
        <button
          className={`ufv-btn ${activeTab === 'files' ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
          onClick={() => setActiveTab('files')}
        >
          Archive Tree ({payload.entries.length})
        </button>
        {payload.hasEncryptedEntries && (
          <span className="ufv-badge ufv-badge-warn">
            Encrypted ({payload.encryptedEntryCount})
          </span>
        )}
        {payload.hasBinaryAndroidManifest && (
          <span className="ufv-badge">Binary AXML Manifest</span>
        )}
        {payload.hasDexFiles && (
          <span className="ufv-badge">{payload.dexCount} DEX</span>
        )}
        <div className="ufv-spacer" />
        {onOpenHex && (
          <button className="ufv-btn ufv-btn-ghost" onClick={onOpenHex}>
            Open as Hex
          </button>
        )}
      </div>

      {activeTab === 'overview' ? (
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
                  <strong>{payload.appName ?? payload.packageName ?? 'Android App Package'}</strong>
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
              <span>Package ID</span>
              <span>{payload.packageName ?? '—'}</span>
            </div>
            <div className="ufv-kv">
              <span>Version</span>
              <span>
                {payload.versionName ?? '—'}
                {payload.versionCode ? ` (${payload.versionCode})` : ''}
              </span>
            </div>
            <div className="ufv-kv">
              <span>SDK Levels</span>
              <span>
                Min {payload.minSdk ?? '—'} / Target {payload.targetSdk ?? '—'}
              </span>
            </div>
            <div className="ufv-kv">
              <span>Archive Size</span>
              <span>{formatBytes(payload.totalSize)}</span>
            </div>
            {payload.declaredTotalSize !== undefined && (
              <div className="ufv-kv">
                <span>Declared Total Size</span>
                <span>{formatBytes(payload.declaredTotalSize)}</span>
              </div>
            )}
            <div className="ufv-kv">
              <span>Uncompressed Entries</span>
              <span>
                {formatBytes(payload.totalUncompressed)} ({payload.entries.length} entries)
              </span>
            </div>
            {payload.nativeAbis.length > 0 && (
              <div className="ufv-kv">
                <span>Native ABIs</span>
                <span>{payload.nativeAbis.join(', ')}</span>
              </div>
            )}
            {payload.locales.length > 0 && (
              <div className="ufv-kv">
                <span>Locales</span>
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
              <strong>Permissions ({payload.permissions.length})</strong>
            </div>
            {payload.permissions.length === 0 ? (
              <p className="ufv-meta-muted">No permissions declared in package metadata.</p>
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
                      ? 'Show fewer permissions'
                      : `Show all ${payload.permissions.length} permissions`}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="ufv-info-card">
            <div className="ufv-card-head">
              <strong>Split APKs ({payload.splitApks.length})</strong>
            </div>
            {payload.splitApks.length === 0 ? (
              <p className="ufv-meta-muted">No split APK entries found.</p>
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
              <strong>OBB Expansions ({payload.expansions.length})</strong>
            </div>
            {payload.expansions.length === 0 ? (
              <p className="ufv-meta-muted">No OBB expansion files found.</p>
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
                <strong>Inspection Notes</strong>
              </div>
              {payload.warnings.map((w, i) => (
                <div key={i} className="ufv-kv">
                  <span className="ufv-badge ufv-badge-warn">Note</span>
                  <span>{w}</span>
                </div>
              ))}
              {payload.warnings.length === 0 && (
                <p className="ufv-meta-muted">
                  Metadata and file tree inspected safely in memory without executing or decompiling bytecode.
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="ufv-split">
          <div className="ufv-list-pane">
            <div className="ufv-sheet-bar">
              <input
                className="ufv-input"
                placeholder="Filter entries..."
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <span className="ufv-badge">{filteredEntries.length}</span>
            </div>
            <div className="ufv-sheet-bar">
              {CATEGORY_FILTERS.map((cat) => (
                <button
                  key={cat.key}
                  className={`ufv-btn ${categoryFilter === cat.key ? 'ufv-btn-active' : 'ufv-btn-ghost'}`}
                  onClick={() => setCategoryFilter(cat.key)}
                >
                  {cat.label}
                </button>
              ))}
            </div>
            {filteredEntries.map((entry) => (
              <button
                key={entry.path}
                className={`ufv-entry-btn ${selectedPath === entry.path ? 'ufv-btn-active' : ''}`}
                disabled={entry.isDirectory}
                onClick={() => openEntry(entry.path)}
              >
                <span>
                  {entry.isEncrypted ? '[ENC] ' : ''}
                  {entry.path}
                </span>
                <span className="ufv-badge">{formatBytes(entry.uncompressedSize)}</span>
              </button>
            ))}
          </div>

          <div className="ufv-preview-pane">
            {!selectedPath && (
              <p className="ufv-meta-muted">
                Select an archive entry on the left to inspect its contents in memory.
              </p>
            )}
            {selectedPath && (
              <div className="ufv-sheet-bar">
                <strong>{selectedPath}</strong>
                {selectedEntry?.isEncrypted && (
                  <span className="ufv-badge ufv-badge-warn">Encrypted</span>
                )}
                {selectedEntry && (
                  <span className="ufv-badge">{formatBytes(selectedEntry.uncompressedSize)}</span>
                )}
                <div className="ufv-spacer" />
                {onOpenHex && (
                  <button className="ufv-btn ufv-btn-ghost" onClick={onOpenHex}>
                    Hex View
                  </button>
                )}
              </div>
            )}
            {selectedPath && !preview && (
              <p className="ufv-meta-muted">Inspecting {selectedPath}…</p>
            )}
            {preview && (
              <div>
                {preview.truncated && (
                  <div className="ufv-badge ufv-badge-warn">Preview truncated for safety</div>
                )}
                {preview.contentType === 'image' && isSafeImageDataUri(preview.content) ? (
                  <img className="ufv-svg-img" src={preview.content} alt={preview.entryPath} />
                ) : (
                  <pre className="ufv-code-pre">{preview.content}</pre>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
