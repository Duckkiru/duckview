// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';
import type { ViewerKind } from './protocol';

export interface CspOptions {
  cspSource: string;
  nonce: string;
  allowWasm?: boolean;
  /**
   * Scoped exception ONLY for adapters rendering sanitized external HTML with inline `style=""`
   * attributes (e.g., docx-preview, Word WYSIWYG, email HTML, EPUB). Uses `style-src-attr 'unsafe-inline'`
   * while keeping `style-src-elem` locked to cspSource + nonce.
   */
  allowInlineStyleAttr?: boolean;
  /** Scoped exception ONLY for sandboxed EPUB chapter iframes (still connect-src 'none'). */
  allowSandboxedFrame?: boolean;
  /** Opt-in remote image loading ONLY after explicit user click ("Load remote content"). */
  allowRemoteImages?: boolean;
}

export function createCspNonce(): string {
  return randomBytes(16).toString('base64');
}

/**
 * Predicts initial CSP viewer kind from filename extension so formats needing
 * WASM (`pdf`) or scoped inline styles (`word`, `email`, `notebook`, `epub`)
 * get the exact CSP on frame 1 without a second webview HTML reload.
 */
export function predictInitialCspKind(fileName: string): ViewerKind {
  const ext = extname(fileName).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.epub') return 'epub';
  if (ext === '.ipynb') return 'notebook';
  if (ext === '.docx' || ext === '.docm' || ext === '.doc' || ext === '.odt' || ext === '.rtf') {
    return 'word';
  }
  if (ext === '.eml' || ext === '.ics' || ext === '.vcf') return 'email';
  return 'hex';
}

export function getCspProfileForViewer(
  viewerKind: ViewerKind,
): Pick<CspOptions, 'allowWasm' | 'allowInlineStyleAttr' | 'allowSandboxedFrame'> {
  switch (viewerKind) {
    case 'word':
    case 'email':
    case 'notebook':
      return { allowWasm: false, allowInlineStyleAttr: true, allowSandboxedFrame: false };
    case 'epub':
      return { allowWasm: false, allowInlineStyleAttr: true, allowSandboxedFrame: true };
    case 'pdf':
      return { allowWasm: true, allowInlineStyleAttr: false, allowSandboxedFrame: false };
    default:
      return { allowWasm: false, allowInlineStyleAttr: false, allowSandboxedFrame: false };
  }
}

export function buildWebviewCsp(options: CspOptions): string {
  const scriptSrc = [
    `'nonce-${options.nonce}'`,
    options.cspSource,
    ...(options.allowWasm ? [`'wasm-unsafe-eval'`] : []),
  ].join(' ');

  const styleSrcElem = `${options.cspSource} 'nonce-${options.nonce}'`;
  const styleSrcAttr = options.allowInlineStyleAttr ? `'unsafe-inline'` : `'none'`;
  const imgSrc = options.allowRemoteImages
    ? `data: blob: ${options.cspSource} https:`
    : `data: blob: ${options.cspSource}`;
  const frameSrc = options.allowSandboxedFrame ? `blob: ${options.cspSource}` : `'none'`;
  // Allow fetching local bundled .wasm files ONLY from cspSource when allowWasm is true
  const connectSrc = options.allowWasm ? options.cspSource : `'none'`;

  return (
    [
      `default-src 'none'`,
      `script-src ${scriptSrc}`,
      `style-src-elem ${styleSrcElem}`,
      `style-src-attr ${styleSrcAttr}`,
      `img-src ${imgSrc}`,
      `font-src data: ${options.cspSource}`,
      `media-src ${options.cspSource} blob:`,
      `worker-src ${options.cspSource} blob:`,
      `connect-src ${connectSrc}`,
      `object-src 'none'`,
      `frame-src ${frameSrc}`,
      `base-uri 'none'`,
      `form-action 'none'`,
    ].join('; ') + ';'
  );
}
