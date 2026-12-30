// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import * as vscode from 'vscode';
import { sweepOrphanTmpFiles } from './core/atomicWriter';
import { sweepOrphanedTempDirs } from './core/externalTools';
import { resolveUiLocale, tHost } from './core/hostI18n';
import {
  ORPHAN_TMP_STATE_KEY,
  UniversalViewerProvider,
  type SiblingSaveEvent,
} from './core/viewerProvider';

let primaryProvider: UniversalViewerProvider | undefined;
let hexProvider: UniversalViewerProvider | undefined;
let siblingBus: vscode.EventEmitter<SiblingSaveEvent> | undefined;

export function activate(context: vscode.ExtensionContext): void {
  // Defer startup orphan cleanup so extension activation finishes immediately without disk I/O
  const sweepTimer = setTimeout(() => {
    void sweepOrphanedTempDirs();
    const trackedOrphans = context.globalState.get<string[]>(ORPHAN_TMP_STATE_KEY, []);
    if (trackedOrphans.length > 0) {
      void sweepOrphanTmpFiles(trackedOrphans).then(() => {
        void context.globalState.update(ORPHAN_TMP_STATE_KEY, []);
      });
    }
  }, 2000);
  sweepTimer.unref?.();

  siblingBus = new vscode.EventEmitter<SiblingSaveEvent>();
  const logChannel = vscode.window.createOutputChannel('DuckView');
  primaryProvider = new UniversalViewerProvider(context, false, siblingBus, logChannel);
  hexProvider = new UniversalViewerProvider(context, true, siblingBus, logChannel);

  context.subscriptions.push(
    logChannel,
    siblingBus,
    vscode.window.registerCustomEditorProvider('universalViewer.editor', primaryProvider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.window.registerCustomEditorProvider('universalViewer.optionEditor', primaryProvider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.window.registerCustomEditorProvider('universalViewer.hexEditor', hexProvider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand('universalViewer.openWith', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) {
        const loc = resolveUiLocale(
          vscode.workspace.getConfiguration('universalViewer').get<string>('ui.language', 'auto'),
          vscode.env.language,
        );
        vscode.window.showWarningMessage(tHost(loc, 'selectFileFirst'));
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, 'universalViewer.optionEditor');
    }),
    vscode.commands.registerCommand('universalViewer.openAsHex', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) {
        const loc = resolveUiLocale(
          vscode.workspace.getConfiguration('universalViewer').get<string>('ui.language', 'auto'),
          vscode.env.language,
        );
        vscode.window.showWarningMessage(tHost(loc, 'selectFileFirst'));
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, 'universalViewer.hexEditor');
    }),
    vscode.commands.registerCommand('universalViewer.extractMarkdown', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      const loc = resolveUiLocale(
        vscode.workspace.getConfiguration('universalViewer').get<string>('ui.language', 'auto'),
        vscode.env.language,
      );
      if (!target || !primaryProvider) {
        vscode.window.showWarningMessage(tHost(loc, 'selectFileFirst'));
        return;
      }
      try {
        const md = await primaryProvider.extractMarkdownForUri(target);
        const doc = await vscode.workspace.openTextDocument({
          language: 'markdown',
          content: md,
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (err) {
        vscode.window.showErrorMessage(
          tHost(loc, 'extractMdFailed', { err: err instanceof Error ? err.message : String(err) }),
        );
      }
    }),
  );
}

export async function deactivate(): Promise<void> {
  await primaryProvider?.dispose();
  await hexProvider?.dispose();
  siblingBus?.dispose();
  await sweepOrphanedTempDirs(0);
}
