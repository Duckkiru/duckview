// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { Suspense, lazy, useEffect, useState } from 'react';
import type { EditMode, FileMetadata, UiThemeMode, ViewerKind, ViewerPayload } from '../core/protocol';
import { getVsCodeApi, onHostMessage } from './vscodeApi';

const SpreadsheetViewer = lazy(() => import('./viewers/SpreadsheetViewer'));
const WordViewer = lazy(() => import('./viewers/WordViewer'));
const PresentationViewer = lazy(() => import('./viewers/PresentationViewer'));
const PdfViewer = lazy(() => import('./viewers/PdfViewer'));
const SvgViewer = lazy(() => import('./viewers/SvgViewer'));
const ArchiveViewer = lazy(() => import('./viewers/ArchiveViewer'));
const XapkViewer = lazy(() => import('./viewers/XapkViewer'));
const SqliteViewer = lazy(() => import('./viewers/SqliteViewer'));
const SqlDumpViewer = lazy(() => import('./viewers/SqlDumpViewer'));
const EpubViewer = lazy(() => import('./viewers/EpubViewer'));
const NotebookViewer = lazy(() => import('./viewers/NotebookViewer'));
const MediaViewer = lazy(() => import('./viewers/MediaViewer'));
const FontViewer = lazy(() => import('./viewers/FontViewer'));
const EmailViewer = lazy(() => import('./viewers/EmailViewer'));
const CertViewer = lazy(() => import('./viewers/CertViewer'));
const EncryptedViewer = lazy(() => import('./viewers/EncryptedViewer'));
const TextViewer = lazy(() => import('./viewers/TextViewer'));
const HexViewer = lazy(() => import('./viewers/HexViewer'));

interface StatusState {
  state: 'loading' | 'queued' | 'error' | 'blocked';
  message: string;
  detail?: string;
  canOpenAsHex?: boolean;
}

const VIEW_LABELS: Record<ViewerKind, string> = {
  spreadsheet: 'Sheet',
  word: 'Doc',
  presentation: 'Slides',
  pdf: 'PDF',
  svg: 'SVG',
  archive: 'ZIP',
  xapk: 'App',
  sqlite: 'DB',
  sqlDump: 'SQL',
  epub: 'EPUB',
  notebook: 'NB',
  media: 'Media',
  font: 'Font',
  email: 'Mail',
  cert: 'Cert',
  encrypted: 'Lock',
  text: 'Text',
  hex: 'Hex',
};

const EDITABLE_KINDS = new Set<ViewerKind>([
  'spreadsheet',
  'word',
  'presentation',
  'pdf',
  'svg',
  'archive',
  'sqlite',
  'text',
  'hex',
]);

export default function App() {
  const [metadata, setMetadata] = useState<FileMetadata | null>(null);
  const [payload, setPayload] = useState<ViewerPayload | null>(null);
  const [status, setStatus] = useState<StatusState | null>({
    state: 'loading',
    message: 'Initializing DuckView…',
  });
  const [fileChanged, setFileChanged] = useState(false);
  const [siblingAlert, setSiblingAlert] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [includeHiddenInMd, setIncludeHiddenInMd] = useState(false);
  const [editMode, setEditMode] = useState<EditMode>('view');
  const [editConfirmedInTab, setEditConfirmedInTab] = useState(false);
  const [showEditConfirm, setShowEditConfirm] = useState(false);
  const [showDirtyExitModal, setShowDirtyExitModal] = useState(false);
  const [editNotice, setEditNotice] = useState<string | null>(null);
  const [theme, setTheme] = useState<UiThemeMode>(() => {
    const attr = document.documentElement.dataset.ufvTheme;
    return attr === 'light' || attr === 'dark' ? attr : 'auto';
  });

  useEffect(() => {
    document.documentElement.dataset.ufvTheme = theme;
  }, [theme]);

  useEffect(() => {
    const unsub = onHostMessage((msg) => {
      switch (msg.type) {
        case 'init':
          setMetadata(msg.metadata);
          setPayload(msg.payload);
          setEditMode(msg.metadata.editMode ?? 'view');
          setEditConfirmedInTab(false);
          setShowEditConfirm(false);
          setShowDirtyExitModal(false);
          setEditNotice(null);
          if (msg.metadata.uiTheme) {
            setTheme(msg.metadata.uiTheme);
          }
          setStatus(null);
          setFileChanged(false);
          setSiblingAlert(null);
          setDirty(false);
          break;
        case 'themeChanged':
          setTheme(msg.theme);
          break;
        case 'editModeChanged':
          setEditMode(msg.mode);
          if (msg.mode === 'edit') {
            setEditConfirmedInTab(true);
            setEditNotice(null);
          } else if (msg.reason) {
            setEditNotice(msg.reason);
            setTimeout(() => setEditNotice(null), 5000);
          }
          break;
        case 'siblingTabSaved':
          setSiblingAlert(msg.message);
          break;
        case 'status':
          setStatus({
            state: msg.state,
            message: msg.message,
            detail: msg.detail,
            canOpenAsHex: msg.canOpenAsHex,
          });
          break;
        case 'fileChanged':
          setFileChanged(true);
          break;
        case 'dirtyState':
          setDirty(msg.dirty);
          break;
        case 'saved':
          setDirty(false);
          setToast(msg.message);
          setTimeout(() => setToast(null), 4000);
          break;
        case 'dispose':
          setPayload(null);
          break;
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        getVsCodeApi().postMessage({ type: 'requestSave', saveAs: e.shiftKey });
      }
    };
    window.addEventListener('keydown', onKeyDown);

    getVsCodeApi().postMessage({ type: 'ready' });
    return () => {
      unsub();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const warnings = payload && 'warnings' in payload ? payload.warnings : [];
  const hiddenCount =
    payload && 'markdownExport' in payload ? payload.markdownExport?.hiddenSegments.length ?? 0 : 0;
  const hasMarkdown = Boolean(payload && 'markdownExport' in payload && payload.markdownExport);

  const isEditableViewer = Boolean(metadata && EDITABLE_KINDS.has(metadata.viewerKind));
  const editLocked = !metadata?.isWorkspaceTrusted || Boolean(metadata?.editLockReason);
  const canEdit = Boolean(isEditableViewer && !editLocked && editMode === 'edit');

  const switchView = (nextView: ViewerKind) => {
    getVsCodeApi().postMessage({ type: 'requestReload', switchView: nextView });
  };

  const changeTheme = (nextTheme: UiThemeMode) => {
    setTheme(nextTheme);
    getVsCodeApi().postMessage({ type: 'setTheme', theme: nextTheme });
  };

  const requestModeChange = (nextMode: EditMode) => {
    if (!metadata || nextMode === editMode) return;
    if (nextMode === 'edit') {
      if (editLocked) {
        setEditNotice(metadata.editLockReason ?? 'Chỉnh sửa đang bị khóa ở chế độ chỉ đọc.');
        return;
      }
      const needConfirm = (metadata.confirmBeforeEdit ?? true) && !editConfirmedInTab;
      if (needConfirm) {
        setShowEditConfirm(true);
      } else {
        getVsCodeApi().postMessage({ type: 'setEditMode', mode: 'edit', skipConfirm: true });
      }
      return;
    }

    if (dirty) {
      setShowDirtyExitModal(true);
    } else {
      getVsCodeApi().postMessage({ type: 'setEditMode', mode: 'view' });
    }
  };

  const confirmEnterEdit = () => {
    setShowEditConfirm(false);
    setEditConfirmedInTab(true);
    getVsCodeApi().postMessage({ type: 'setEditMode', mode: 'edit' });
  };

  const saveAndExitEdit = () => {
    setShowDirtyExitModal(false);
    getVsCodeApi().postMessage({ type: 'requestSave', saveAs: false });
    getVsCodeApi().postMessage({ type: 'setEditMode', mode: 'view' });
  };

  const discardAndExitEdit = () => {
    setShowDirtyExitModal(false);
    getVsCodeApi().postMessage({ type: 'setEditMode', mode: 'view' });
    getVsCodeApi().postMessage({ type: 'requestReload' });
  };

  const extLabel = (metadata?.extension || metadata?.viewerKind || '').replace(/^\./, '').toUpperCase();
  const saveLabel =
    metadata?.isLegacyFormat && metadata.saveTargetExt && metadata.viewerKind !== 'hex'
      ? `Save as ${metadata.saveTargetExt}`
      : 'Save';

  const editLockTitle = metadata?.editLockReason
    ? metadata.editLockReason
    : !metadata?.isWorkspaceTrusted
      ? 'Workspace chưa tin cậy — chỉ đọc'
      : 'Bật chế độ chỉnh sửa (Beta · tự sao lưu .bak)';

  return (
    <div className="ufv-shell">
      {metadata && (
        <header className="ufv-toolbar">
          <div className="ufv-file-group" title={`${metadata.fileName} · ${metadata.detectedMime}`}>
            <span className={`ufv-ext-pill ufv-ext-${metadata.viewerKind}`}>{extLabel}</span>
            <span className="ufv-title">
              {dirty && <span className="ufv-dirty-dot">● </span>}
              {metadata.fileName}
            </span>
            <span className="ufv-meta-muted">{formatSize(metadata.fileSize)}</span>
            {metadata.encoding && <span className="ufv-meta-muted">· {metadata.encoding}</span>}
            {!metadata.isWorkspaceTrusted && (
              <span className="ufv-badge ufv-badge-warn">Read-Only</span>
            )}
          </div>

          <div className="ufv-actions-group">
            {isEditableViewer && (
              <div className="ufv-seg ufv-mode-seg" title="Chế độ mở an toàn: luôn đọc trước khi sửa">
                <button
                  className={`ufv-seg-btn ${editMode === 'view' ? 'ufv-seg-btn-active' : ''}`}
                  onClick={() => requestModeChange('view')}
                  title="Chế độ Chỉ xem (khóa ghi)"
                >
                  👁 Xem
                </button>
                <button
                  className={`ufv-seg-btn ${editMode === 'edit' ? 'ufv-seg-btn-edit-active' : ''}`}
                  onClick={() => requestModeChange('edit')}
                  disabled={editLocked}
                  title={editLockTitle}
                >
                  ✏ Sửa <span className="ufv-beta-pill">Beta</span>
                </button>
              </div>
            )}

            {metadata.availableViews.length > 1 && (
              <div className="ufv-seg">
                {metadata.availableViews.map((v) => (
                  <button
                    key={v}
                    className={`ufv-seg-btn ${metadata.viewerKind === v ? 'ufv-seg-btn-active' : ''}`}
                    onClick={() => switchView(v)}
                  >
                    {VIEW_LABELS[v] ?? v}
                  </button>
                ))}
              </div>
            )}

            <div className="ufv-seg" title="Giao diện Sáng / Tối / Theo IDE">
              <button
                className={`ufv-seg-btn ${theme === 'auto' ? 'ufv-seg-btn-active' : ''}`}
                onClick={() => changeTheme('auto')}
                title="Theo IDE"
              >
                ◐
              </button>
              <button
                className={`ufv-seg-btn ${theme === 'light' ? 'ufv-seg-btn-active' : ''}`}
                onClick={() => changeTheme('light')}
                title="Giao diện Sáng"
              >
                ☀
              </button>
              <button
                className={`ufv-seg-btn ${theme === 'dark' ? 'ufv-seg-btn-active' : ''}`}
                onClick={() => changeTheme('dark')}
                title="Giao diện Tối"
              >
                ☾
              </button>
            </div>

            {hasMarkdown && (
              <>
                <span className="ufv-divider" />
                {hiddenCount > 0 && (
                  <label className="ufv-badge ufv-badge-warn" title="Tách riêng hidden text chống prompt injection">
                    <input
                      type="checkbox"
                      checked={includeHiddenInMd}
                      onChange={(e) => setIncludeHiddenInMd(e.target.checked)}
                    />{' '}
                    +{hiddenCount} ẩn
                  </label>
                )}
                <button
                  className="ufv-btn"
                  title="Copy Safe Markdown cho AI"
                  onClick={() =>
                    getVsCodeApi().postMessage({ type: 'copyMarkdown', includeHidden: includeHiddenInMd })
                  }
                >
                  Copy MD
                </button>
                <button
                  className="ufv-btn ufv-btn-ghost"
                  title="Mở bản Markdown trong tab mới"
                  onClick={() =>
                    getVsCodeApi().postMessage({ type: 'exportMarkdownFile', includeHidden: includeHiddenInMd })
                  }
                >
                  ↗
                </button>
              </>
            )}

            {isEditableViewer && metadata.isWorkspaceTrusted && (editMode === 'edit' || dirty) && (
              <>
                <span className="ufv-divider" />
                <button
                  className={`ufv-btn ${dirty ? 'ufv-btn-success' : 'ufv-btn-primary'}`}
                  title="Lưu (Ctrl+S)"
                  onClick={() => getVsCodeApi().postMessage({ type: 'requestSave', saveAs: false })}
                >
                  {saveLabel}
                </button>
                <button
                  className="ufv-btn ufv-btn-ghost"
                  title="Lưu thành… (Ctrl+Shift+S)"
                  onClick={() => getVsCodeApi().postMessage({ type: 'requestSave', saveAs: true })}
                >
                  ⋯
                </button>
              </>
            )}
          </div>
        </header>
      )}

      {toast && <div className="ufv-toast">✓ {toast}</div>}

      {editNotice && (
        <div className="ufv-banner">
          <span>🔒 {editNotice}</span>
          <button className="ufv-btn ufv-btn-ghost" onClick={() => setEditNotice(null)}>
            ✕
          </button>
        </div>
      )}

      {siblingAlert && (
        <div className="ufv-banner ufv-banner-info">
          <span>🔄 {siblingAlert}</span>
          <button
            className="ufv-btn ufv-btn-primary"
            onClick={() => getVsCodeApi().postMessage({ type: 'requestReload' })}
          >
            Tải lại
          </button>
        </div>
      )}

      {fileChanged && (
        <div className="ufv-banner">
          <span>File trên đĩa đã thay đổi.</span>
          <button
            className="ufv-btn ufv-btn-primary"
            onClick={() => getVsCodeApi().postMessage({ type: 'requestReload' })}
          >
            Tải lại
          </button>
        </div>
      )}

      {metadata?.editLockReason && metadata.isWorkspaceTrusted && (
        <div className="ufv-banner">
          <span>🔒 {metadata.editLockReason}</span>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="ufv-banner">
          <span>⚠ {warnings.join(' · ')}</span>
        </div>
      )}

      <div className="ufv-body">
        {status ? (
          <div className="ufv-center-state">
            <div className={status.state === 'error' || status.state === 'blocked' ? 'ufv-error-box' : ''}>
              <strong>{status.message}</strong>
              {status.detail && <p>{status.detail}</p>}
            </div>
            {status.canOpenAsHex && (
              <button
                className="ufv-btn ufv-btn-primary"
                onClick={() => getVsCodeApi().postMessage({ type: 'openAsHex' })}
              >
                Open as Chunked Hex Viewer
              </button>
            )}
          </div>
        ) : (
          payload && (
            <Suspense fallback={<div className="ufv-center-state">Loading viewer module…</div>}>
              {payload.kind === 'spreadsheet' && (
                <SpreadsheetViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'word' && (
                <WordViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'presentation' && (
                <PresentationViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'pdf' && (
                <PdfViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'svg' && (
                <SvgViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'archive' && (
                <ArchiveViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'xapk' && (
                <XapkViewer payload={payload} onOpenHex={() => switchView('hex')} />
              )}
              {payload.kind === 'sqlite' && (
                <SqliteViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'sqlDump' && (
                <SqlDumpViewer payload={payload} onOpenText={() => switchView('text')} />
              )}
              {payload.kind === 'epub' && <EpubViewer payload={payload} />}
              {payload.kind === 'notebook' && <NotebookViewer payload={payload} />}
              {payload.kind === 'media' && <MediaViewer payload={payload} />}
              {payload.kind === 'font' && <FontViewer payload={payload} />}
              {payload.kind === 'email' && <EmailViewer payload={payload} />}
              {payload.kind === 'cert' && <CertViewer payload={payload} />}
              {payload.kind === 'encrypted' && (
                <EncryptedViewer payload={payload} onOpenHex={() => switchView('hex')} />
              )}
              {payload.kind === 'text' && (
                <TextViewer payload={payload} canEdit={canEdit} />
              )}
              {payload.kind === 'hex' && (
                <HexViewer payload={payload} canEdit={canEdit} />
              )}
            </Suspense>
          )
        )}
      </div>

      {showEditConfirm && (
        <div className="ufv-modal-backdrop" onClick={() => setShowEditConfirm(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">
              Chuyển sang chế độ Sửa? <span className="ufv-beta-pill">Beta</span>
            </h3>
            <p className="ufv-modal-copy">
              DuckView luôn mở file ở chế độ <strong>Chỉ xem</strong> để tránh sửa nhầm dữ liệu.
              Khi bật <strong>Sửa</strong>, mọi thao tác chỉ được ghi xuống đĩa khi bạn bấm{' '}
              <strong>Save (Ctrl+S)</strong> và hệ thống tự tạo file sao lưu <code>.bak</code> lần đầu.
            </p>
            <p className="ufv-meta-muted ufv-wrap-badge">
              Hộp thoại này chỉ hỏi 1 lần cho tab đang mở. Tính năng Sửa/Ghi có nhãn{' '}
              <strong>Beta</strong> và đã hỗ trợ <strong>Hot Exit</strong> (giữ bản nháp khi đóng/mở lại IDE).
            </p>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowEditConfirm(false)}>
                Giữ nguyên Chỉ xem
              </button>
              <button className="ufv-btn ufv-btn-primary" onClick={confirmEnterEdit}>
                ✏ Bật chỉnh sửa
              </button>
            </div>
          </div>
        </div>
      )}

      {showDirtyExitModal && (
        <div className="ufv-modal-backdrop" onClick={() => setShowDirtyExitModal(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">Bạn có thay đổi chưa lưu</h3>
            <p className="ufv-modal-copy">
              Bạn muốn xử lý các thay đổi trước khi quay về chế độ <strong>Chỉ xem</strong> như thế nào?
            </p>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowDirtyExitModal(false)}>
                Tiếp tục sửa
              </button>
              <button className="ufv-btn ufv-btn-danger" onClick={discardAndExitEdit}>
                Bỏ thay đổi
              </button>
              <button className="ufv-btn ufv-btn-success" onClick={saveAndExitEdit}>
                Lưu &amp; Về Chỉ xem
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
