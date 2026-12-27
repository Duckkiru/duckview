// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { sweepOrphanedTempDirs } from './core/externalTools';
import { UniversalViewerProvider } from './core/viewerProvider';

let primaryProvider: UniversalViewerProvider | undefined;
let hexProvider: UniversalViewerProvider | undefined;

export function activate(context: vscode.ExtensionContext): void {
  void sweepOrphanedTempDirs();

  primaryProvider = new UniversalViewerProvider(context, false);
  hexProvider = new UniversalViewerProvider(context, true);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('universalViewer.editor', primaryProvider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.window.registerCustomEditorProvider('universalViewer.optionEditor', primaryProvider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.window.registerCustomEditorProvider('universalViewer.hexEditor', hexProvider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('universalViewer.openWith', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) {
        vscode.window.showWarningMessage('Select a file in Explorer first.');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, 'universalViewer.optionEditor');
    }),
    vscode.commands.registerCommand('universalViewer.openAsHex', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) {
        vscode.window.showWarningMessage('Select a file in Explorer first.');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, 'universalViewer.hexEditor');
    }),
    vscode.commands.registerCommand('universalViewer.extractMarkdown', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target || !primaryProvider) {
        vscode.window.showWarningMessage('Select a file in Explorer first.');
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
          `Extract Markdown failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),
  );
}

export async function deactivate(): Promise<void> {
  await primaryProvider?.dispose();
  await hexProvider?.dispose();
  await sweepOrphanedTempDirs(0);
}
