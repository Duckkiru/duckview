// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import * as vscode from 'vscode';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createHexPayload, readHexChunk } from '../adapters/hexAdapter';
import { createMediaPayload } from '../adapters/mediaAdapter';
import { createPdfPayload } from '../adapters/pdfAdapter';
import { parseSqlDump } from '../adapters/sqlDumpParser';
import { createSqlitePayload } from '../adapters/sqliteAdapter';
import type { ParsedWorkbook } from '../adapters/spreadsheetAdapter';
import {
  applyHexPatchesInPlace,
  atomicWriteBytes,
  checkSqliteWalSidecars,
  type HexBytePatch,
} from './atomicWriter';
import { ChunkedReader } from './chunkedReader';
import { CircuitBreaker } from './circuitBreaker';
import { buildWebviewCsp, createCspNonce, getCspProfileForViewer, predictInitialCspKind } from './csp';
import { convertDocumentToPdfWithLibreOffice, detectExternalTool } from './externalTools';
import { createFileAccessor, shouldReportExternalFileChange, type FileAccessor, type FileDisposable } from './fileAccessor';
import { detectFileFormat } from './formatDetector';
import { resolveUiLocale, tHost, type HostI18nKey } from './hostI18n';
import { buildSafeMarkdownExport } from './markdownExporter';
import { MemoryBudgetManager, type MemoryLease } from './memoryBudgetManager';
import { OpenQueue, type OpenSlot } from './openQueue';
import type {
  EditMode,
  FileMetadata,
  HostToWebviewMessage,
  PresentationSlide,
  ResolvedLocale,
  SafeMarkdownExport,
  SqlDumpPayload,
  SqliteBrowseData,
  SqliteIntegrityData,
  SqliteOverviewInfo,
  SqliteSqlData,
  SqliteStructureInfo,
  SpreadsheetFilterOptions,
  UiLanguageMode,
  UiThemeMode,
  ViewerKind,
  ViewerPayload,
  WebviewToHostMessage,
} from './protocol';
import { buildSafeDbTableMarkdown } from './sqliteHelpers';
import { applySqlDumpMutation } from './sqlDumpMutations';
import { parseHexPattern, searchHexStream } from './hexSearch';
import { deleteHotExitBackup, readHotExitBackup, writeHotExitBackup } from './hotExitStore';
import { filterSheetRows, formatRowsAsTsv, invalidateSheetSearchIndex } from './spreadsheetSearch';
import { SqliteQueryCancelledError, SqliteWorkerClient } from './sqliteWorkerClient';
import { WorkerOomOrCrashError, WorkerPool } from './workerPool';
import type { WorkerParseResponse, WorkerRequest } from '../workers/parseWorker';

const nodeRequire = createRequire(__filename);
const lazyCache = new Map<string, unknown>();

function loadLazyModule<T>(extensionPath: string, bundleFile: string): T {
  const fullPath = join(extensionPath, 'dist', 'lazy', bundleFile);
  const cached = lazyCache.get(fullPath);
  if (cached) return cached as T;
  const loaded = nodeRequire(fullPath) as T;
  lazyCache.set(fullPath, loaded);
  return loaded;
}

type PdfEditBundle = typeof import('../lazy/pdfEdit');
type FontLoadBundle = typeof import('../lazy/fontLoad');
type EmlLoadBundle = typeof import('../lazy/emlLoad');
type DocOpsBundle = typeof import('../lazy/docOps');

const MAX_FULL_PARSE_BYTES = 100 * 1024 * 1024;
const SQLITE_WASM_CAP = 500 * 1024 * 1024;
export const ORPHAN_TMP_STATE_KEY = 'ufv.orphanTmpFiles';
const UI_THEME_STATE_KEY = 'ufv.ui.theme';
const UI_LANG_STATE_KEY = 'ufv.ui.language';

export interface SiblingSaveEvent {
  uriString: string;
  sourceSessionId: string;
  savedPath: string;
}

export interface UniversalDocument extends vscode.CustomDocument {
  readonly uri: vscode.Uri;
  backupId?: string;
}

interface SessionResources {
  readonly sessionId: string;
  document: UniversalDocument;
  panel: vscode.WebviewPanel;
  abortController: AbortController;
  accessor: FileAccessor;
  chunkedReader: ChunkedReader;
  watcher?: FileDisposable;
  openSlot?: OpenSlot;
  leases: MemoryLease[];
  cachedWorkbook?: ParsedWorkbook;
  cachedWordHtml?: string;
  cachedSlides?: PresentationSlide[];
  cachedPdfBytes?: Uint8Array;
  cachedZipBytes?: Uint8Array;
  cachedTextContent?: string;
  cachedSqlDumpPayload?: SqlDumpPayload;
  sqliteClient?: SqliteWorkerClient;
  sqliteHasActiveWal?: boolean;
  activeSqlQueryId?: string;
  pendingHexPatches: HexBytePatch[];
  lastMarkdownExport?: SafeMarkdownExport;
  lastMetadata?: FileMetadata;
  lastPayload?: ViewerPayload;
  lastStatus?: Extract<HostToWebviewMessage, { type: 'status' }>;
  isLoading: boolean;
  loadGeneration: number;
  editMode: EditMode;
  editLockReason?: string;
  editConfirmedInTab: boolean;
  dirty: boolean;
  backupCreated: boolean;
  lastKnownStat?: { size: number; mtimeMs: number };
  lastSavedStat?: { size: number; mtimeMs: number };
  lastSavedAtMs: number;
  disposed: boolean;
}

export class UniversalViewerProvider implements vscode.CustomEditorProvider<UniversalDocument> {
  private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentEditEvent<UniversalDocument>
  >();
  readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  // Bug #1 fix: key by unique `sessionId` (UUID), never by URI alone!
  private readonly sessions = new Map<string, SessionResources>();
  private readonly openQueue: OpenQueue;
  private readonly memoryBudget: MemoryBudgetManager;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly workerPool: WorkerPool<WorkerRequest, unknown>;
  private readonly siblingSub: vscode.Disposable;
  private readonly logChannel?: vscode.OutputChannel;
  private libreOfficePathCache: string | null | undefined = undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly forceHexOnly = false,
    private readonly siblingBus?: vscode.EventEmitter<SiblingSaveEvent>,
    logChannel?: vscode.OutputChannel,
  ) {
    this.logChannel = logChannel;
    const cfg = vscode.workspace.getConfiguration('universalViewer');
    this.openQueue = new OpenQueue(cfg.get<number>('limits.maxConcurrentOpens', 8), 32);
    this.memoryBudget = new MemoryBudgetManager(cfg.get<number>('limits.totalMemoryBudgetMb', 1024));
    this.circuitBreaker = new CircuitBreaker(3, 5 * 60 * 1000);
    this.workerPool = new WorkerPool<WorkerRequest, unknown>({
      workerScriptPath: join(context.extensionPath, 'dist', 'workers', 'parseWorker.js'),
      maxOldGenerationSizeMb: cfg.get<number>('limits.workerMaxHeapMb', 256),
    });

    this.siblingSub = siblingBus
      ? siblingBus.event((ev) => {
          const loc = this.getResolvedLocale();
          for (const s of this.sessions.values()) {
            if (!s.disposed && s.sessionId !== ev.sourceSessionId && s.document.uri.toString() === ev.uriString) {
              void s.panel.webview.postMessage({
                type: 'siblingTabSaved',
                message: tHost(loc, 'siblingTabSaved', { name: basename(ev.savedPath) }),
              } satisfies HostToWebviewMessage);
            }
          }
        })
      : { dispose: () => {} };
  }

  private logDiag(msg: string): void {
    try {
      this.logChannel?.appendLine(`[${new Date().toISOString()}] ${msg}`);
    } catch {
      // Never throw from diagnostic logging
    }
  }

  private getSessionsForUri(uri: vscode.Uri): SessionResources[] {
    const target = uri.toString();
    return Array.from(this.sessions.values()).filter((s) => !s.disposed && s.document.uri.toString() === target);
  }

  private trackTempFile(tmpPath: string): void {
    const current = this.context.globalState.get<string[]>(ORPHAN_TMP_STATE_KEY, []);
    if (!current.includes(tmpPath)) {
      void this.context.globalState.update(ORPHAN_TMP_STATE_KEY, [...current, tmpPath]);
    }
  }

  private untrackTempFile(tmpPath: string): void {
    const current = this.context.globalState.get<string[]>(ORPHAN_TMP_STATE_KEY, []);
    if (current.includes(tmpPath)) {
      void this.context.globalState.update(
        ORPHAN_TMP_STATE_KEY,
        current.filter((p) => p !== tmpPath),
      );
    }
  }

  async openCustomDocument(
    uri: vscode.Uri,
    openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken,
  ): Promise<UniversalDocument> {
    return { uri, backupId: openContext.backupId, dispose: () => {} };
  }

  async saveCustomDocument(
    document: UniversalDocument,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const candidates = this.getSessionsForUri(document.uri);
    const session = candidates.find((s) => s.dirty) ?? candidates[0];
    if (!session) return;
    await this.performSave(session, false);
  }

  async saveCustomDocumentAs(
    document: UniversalDocument,
    destination: vscode.Uri,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const candidates = this.getSessionsForUri(document.uri);
    const session = candidates.find((s) => s.dirty) ?? candidates[0];
    if (!session) return;
    await this.performSaveToUri(session, destination, false);
  }

  async revertCustomDocument(
    document: UniversalDocument,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    for (const session of this.getSessionsForUri(document.uri)) {
      await deleteHotExitBackup(document.backupId);
      document.backupId = undefined;
      session.dirty = false;
      session.pendingHexPatches = [];
      void session.panel.webview.postMessage({ type: 'dirtyState', dirty: false } satisfies HostToWebviewMessage);
      void session.panel.webview.postMessage({
        type: 'fileChanged',
        mtimeMs: Date.now(),
        fileSize: 0,
      } satisfies HostToWebviewMessage);
    }
  }

  async backupCustomDocument(
    document: UniversalDocument,
    context: vscode.CustomDocumentBackupContext,
    _cancellation: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    const candidates = this.getSessionsForUri(document.uri);
    const session = candidates.find((s) => s.dirty) ?? candidates[0];
    const destPath = context.destination.fsPath;
    if (session?.dirty && session.lastMetadata && destPath) {
      const kind = session.lastMetadata.viewerKind;
      try {
        if (kind === 'sqlite' && session.sqliteClient) {
          const bytes = (await session.sqliteClient.call('exportBytes')) as Uint8Array;
          await writeHotExitBackup(destPath, {
            viewerKind: 'sqlite',
            originalUri: document.uri.toString(),
            bytesBase64: Buffer.from(bytes).toString('base64'),
          });
        } else if (kind === 'spreadsheet' && session.cachedWorkbook) {
          await writeHotExitBackup(destPath, {
            viewerKind: 'spreadsheet',
            originalUri: document.uri.toString(),
            workbook: session.cachedWorkbook,
          });
        } else if (kind === 'word' && session.cachedWordHtml !== undefined) {
          await writeHotExitBackup(destPath, {
            viewerKind: 'word',
            originalUri: document.uri.toString(),
            wordHtml: session.cachedWordHtml,
          });
        } else if (kind === 'presentation' && session.cachedSlides) {
          await writeHotExitBackup(destPath, {
            viewerKind: 'presentation',
            originalUri: document.uri.toString(),
            slides: session.cachedSlides,
          });
        } else if (kind === 'pdf' && session.cachedPdfBytes) {
          await writeHotExitBackup(destPath, {
            viewerKind: 'pdf',
            originalUri: document.uri.toString(),
            bytesBase64: Buffer.from(session.cachedPdfBytes).toString('base64'),
          });
        } else if (kind === 'archive' && session.cachedZipBytes) {
          await writeHotExitBackup(destPath, {
            viewerKind: 'archive',
            originalUri: document.uri.toString(),
            bytesBase64: Buffer.from(session.cachedZipBytes).toString('base64'),
          });
        } else if ((kind === 'text' || kind === 'svg' || kind === 'sqlDump') && session.cachedTextContent !== undefined) {
          await writeHotExitBackup(destPath, {
            viewerKind: kind,
            originalUri: document.uri.toString(),
            textContent: session.cachedTextContent,
          });
        } else if (kind === 'hex' && session.pendingHexPatches.length > 0) {
          await writeHotExitBackup(destPath, {
            viewerKind: 'hex',
            originalUri: document.uri.toString(),
            hexPatches: session.pendingHexPatches,
          });
        }
        document.backupId = destPath;
      } catch {
        // Best-effort Hot Exit backup; never crash shutdown flow
      }
    }
    return {
      id: destPath || context.destination.toString(),
      delete: () => {
        void deleteHotExitBackup(destPath);
        if (document.backupId === destPath) {
          document.backupId = undefined;
        }
      },
    };
  }

  async resolveCustomEditor(
    document: UniversalDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    const sessionId = randomUUID();
    const webviewDistDir = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview');
    const localRoots = [webviewDistDir];
    if (document.uri.scheme === 'file') {
      localRoots.push(vscode.Uri.file(dirname(document.uri.fsPath)));
    }

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: localRoots,
    };

    const accessor = createFileAccessor(document.uri, vscode.workspace.fs, (uri, onChange) => {
      const pattern = new vscode.RelativePattern(
        vscode.Uri.joinPath(vscode.Uri.parse(uri.toString()), '..'),
        uri.path.split('/').pop() ?? '*',
      );
      const w = vscode.workspace.createFileSystemWatcher(pattern);
      const sub = w.onDidChange(() => onChange());
      return {
        dispose: () => {
          sub.dispose();
          w.dispose();
        },
      };
    });

    const chunkedReader = new ChunkedReader(accessor, {
      chunkSize: 64 * 1024,
      maxCachedChunks: 16,
      budgetManager: this.memoryBudget,
    });

    const session: SessionResources = {
      sessionId,
      document,
      panel: webviewPanel,
      abortController: new AbortController(),
      accessor,
      chunkedReader,
      leases: [],
      pendingHexPatches: [],
      isLoading: false,
      loadGeneration: 0,
      editMode: 'view', // Read-First: ALWAYS open in Read-Only mode!
      editConfirmedInTab: false,
      dirty: false,
      backupCreated: false,
      lastSavedAtMs: 0,
      disposed: false,
    };
    this.sessions.set(sessionId, session);

    let currentViewOverride: ViewerKind | undefined = this.forceHexOnly ? 'hex' : undefined;
    let currentEncodingOverride: string | undefined;
    let activeCspKind: ViewerKind = currentViewOverride ?? predictInitialCspKind(accessor.fileName);
    let pendingInit: { metadata: FileMetadata; payload: ViewerPayload } | null = null;

    const cspKey = (k: ViewerKind) => JSON.stringify(getCspProfileForViewer(k));

    const post = (msg: HostToWebviewMessage, retryAttempt = 0) => {
      if (session.disposed) return;
      if (msg.type === 'status') {
        session.lastStatus = msg;
      } else if (msg.type === 'init') {
        session.lastMetadata = msg.metadata;
        session.lastPayload = msg.payload;
        session.lastStatus = undefined;
      }
      Promise.resolve(webviewPanel.webview.postMessage(msg)).then(
        (delivered) => {
          if (delivered === false && msg.type === 'init' && !session.disposed && retryAttempt < 5) {
            const delayMs = [150, 300, 600, 1000, 1500][retryAttempt] ?? 1000;
            this.logDiag(`postMessage(init) dropped for ${accessor.fileName} — retry #${retryAttempt + 1} in ${delayMs}ms`);
            setTimeout(() => {
              if (!session.disposed && session.lastPayload === msg.payload) {
                post(msg, retryAttempt + 1);
              }
            }, delayMs);
          }
        },
        (err) => {
          this.logDiag(`postMessage(${msg.type}) rejected for ${accessor.fileName}: ${err instanceof Error ? err.message : String(err)}`);
        },
      );
    };

    const buildReplayPayload = (): ViewerPayload | undefined => {
      const p = session.lastPayload;
      if (!p) return undefined;
      if (p.kind === 'word' && session.cachedWordHtml !== undefined) {
        return { ...p, sanitizedHtml: session.cachedWordHtml };
      }
      if (p.kind === 'presentation' && session.cachedSlides) {
        return { ...p, slides: session.cachedSlides };
      }
      if (p.kind === 'text' && session.cachedTextContent !== undefined) {
        return {
          ...p,
          content: session.cachedTextContent,
          lineCount: session.cachedTextContent.split(/\r?\n/).length,
        };
      }
      if (p.kind === 'svg' && session.cachedTextContent !== undefined) {
        return { ...p, rawXml: session.cachedTextContent };
      }
      if (p.kind === 'spreadsheet' && session.cachedWorkbook) {
        const idx = Math.max(0, Math.min(session.cachedWorkbook.sheets.length - 1, p.activeSheetIndex));
        const sheet = session.cachedWorkbook.sheets[idx];
        if (sheet) {
          return {
            ...p,
            sheets: session.cachedWorkbook.sheets.map((s) => ({
              name: s.name,
              rowCount: s.rows.length,
              colCount: s.colCount,
            })),
            activeSheetIndex: idx,
            rows: sheet.rows.slice(0, 200),
            merges: sheet.merges,
            totalRows: sheet.rows.length,
            startRow: 0,
          };
        }
      }
      return p;
    };

    const ensureEditable = (actionKey: HostI18nKey): boolean => {
      const loc = this.getResolvedLocale();
      if (!vscode.workspace.isTrusted) {
        vscode.window.showWarningMessage(
          tHost(loc, 'actionLockedUntrusted', { action: tHost(loc, actionKey) }),
        );
        return false;
      }
      if (session.editMode !== 'edit') {
        post({
          type: 'editModeChanged',
          mode: 'view',
          reason: session.editLockReason ?? tHost(loc, 'switchToEditFirst'),
        });
        return false;
      }
      return true;
    };

    const markDirty = (label: string, undo: () => void, redo: () => void) => {
      session.dirty = true;
      post({ type: 'dirtyState', dirty: true });
      this._onDidChangeCustomDocument.fire({ document, label, undo, redo });
    };

    const releaseSessionLeases = async () => {
      for (const lease of session.leases.splice(0)) {
        lease.release();
      }
      session.cachedWorkbook = undefined;
      session.cachedWordHtml = undefined;
      session.cachedSlides = undefined;
      session.cachedPdfBytes = undefined;
      session.cachedZipBytes = undefined;
      session.cachedTextContent = undefined;
      session.pendingHexPatches = [];
      if (session.sqliteClient) {
        const client = session.sqliteClient;
        session.sqliteClient = undefined;
        await client.dispose();
      }
    };

    const notifyTriggerSideEffect = (hasTriggers: boolean) => {
      if (!hasTriggers) return;
      const loc = this.getResolvedLocale();
      for (const s of this.getSessionsForUri(document.uri)) {
        void s.panel.webview.postMessage({
          type: 'sqliteTriggerInvalidated',
          message: tHost(loc, 'triggerInvalidated'),
        } satisfies HostToWebviewMessage);
      }
    };

    // Compare against both the loaded snapshot (`lastKnownStat`) and `lastSavedStat`
    // so spurious Windows `fs.watch` events never raise false reload banners.
    session.watcher = accessor.watch(async () => {
      if (session.disposed) return;
      const st = await accessor.stat().catch(() => null);
      if (
        !shouldReportExternalFileChange(
          st,
          session.lastKnownStat,
          session.lastSavedStat,
          session.lastSavedAtMs,
        )
      ) {
        return;
      }
      if (!st) return;
      this.circuitBreaker.reset(document.uri.toString());
      post({ type: 'fileChanged', mtimeMs: st.mtimeMs, fileSize: st.size });
    });

    const loadDocument = async () => {
      if (session.disposed) return;
      const myGen = ++session.loadGeneration;
      session.isLoading = true;
      session.lastPayload = undefined;
      const loc = this.getResolvedLocale();
      let acquiredSlot: OpenSlot | undefined;
      let targetKind: ViewerKind = currentViewOverride ?? 'hex';

      try {
        await releaseSessionLeases();
        if (session.disposed || session.loadGeneration !== myGen) return;
        session.dirty = false;
        session.editMode = 'view';
        session.editLockReason = undefined;
        chunkedReader.clearCache();

        post({ type: 'status', state: 'queued', message: tHost(loc, 'statusWaitingSlot') });

        try {
          acquiredSlot = await this.openQueue.acquire(session.abortController.signal);
          session.openSlot = acquiredSlot;
        } catch (err) {
          post({
            type: 'status',
            state: 'blocked',
            message: err instanceof Error ? err.message : tHost(loc, 'statusUnableSlot'),
          });
          return;
        }

        if (session.disposed || session.loadGeneration !== myGen) return;
        post({ type: 'status', state: 'loading', message: tHost(loc, 'statusInspecting') });

        let stat;
        try {
          stat = await chunkedReader.stat();
        } catch (err) {
          post({
            type: 'status',
            state: 'error',
            message: tHost(loc, 'statusStatFailed'),
            detail: err instanceof Error ? err.message : String(err),
          });
          return;
        }

        session.lastKnownStat = { size: stat.size, mtimeMs: stat.mtimeMs };
        const fingerprint = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
        const breakerState = this.circuitBreaker.check(document.uri.toString(), fingerprint);

        const headBytes = stat.size > 0 ? await chunkedReader.readRange(0, Math.min(stat.size, 8192)) : new Uint8Array(0);
        const detected = await detectFileFormat(accessor.fileName, headBytes);
        targetKind = currentViewOverride ?? detected.viewerKind;

        if (breakerState.isOpen && targetKind !== 'hex') {
          post({
            type: 'status',
            state: 'blocked',
            message: tHost(loc, 'statusBreakerLocked', { count: breakerState.failureCount }),
            detail: breakerState.lastReason,
            canOpenAsHex: true,
          });
          return;
        }

        const cfg = vscode.workspace.getConfiguration('universalViewer');
        const isTrusted = vscode.workspace.isTrusted;
        const confirmBeforeEdit = cfg.get<boolean>('ui.confirmBeforeEdit', true);

        if (targetKind === 'presentation' && this.libreOfficePathCache === undefined && isTrusted) {
          this.libreOfficePathCache = await detectExternalTool('libreoffice', {
            libreOfficePath: cfg.get<string>('tools.libreOfficePath', ''),
          });
        }

        const metadata: FileMetadata = {
          fileName: accessor.fileName,
          fileSize: stat.size,
          mtimeMs: stat.mtimeMs,
          extension: detected.extension,
          detectedMime: detected.detectedMime,
          detectedExt: detected.detectedExt,
          isWorkspaceTrusted: isTrusted,
          uiTheme: this.getUiTheme(),
          uiLanguage: this.getUiLanguage(),
          resolvedLocale: loc,
          editMode: session.editMode,
          editLockReason: !isTrusted ? tHost(loc, 'lockUntrusted') : undefined,
          confirmBeforeEdit,
          isLegacyFormat: detected.isLegacyFormat,
          saveTargetExt: detected.saveTargetExt,
          canDirectSave: isTrusted && !detected.isLegacyFormat,
          viewerKind: targetKind,
          availableViews: detected.availableViews,
        };

        if (cspKey(targetKind) !== cspKey(activeCspKind)) {
          activeCspKind = targetKind;
          session.isLoading = false;
          webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview, targetKind);
          return;
        }
        session.lastMetadata = metadata;

      // 1. Chunked Hex Viewer
      if (targetKind === 'hex') {
        const payload = await createHexPayload(chunkedReader, stat.size);
        post({ type: 'init', metadata, payload });
        return;
      }

      // 1b. Media Viewer (streamed directly via webview URI)
      if (targetKind === 'media') {
        const mediaKind: 'image' | 'audio' | 'video' =
          detected.detectedMime.startsWith('audio/') ||
          ['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac'].includes(detected.extension)
            ? 'audio'
            : detected.detectedMime.startsWith('video/') ||
                ['.mp4', '.webm', '.mov', '.mkv'].includes(detected.extension)
              ? 'video'
              : 'image';
        const srcUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
        const headForExif =
          mediaKind === 'image' ? await chunkedReader.readRange(0, Math.min(stat.size, 64 * 1024)) : undefined;
        const payload = await createMediaPayload({
          mediaKind,
          mimeType: detected.detectedMime,
          webviewUri: srcUri,
          fileSize: stat.size,
          headBytes: headForExif,
        });
        post({ type: 'init', metadata, payload });
        return;
      }

      // 1c. Font Viewer
      if (targetKind === 'font') {
        const fontUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
        const fontBytes = stat.size <= 15 * 1024 * 1024 ? await accessor.readAll(15 * 1024 * 1024) : undefined;
        const { createFontPayload } = loadLazyModule<FontLoadBundle>(this.context.extensionPath, 'fontLoad.js');
        const payload = createFontPayload({
          fontUri,
          fileName: accessor.fileName,
          fontBytes,
          fileSize: stat.size,
        });
        post({ type: 'init', metadata, payload });
        return;
      }

      // 2. SQLite Viewer (dedicated Node worker_threads + WAL sidecar guard + PRAGMA query_only ON)
      if (targetKind === 'sqlite') {
        const headerBytes = await chunkedReader.readRange(0, Math.min(stat.size, 1024));
        const basePayload = createSqlitePayload({ headerBytes, fileSize: stat.size });

        if (stat.size > SQLITE_WASM_CAP) {
          session.editLockReason = tHost(loc, 'lockSqliteOverCap');
          metadata.editLockReason = session.editLockReason;
          post({
            type: 'init',
            metadata,
            payload: {
              kind: 'sqlite',
              fileSize: stat.size,
              overWasmCap: true,
              headerSummary: basePayload.headerSummary,
              warnings: basePayload.warnings,
            },
          });
          return;
        }

        // Bug #4 fix: check for active -wal / -journal / -shm sidecar files!
        let hasActiveWalSidecar = false;
        let walSidecars: Array<{ path: string; size: number }> = [];
        if (accessor.localFsPath) {
          const walStatus = await checkSqliteWalSidecars(accessor.localFsPath);
          hasActiveWalSidecar = walStatus.hasActiveSidecar;
          walSidecars = walStatus.sidecars;
        }
        session.sqliteHasActiveWal = hasActiveWalSidecar;
        if (hasActiveWalSidecar) {
          session.editLockReason = tHost(loc, 'lockSqliteWal');
          metadata.editLockReason = session.editLockReason;
        }

        const lease = this.memoryBudget.tryAcquire(Math.max(4 * 1024 * 1024, stat.size * 2), 'sqlite');
        if (!lease) {
          post({
            type: 'status',
            state: 'blocked',
            message: tHost(loc, 'statusMemoryExceeded'),
            canOpenAsHex: true,
          });
          return;
        }
        session.leases.push(lease);

        const fullBytes = await accessor.readAll(SQLITE_WASM_CAP);
        const hotBackup = document.backupId ? await readHotExitBackup(document.backupId) : null;
        const initialDbBytes =
          hotBackup?.viewerKind === 'sqlite' && hotBackup.bytesBase64
            ? new Uint8Array(Buffer.from(hotBackup.bytesBase64, 'base64'))
            : fullBytes;
        const restoredFromHotExit = Boolean(hotBackup?.viewerKind === 'sqlite' && hotBackup.bytesBase64);

        const client = new SqliteWorkerClient(
          join(this.context.extensionPath, 'dist', 'workers', 'sqliteWorker.js'),
          join(this.context.extensionPath, 'dist', 'webview', 'sql-wasm.wasm'),
          Math.min(512, cfg.get<number>('limits.workerMaxHeapMb', 256) * 2),
        );
        session.sqliteClient = client;

        try {
          await client.open(initialDbBytes);
          const overview = (await client.call('getOverview')) as SqliteOverviewInfo;
          const warnings: string[] = [];
          if (restoredFromHotExit) {
            metadata.hotExitRestored = true;
            session.dirty = true;
            warnings.push(tHost(loc, 'warnHotExitRestored'));
          }
          if (hasActiveWalSidecar) {
            warnings.push(
              tHost(loc, 'warnSqliteWal', { files: walSidecars.map((s) => basename(s.path)).join(', ') }),
            );
          }
          post({
            type: 'init',
            metadata,
            payload: {
              kind: 'sqlite',
              fileSize: stat.size,
              overWasmCap: false,
              headerSummary: basePayload.headerSummary,
              hasActiveWalSidecar,
              walSidecars,
              overview,
              warnings,
            },
          });
          if (restoredFromHotExit) {
            post({ type: 'dirtyState', dirty: true });
          }
        } catch (err) {
          await client.dispose();
          session.sqliteClient = undefined;
          post({
            type: 'status',
            state: 'error',
            message: tHost(loc, 'statusSqliteOpenError'),
            detail: err instanceof Error ? err.message : String(err),
            canOpenAsHex: true,
          });
        }
        return;
      }

      // 3. PDF Viewer + Page Editor
      if (targetKind === 'pdf') {
        const estimatedBytes = Math.min(stat.size, 48 * 1024 * 1024);
        const lease = this.memoryBudget.tryAcquire(estimatedBytes, 'pdf');
        if (!lease) {
          post({
            type: 'status',
            state: 'blocked',
            message: tHost(loc, 'statusMemoryExceeded'),
            canOpenAsHex: true,
          });
          return;
        }
        session.leases.push(lease);

        let pdfBytes: Uint8Array | undefined;
        let pdfWebviewUri: string | undefined;
        if (document.uri.scheme === 'file') {
          // Stream directly via webview URI for ALL local PDFs (instant load, no base64 bloat)
          pdfWebviewUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
          if (stat.size <= 25 * 1024 * 1024) {
            pdfBytes = await accessor.readAll(MAX_FULL_PARSE_BYTES);
            session.cachedPdfBytes = pdfBytes;
          } else {
            pdfBytes = await chunkedReader.readRange(0, Math.min(stat.size, 2 * 1024 * 1024));
          }
        } else {
          pdfBytes = await accessor.readAll(MAX_FULL_PARSE_BYTES);
          session.cachedPdfBytes = pdfBytes;
        }

        const sha = pdfBytes
          ? createHash('sha256').update(pdfBytes.subarray(0, 1024 * 1024)).digest('hex').slice(0, 12)
          : undefined;
        metadata.sha256Short = sha;
        const payload = createPdfPayload({
          bytes: pdfWebviewUri ? undefined : pdfBytes,
          pdfWebviewUri,
          fileSize: stat.size,
          fileName: accessor.fileName,
          sha256Short: sha,
        });
        session.lastMarkdownExport = payload.markdownExport;
        post({ type: 'init', metadata, payload });
        return;
      }

      // 4. Worker-Parsed Rich Viewers
      if (stat.size > MAX_FULL_PARSE_BYTES) {
        post({
          type: 'status',
          state: 'blocked',
          message: tHost(loc, 'statusOverParseCap', { mb: Math.round(stat.size / (1024 * 1024)) }),
          canOpenAsHex: true,
        });
        return;
      }

      const estimatedFootprint = Math.max(4 * 1024 * 1024, stat.size * 3);
      const lease = this.memoryBudget.tryAcquire(estimatedFootprint, targetKind);
      if (!lease) {
        post({
          type: 'status',
          state: 'blocked',
          message: tHost(loc, 'statusMemoryExceeded'),
          canOpenAsHex: true,
        });
        return;
      }
      session.leases.push(lease);

      try {
        const rawBytes = await accessor.readAll(MAX_FULL_PARSE_BYTES);
        if (session.disposed) return;

        const resp = (await this.workerPool.run(
          {
            op: 'parseFile',
            kind: targetKind,
            bytes: rawBytes,
            fileName: accessor.fileName,
            extension: detected.extension,
            overrideEncoding: currentEncodingOverride,
            libreOfficeAvailable: isTrusted && Boolean(this.libreOfficePathCache),
            archiveLimits: { maxRatio: cfg.get<number>('limits.maxZipRatio', 100) },
            sheetLimits: { maxCellDisplayChars: cfg.get<number>('limits.maxCellDisplayChars', 2000) },
          },
          { timeoutMs: 25_000, signal: session.abortController.signal },
        )) as WorkerParseResponse;

        if (session.disposed) return;

        metadata.sha256Short = resp.sha256Short;
        if ('encoding' in resp.payload && resp.payload.encoding) {
          metadata.encoding = resp.payload.encoding;
        }
        if (resp.workbook) session.cachedWorkbook = resp.workbook;
        if (resp.payload.kind === 'word') session.cachedWordHtml = resp.payload.sanitizedHtml;
        if (resp.payload.kind === 'presentation') session.cachedSlides = resp.payload.slides;
        if (resp.payload.kind === 'text') session.cachedTextContent = resp.payload.content;
        if (resp.payload.kind === 'svg') session.cachedTextContent = resp.payload.rawXml;
        if (resp.payload.kind === 'sqlDump') {
          session.cachedSqlDumpPayload = resp.payload;
          if (resp.payload.rawSourceEditable && resp.payload.rawSourcePreview !== undefined) {
            session.cachedTextContent = resp.payload.rawSourcePreview;
          } else {
            session.cachedTextContent = undefined;
            if (isTrusted) {
              session.editLockReason = tHost(loc, 'lockSqlDump');
              metadata.editLockReason = session.editLockReason;
              metadata.canDirectSave = false;
            }
          }
        }
        if (targetKind === 'archive' || targetKind === 'xapk') session.cachedZipBytes = rawBytes;
        if ('markdownExport' in resp.payload && resp.payload.markdownExport) {
          session.lastMarkdownExport = resp.payload.markdownExport;
        }

        // Restore unsaved Hot Exit draft if IDE restarted with a backup for this document
        const hotBackup = document.backupId ? await readHotExitBackup(document.backupId) : null;
        const hotExitWarn = tHost(loc, 'warnHotExitRestored');
        if (hotBackup && hotBackup.viewerKind === targetKind) {
          let restored = false;
          if (targetKind === 'spreadsheet' && hotBackup.workbook) {
            session.cachedWorkbook = hotBackup.workbook;
            const sheet0 = hotBackup.workbook.sheets[0];
            resp.payload = {
              kind: 'spreadsheet',
              sheets: hotBackup.workbook.sheets.map((s) => ({
                name: s.name,
                rowCount: s.rows.length,
                colCount: s.colCount,
              })),
              activeSheetIndex: 0,
              rows: sheet0 ? sheet0.rows.slice(0, 200) : [],
              totalRows: sheet0 ? sheet0.rows.length : 0,
              startRow: 0,
              encoding: metadata.encoding,
              warnings: [hotExitWarn],
            };
            restored = true;
          } else if (targetKind === 'word' && hotBackup.wordHtml !== undefined) {
            const { sanitizeUntrustedHtml } = loadLazyModule<DocOpsBundle>(this.context.extensionPath, 'docOps.js');
            const clean = sanitizeUntrustedHtml(hotBackup.wordHtml, { allowRemoteResources: false }).html;
            session.cachedWordHtml = clean;
            resp.payload = {
              kind: 'word',
              sanitizedHtml: clean,
              hasRemoteResources: false,
              remoteUrlsBlocked: [],
              warnings: [hotExitWarn],
            };
            restored = true;
          } else if (targetKind === 'presentation' && hotBackup.slides) {
            session.cachedSlides = hotBackup.slides;
            resp.payload = {
              kind: 'presentation',
              slides: hotBackup.slides,
              libreOfficeAvailable: Boolean(this.libreOfficePathCache && isTrusted),
              warnings: [hotExitWarn],
            };
            restored = true;
          } else if (targetKind === 'text' && hotBackup.textContent !== undefined) {
            session.cachedTextContent = hotBackup.textContent;
            resp.payload = {
              kind: 'text',
              content: hotBackup.textContent,
              encoding: metadata.encoding ?? 'utf-8',
              lineCount: hotBackup.textContent.split(/\r?\n/).length,
              truncated: false,
              warnings: [hotExitWarn],
            };
            restored = true;
          } else if (targetKind === 'svg' && hotBackup.textContent !== undefined) {
            session.cachedTextContent = hotBackup.textContent;
            if (resp.payload.kind === 'svg') {
              resp.payload = {
                ...resp.payload,
                rawXml: hotBackup.textContent,
                warnings: [...resp.payload.warnings, hotExitWarn],
              };
            }
            restored = true;
          } else if (targetKind === 'sqlDump' && hotBackup.textContent !== undefined) {
            session.cachedTextContent = hotBackup.textContent;
            const reparsed = parseSqlDump(hotBackup.textContent, accessor.fileName, metadata.sha256Short);
            reparsed.warnings = [...reparsed.warnings, hotExitWarn];
            session.cachedSqlDumpPayload = reparsed;
            resp.payload = reparsed;
            session.lastMarkdownExport = reparsed.markdownExport;
            restored = true;
          } else if (targetKind === 'archive' && hotBackup.bytesBase64) {
            const restoredZip = new Uint8Array(Buffer.from(hotBackup.bytesBase64, 'base64'));
            session.cachedZipBytes = restoredZip;
            const { inspectZipCentralDirectory } = loadLazyModule<DocOpsBundle>(this.context.extensionPath, 'docOps.js');
            const entries = inspectZipCentralDirectory(restoredZip);
            resp.payload = {
              kind: 'archive',
              entries: entries.map((e) => ({
                path: e.path,
                compressedSize: e.compressedSize,
                uncompressedSize: e.uncompressedSize,
                isDirectory: e.isDirectory,
              })),
              totalCompressed: entries.reduce((a, e) => a + e.compressedSize, 0),
              totalUncompressed: entries.reduce((a, e) => a + e.uncompressedSize, 0),
              warnings: [hotExitWarn],
            };
            restored = true;
          }
          if (restored) {
            metadata.hotExitRestored = true;
            session.dirty = true;
          }
        }

        post({ type: 'init', metadata, payload: resp.payload });
        if (session.dirty) {
          post({ type: 'dirtyState', dirty: true });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof WorkerOomOrCrashError) {
          this.circuitBreaker.recordFailure(document.uri.toString(), fingerprint, message);
        }
        post({
          type: 'status',
          state: 'error',
          message: tHost(loc, 'statusRenderFailed'),
          detail: message,
          canOpenAsHex: true,
        });
      }
      } catch (outerErr) {
        const message = outerErr instanceof Error ? outerErr.message : String(outerErr);
        this.logDiag(`loadDocument error for ${accessor.fileName} (${targetKind}): ${message}`);
        post({
          type: 'status',
          state: 'error',
          message: tHost(loc, 'statusRenderFailed'),
          detail: message,
          canOpenAsHex: targetKind !== 'hex',
        });
      } finally {
        if (session.loadGeneration === myGen) {
          session.isLoading = false;
        }
        acquiredSlot?.release();
        if (session.openSlot === acquiredSlot) {
          session.openSlot = undefined;
        }
      }
    };

    const pushSpreadsheetPage = (
      sheetIdx: number,
      startRow: number,
      pageSize: number,
      reqId = 'sync',
      filterQuery?: string,
      filterOptions?: SpreadsheetFilterOptions,
    ) => {
      const wb = session.cachedWorkbook;
      if (!wb) return;
      const safeIdx = Math.max(0, Math.min(wb.sheets.length - 1, sheetIdx));
      const sheet = wb.sheets[safeIdx];
      if (!sheet) return;
      const count = Math.min(500, Math.max(1, pageSize));
      const q = filterQuery?.trim() ?? '';

      if (q) {
        const keepHeader = filterOptions?.keepHeader ?? true;
        const { matchedIndices, error } = filterSheetRows(sheet, q, {
          ...filterOptions,
          keepHeader,
        });
        const start = Math.max(0, Math.min(matchedIndices.length, startRow));
        const pageIndices = matchedIndices.slice(start, start + count);
        post({
          type: 'spreadsheetPage',
          requestId: reqId,
          sheetIndex: safeIdx,
          startRow: start,
          rows: pageIndices.map((idx) => sheet.rows[idx]),
          rowIndices: pageIndices,
          headerRow: keepHeader && sheet.rows.length > 0 ? sheet.rows[0] : undefined,
          totalRows: keepHeader && sheet.rows.length > 0 ? Math.max(0, sheet.rows.length - 1) : sheet.rows.length,
          filteredRows: matchedIndices.length,
          filterError: error,
          sheets: wb.sheets.map((s) => ({ name: s.name, rowCount: s.rows.length, colCount: s.colCount })),
        });
        return;
      }

      const start = Math.max(0, Math.min(sheet.rows.length, startRow));
      post({
        type: 'spreadsheetPage',
        requestId: reqId,
        sheetIndex: safeIdx,
        startRow: start,
        rows: sheet.rows.slice(start, start + count),
        headerRow: sheet.rows[0],
        merges: sheet.merges,
        totalRows: sheet.rows.length,
        sheets: wb.sheets.map((s) => ({ name: s.name, rowCount: s.rows.length, colCount: s.colCount })),
      });
    };

    const refreshSqliteOverview = async () => {
      if (!session.sqliteClient) return;
      try {
        const overview = (await session.sqliteClient.call('getOverview')) as SqliteOverviewInfo;
        if (session.lastPayload?.kind === 'sqlite') {
          session.lastPayload = { ...session.lastPayload, overview };
        }
        post({ type: 'sqliteOverview', overview });
      } catch {
        // Ignore if disposed or cancelled
      }
    };

    const syncSqliteBytesToClient = async () => {
      if (!session.sqliteClient) return;
      try {
        const latest = (await session.sqliteClient.call('exportBytes')) as Uint8Array;
        session.sqliteClient.updateCachedBytes(latest);
      } catch {
        // Best-effort snapshot for cancel respawn
      }
    };

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: WebviewToHostMessage) => {
      if (session.disposed) return;

      try {
      switch (msg.type) {
        case 'ready':
          if (pendingInit) {
            const toSend = pendingInit;
            pendingInit = null;
            post({ type: 'init', metadata: toSend.metadata, payload: toSend.payload });
            if (session.dirty) post({ type: 'dirtyState', dirty: true });
          } else if (session.lastMetadata && session.lastPayload) {
            // Instant 0ms replay on tab revisit (retainContextWhenHidden: false) or handshake retry
            const replayPayload = buildReplayPayload();
            if (replayPayload) {
              const refreshedMeta: FileMetadata = {
                ...session.lastMetadata,
                uiTheme: this.getUiTheme(),
                uiLanguage: this.getUiLanguage(),
                resolvedLocale: this.getResolvedLocale(),
                editMode: session.editMode,
              };
              post({ type: 'init', metadata: refreshedMeta, payload: replayPayload });
              if (session.dirty) post({ type: 'dirtyState', dirty: true });
            }
          } else if (session.isLoading) {
            if (session.lastStatus) post(session.lastStatus);
          } else {
            await loadDocument();
          }
          break;

        case 'setEditMode': {
          const loc = this.getResolvedLocale();
          if (msg.mode === 'view') {
            session.editMode = 'view';
            // Engine-level defense-in-depth re-lock for SQLite!
            if (session.sqliteClient) {
              await session.sqliteClient.setEditMode(false).catch(() => {});
            }
            if (session.lastMetadata) {
              session.lastMetadata = { ...session.lastMetadata, editMode: 'view' };
            }
            post({ type: 'editModeChanged', mode: 'view' });
            return;
          }

          if (!vscode.workspace.isTrusted) {
            post({
              type: 'editModeChanged',
              mode: 'view',
              reason: tHost(loc, 'lockUntrustedEditAttempt'),
            });
            return;
          }
          if (session.sqliteHasActiveWal || session.editLockReason) {
            post({
              type: 'editModeChanged',
              mode: 'view',
              reason: session.editLockReason ?? tHost(loc, 'lockWalEditAttempt'),
            });
            return;
          }

          session.editConfirmedInTab = true;
          session.editMode = 'edit';
          if (session.sqliteClient) {
            await session.sqliteClient.setEditMode(true).catch(() => {});
          }
          if (session.lastMetadata) {
            session.lastMetadata = { ...session.lastMetadata, editMode: 'edit' };
          }
          post({ type: 'editModeChanged', mode: 'edit' });
          break;
        }

        case 'requestReload':
          if (msg.switchView) currentViewOverride = msg.switchView;
          if (msg.forceEncoding !== undefined) currentEncodingOverride = msg.forceEncoding || undefined;
          await loadDocument();
          break;

        case 'openAsHex':
          currentViewOverride = 'hex';
          await loadDocument();
          break;

        case 'requestHexChunk': {
          const st = await chunkedReader.stat().catch(() => null);
          if (!st) return;
          const chunk = await readHexChunk(chunkedReader, msg.offset, msg.length, st.size);
          post({ type: 'hexChunk', requestId: msg.requestId, chunk });
          break;
        }

        case 'requestHexSearch': {
          try {
            const st = await chunkedReader.stat();
            const pattern =
              msg.mode === 'hex'
                ? parseHexPattern(msg.query)
                : new Uint8Array(Buffer.from(msg.query, 'utf8'));
            const result = await searchHexStream(chunkedReader, st.size, pattern, {
              startOffset: msg.startOffset ?? 0,
              maxMatches: 100,
              caseInsensitiveAscii: msg.mode === 'text' && Boolean(msg.caseInsensitive),
              signal: session.abortController.signal,
            });
            post({
              type: 'hexSearchResult',
              requestId: msg.requestId,
              matches: result.matches,
              patternLength: result.patternLength,
              capped: result.capped,
            });
          } catch (err) {
            post({
              type: 'hexSearchResult',
              requestId: msg.requestId,
              matches: [],
              patternLength: 0,
              capped: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'requestSpreadsheetPage':
          pushSpreadsheetPage(
            msg.sheetIndex,
            msg.startRow,
            msg.rowCount,
            msg.requestId,
            msg.filterQuery,
            msg.filterOptions,
          );
          break;

        case 'copyFilteredSpreadsheet': {
          const wb = session.cachedWorkbook;
          if (!wb) return;
          const safeIdx = Math.max(0, Math.min(wb.sheets.length - 1, msg.sheetIndex));
          const sheet = wb.sheets[safeIdx];
          if (!sheet) return;
          const q = msg.filterQuery?.trim() ?? '';
          const keepHeader = msg.filterOptions?.keepHeader ?? true;
          const indices = q
            ? filterSheetRows(sheet, q, { ...msg.filterOptions, keepHeader }).matchedIndices
            : sheet.rows.map((_, idx) => idx);
          const tsv = formatRowsAsTsv(sheet, indices, keepHeader && Boolean(q));
          await vscode.env.clipboard.writeText(tsv);
          vscode.window.showInformationMessage(
            tHost(this.getResolvedLocale(), 'copiedFilteredRows', { count: indices.length }),
          );
          break;
        }

        case 'mutateSpreadsheet': {
          if (!session.cachedWorkbook) return;
          const { applySpreadsheetMutation, cloneWorkbook } = loadLazyModule<DocOpsBundle>(
            this.context.extensionPath,
            'docOps.js',
          );
          if (msg.mutation.op === 'recalculate') {
            const { activeSheetIndex } = applySpreadsheetMutation(session.cachedWorkbook, msg.mutation);
            for (const s of session.cachedWorkbook.sheets) invalidateSheetSearchIndex(s);
            pushSpreadsheetPage(
              activeSheetIndex,
              msg.viewStartRow,
              msg.pageSize,
              'recalc',
              msg.filterQuery,
              msg.filterOptions,
            );
            break;
          }
          if (!ensureEditable('actionEditSheet')) return;
          const before = cloneWorkbook(session.cachedWorkbook);
          const { activeSheetIndex } = applySpreadsheetMutation(session.cachedWorkbook, msg.mutation);
          for (const s of session.cachedWorkbook.sheets) invalidateSheetSearchIndex(s);
          const after = cloneWorkbook(session.cachedWorkbook);

          markDirty(
            `Spreadsheet ${msg.mutation.op}`,
            () => {
              session.cachedWorkbook = cloneWorkbook(before);
              for (const s of session.cachedWorkbook.sheets) invalidateSheetSearchIndex(s);
              pushSpreadsheetPage(
                activeSheetIndex,
                msg.viewStartRow,
                msg.pageSize,
                'undo',
                msg.filterQuery,
                msg.filterOptions,
              );
            },
            () => {
              session.cachedWorkbook = cloneWorkbook(after);
              for (const s of session.cachedWorkbook.sheets) invalidateSheetSearchIndex(s);
              pushSpreadsheetPage(
                activeSheetIndex,
                msg.viewStartRow,
                msg.pageSize,
                'redo',
                msg.filterQuery,
                msg.filterOptions,
              );
            },
          );
          pushSpreadsheetPage(
            activeSheetIndex,
            msg.viewStartRow,
            msg.pageSize,
            'mut',
            msg.filterQuery,
            msg.filterOptions,
          );
          break;
        }

        case 'requestDocxLayout': {
          try {
            const bytes = await accessor.readAll(15 * 1024 * 1024);
            post({ type: 'docxLayoutBytes', base64: Buffer.from(bytes).toString('base64') });
          } catch (err) {
            post({
              type: 'docxLayoutBytes',
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'requestEmailAttachment': {
          try {
            const bytes = await accessor.readAll(MAX_FULL_PARSE_BYTES);
            const { parseEmlBytes } = loadLazyModule<EmlLoadBundle>(this.context.extensionPath, 'emlLoad.js');
            const parsed = parseEmlBytes(bytes);
            const att = parsed.attachments[msg.index];
            if (!att) return;

            if (msg.mode === 'save') {
              const loc = this.getResolvedLocale();
              const safeName = basename(att.filename || 'attachment.bin').replace(/[<>:"/\\|?*]/g, '_');
              const defaultDir = document.uri.scheme === 'file' ? dirname(document.uri.fsPath) : '';
              const dest = await vscode.window.showSaveDialog({
                defaultUri: defaultDir ? vscode.Uri.file(join(defaultDir, safeName)) : undefined,
                saveLabel: tHost(loc, 'saveAttachmentLabel'),
              });
              if (dest) {
                await atomicWriteBytes(dest, att.content, {
                  vfs: vscode.workspace.fs,
                  onTempCreated: (p) => this.trackTempFile(p),
                  onTempFinished: (p) => this.untrackTempFile(p),
                });
                vscode.window.showInformationMessage(tHost(loc, 'savedAttachmentMsg', { name: safeName }));
              }
              return;
            }

            // Preview mode (safe raster image or text <= 256 KB)
            const imgMimes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
            if (imgMimes.has(att.mimeType) && att.content.byteLength <= 5 * 1024 * 1024) {
              post({
                type: 'emailAttachmentPreview',
                index: msg.index,
                filename: att.filename,
                contentType: 'image',
                content: `data:${att.mimeType};base64,${Buffer.from(att.content).toString('base64')}`,
              });
              return;
            }
            const loc = this.getResolvedLocale();
            const maxLen = 256 * 1024;
            const truncated = att.content.byteLength > maxLen;
            const slice = truncated ? att.content.subarray(0, maxLen) : att.content;
            const isText =
              att.mimeType.startsWith('text/') ||
              att.mimeType.includes('json') ||
              att.mimeType.includes('xml') ||
              att.mimeType.includes('csv');
            post({
              type: 'emailAttachmentPreview',
              index: msg.index,
              filename: att.filename,
              contentType: isText ? 'text' : 'binary',
              content: isText
                ? Buffer.from(slice).toString('utf8')
                : tHost(loc, 'binaryAttachmentHint', {
                    mime: att.mimeType,
                    bytes: att.content.byteLength.toLocaleString(),
                  }),
              truncated,
            });
          } catch (err) {
            vscode.window.showErrorMessage(
              tHost(this.getResolvedLocale(), 'openAttachmentError', {
                err: err instanceof Error ? err.message : String(err),
              }),
            );
          }
          break;
        }

        case 'saveErdSvg': {
          const loc = this.getResolvedLocale();
          const defaultDir = document.uri.scheme === 'file' ? dirname(document.uri.fsPath) : '';
          const safeName = basename(msg.suggestedName || 'database-erd.svg').replace(/[<>:"/\\|?*]/g, '_');
          const dest = await vscode.window.showSaveDialog({
            defaultUri: defaultDir ? vscode.Uri.file(join(defaultDir, safeName)) : undefined,
            filters: { 'SVG Vector Image': ['svg'] },
            saveLabel: tHost(loc, 'saveErdLabel'),
          });
          if (dest) {
            await atomicWriteBytes(dest, new Uint8Array(Buffer.from(msg.svg, 'utf8')), {
              vfs: vscode.workspace.fs,
              onTempCreated: (p) => this.trackTempFile(p),
              onTempFinished: (p) => this.untrackTempFile(p),
            });
            vscode.window.showInformationMessage(
              tHost(loc, 'savedErdMsg', { name: basename(dest.fsPath || dest.path) }),
            );
          }
          break;
        }

        case 'copyPlainText': {
          const loc = this.getResolvedLocale();
          await vscode.env.clipboard.writeText(msg.text);
          vscode.window.showInformationMessage(
            tHost(loc, 'copiedToClipboard', { label: msg.label ?? tHost(loc, 'defaultContentLabel') }),
          );
          break;
        }

        case 'updateWordHtml': {
          if (!ensureEditable('actionEditDoc')) return;
          const prev = session.cachedWordHtml ?? '';
          const { sanitizeUntrustedHtml } = loadLazyModule<DocOpsBundle>(this.context.extensionPath, 'docOps.js');
          const sanitized = sanitizeUntrustedHtml(msg.html, { allowRemoteResources: false }).html;
          session.cachedWordHtml = sanitized;
          markDirty(
            'Edit Word Document',
            () => {
              session.cachedWordHtml = prev;
              if (session.lastMetadata) {
                post({
                  type: 'init',
                  metadata: session.lastMetadata,
                  payload: {
                    kind: 'word',
                    sanitizedHtml: prev,
                    hasRemoteResources: false,
                    remoteUrlsBlocked: [],
                    warnings: [],
                  },
                });
              }
            },
            () => {
              session.cachedWordHtml = sanitized;
            },
          );
          break;
        }

        case 'updatePresentationSlides': {
          if (!ensureEditable('actionEditSlides')) return;
          const prev = session.cachedSlides ? structuredClone(session.cachedSlides) : [];
          const next = structuredClone(msg.slides);
          session.cachedSlides = next;
          markDirty(
            'Edit Presentation Slides',
            () => {
              session.cachedSlides = structuredClone(prev);
              if (session.lastMetadata) {
                post({
                  type: 'init',
                  metadata: session.lastMetadata,
                  payload: {
                    kind: 'presentation',
                    slides: prev,
                    libreOfficeAvailable: Boolean(this.libreOfficePathCache && vscode.workspace.isTrusted),
                    warnings: [],
                  },
                });
              }
            },
            () => {
              session.cachedSlides = structuredClone(next);
            },
          );
          break;
        }

        case 'pdfEdit': {
          if (!ensureEditable('actionEditPdf')) return;
          const loc = this.getResolvedLocale();
          if (!session.cachedPdfBytes) {
            vscode.window.showWarningMessage(tHost(loc, 'pdfTooLargeToEdit'));
            return;
          }
          try {
            const { applyPdfOperations, extractPdfPages } = loadLazyModule<PdfEditBundle>(
              this.context.extensionPath,
              'pdfEdit.js',
            );
            if (msg.op === 'extract') {
              const extracted = await extractPdfPages(session.cachedPdfBytes, [msg.pageIndex]);
              const defaultUri = vscode.Uri.file(
                join(dirname(document.uri.fsPath), `${basename(document.uri.fsPath, '.pdf')}_page${msg.pageIndex + 1}.pdf`),
              );
              const dest = await vscode.window.showSaveDialog({ defaultUri, filters: { PDF: ['pdf'] } });
              if (dest) {
                await atomicWriteBytes(dest, extracted, {
                  vfs: vscode.workspace.fs,
                  onTempCreated: (p) => this.trackTempFile(p),
                  onTempFinished: (p) => this.untrackTempFile(p),
                });
                vscode.window.showInformationMessage(
                  tHost(loc, 'pdfExtractedMsg', { page: msg.pageIndex + 1, name: basename(dest.fsPath) }),
                );
              }
              return;
            }

            const prevBytes = session.cachedPdfBytes;
            const opPayload =
              msg.op === 'rotate'
                ? ({ type: 'rotate', pageIndex: msg.pageIndex, deltaDegrees: msg.deltaDegrees ?? 90 } as const)
                : msg.op === 'delete'
                  ? ({ type: 'delete', pageIndex: msg.pageIndex } as const)
                  : msg.op === 'move'
                    ? ({ type: 'move', fromIndex: msg.pageIndex, toIndex: msg.toIndex ?? msg.pageIndex } as const)
                    : ({ type: 'annotate', pageIndex: msg.pageIndex, text: msg.text ?? '' } as const);

            const updated = await applyPdfOperations(prevBytes, [opPayload]);
            session.cachedPdfBytes = updated;
            markDirty(
              `PDF ${msg.op}`,
              () => {
                session.cachedPdfBytes = prevBytes;
              },
              () => {
                session.cachedPdfBytes = updated;
              },
            );
            if (session.lastMetadata) {
              const payload = createPdfPayload({
                bytes: updated,
                fileSize: updated.byteLength,
                fileName: accessor.fileName,
              });
              post({ type: 'init', metadata: { ...session.lastMetadata, fileSize: updated.byteLength }, payload });
            }
          } catch (err) {
            vscode.window.showErrorMessage(
              tHost(loc, 'pdfEditFailed', { err: err instanceof Error ? err.message : String(err) }),
            );
          }
          break;
        }

        // Dedicated SQLite Worker RPCs
        case 'sqliteGetOverview':
          await refreshSqliteOverview();
          break;

        case 'sqliteGetStructure': {
          if (!session.sqliteClient) return;
          try {
            const structure = (await session.sqliteClient.call('getStructure', {
              name: msg.name,
            })) as SqliteStructureInfo;
            post({ type: 'sqliteStructure', structure });
          } catch (err) {
            post({
              type: 'sqliteMutationResult',
              op: 'getStructure',
              rowsModified: 0,
              totalChangesDelta: 0,
              hasTriggers: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteGetErd': {
          if (!session.sqliteClient) return;
          try {
            const data = (await session.sqliteClient.call('getErd')) as import('./protocol').SqliteErdData;
            post({ type: 'sqliteErdResult', data });
          } catch (err) {
            post({
              type: 'sqliteErdResult',
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteBrowse': {
          if (!session.sqliteClient) return;
          try {
            const data = (await session.sqliteClient.call('browse', {
              name: msg.table,
              options: {
                offset: msg.offset,
                limit: msg.limit,
                filter: msg.filter,
                filterCol: msg.filterCol,
                sortCol: msg.sortCol,
                sortAsc: msg.sortAsc,
              },
            })) as SqliteBrowseData;
            post({ type: 'sqliteBrowseResult', data });
          } catch (err) {
            post({
              type: 'sqliteMutationResult',
              op: 'browse',
              rowsModified: 0,
              totalChangesDelta: 0,
              hasTriggers: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteRunSql': {
          if (!session.sqliteClient) return;
          session.activeSqlQueryId = msg.queryId;
          try {
            const data = (await session.sqliteClient.call(
              'runSql',
              { sql: msg.sql, maxRows: msg.maxRows ?? 500 },
              30_000,
            )) as SqliteSqlData;
            if (data.totalChangesDelta > 0 && session.editMode === 'edit') {
              markDirty('Run SQL', () => {}, () => {});
              await syncSqliteBytesToClient();
              await refreshSqliteOverview();
              notifyTriggerSideEffect(data.hasTriggers);
            }
            post({ type: 'sqliteSqlResult', queryId: msg.queryId, data });
          } catch (err) {
            const cancelled = err instanceof SqliteQueryCancelledError;
            post({
              type: 'sqliteSqlResult',
              queryId: msg.queryId,
              cancelled,
              error: err instanceof Error ? err.message : String(err),
            });
          } finally {
            if (session.activeSqlQueryId === msg.queryId) {
              session.activeSqlQueryId = undefined;
            }
          }
          break;
        }

        case 'sqliteCancelSql': {
          if (!session.sqliteClient) return;
          const qId = msg.queryId;
          await session.sqliteClient.cancelAndRespawn();
          post({
            type: 'sqliteSqlResult',
            queryId: qId,
            cancelled: true,
            error: tHost(this.getResolvedLocale(), 'sqlCancelled'),
          });
          break;
        }

        case 'sqliteInsertRow': {
          if (!ensureEditable('actionSqliteInsert') || !session.sqliteClient) return;
          try {
            const res = (await session.sqliteClient.call('insertRow', {
              table: msg.table,
              values: msg.values,
            })) as { rowsModified: number; totalChangesDelta: number; hasTriggers: boolean };
            markDirty('SQLite Insert Row', () => {}, () => {});
            await syncSqliteBytesToClient();
            await refreshSqliteOverview();
            notifyTriggerSideEffect(res.hasTriggers);
            post({
              type: 'sqliteMutationResult',
              op: 'insertRow',
              ...res,
            });
          } catch (err) {
            post({
              type: 'sqliteMutationResult',
              op: 'insertRow',
              rowsModified: 0,
              totalChangesDelta: 0,
              hasTriggers: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteUpdateCell': {
          if (!ensureEditable('actionSqliteUpdate') || !session.sqliteClient) return;
          try {
            const res = (await session.sqliteClient.call('updateCell', {
              table: msg.table,
              column: msg.column,
              value: msg.value,
              isWithoutRowid: msg.isWithoutRowid,
              rowid: msg.rowid,
              pkWhere: msg.pkWhere,
            })) as { rowsModified: number; totalChangesDelta: number; hasTriggers: boolean };
            const hitZero = res.rowsModified === 0 && res.totalChangesDelta === 0;
            if (!hitZero) {
              markDirty('SQLite Update Cell', () => {}, () => {});
              await syncSqliteBytesToClient();
              notifyTriggerSideEffect(res.hasTriggers);
            }
            post({
              type: 'sqliteMutationResult',
              op: 'updateCell',
              ...res,
              warning: hitZero ? tHost(this.getResolvedLocale(), 'sqliteZeroUpdate') : undefined,
            });
          } catch (err) {
            post({
              type: 'sqliteMutationResult',
              op: 'updateCell',
              rowsModified: 0,
              totalChangesDelta: 0,
              hasTriggers: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteDeleteRows': {
          if (!ensureEditable('actionSqliteDelete') || !session.sqliteClient) return;
          try {
            const res = (await session.sqliteClient.call('deleteRows', {
              table: msg.table,
              isWithoutRowid: msg.isWithoutRowid,
              rowids: msg.rowids,
              pkRows: msg.pkRows,
            })) as { rowsModified: number; totalChangesDelta: number; hasTriggers: boolean };
            const hitZero = res.rowsModified === 0 && res.totalChangesDelta === 0;
            if (!hitZero) {
              markDirty('SQLite Delete Rows', () => {}, () => {});
              await syncSqliteBytesToClient();
              await refreshSqliteOverview();
              notifyTriggerSideEffect(res.hasTriggers);
            }
            post({
              type: 'sqliteMutationResult',
              op: 'deleteRows',
              ...res,
              warning: hitZero ? tHost(this.getResolvedLocale(), 'sqliteZeroDelete') : undefined,
            });
          } catch (err) {
            post({
              type: 'sqliteMutationResult',
              op: 'deleteRows',
              rowsModified: 0,
              totalChangesDelta: 0,
              hasTriggers: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteAlterStructure': {
          if (!ensureEditable('actionSqliteAlter') || !session.sqliteClient) return;
          try {
            await session.sqliteClient.call('alterStructure', { params: msg.alter });
            markDirty(`SQLite ${msg.alter.action}`, () => {}, () => {});
            await syncSqliteBytesToClient();
            await refreshSqliteOverview();
            post({
              type: 'sqliteMutationResult',
              op: msg.alter.action,
              rowsModified: 0,
              totalChangesDelta: 1,
              hasTriggers: false,
            });
          } catch (err) {
            post({
              type: 'sqliteMutationResult',
              op: msg.alter.action,
              rowsModified: 0,
              totalChangesDelta: 0,
              hasTriggers: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteIntegrityCheck': {
          if (!session.sqliteClient) return;
          try {
            const data = (await session.sqliteClient.call('runIntegrityCheck')) as SqliteIntegrityData;
            post({ type: 'sqliteIntegrityResult', data });
          } catch (err) {
            post({
              type: 'sqliteIntegrityResult',
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'sqliteCopyMarkdown': {
          const exp = buildSafeDbTableMarkdown({
            fileName: accessor.fileName,
            tableName: msg.tableName,
            columns: msg.columns,
            rows: msg.rows,
            sha256Short: session.lastMetadata?.sha256Short,
          });
          await vscode.env.clipboard.writeText(exp.markdown);
          post({ type: 'markdownCopied', includeHidden: false });
          vscode.window.showInformationMessage(
            tHost(this.getResolvedLocale(), 'sqliteCopiedMd', { table: msg.tableName }),
          );
          break;
        }

        case 'requestArchiveEntry': {
          if (!session.cachedZipBytes) return;
          const passwordBytes = msg.password ? new TextEncoder().encode(msg.password) : undefined;
          try {
            const preview = (await this.workerPool.run(
              {
                op: 'previewZipEntry',
                bytes: session.cachedZipBytes,
                entryPath: msg.entryPath,
                isXapk: session.lastMetadata?.viewerKind === 'xapk',
                passwordBytes,
              },
              { timeoutMs: 15_000, signal: session.abortController.signal },
            )) as {
              contentType: 'text' | 'image' | 'binary';
              content: string;
              truncated: boolean;
              passwordRequired?: boolean;
              wrongPassword?: boolean;
            };
            post({
              type: 'archiveFilePreview',
              requestId: msg.requestId,
              entryPath: msg.entryPath,
              ...preview,
            });
          } catch (err) {
            post({
              type: 'archiveFilePreview',
              requestId: msg.requestId,
              entryPath: msg.entryPath,
              contentType: 'binary',
              content: tHost(this.getResolvedLocale(), 'archivePreviewBlocked', {
                err: err instanceof Error ? err.message : String(err),
              }),
            });
          } finally {
            passwordBytes?.fill(0);
          }
          break;
        }

        case 'archiveMutate': {
          if (!session.cachedZipBytes) return;
          if (msg.op !== 'extractEntry' && msg.op !== 'extractAll' && !ensureEditable('actionEditArchive')) {
            return;
          }
          const loc = this.getResolvedLocale();
          try {
            if (msg.op === 'extractEntry' || msg.op === 'extractAll') {
              const picked = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: tHost(loc, 'extractHereLabel'),
              });
              if (!picked?.[0]) return;
              const outRoot = picked[0].fsPath;
              const filter = msg.op === 'extractEntry' && msg.entryPath ? (p: string) => p === msg.entryPath : undefined;
              const { safeUnzipEntries } = loadLazyModule<DocOpsBundle>(this.context.extensionPath, 'docOps.js');
              const { files } = safeUnzipEntries(session.cachedZipBytes, undefined, filter);
              let count = 0;
              for (const [relPath, bytes] of Object.entries(files)) {
                const target = join(outRoot, relPath);
                await fs.mkdir(dirname(target), { recursive: true });
                await fs.writeFile(target, bytes);
                count++;
              }
              vscode.window.showInformationMessage(tHost(loc, 'extractedFilesMsg', { count, dir: outRoot }));
              return;
            }

            const { applyZipMutations, inspectZipCentralDirectory } = loadLazyModule<DocOpsBundle>(
              this.context.extensionPath,
              'docOps.js',
            );
            const prevZip = session.cachedZipBytes;
            let nextZip: Uint8Array;
            if (msg.op === 'addFromDisk') {
              const picked = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: true,
                openLabel: tHost(loc, 'addToArchiveLabel'),
              });
              if (!picked || picked.length === 0) return;
              const mutations = await Promise.all(
                picked.map(async (u) => ({
                  type: 'add' as const,
                  path: basename(u.fsPath),
                  contentBytes: new Uint8Array(await fs.readFile(u.fsPath)),
                })),
              );
              nextZip = applyZipMutations(prevZip, mutations);
            } else if (msg.op === 'delete' && msg.entryPath) {
              nextZip = applyZipMutations(prevZip, [{ type: 'delete', path: msg.entryPath }]);
            } else if (msg.op === 'rename' && msg.entryPath && msg.newPath) {
              nextZip = applyZipMutations(prevZip, [{ type: 'rename', path: msg.entryPath, newPath: msg.newPath }]);
            } else {
              return;
            }

            session.cachedZipBytes = nextZip;
            const entries = inspectZipCentralDirectory(nextZip);
            const totalCompressed = entries.reduce((a, e) => a + e.compressedSize, 0);
            const totalUncompressed = entries.reduce((a, e) => a + e.uncompressedSize, 0);
            markDirty(
              `Archive ${msg.op}`,
              () => {
                session.cachedZipBytes = prevZip;
              },
              () => {
                session.cachedZipBytes = nextZip;
              },
            );
            post({
              type: 'archiveUpdated',
              entries: entries.map((e) => ({
                path: e.path,
                compressedSize: e.compressedSize,
                uncompressedSize: e.uncompressedSize,
                isDirectory: e.isDirectory,
              })),
              totalCompressed,
              totalUncompressed,
            });
          } catch (err) {
            vscode.window.showErrorMessage(
              tHost(loc, 'archiveOpFailed', { err: err instanceof Error ? err.message : String(err) }),
            );
          }
          break;
        }

        case 'mutateSqlDump': {
          if (!ensureEditable('actionEditSqlDump')) return;
          if (session.cachedTextContent === undefined || !session.cachedSqlDumpPayload) {
            post({
              type: 'editModeChanged',
              mode: 'view',
              reason: tHost(this.getResolvedLocale(), 'lockSqlDumpEditAttempt'),
            });
            return;
          }
          const prevSql = session.cachedTextContent;
          const prevPayload = session.cachedSqlDumpPayload;
          const res = applySqlDumpMutation(prevSql, prevPayload, msg.mutation);
          if (res.error) {
            post({ type: 'sqlDumpUpdated', payload: prevPayload, error: res.error });
            return;
          }
          const nextPayload = parseSqlDump(res.nextSql, accessor.fileName, session.lastMetadata?.sha256Short);
          session.cachedTextContent = res.nextSql;
          session.cachedSqlDumpPayload = nextPayload;
          session.lastPayload = nextPayload;
          session.lastMarkdownExport = nextPayload.markdownExport;
          markDirty(
            `SQL ${msg.mutation.op}`,
            () => {
              session.cachedTextContent = prevSql;
              session.cachedSqlDumpPayload = prevPayload;
              session.lastPayload = prevPayload;
              session.lastMarkdownExport = prevPayload.markdownExport;
              post({ type: 'sqlDumpUpdated', payload: prevPayload });
            },
            () => {
              session.cachedTextContent = res.nextSql;
              session.cachedSqlDumpPayload = nextPayload;
              session.lastPayload = nextPayload;
              session.lastMarkdownExport = nextPayload.markdownExport;
              post({ type: 'sqlDumpUpdated', payload: nextPayload });
            },
          );
          post({ type: 'sqlDumpUpdated', payload: nextPayload });
          break;
        }

        case 'updateTextContent': {
          if (!ensureEditable('actionEditText')) return;
          const prev = session.cachedTextContent ?? '';
          session.cachedTextContent = msg.content;
          markDirty(
            'Edit Text',
            () => {
              session.cachedTextContent = prev;
            },
            () => {
              session.cachedTextContent = msg.content;
            },
          );
          break;
        }

        case 'hexPatch': {
          if (!ensureEditable('actionHexPatch')) return;
          const prevPatches = [...session.pendingHexPatches];
          session.pendingHexPatches.push(...msg.patches);
          const nextPatches = [...session.pendingHexPatches];
          markDirty(
            `Hex Patch (${msg.patches.length} byte(s))`,
            () => {
              session.pendingHexPatches = prevPatches;
            },
            () => {
              session.pendingHexPatches = nextPatches;
            },
          );
          break;
        }

        case 'requestSave':
          await this.performSave(session, Boolean(msg.saveAs));
          break;

        case 'copyMarkdown': {
          const md = this.buildExportTextForSession(session, msg.includeHidden);
          if (!md) return;
          await vscode.env.clipboard.writeText(md);
          post({ type: 'markdownCopied', includeHidden: msg.includeHidden });
          vscode.window.showInformationMessage(tHost(this.getResolvedLocale(), 'copiedSafeMd'));
          break;
        }

        case 'exportMarkdownFile': {
          const md = this.buildExportTextForSession(session, msg.includeHidden);
          if (!md) return;
          const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: md });
          await vscode.window.showTextDocument(doc, { preview: true });
          break;
        }

        case 'setTheme': {
          const nextTheme: UiThemeMode =
            msg.theme === 'light' || msg.theme === 'dark' || msg.theme === 'auto' ? msg.theme : 'auto';
          await this.context.globalState.update(UI_THEME_STATE_KEY, nextTheme);
          try {
            await vscode.workspace
              .getConfiguration('universalViewer')
              .update('ui.theme', nextTheme, vscode.ConfigurationTarget.Global);
          } catch {
            // Fallback already persisted in globalState (handles hot extension update before full window reload)
          }
          for (const activeSession of this.sessions.values()) {
            if (!activeSession.disposed) {
              if (activeSession.lastMetadata) {
                activeSession.lastMetadata = { ...activeSession.lastMetadata, uiTheme: nextTheme };
              }
              void activeSession.panel.webview.postMessage({
                type: 'themeChanged',
                theme: nextTheme,
              } satisfies HostToWebviewMessage);
            }
          }
          break;
        }

        case 'setLanguage': {
          const nextLang: UiLanguageMode =
            msg.language === 'en' || msg.language === 'vi' || msg.language === 'auto' ? msg.language : 'auto';
          const resolvedLocale = resolveUiLocale(nextLang, vscode.env.language);
          await this.context.globalState.update(UI_LANG_STATE_KEY, nextLang);
          try {
            await vscode.workspace
              .getConfiguration('universalViewer')
              .update('ui.language', nextLang, vscode.ConfigurationTarget.Global);
          } catch {
            // Fallback already persisted in globalState (handles hot extension update before full window reload)
          }
          for (const activeSession of this.sessions.values()) {
            if (!activeSession.disposed) {
              if (activeSession.lastMetadata) {
                activeSession.lastMetadata = {
                  ...activeSession.lastMetadata,
                  uiLanguage: nextLang,
                  resolvedLocale,
                };
              }
              void activeSession.panel.webview.postMessage({
                type: 'languageChanged',
                language: nextLang,
                resolvedLocale,
              } satisfies HostToWebviewMessage);
            }
          }
          break;
        }

        case 'requestLibreOfficeRender': {
          const loc = this.getResolvedLocale();
          if (!vscode.workspace.isTrusted) {
            vscode.window.showWarningMessage(tHost(loc, 'libreOfficeUntrusted'));
            return;
          }
          if (!accessor.localFsPath || !this.libreOfficePathCache) {
            vscode.window.showWarningMessage(tHost(loc, 'libreOfficeMissing'));
            return;
          }
          post({ type: 'status', state: 'loading', message: tHost(loc, 'statusLibreOfficeRendering') });
          try {
            const { pdfBytes } = await convertDocumentToPdfWithLibreOffice({
              inputFilePath: accessor.localFsPath,
              libreOfficePath: this.libreOfficePathCache,
              isWorkspaceTrusted: vscode.workspace.isTrusted,
            });
            const meta: FileMetadata = {
              ...(session.lastMetadata ?? {
                fileName: accessor.fileName,
                fileSize: pdfBytes.byteLength,
                mtimeMs: Date.now(),
                extension: '.pdf',
                detectedMime: 'application/pdf',
                isWorkspaceTrusted: true,
                uiTheme: this.getUiTheme(),
                uiLanguage: this.getUiLanguage(),
                resolvedLocale: loc,
                canDirectSave: false,
                viewerKind: 'pdf',
                availableViews: ['pdf', 'hex'],
              }),
              viewerKind: 'pdf',
            };
            const payload = createPdfPayload({
              bytes: pdfBytes,
              fileSize: pdfBytes.byteLength,
              fileName: accessor.fileName,
            });
            pendingInit = { metadata: meta, payload };
            activeCspKind = 'pdf';
            webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview, 'pdf');
          } catch (err) {
            post({
              type: 'status',
              state: 'error',
              message: tHost(loc, 'statusLibreOfficeFailed'),
              detail: err instanceof Error ? err.message : String(err),
              canOpenAsHex: true,
            });
          }
          break;
        }
      }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        post({
          type: 'status',
          state: 'error',
          message: tHost(this.getResolvedLocale(), 'statusRenderFailed'),
          detail: message,
          canOpenAsHex: true,
        });
      }
    });

    const viewStateSub = webviewPanel.onDidChangeViewState((e) => {
      if (session.disposed || !e.webviewPanel.visible) return;
      if (session.lastMetadata && session.lastPayload) {
        const replayPayload = buildReplayPayload();
        if (replayPayload) {
          const refreshedMeta: FileMetadata = {
            ...session.lastMetadata,
            uiTheme: this.getUiTheme(),
            uiLanguage: this.getUiLanguage(),
            resolvedLocale: this.getResolvedLocale(),
            editMode: session.editMode,
          };
          post({ type: 'init', metadata: refreshedMeta, payload: replayPayload });
          if (session.dirty) post({ type: 'dirtyState', dirty: true });
        }
      } else if (!session.isLoading) {
        void loadDocument();
      }
    });

    webviewPanel.onDidDispose(async () => {
      session.disposed = true;
      session.abortController.abort();
      this.sessions.delete(sessionId);
      try {
        void webviewPanel.webview.postMessage({ type: 'dispose' } satisfies HostToWebviewMessage);
      } catch {
        // Already torn down
      }
      msgSub.dispose();
      viewStateSub.dispose();
      session.watcher?.dispose();
      session.openSlot?.release();
      await releaseSessionLeases();
      await chunkedReader.close();
    });

    this.logDiag(`resolveCustomEditor ${accessor.fileName} (csp=${activeCspKind}, session=${sessionId.slice(0, 8)})`);
    webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview, activeCspKind);
    // Proactively begin loading in parallel with webview boot so `ready` gets a 0ms replay
    void loadDocument();
  }

  private async performSave(session: SessionResources, forceSaveAs: boolean): Promise<void> {
    const loc = this.getResolvedLocale();
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage(tHost(loc, 'saveLockedUntrusted'));
      return;
    }

    const meta = session.lastMetadata;
    if (!meta) return;

    if (!forceSaveAs && !session.dirty && session.editMode !== 'edit') {
      return;
    }

    if (forceSaveAs || (meta.isLegacyFormat && meta.viewerKind !== 'hex')) {
      const targetExt = meta.saveTargetExt ?? meta.extension;
      const baseNoExt = basename(session.document.uri.fsPath, extname(session.document.uri.fsPath));
      const defaultPath = join(dirname(session.document.uri.fsPath), `${baseNoExt}${targetExt}`);
      const dest = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultPath),
        saveLabel: tHost(loc, 'saveAsExtLabel', { ext: targetExt }),
      });
      if (!dest) return;
      await this.performSaveToUri(session, dest, false);
      return;
    }

    await this.performSaveToUri(session, session.document.uri, true);
  }

  private async performSaveToUri(
    session: SessionResources,
    targetUri: vscode.Uri,
    isDirectOverwrite: boolean,
  ): Promise<void> {
    const meta = session.lastMetadata;
    if (!meta) return;

    if (isDirectOverwrite && !session.dirty && session.editMode !== 'edit') {
      return;
    }

    const loc = this.getResolvedLocale();
    const cfg = vscode.workspace.getConfiguration('universalViewer');
    const createBackup = isDirectOverwrite && cfg.get<boolean>('save.createBackup', true);
    const targetExt = extname(targetUri.fsPath || targetUri.path).toLowerCase();

    try {
      if (meta.viewerKind === 'hex' && session.pendingHexPatches.length > 0) {
        if (targetUri.scheme !== 'file' || !targetUri.fsPath) {
          throw new Error(tHost(loc, 'hexLocalOnly'));
        }
        const res = await applyHexPatchesInPlace(
          targetUri.fsPath,
          session.pendingHexPatches,
          createBackup,
          session.backupCreated,
          {
            onTempCreated: (p) => this.trackTempFile(p),
            onTempFinished: (p) => this.untrackTempFile(p),
          },
        );
        if (res.backupPath) session.backupCreated = true;
        if (res.savedStat) {
          session.lastSavedStat = res.savedStat;
          session.lastKnownStat = res.savedStat;
        }
        session.lastSavedAtMs = Date.now();
        session.pendingHexPatches = [];
        session.dirty = false;
        session.chunkedReader.clearCache();
        void session.panel.webview.postMessage({ type: 'dirtyState', dirty: false } satisfies HostToWebviewMessage);
        void session.panel.webview.postMessage({
          type: 'saved',
          message: tHost(loc, 'hexPatchedMsg', { count: res.patchedCount }),
          savedPath: targetUri.fsPath,
        } satisfies HostToWebviewMessage);
        this.siblingBus?.fire({
          uriString: targetUri.toString(),
          sourceSessionId: session.sessionId,
          savedPath: targetUri.fsPath,
        });
        vscode.window.showInformationMessage(
          tHost(loc, 'hexPatchedInfo', { count: res.patchedCount, name: basename(targetUri.fsPath) }),
        );
        return;
      }

      let outBytes: Uint8Array | null = null;
      if (meta.viewerKind === 'spreadsheet' && session.cachedWorkbook) {
        const { serializeSheetToDelimited, serializeWorkbookToXlsx } = loadLazyModule<DocOpsBundle>(
          this.context.extensionPath,
          'docOps.js',
        );
        if (targetExt === '.csv') outBytes = serializeSheetToDelimited(session.cachedWorkbook.sheets[0], ',');
        else if (targetExt === '.tsv') outBytes = serializeSheetToDelimited(session.cachedWorkbook.sheets[0], '\t');
        else outBytes = serializeWorkbookToXlsx(session.cachedWorkbook.sheets);
      } else if (meta.viewerKind === 'word' && session.cachedWordHtml !== undefined) {
        const { serializeHtmlToDocx, serializeHtmlToRtf } = loadLazyModule<DocOpsBundle>(
          this.context.extensionPath,
          'docOps.js',
        );
        outBytes =
          targetExt === '.rtf'
            ? serializeHtmlToRtf(session.cachedWordHtml)
            : serializeHtmlToDocx(session.cachedWordHtml);
      } else if (meta.viewerKind === 'presentation' && session.cachedSlides) {
        const { serializeSlidesToPptx } = loadLazyModule<DocOpsBundle>(
          this.context.extensionPath,
          'docOps.js',
        );
        outBytes = serializeSlidesToPptx(session.cachedSlides);
      } else if (meta.viewerKind === 'pdf' && session.cachedPdfBytes) {
        outBytes = session.cachedPdfBytes;
      } else if (meta.viewerKind === 'archive' && session.cachedZipBytes) {
        outBytes = session.cachedZipBytes;
      } else if (meta.viewerKind === 'sqlite' && session.sqliteClient) {
        outBytes = (await session.sqliteClient.call('exportBytes')) as Uint8Array;
        session.sqliteClient.updateCachedBytes(outBytes);
      } else if (
        (meta.viewerKind === 'text' || meta.viewerKind === 'svg' || meta.viewerKind === 'sqlDump') &&
        session.cachedTextContent !== undefined
      ) {
        outBytes = new Uint8Array(Buffer.from(session.cachedTextContent, 'utf8'));
      }

      if (!outBytes) {
        vscode.window.showInformationMessage(tHost(loc, 'noEditableBuffer'));
        return;
      }

      const res = await atomicWriteBytes(targetUri, outBytes, {
        createBackup,
        backupAlreadyCreated: session.backupCreated,
        vfs: vscode.workspace.fs,
        onTempCreated: (p) => this.trackTempFile(p),
        onTempFinished: (p) => this.untrackTempFile(p),
      });
      if (res.backupPath) session.backupCreated = true;
      if (res.savedStat) {
        session.lastSavedStat = res.savedStat;
        session.lastKnownStat = res.savedStat;
      }
      session.lastSavedAtMs = Date.now();
      session.dirty = false;
      await deleteHotExitBackup(session.document.backupId);
      session.document.backupId = undefined;

      void session.panel.webview.postMessage({ type: 'dirtyState', dirty: false } satisfies HostToWebviewMessage);
      if (meta.viewerKind === 'sqlDump' && session.cachedTextContent !== undefined) {
        const reparsed = parseSqlDump(session.cachedTextContent, session.accessor.fileName, meta.sha256Short);
        session.cachedSqlDumpPayload = reparsed;
        session.lastPayload = reparsed;
        session.lastMarkdownExport = reparsed.markdownExport;
        void session.panel.webview.postMessage({
          type: 'sqlDumpUpdated',
          payload: reparsed,
        } satisfies HostToWebviewMessage);
      }
      const savedMsg = tHost(loc, 'savedFileMsg', {
        name: basename(targetUri.fsPath || targetUri.path),
        bak: res.backupPath ? tHost(loc, 'savedBakSuffix') : '',
      });
      void session.panel.webview.postMessage({
        type: 'saved',
        message: savedMsg,
        savedPath: targetUri.fsPath,
      } satisfies HostToWebviewMessage);

      // Broadcast stale alert to sibling tabs editing/viewing the same URI
      this.siblingBus?.fire({
        uriString: targetUri.toString(),
        sourceSessionId: session.sessionId,
        savedPath: targetUri.fsPath || targetUri.path,
      });

      vscode.window.showInformationMessage(savedMsg);
    } catch (err) {
      vscode.window.showErrorMessage(
        tHost(loc, 'saveFailed', { err: err instanceof Error ? err.message : String(err) }),
      );
    }
  }

  private buildExportTextForSession(session: SessionResources, includeHidden: boolean): string | null {
    const exp = session.lastMarkdownExport;
    const meta = session.lastMetadata;
    if (!exp || !meta) return null;
    if (!includeHidden || exp.hiddenSegments.length === 0) return exp.markdown;
    const openMarker = `<<<BEGIN_UNTRUSTED_FILE_DATA_${exp.fenceId}>>>`;
    const closeMarker = `<<<END_UNTRUSTED_FILE_DATA_${exp.fenceId}>>>`;
    const startIdx = exp.markdown.indexOf(openMarker);
    const endIdx = exp.markdown.lastIndexOf(closeMarker);
    const rawBody =
      startIdx !== -1 && endIdx > startIdx
        ? exp.markdown
            .slice(startIdx + openMarker.length, endIdx)
            .replace(/_\[⚠ \d+ hidden text segment\(s\)[\s\S]*$/m, '')
            .trim()
        : exp.markdown;

    return buildSafeMarkdownExport({
      fileName: meta.fileName,
      format: meta.viewerKind,
      sha256Short: meta.sha256Short,
      bodyMarkdown: rawBody,
      hiddenSegments: exp.hiddenSegments,
      includeHidden: true,
    }).markdown;
  }

  private getUiTheme(): UiThemeMode {
    const cfg = vscode.workspace.getConfiguration('universalViewer');
    const inspected = cfg.inspect<string>('ui.theme');
    const val =
      inspected?.workspaceFolderValue ??
      inspected?.workspaceValue ??
      inspected?.globalValue ??
      this.context.globalState.get<string>(UI_THEME_STATE_KEY) ??
      'auto';
    return val === 'light' || val === 'dark' ? val : 'auto';
  }

  private getUiLanguage(): UiLanguageMode {
    const cfg = vscode.workspace.getConfiguration('universalViewer');
    const inspected = cfg.inspect<string>('ui.language');
    const val =
      inspected?.workspaceFolderValue ??
      inspected?.workspaceValue ??
      inspected?.globalValue ??
      this.context.globalState.get<string>(UI_LANG_STATE_KEY) ??
      'auto';
    return val === 'en' || val === 'vi' ? val : 'auto';
  }

  private getResolvedLocale(): ResolvedLocale {
    return resolveUiLocale(this.getUiLanguage(), vscode.env.language);
  }

  private buildWebviewHtml(webview: vscode.Webview, viewerKind: ViewerKind): string {
    const nonce = createCspNonce();
    const uiTheme = this.getUiTheme();
    const resolvedLocale = this.getResolvedLocale();
    const profile = getCspProfileForViewer(viewerKind);
    const csp = buildWebviewCsp({
      cspSource: webview.cspSource,
      nonce,
      ...profile,
    });

    const webviewDist = join(this.context.extensionPath, 'dist', 'webview');
    const manifestHtmlPath = join(webviewDist, 'index.html');
    const pdfWorkerUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', 'pdf.worker.min.mjs'))
      .toString();

    if (existsSync(manifestHtmlPath)) {
      let html = readFileSync(manifestHtmlPath, 'utf8');
      const assetBase = webview
        .asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview'))
        .toString()
        .replace(/\/$/, '');

      html = html.replace(
        /<html lang="en">/,
        `<html lang="${resolvedLocale}" data-ufv-theme="${uiTheme}" data-ufv-lang="${resolvedLocale}">`,
      );
      html = html.replace(/(href|src)="\.\/([^"]+)"/g, `$1="${assetBase}/$2"`);
      html = html.replace(/<script\b/g, `<script nonce="${nonce}"`);
      html = html.replace(/<link rel="stylesheet"/g, `<link rel="stylesheet" nonce="${nonce}"`);
      html = html.replace(
        '</head>',
        `  <meta http-equiv="Content-Security-Policy" content="${csp}">\n  <meta name="ufv-pdf-worker" content="${pdfWorkerUri}">\n</head>`,
      );
      return html;
    }

    return `<!DOCTYPE html>
<html lang="${resolvedLocale}" data-ufv-theme="${uiTheme}" data-ufv-lang="${resolvedLocale}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <title>DuckView</title>
</head>
<body>
  <div id="root">Webview bundle not built yet. Run <code>npm run build</code>.</div>
</body>
</html>`;
  }

  async extractMarkdownForUri(uri: vscode.Uri): Promise<string> {
    const accessor = createFileAccessor(uri, vscode.workspace.fs);
    try {
      const stat = await accessor.stat();
      if (stat.size > MAX_FULL_PARSE_BYTES) {
        throw new Error('File exceeds 100 MB limit for Markdown extraction.');
      }
      const bytes = await accessor.readAll(MAX_FULL_PARSE_BYTES);
      const detected = await detectFileFormat(accessor.fileName, bytes.subarray(0, 8192));
      if (
        detected.viewerKind === 'hex' ||
        detected.viewerKind === 'pdf' ||
        detected.viewerKind === 'sqlite' ||
        detected.viewerKind === 'media' ||
        detected.viewerKind === 'font'
      ) {
        const pdfPayload =
          detected.viewerKind === 'pdf'
            ? createPdfPayload({ bytes, fileSize: stat.size, fileName: accessor.fileName })
            : null;
        return (
          pdfPayload?.markdownExport?.markdown ??
          buildSafeMarkdownExport({
            fileName: accessor.fileName,
            format: detected.detectedMime,
            bodyMarkdown: `Binary/Database file (${stat.size} bytes, MIME: ${detected.detectedMime}).`,
          }).markdown
        );
      }

      const resp = (await this.workerPool.run({
        op: 'parseFile',
        kind: detected.viewerKind,
        bytes,
        fileName: accessor.fileName,
        extension: detected.extension,
      })) as WorkerParseResponse;

      if ('markdownExport' in resp.payload && resp.payload.markdownExport) {
        return resp.payload.markdownExport.markdown;
      }
      return buildSafeMarkdownExport({
        fileName: accessor.fileName,
        format: detected.viewerKind,
        sha256Short: resp.sha256Short,
        bodyMarkdown: '(No text content extracted)',
      }).markdown;
    } finally {
      await accessor.close();
    }
  }

  async dispose(): Promise<void> {
    this.siblingSub.dispose();
    this._onDidChangeCustomDocument.dispose();
    await Promise.all(Array.from(this.sessions.values()).map((s) => s.sqliteClient?.dispose()));
    await this.workerPool.dispose();
  }
}
