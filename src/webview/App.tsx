// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  EditMode,
  FileMetadata,
  ResolvedLocale,
  UiLanguageMode,
  UiThemeMode,
  ViewerKind,
  ViewerPayload,
} from '../core/protocol';
import { Icon } from './components/Icons';
import { I18nContext, createI18nValue, type I18nKey } from './i18n';
import { getVsCodeApi, onHostMessage } from './vscodeApi';

interface ErrorBoundaryProps {
  resetKey: string;
  onOpenHex: () => void;
  fallbackLabel: string;
  retryLabel: string;
  children: ReactNode;
}

class ViewerErrorBoundary extends Component<ErrorBoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="ufv-center-state">
          <div className="ufv-error-box">
            <strong>{this.state.error.message || 'Viewer render error'}</strong>
          </div>
          <div className="ufv-actions-group">
            <button
              className="ufv-btn"
              onClick={() => {
                this.setState({ error: null });
                getVsCodeApi().postMessage({ type: 'requestReload' });
              }}
            >
              {this.props.retryLabel}
            </button>
            <button className="ufv-btn ufv-btn-primary" onClick={this.props.onOpenHex}>
              {this.props.fallbackLabel}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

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

const VIEW_LABEL_KEYS: Record<ViewerKind, I18nKey> = {
  spreadsheet: 'view.spreadsheet',
  word: 'view.word',
  presentation: 'view.presentation',
  pdf: 'view.pdf',
  svg: 'view.svg',
  archive: 'view.archive',
  xapk: 'view.xapk',
  sqlite: 'view.sqlite',
  sqlDump: 'view.sqlDump',
  epub: 'view.epub',
  notebook: 'view.notebook',
  media: 'view.media',
  font: 'view.font',
  email: 'view.email',
  cert: 'view.cert',
  encrypted: 'view.encrypted',
  text: 'view.text',
  hex: 'view.hex',
};

const EDITABLE_KINDS = new Set<ViewerKind>([
  'spreadsheet',
  'word',
  'presentation',
  'pdf',
  'svg',
  'archive',
  'sqlite',
  'sqlDump',
  'text',
  'hex',
]);

export default function App() {
  const [locale, setLocale] = useState<ResolvedLocale>(() => {
    const attr = document.documentElement.dataset.ufvLang;
    return attr === 'vi' ? 'vi' : 'en';
  });
  const i18n = useMemo(() => createI18nValue(locale), [locale]);
  const { t } = i18n;

  const [metadata, setMetadata] = useState<FileMetadata | null>(null);
  const [payload, setPayload] = useState<ViewerPayload | null>(null);
  const [status, setStatus] = useState<StatusState | null>(() => ({
    state: 'loading',
    message: createI18nValue(document.documentElement.dataset.ufvLang === 'vi' ? 'vi' : 'en').t('app.initializing'),
  }));
  const [initStalled, setInitStalled] = useState(false);
  const settledInitRef = useRef(false);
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
  const [showTopMenu, setShowTopMenu] = useState(false);
  const topMenuRef = useRef<HTMLDivElement | null>(null);
  const editStateRef = useRef({ canEdit: false, dirty: false, isEditableViewer: false });
  const [theme, setTheme] = useState<UiThemeMode>(() => {
    const attr = document.documentElement.dataset.ufvTheme;
    return attr === 'light' || attr === 'dark' ? attr : 'auto';
  });

  useEffect(() => {
    if (!showTopMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (topMenuRef.current && !topMenuRef.current.contains(e.target as Node)) {
        setShowTopMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowTopMenu(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showTopMenu]);

  useEffect(() => {
    document.documentElement.dataset.ufvTheme = theme;
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.ufvLang = locale;
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    const unsub = onHostMessage((msg) => {
      switch (msg.type) {
        case 'init':
          settledInitRef.current = true;
          setInitStalled(false);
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
          if (msg.metadata.resolvedLocale) {
            setLocale(msg.metadata.resolvedLocale);
          }
          setStatus(null);
          setFileChanged(false);
          setSiblingAlert(null);
          setDirty(false);
          break;
        case 'themeChanged':
          setTheme(msg.theme);
          break;
        case 'languageChanged':
          setLocale(msg.resolvedLocale);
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
          if (msg.state === 'error' || msg.state === 'blocked') {
            settledInitRef.current = true;
            setInitStalled(false);
          }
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
        const st = editStateRef.current;
        if (!st.isEditableViewer) return;
        if (!e.shiftKey && !st.canEdit && !st.dirty) return;
        getVsCodeApi().postMessage({ type: 'requestSave', saveAs: e.shiftKey });
      }
    };
    window.addEventListener('keydown', onKeyDown);

    getVsCodeApi().postMessage({ type: 'ready' });
    // Keep retrying `ready` until an actual `init` or terminal error/blocked arrives
    // (never stop early on transient queued/loading pings if `init` got dropped during tab switch).
    let attempts = 0;
    const retryTimer = window.setInterval(() => {
      if (settledInitRef.current) {
        window.clearInterval(retryTimer);
        return;
      }
      attempts++;
      getVsCodeApi().postMessage({ type: 'ready' });
      if (attempts >= 12) {
        setInitStalled(true);
      }
      if (attempts >= 30) {
        window.clearInterval(retryTimer);
      }
    }, 350);

    return () => {
      unsub();
      window.clearInterval(retryTimer);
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
  editStateRef.current = { canEdit, dirty, isEditableViewer };

  const switchView = (nextView: ViewerKind) => {
    getVsCodeApi().postMessage({ type: 'requestReload', switchView: nextView });
  };

  const changeTheme = (nextTheme: UiThemeMode) => {
    setTheme(nextTheme);
    getVsCodeApi().postMessage({ type: 'setTheme', theme: nextTheme });
  };

  const changeLanguage = (nextLang: ResolvedLocale) => {
    setLocale(nextLang);
    const langMode: UiLanguageMode = nextLang;
    getVsCodeApi().postMessage({ type: 'setLanguage', language: langMode });
  };

  const requestModeChange = (nextMode: EditMode) => {
    if (!metadata || nextMode === editMode) return;
    if (nextMode === 'edit') {
      if (editLocked) {
        setEditNotice(metadata.editLockReason ?? t('app.editLockedDefault'));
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
      ? t('app.saveAsExt', { ext: metadata.saveTargetExt })
      : t('app.saveLabel');

  const editLockTitle = metadata?.editLockReason
    ? metadata.editLockReason
    : !metadata?.isWorkspaceTrusted
      ? t('app.editLockedUntrusted')
      : t('app.enableEditTitle');

  return (
    <I18nContext.Provider value={i18n}>
    <div className="ufv-shell">
      {metadata && (
        <header className="ufv-toolbar">
          <div className="ufv-file-group" title={`${metadata.fileName} · ${formatSize(metadata.fileSize)} · ${metadata.detectedMime}`}>
            <span className={`ufv-ext-pill ufv-ext-${metadata.viewerKind}`}>{extLabel}</span>
            <span className="ufv-title">
              {dirty && <span className="ufv-dirty-dot">● </span>}
              {metadata.fileName}
            </span>
            <span className="ufv-meta-muted ufv-hide-narrow">{formatSize(metadata.fileSize)}</span>
            {metadata.encoding && <span className="ufv-meta-muted ufv-hide-narrow">· {metadata.encoding}</span>}
            {!metadata.isWorkspaceTrusted && (
              <span className="ufv-badge ufv-badge-warn">{t('app.readOnlyBadge')}</span>
            )}
          </div>

          <div className="ufv-actions-group">
            {isEditableViewer && (
              <div className="ufv-seg ufv-mode-seg" title={t('app.safeModeGroupTitle')}>
                <button
                  type="button"
                  className={`ufv-seg-btn ${editMode === 'view' ? 'ufv-seg-btn-active' : ''}`}
                  onClick={() => requestModeChange('view')}
                  title={t('app.viewModeTitle')}
                >
                  <Icon name="eye" />
                  <span>{t('app.viewModeBtn')}</span>
                </button>
                <button
                  type="button"
                  className={`ufv-seg-btn ${editMode === 'edit' ? 'ufv-seg-btn-edit-active' : ''}`}
                  onClick={() => requestModeChange('edit')}
                  disabled={editLocked}
                  title={editLockTitle}
                >
                  <Icon name="edit" />
                  <span>{t('app.editModeBtn')}</span>
                </button>
              </div>
            )}

            {isEditableViewer && metadata.availableViews.length > 1 && <span className="ufv-divider" />}

            {metadata.availableViews.length > 1 && (
              <div className="ufv-seg">
                {metadata.availableViews.map((v) => (
                  <button
                    type="button"
                    key={v}
                    className={`ufv-seg-btn ${metadata.viewerKind === v ? 'ufv-seg-btn-active' : ''}`}
                    onClick={() => switchView(v)}
                  >
                    {t(VIEW_LABEL_KEYS[v])}
                  </button>
                ))}
              </div>
            )}

            {isEditableViewer && metadata.isWorkspaceTrusted && (editMode === 'edit' || dirty) && (
              <button
                type="button"
                className={`ufv-btn ${dirty ? 'ufv-btn-success' : 'ufv-btn-primary'}`}
                title={t('app.saveTitle')}
                onClick={() => getVsCodeApi().postMessage({ type: 'requestSave', saveAs: false })}
              >
                {saveLabel}
              </button>
            )}

            <div className="ufv-menu-wrap" ref={topMenuRef}>
              <button
                type="button"
                className={`ufv-btn ufv-btn-ghost ufv-icon-more ${showTopMenu ? 'ufv-btn-active' : ''}`}
                title={t('app.moreMenuTitle')}
                aria-label={t('app.moreMenuTitle')}
                aria-expanded={showTopMenu}
                onClick={() => setShowTopMenu((v) => !v)}
              >
                <Icon name="more" />
              </button>

              {showTopMenu && (
                <div className="ufv-dropdown ufv-dropdown-right">
                  <div className="ufv-dropdown-section">
                    <span className="ufv-dropdown-label">{t('app.themeSection')}</span>
                    <div className="ufv-seg" title={t('app.themeGroupTitle')}>
                      <button
                        type="button"
                        className={`ufv-seg-btn ${theme === 'auto' ? 'ufv-seg-btn-active' : ''}`}
                        onClick={() => changeTheme('auto')}
                        title={t('app.themeAutoTitle')}
                      >
                        <Icon name="contrast" />
                      </button>
                      <button
                        type="button"
                        className={`ufv-seg-btn ${theme === 'light' ? 'ufv-seg-btn-active' : ''}`}
                        onClick={() => changeTheme('light')}
                        title={t('app.themeLightTitle')}
                      >
                        <Icon name="sun" />
                      </button>
                      <button
                        type="button"
                        className={`ufv-seg-btn ${theme === 'dark' ? 'ufv-seg-btn-active' : ''}`}
                        onClick={() => changeTheme('dark')}
                        title={t('app.themeDarkTitle')}
                      >
                        <Icon name="moon" />
                      </button>
                    </div>
                  </div>

                  <div className="ufv-dropdown-section">
                    <span className="ufv-dropdown-label">{t('app.langSection')}</span>
                    <div className="ufv-seg" title={t('app.langGroupTitle')}>
                      <button
                        type="button"
                        className={`ufv-seg-btn ${locale === 'en' ? 'ufv-seg-btn-active' : ''}`}
                        onClick={() => changeLanguage('en')}
                        title={t('app.langEnTitle')}
                      >
                        EN
                      </button>
                      <button
                        type="button"
                        className={`ufv-seg-btn ${locale === 'vi' ? 'ufv-seg-btn-active' : ''}`}
                        onClick={() => changeLanguage('vi')}
                        title={t('app.langViTitle')}
                      >
                        VI
                      </button>
                    </div>
                  </div>

                  {(hasMarkdown || (isEditableViewer && metadata.isWorkspaceTrusted)) && (
                    <>
                      <div className="ufv-dropdown-sep" />
                      <div className="ufv-dropdown-heading">{t('app.exportSection')}</div>
                    </>
                  )}

                  {hasMarkdown && hiddenCount > 0 && (
                    <label className="ufv-dropdown-check" title={t('app.hiddenToggleTitle')}>
                      <input
                        type="checkbox"
                        checked={includeHiddenInMd}
                        onChange={(e) => setIncludeHiddenInMd(e.target.checked)}
                      />
                      <span>{t('app.hiddenCount', { count: hiddenCount })}</span>
                    </label>
                  )}

                  {hasMarkdown && (
                    <>
                      <button
                        type="button"
                        className="ufv-dropdown-item"
                        title={t('app.copyMdTitle')}
                        onClick={() => {
                          setShowTopMenu(false);
                          getVsCodeApi().postMessage({ type: 'copyMarkdown', includeHidden: includeHiddenInMd });
                        }}
                      >
                        <span>{t('app.copyMdBtn')}</span>
                        <span className="ufv-dropdown-kbd">AI</span>
                      </button>
                      <button
                        type="button"
                        className="ufv-dropdown-item"
                        title={t('app.openMdTabTitle')}
                        onClick={() => {
                          setShowTopMenu(false);
                          getVsCodeApi().postMessage({ type: 'exportMarkdownFile', includeHidden: includeHiddenInMd });
                        }}
                      >
                        <span>{t('app.openMdTabBtn')}</span>
                      </button>
                    </>
                  )}

                  {isEditableViewer && metadata.isWorkspaceTrusted && (
                    <button
                      type="button"
                      className="ufv-dropdown-item"
                      title={t('app.saveAsTitle')}
                      onClick={() => {
                        setShowTopMenu(false);
                        getVsCodeApi().postMessage({ type: 'requestSave', saveAs: true });
                      }}
                    >
                      <span>{t('app.saveAsBtn')}</span>
                      <span className="ufv-dropdown-kbd">Ctrl+Shift+S</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>
      )}

      {toast && (
        <div className="ufv-toast">
          <Icon name="check" />
          <span>{toast}</span>
        </div>
      )}

      {editNotice && (
        <div className="ufv-banner">
          <span className="ufv-inline-icon">
            <Icon name="lock" />
            <span>{editNotice}</span>
          </span>
          <button type="button" className="ufv-btn ufv-btn-ghost" onClick={() => setEditNotice(null)}>
            <Icon name="close" />
          </button>
        </div>
      )}

      {siblingAlert && (
        <div className="ufv-banner ufv-banner-info">
          <span className="ufv-inline-icon">
            <Icon name="refresh" />
            <span>{siblingAlert}</span>
          </span>
          <button
            type="button"
            className="ufv-btn ufv-btn-primary"
            onClick={() => getVsCodeApi().postMessage({ type: 'requestReload' })}
          >
            {t('app.reloadBtn')}
          </button>
        </div>
      )}

      {fileChanged && (
        <div className="ufv-banner">
          <span className="ufv-inline-icon">
            <Icon name="info" />
            <span>{t('app.fileChangedDisk')}</span>
          </span>
          <button
            type="button"
            className="ufv-btn ufv-btn-primary"
            onClick={() => getVsCodeApi().postMessage({ type: 'requestReload' })}
          >
            {t('app.reloadBtn')}
          </button>
        </div>
      )}

      {metadata?.editLockReason && metadata.isWorkspaceTrusted && (
        <div className="ufv-banner">
          <span className="ufv-inline-icon">
            <Icon name="lock" />
            <span>{metadata.editLockReason}</span>
          </span>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="ufv-banner">
          <span className="ufv-inline-icon">
            <Icon name="alert" />
            <span>{warnings.join(' · ')}</span>
          </span>
        </div>
      )}

      <div className="ufv-body">
        {status ? (
          <div className="ufv-center-state">
            <div className={status.state === 'error' || status.state === 'blocked' ? 'ufv-error-box' : ''}>
              <strong>{status.message}</strong>
              {status.detail && <p>{status.detail}</p>}
              {initStalled && !status.detail && (
                <p className="ufv-meta-muted">{t('app.initStalledHint')}</p>
              )}
            </div>
            <div className="ufv-actions-group">
              {initStalled && (
                <button
                  type="button"
                  className="ufv-btn ufv-btn-primary"
                  onClick={() => {
                    setInitStalled(false);
                    getVsCodeApi().postMessage({ type: 'ready' });
                    getVsCodeApi().postMessage({ type: 'requestReload' });
                  }}
                >
                  {t('app.reloadBtn')}
                </button>
              )}
              {status.canOpenAsHex && (
                <button
                  className="ufv-btn ufv-btn-primary"
                  onClick={() => getVsCodeApi().postMessage({ type: 'openAsHex' })}
                >
                  {t('app.openHexFallback')}
                </button>
              )}
            </div>
          </div>
        ) : (
          payload && (
            <ViewerErrorBoundary
              resetKey={`${metadata?.fileName ?? ''}:${payload.kind}:${metadata?.mtimeMs ?? 0}`}
              onOpenHex={() => getVsCodeApi().postMessage({ type: 'openAsHex' })}
              fallbackLabel={t('app.openHexFallback')}
              retryLabel={t('app.reloadBtn')}
            >
            <Suspense fallback={<div className="ufv-center-state">{t('app.loadingViewer')}</div>}>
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
                <SqlDumpViewer payload={payload} canEdit={canEdit} />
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
            </ViewerErrorBoundary>
          )
        )}
      </div>

      {showEditConfirm && (
        <div className="ufv-modal-backdrop" onClick={() => setShowEditConfirm(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('app.confirmEditTitle')}</h3>
            <p className="ufv-modal-copy">
              {t('app.confirmEditBody1')}
              <strong>{t('app.confirmEditReadOnly')}</strong>
              {t('app.confirmEditBody2')}
              <strong>{t('app.confirmEditEdit')}</strong>
              {t('app.confirmEditBody3')}
              <strong>{t('app.confirmEditSave')}</strong>
              {t('app.confirmEditBody4')}
              <code>.bak</code>
              {t('app.confirmEditBody5')}
            </p>
            <p className="ufv-meta-muted ufv-wrap-badge">
              {t('app.confirmEditNote1')}
              <strong>{t('app.confirmEditHotExit')}</strong>
              {t('app.confirmEditNote2')}
            </p>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowEditConfirm(false)}>
                {t('app.keepReadOnlyBtn')}
              </button>
              <button className="ufv-btn ufv-btn-primary" onClick={confirmEnterEdit}>
                {t('app.enableEditBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDirtyExitModal && (
        <div className="ufv-modal-backdrop" onClick={() => setShowDirtyExitModal(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('app.dirtyExitTitle')}</h3>
            <p className="ufv-modal-copy">
              {t('app.dirtyExitBody1')}
              <strong>{t('app.confirmEditReadOnly')}</strong>
              {t('app.dirtyExitBody2')}
            </p>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowDirtyExitModal(false)}>
                {t('app.continueEditBtn')}
              </button>
              <button className="ufv-btn ufv-btn-danger" onClick={discardAndExitEdit}>
                {t('app.discardExitBtn')}
              </button>
              <button className="ufv-btn ufv-btn-success" onClick={saveAndExitEdit}>
                {t('app.saveAndExitBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </I18nContext.Provider>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
