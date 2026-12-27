// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { HiddenTextSegment, PdfPayload } from '../core/protocol';

export interface PdfInspectionResult {
  isValidPdf: boolean;
  hasEmbeddedJavaScript: boolean;
  hasHiddenTextRenderingMode: boolean;
  warnings: string[];
  hiddenSegments: HiddenTextSegment[];
}

/**
 * Lightweight static pre-scan on PDF bytes to detect embedded JS actions (blocked by pdfjs-dist config)
 * and invisible text rendering operators (`3 Tr`) used for indirect prompt injection.
 */
export function inspectPdfSecuritySignals(bytes: Uint8Array): PdfInspectionResult {
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 1024))).toString('latin1');
  const isValidPdf = head.includes('%PDF-');
  const warnings: string[] = [];
  const hiddenSegments: HiddenTextSegment[] = [];

  if (!isValidPdf) {
    warnings.push('File does not start with a valid %PDF- header.');
    return {
      isValidPdf: false,
      hasEmbeddedJavaScript: false,
      hasHiddenTextRenderingMode: false,
      warnings,
      hiddenSegments,
    };
  }

  // Scan up to first 4 MB for security telemetry without parsing full object streams
  const scanStr = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 4 * 1024 * 1024))).toString('latin1');
  const hasEmbeddedJavaScript = /\/(?:JavaScript|JS|OpenAction|AA)\b/.test(scanStr);
  const hasHiddenTextRenderingMode = /\b3\s+Tr\b/.test(scanStr);

  if (hasEmbeddedJavaScript) {
    warnings.push('PDF contains scripting/action markers (/JS /JavaScript /OpenAction). Scripting is hard-disabled in viewer.');
  }
  if (hasHiddenTextRenderingMode) {
    warnings.push('PDF contains invisible text rendering mode (3 Tr). Hidden text may be present.');
    hiddenSegments.push({
      location: 'PDF Stream',
      reason: 'Invisible text rendering mode (3 Tr)',
      text: '(Detected invisible text operator in PDF stream; inspect text layer cautiously)',
    });
  }

  return {
    isValidPdf,
    hasEmbeddedJavaScript,
    hasHiddenTextRenderingMode,
    warnings,
    hiddenSegments,
  };
}

export function createPdfPayload(params: {
  bytes?: Uint8Array;
  pdfWebviewUri?: string;
  fileSize: number;
  fileName: string;
  sha256Short?: string;
}): PdfPayload {
  const signals = params.bytes
    ? inspectPdfSecuritySignals(params.bytes)
    : {
        isValidPdf: true,
        hasEmbeddedJavaScript: false,
        hasHiddenTextRenderingMode: false,
        warnings: [],
        hiddenSegments: [],
      };

  const pdfBase64 =
    !params.pdfWebviewUri && params.bytes && params.bytes.byteLength <= 30 * 1024 * 1024
      ? Buffer.from(params.bytes).toString('base64')
      : undefined;

  return {
    kind: 'pdf',
    pdfBase64,
    pdfWebviewUri: params.pdfWebviewUri,
    fileSize: params.fileSize,
    warnings: signals.warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName: params.fileName,
      format: 'pdf',
      sha256Short: params.sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(
        `PDF Document: ${params.fileName} (${params.fileSize} bytes). Open in viewer to copy text layer.`,
      ),
      hiddenSegments: signals.hiddenSegments,
      includeHidden: false,
    }),
  };
}
