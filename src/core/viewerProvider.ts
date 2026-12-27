// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createHexPayload, readHexChunk } from '../adapters/hexAdapter';
import { createMediaPayload } from '../adapters/mediaAdapter';
import { createFontPayload } from '../adapters/fontAdapter';
import { createPdfPayload } from '../adapters/pdfAdapter';
import { applyPdfOperations, extractPdfPages } from '../adapters/pdfEditAdapter';
import { createSqlitePayload } from '../adapters/sqliteAdapter';
import type { ParsedWorkbook } from '../adapters/spreadsheetAdapter';
import { applySpreadsheetMutation, cloneWorkbook } from '../adapters/spreadsheetMutations';
import { inspectZipCentralDirectory, safeUnzipEntries } from './archiveGuard';
import { applyHexPatchesInPlace, atomicWriteBytes, type HexBytePatch } from './atomicWriter';
import { ChunkedReader } from './chunkedReader';
import { CircuitBreaker } from './circuitBreaker';
import { buildWebviewCsp, createCspNonce, getCspProfileForViewer } from './csp';
import { convertDocumentToPdfWithLibreOffice, detectExternalTool } from './externalTools';
import { createFileAccessor, type FileAccessor, type FileDisposable } from './fileAccessor';
import { detectFileFormat } from './formatDetector';
import { buildSafeMarkdownExport } from './markdownExporter';
import { MemoryBudgetManager, type MemoryLease } from './memoryBudgetManager';
import { OpenQueue, type OpenSlot } from './openQueue';
import type {
  FileMetadata,
  HostToWebviewMessage,
  PresentationSlide,
  SafeMarkdownExport,
  UiThemeMode,
  ViewerKind,
  ViewerPayload,
  WebviewToHostMessage,
} from './protocol';
import { sanitizeUntrustedHtml } from './sanitizer';
import {
  applyZipMutations,
  serializeHtmlToDocx,
  serializeHtmlToRtf,
  serializeSheetToDelimited,
  serializeSlidesToPptx,
  serializeWorkbookToXlsx,
} from './serializers';
import { WorkerOomOrCrashError, WorkerPool } from './workerPool';
import type { WorkerParseResponse, WorkerRequest } from '../workers/parseWorker';

const MAX_FULL_PARSE_BYTES = 100 * 1024 * 1024;
const SQLITE_WASM_CAP = 500 * 1024 * 1024;

export interface UniversalDocument extends vscode.CustomDocument {
  readonly uri: vscode.Uri;
}

interface SessionResources {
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
  cachedSqliteBytes?: Uint8Array;
  cachedTextContent?: string;
  pendingHexPatches: HexBytePatch[];
  lastMarkdownExport?: SafeMarkdownExport;
  lastMetadata?: FileMetadata;
  dirty: boolean;
  backupCreated: boolean;
  suppressNextWatchEvent: boolean;
  disposed: boolean;
}

export class UniversalViewerProvider implements vscode.CustomEditorProvider<UniversalDocument> {
  private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentEditEvent<UniversalDocument>
  >();
  readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  private readonly sessions = new Map<string, SessionResources>();
  private readonly openQueue: OpenQueue;
  private readonly memoryBudget: MemoryBudgetManager;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly workerPool: WorkerPool<WorkerRequest, unknown>;
  private libreOfficePathCache: string | null | undefined = undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly forceHexOnly = false,
  ) {
    const cfg = vscode.workspace.getConfiguration('universalViewer');
    this.openQueue = new OpenQueue(cfg.get<number>('limits.maxConcurrentOpens', 8), 32);
    this.memoryBudget = new MemoryBudgetManager(cfg.get<number>('limits.totalMemoryBudgetMb', 1024));
    this.circuitBreaker = new CircuitBreaker(3, 5 * 60 * 1000);
    this.workerPool = new WorkerPool<WorkerRequest, unknown>({
      workerScriptPath: join(context.extensionPath, 'dist', 'workers', 'parseWorker.js'),
      maxOldGenerationSizeMb: cfg.get<number>('limits.workerMaxHeapMb', 256),
    });
  }

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken,
  ): Promise<UniversalDocument> {
    return {
      uri,
      dispose: () => {},
    };
  }

  async saveCustomDocument(
    document: UniversalDocument,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const session = this.sessions.get(document.uri.toString());
    if (!session) return;
    await this.performSave(session, false);
  }

  async saveCustomDocumentAs(
    document: UniversalDocument,
    destination: vscode.Uri,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const session = this.sessions.get(document.uri.toString());
    if (!session) return;
    await this.performSaveToUri(session, destination, false);
  }

  async revertCustomDocument(
    document: UniversalDocument,
    _cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const session = this.sessions.get(document.uri.toString());
    if (!session) return;
    session.dirty = false;
    session.pendingHexPatches = [];
    void session.panel.webview.postMessage({ type: 'dirtyState', dirty: false } satisfies HostToWebviewMessage);
    void session.panel.webview.postMessage({ type: 'fileChanged', mtimeMs: Date.now(), fileSize: 0 } satisfies HostToWebviewMessage);
  }

  async backupCustomDocument(
    _document: UniversalDocument,
    context: vscode.CustomDocumentBackupContext,
    _cancellation: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    return {
      id: context.destination.toString(),
      delete: () => {},
    };
  }

  async resolveCustomEditor(
    document: UniversalDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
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
      document,
      panel: webviewPanel,
      abortController: new AbortController(),
      accessor,
      chunkedReader,
      leases: [],
      pendingHexPatches: [],
      dirty: false,
      backupCreated: false,
      suppressNextWatchEvent: false,
      disposed: false,
    };
    this.sessions.set(document.uri.toString(), session);

    let currentViewOverride: ViewerKind | undefined = this.forceHexOnly ? 'hex' : undefined;
    let currentEncodingOverride: string | undefined;
    let activeCspKind: ViewerKind = currentViewOverride ?? 'hex';
    let pendingInit: { metadata: FileMetadata; payload: ViewerPayload } | null = null;

    const cspKey = (k: ViewerKind) => JSON.stringify(getCspProfileForViewer(k));

    const post = (msg: HostToWebviewMessage) => {
      if (!session.disposed) {
        void webviewPanel.webview.postMessage(msg);
      }
    };

    const markDirty = (label: string, undo: () => void, redo: () => void) => {
      session.dirty = true;
      post({ type: 'dirtyState', dirty: true });
      this._onDidChangeCustomDocument.fire({
        document,
        label,
        undo,
        redo,
      });
    };

    const releaseSessionLeases = () => {
      for (const lease of session.leases.splice(0)) {
        lease.release();
      }
      session.cachedWorkbook = undefined;
      session.cachedWordHtml = undefined;
      session.cachedSlides = undefined;
      session.cachedPdfBytes = undefined;
      session.cachedZipBytes = undefined;
      session.cachedSqliteBytes = undefined;
      session.cachedTextContent = undefined;
      session.pendingHexPatches = [];
    };

    session.watcher = accessor.watch(async () => {
      if (session.disposed) return;
      if (session.suppressNextWatchEvent) {
        session.suppressNextWatchEvent = false;
        return;
      }
      const st = await accessor.stat().catch(() => null);
      if (!st) return;
      this.circuitBreaker.reset(document.uri.toString());
      post({ type: 'fileChanged', mtimeMs: st.mtimeMs, fileSize: st.size });
    });

    const loadDocument = async () => {
      if (session.disposed) return;
      releaseSessionLeases();
      session.dirty = false;
      chunkedReader.clearCache();

      post({ type: 'status', state: 'queued', message: 'Waiting for open slot...' });

      if (!session.openSlot) {
        try {
          session.openSlot = await this.openQueue.acquire(session.abortController.signal);
        } catch (err) {
          post({
            type: 'status',
            state: 'blocked',
            message: err instanceof Error ? err.message : 'Unable to acquire open slot.',
          });
          return;
        }
      }

      if (session.disposed) return;
      post({ type: 'status', state: 'loading', message: 'Inspecting file...' });

      let stat;
      try {
        stat = await chunkedReader.stat();
      } catch (err) {
        post({
          type: 'status',
          state: 'error',
          message: 'Failed to stat file.',
          detail: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const fingerprint = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
      const breakerState = this.circuitBreaker.check(document.uri.toString(), fingerprint);

      const headBytes = stat.size > 0 ? await chunkedReader.readRange(0, Math.min(stat.size, 8192)) : new Uint8Array(0);
      const detected = await detectFileFormat(accessor.fileName, headBytes);
      const targetKind: ViewerKind = currentViewOverride ?? detected.viewerKind;

      if (breakerState.isOpen && targetKind !== 'hex') {
        post({
          type: 'status',
          state: 'blocked',
          message: `Circuit breaker locked this file after ${breakerState.failureCount} consecutive resource/crash failures.`,
          detail: breakerState.lastReason,
          canOpenAsHex: true,
        });
        return;
      }

      const cfg = vscode.workspace.getConfiguration('universalViewer');
      const isTrusted = vscode.workspace.isTrusted;

      if (this.libreOfficePathCache === undefined && isTrusted) {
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
        isLegacyFormat: detected.isLegacyFormat,
        saveTargetExt: detected.saveTargetExt,
        canDirectSave: isTrusted && !detected.isLegacyFormat,
        viewerKind: targetKind,
        availableViews: detected.availableViews,
      };

      if (cspKey(targetKind) !== cspKey(activeCspKind)) {
        activeCspKind = targetKind;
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

      // 1b. Media Viewer (Image / Audio / Video streamed directly via webview URI — zero full-file RAM load)
      if (targetKind === 'media') {
        const mediaKind: 'image' | 'audio' | 'video' = detected.detectedMime.startsWith('audio/') ||
          ['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac'].includes(detected.extension)
          ? 'audio'
          : detected.detectedMime.startsWith('video/') ||
              ['.mp4', '.webm', '.mov', '.mkv'].includes(detected.extension)
            ? 'video'
            : 'image';
        const srcUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
        const headForExif = mediaKind === 'image' ? await chunkedReader.readRange(0, Math.min(stat.size, 64 * 1024)) : undefined;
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

      // 1c. Font Viewer (.ttf, .otf, .woff, .woff2 via FontFace + opentype.js metadata)
      if (targetKind === 'font') {
        const fontUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
        const fontBytes = stat.size <= 15 * 1024 * 1024 ? await accessor.readAll(15 * 1024 * 1024) : undefined;
        const payload = createFontPayload({
          fontUri,
          fileName: accessor.fileName,
          fontBytes,
          fileSize: stat.size,
        });
        post({ type: 'init', metadata, payload });
        return;
      }

      // 2. SQLite Viewer (500 MB WASM cap + PRAGMA query_only default)
      if (targetKind === 'sqlite') {
        const headerBytes = await chunkedReader.readRange(0, Math.min(stat.size, 1024));
        if (stat.size > SQLITE_WASM_CAP) {
          const payload = createSqlitePayload({ headerBytes, fileSize: stat.size });
          post({ type: 'init', metadata, payload });
          return;
        }
        const lease = this.memoryBudget.tryAcquire(Math.max(4 * 1024 * 1024, stat.size * 2), 'sqlite');
        if (!lease) {
          post({
            type: 'status',
            state: 'blocked',
            message: 'Global memory budget exceeded. Close other tabs or open as Hex.',
            canOpenAsHex: true,
          });
          return;
        }
        session.leases.push(lease);
        const fullBytes = await accessor.readAll(SQLITE_WASM_CAP);
        session.cachedSqliteBytes = fullBytes;
        const payload = createSqlitePayload({ headerBytes, fullBytes, fileSize: stat.size });
        post({ type: 'init', metadata, payload });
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
            message: 'Global memory budget exceeded. Close unused tabs or open as Hex.',
            canOpenAsHex: true,
          });
          return;
        }
        session.leases.push(lease);

        let pdfBytes: Uint8Array | undefined;
        let pdfWebviewUri: string | undefined;
        if (document.uri.scheme === 'file' && stat.size > 25 * 1024 * 1024) {
          pdfWebviewUri = webviewPanel.webview.asWebviewUri(document.uri).toString();
          pdfBytes = await chunkedReader.readRange(0, Math.min(stat.size, 2 * 1024 * 1024));
        } else {
          pdfBytes = await accessor.readAll(MAX_FULL_PARSE_BYTES);
          session.cachedPdfBytes = pdfBytes;
        }

        const sha = pdfBytes
          ? createHash('sha256').update(pdfBytes.subarray(0, 1024 * 1024)).digest('hex').slice(0, 12)
          : undefined;
        metadata.sha256Short = sha;
        const payload = createPdfPayload({
          bytes: pdfBytes,
          pdfWebviewUri,
          fileSize: stat.size,
          fileName: accessor.fileName,
          sha256Short: sha,
        });
        session.lastMarkdownExport = payload.markdownExport;
        post({ type: 'init', metadata, payload });
        return;
      }

      // 4. Worker-Parsed Rich Viewers (Spreadsheet, Word, Presentation, SVG, Archive, Text)
      if (stat.size > MAX_FULL_PARSE_BYTES) {
        post({
          type: 'status',
          state: 'blocked',
          message: `File (${Math.round(stat.size / (1024 * 1024))} MB) exceeds rich-parse limit (100 MB). Open as Chunked Hex Viewer instead.`,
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
          message: 'Global memory budget exceeded. Close other viewer tabs or open as Hex.',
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
        if (targetKind === 'archive' || targetKind === 'xapk') session.cachedZipBytes = rawBytes;
        if ('markdownExport' in resp.payload && resp.payload.markdownExport) {
          session.lastMarkdownExport = resp.payload.markdownExport;
        }

        post({ type: 'init', metadata, payload: resp.payload });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof WorkerOomOrCrashError) {
          this.circuitBreaker.recordFailure(document.uri.toString(), fingerprint, message);
        }
        post({
          type: 'status',
          state: 'error',
          message: 'Unable to render file safely.',
          detail: message,
          canOpenAsHex: true,
        });
      }
    };

    const pushSpreadsheetPage = (sheetIdx: number, startRow: number, pageSize: number, reqId = 'sync') => {
      const wb = session.cachedWorkbook;
      if (!wb) return;
      const safeIdx = Math.max(0, Math.min(wb.sheets.length - 1, sheetIdx));
      const sheet = wb.sheets[safeIdx];
      if (!sheet) return;
      const start = Math.max(0, Math.min(sheet.rows.length, startRow));
      const count = Math.min(500, Math.max(1, pageSize));
      post({
        type: 'spreadsheetPage',
        requestId: reqId,
        sheetIndex: safeIdx,
        startRow: start,
        rows: sheet.rows.slice(start, start + count),
        totalRows: sheet.rows.length,
        sheets: wb.sheets.map((s) => ({ name: s.name, rowCount: s.rows.length, colCount: s.colCount })),
      });
    };

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: WebviewToHostMessage) => {
      if (session.disposed) return;

      switch (msg.type) {
        case 'ready':
          if (pendingInit) {
            const toSend = pendingInit;
            pendingInit = null;
            post({ type: 'init', metadata: toSend.metadata, payload: toSend.payload });
          } else {
            await loadDocument();
          }
          break;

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

        case 'requestSpreadsheetPage':
          pushSpreadsheetPage(msg.sheetIndex, msg.startRow, msg.rowCount, msg.requestId);
          break;

        case 'mutateSpreadsheet': {
          if (!session.cachedWorkbook) return;
          const before = cloneWorkbook(session.cachedWorkbook);
          const { activeSheetIndex } = applySpreadsheetMutation(session.cachedWorkbook, msg.mutation);
          const after = cloneWorkbook(session.cachedWorkbook);

          markDirty(
            `Spreadsheet ${msg.mutation.op}`,
            () => {
              session.cachedWorkbook = cloneWorkbook(before);
              pushSpreadsheetPage(activeSheetIndex, msg.viewStartRow, msg.pageSize, 'undo');
            },
            () => {
              session.cachedWorkbook = cloneWorkbook(after);
              pushSpreadsheetPage(activeSheetIndex, msg.viewStartRow, msg.pageSize, 'redo');
            },
          );
          pushSpreadsheetPage(activeSheetIndex, msg.viewStartRow, msg.pageSize, 'mut');
          break;
        }

        case 'updateWordHtml': {
          const prev = session.cachedWordHtml ?? '';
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
          if (!vscode.workspace.isTrusted) {
            vscode.window.showWarningMessage('PDF editing is disabled in untrusted workspaces.');
            return;
          }
          if (!session.cachedPdfBytes) {
            vscode.window.showWarningMessage('PDF is too large for in-memory page editing (>25 MB).');
            return;
          }
          try {
            if (msg.op === 'extract') {
              const extracted = await extractPdfPages(session.cachedPdfBytes, [msg.pageIndex]);
              const defaultUri = vscode.Uri.file(
                join(dirname(document.uri.fsPath), `${basename(document.uri.fsPath, '.pdf')}_page${msg.pageIndex + 1}.pdf`),
              );
              const dest = await vscode.window.showSaveDialog({ defaultUri, filters: { PDF: ['pdf'] } });
              if (dest) {
                await atomicWriteBytes(dest, extracted, { vfs: vscode.workspace.fs });
                vscode.window.showInformationMessage(`Extracted page ${msg.pageIndex + 1} to ${basename(dest.fsPath)}`);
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
            vscode.window.showErrorMessage(`PDF edit failed: ${err instanceof Error ? err.message : String(err)}`);
          }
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
              content: `Blocked or failed preview: ${err instanceof Error ? err.message : String(err)}`,
            });
          } finally {
            passwordBytes?.fill(0);
          }
          break;
        }

        case 'archiveMutate': {
          if (!session.cachedZipBytes) return;
          if (!vscode.workspace.isTrusted && msg.op !== 'extractEntry') {
            vscode.window.showWarningMessage('Archive editing is disabled in untrusted workspaces.');
            return;
          }
          try {
            if (msg.op === 'extractEntry' || msg.op === 'extractAll') {
              const picked = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: 'Extract Here',
              });
              if (!picked?.[0]) return;
              const outRoot = picked[0].fsPath;
              const filter = msg.op === 'extractEntry' && msg.entryPath ? (p: string) => p === msg.entryPath : undefined;
              const { files } = safeUnzipEntries(session.cachedZipBytes, undefined, filter);
              let count = 0;
              for (const [relPath, bytes] of Object.entries(files)) {
                const target = join(outRoot, relPath);
                await fs.mkdir(dirname(target), { recursive: true });
                await fs.writeFile(target, bytes);
                count++;
              }
              vscode.window.showInformationMessage(`Safely extracted ${count} file(s) to ${outRoot}`);
              return;
            }

            const prevZip = session.cachedZipBytes;
            let nextZip: Uint8Array;
            if (msg.op === 'addFromDisk') {
              const picked = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: true,
                openLabel: 'Add to Archive',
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
            vscode.window.showErrorMessage(`Archive operation failed: ${err instanceof Error ? err.message : String(err)}`);
          }
          break;
        }

        case 'updateSqliteBytes': {
          const prev = session.cachedSqliteBytes;
          const next = new Uint8Array(Buffer.from(msg.dbBase64, 'base64'));
          session.cachedSqliteBytes = next;
          markDirty(
            'Edit SQLite Database',
            () => {
              session.cachedSqliteBytes = prev;
            },
            () => {
              session.cachedSqliteBytes = next;
            },
          );
          break;
        }

        case 'updateTextContent': {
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
          vscode.window.showInformationMessage('Copied safe AI-ready Markdown to clipboard.');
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
          await vscode.workspace
            .getConfiguration('universalViewer')
            .update('ui.theme', nextTheme, vscode.ConfigurationTarget.Global);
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

        case 'requestLibreOfficeRender': {
          if (!vscode.workspace.isTrusted) {
            vscode.window.showWarningMessage(
              'External LibreOffice rendering is disabled in untrusted workspaces (Workspace Trust).',
            );
            return;
          }
          if (!accessor.localFsPath || !this.libreOfficePathCache) {
            vscode.window.showWarningMessage('LibreOffice is not detected on this machine or file is non-local.');
            return;
          }
          post({ type: 'status', state: 'loading', message: 'Rendering high-fidelity PDF via LibreOffice...' });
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
              message: 'LibreOffice conversion failed.',
              detail: err instanceof Error ? err.message : String(err),
              canOpenAsHex: true,
            });
          }
          break;
        }
      }
    });

    webviewPanel.onDidDispose(async () => {
      session.disposed = true;
      session.abortController.abort();
      this.sessions.delete(document.uri.toString());
      try {
        void webviewPanel.webview.postMessage({ type: 'dispose' } satisfies HostToWebviewMessage);
      } catch {
        // Panel already closed
      }
      msgSub.dispose();
      session.watcher?.dispose();
      session.openSlot?.release();
      releaseSessionLeases();
      await chunkedReader.close();
    });

    webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview, currentViewOverride ?? 'hex');
  }

  private async performSave(session: SessionResources, forceSaveAs: boolean): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage(
        'Saving changes is locked in untrusted workspaces. Trust this workspace to enable editing.',
      );
      return;
    }

    const meta = session.lastMetadata;
    if (!meta) return;

    // For legacy binary formats (.xls, .xlsb, .doc, .ppt, .ods, .odt, .odp), default to Save As modern format!
    if (forceSaveAs || (meta.isLegacyFormat && meta.viewerKind !== 'hex')) {
      const targetExt = meta.saveTargetExt ?? meta.extension;
      const baseNoExt = basename(session.document.uri.fsPath, extname(session.document.uri.fsPath));
      const defaultPath = join(dirname(session.document.uri.fsPath), `${baseNoExt}${targetExt}`);
      const dest = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultPath),
        saveLabel: `Save as ${targetExt}`,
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

    const cfg = vscode.workspace.getConfiguration('universalViewer');
    const createBackup = isDirectOverwrite && cfg.get<boolean>('save.createBackup', true);
    const targetExt = extname(targetUri.fsPath || targetUri.path).toLowerCase();

    try {
      // Hex in-place byte patch (supports multi-GB files without full RAM load)
      if (meta.viewerKind === 'hex' && session.pendingHexPatches.length > 0) {
        if (targetUri.scheme !== 'file' || !targetUri.fsPath) {
          throw new Error('Hex byte patching is currently supported on local file:// URIs.');
        }
        session.suppressNextWatchEvent = true;
        const res = await applyHexPatchesInPlace(
          targetUri.fsPath,
          session.pendingHexPatches,
          createBackup,
          session.backupCreated,
        );
        if (res.backupPath) session.backupCreated = true;
        session.pendingHexPatches = [];
        session.dirty = false;
        session.chunkedReader.clearCache();
        void session.panel.webview.postMessage({ type: 'dirtyState', dirty: false } satisfies HostToWebviewMessage);
        void session.panel.webview.postMessage({
          type: 'saved',
          message: `Patched ${res.patchedCount} byte(s) safely.`,
          savedPath: targetUri.fsPath,
        } satisfies HostToWebviewMessage);
        vscode.window.showInformationMessage(`Hex patched ${res.patchedCount} byte(s) to ${basename(targetUri.fsPath)}.`);
        return;
      }

      let outBytes: Uint8Array | null = null;
      if (meta.viewerKind === 'spreadsheet' && session.cachedWorkbook) {
        if (targetExt === '.csv') {
          outBytes = serializeSheetToDelimited(session.cachedWorkbook.sheets[0], ',');
        } else if (targetExt === '.tsv') {
          outBytes = serializeSheetToDelimited(session.cachedWorkbook.sheets[0], '\t');
        } else {
          outBytes = serializeWorkbookToXlsx(session.cachedWorkbook.sheets);
        }
      } else if (meta.viewerKind === 'word' && session.cachedWordHtml !== undefined) {
        outBytes =
          targetExt === '.rtf'
            ? serializeHtmlToRtf(session.cachedWordHtml)
            : serializeHtmlToDocx(session.cachedWordHtml);
      } else if (meta.viewerKind === 'presentation' && session.cachedSlides) {
        outBytes = serializeSlidesToPptx(session.cachedSlides);
      } else if (meta.viewerKind === 'pdf' && session.cachedPdfBytes) {
        outBytes = session.cachedPdfBytes;
      } else if (meta.viewerKind === 'archive' && session.cachedZipBytes) {
        outBytes = session.cachedZipBytes;
      } else if (meta.viewerKind === 'sqlite' && session.cachedSqliteBytes) {
        outBytes = session.cachedSqliteBytes;
      } else if ((meta.viewerKind === 'text' || meta.viewerKind === 'svg') && session.cachedTextContent !== undefined) {
        outBytes = new Uint8Array(Buffer.from(session.cachedTextContent, 'utf8'));
      }

      if (!outBytes) {
        vscode.window.showInformationMessage('No editable buffer to save.');
        return;
      }

      if (isDirectOverwrite) {
        session.suppressNextWatchEvent = true;
      }

      const res = await atomicWriteBytes(targetUri, outBytes, {
        createBackup,
        backupAlreadyCreated: session.backupCreated,
        vfs: vscode.workspace.fs,
      });
      if (res.backupPath) session.backupCreated = true;

      session.dirty = false;
      void session.panel.webview.postMessage({ type: 'dirtyState', dirty: false } satisfies HostToWebviewMessage);
      const savedMsg = `Saved ${basename(targetUri.fsPath || targetUri.path)}${res.backupPath ? ' (backup .bak created)' : ''}.`;
      void session.panel.webview.postMessage({
        type: 'saved',
        message: savedMsg,
        savedPath: targetUri.fsPath,
      } satisfies HostToWebviewMessage);
      vscode.window.showInformationMessage(savedMsg);
    } catch (err) {
      vscode.window.showErrorMessage(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private buildExportTextForSession(session: SessionResources, includeHidden: boolean): string | null {
    const exp = session.lastMarkdownExport;
    const meta = session.lastMetadata;
    if (!exp || !meta) return null;
    if (!includeHidden || exp.hiddenSegments.length === 0) {
      return exp.markdown;
    }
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
    const val = vscode.workspace.getConfiguration('universalViewer').get<string>('ui.theme', 'auto');
    return val === 'light' || val === 'dark' ? val : 'auto';
  }

  private buildWebviewHtml(webview: vscode.Webview, viewerKind: ViewerKind): string {
    const nonce = createCspNonce();
    const uiTheme = this.getUiTheme();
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
    const sqlWasmUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', 'sql-wasm.wasm'))
      .toString();

    if (existsSync(manifestHtmlPath)) {
      let html = readFileSync(manifestHtmlPath, 'utf8');
      const assetBase = webview
        .asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview'))
        .toString()
        .replace(/\/$/, '');

      html = html.replace(/<html lang="en">/, `<html lang="en" data-ufv-theme="${uiTheme}">`);
      html = html.replace(/(href|src)="\.\/([^"]+)"/g, `$1="${assetBase}/$2"`);
      html = html.replace(/<script\b/g, `<script nonce="${nonce}"`);
      html = html.replace(/<link rel="stylesheet"/g, `<link rel="stylesheet" nonce="${nonce}"`);
      html = html.replace(
        '</head>',
        `  <meta http-equiv="Content-Security-Policy" content="${csp}">\n  <meta name="ufv-pdf-worker" content="${pdfWorkerUri}">\n  <meta name="ufv-sql-wasm" content="${sqlWasmUri}">\n</head>`,
      );
      return html;
    }

    return `<!DOCTYPE html>
<html lang="en" data-ufv-theme="${uiTheme}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <title>Universal File Viewer</title>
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
    this._onDidChangeCustomDocument.dispose();
    await this.workerPool.dispose();
  }
}
