// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { NotebookCell, NotebookPayload } from '../core/protocol';
import { sanitizeUntrustedHtml } from '../core/sanitizer';

function joinSource(src: unknown): string {
  if (Array.isArray(src)) return src.map(String).join('');
  if (typeof src === 'string') return src;
  return '';
}

export function parseIpynbToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
): NotebookPayload {
  const { text } = detectAndDecodeBuffer(bytes);
  const parsed = JSON.parse(text) as {
    metadata?: { kernelspec?: { display_name?: string; language?: string } };
    cells?: Array<{
      cell_type?: string;
      source?: unknown;
      execution_count?: number | null;
      outputs?: Array<{
        output_type?: string;
        text?: unknown;
        ename?: string;
        evalue?: string;
        data?: Record<string, unknown>;
      }>;
    }>;
  };

  const kernel = parsed.metadata?.kernelspec?.display_name ?? parsed.metadata?.kernelspec?.language ?? 'Unknown kernel';
  const rawCells = Array.isArray(parsed.cells) ? parsed.cells : [];

  const cells: NotebookCell[] = rawCells.slice(0, 1000).map((c) => {
    const cellType = c.cell_type === 'markdown' ? 'markdown' : c.cell_type === 'raw' ? 'raw' : 'code';
    const source = joinSource(c.source);
    const outputs: NotebookCell['outputs'] = [];

    for (const out of c.outputs ?? []) {
      if (out.text !== undefined) {
        outputs.push({ kind: 'text', content: joinSource(out.text).slice(0, 20_000) });
      } else if (out.output_type === 'error') {
        outputs.push({
          kind: 'error',
          content: `${out.ename ?? 'Error'}: ${out.evalue ?? ''}`.slice(0, 4000),
        });
      } else if (out.data) {
        if (typeof out.data['image/png'] === 'string') {
          outputs.push({
            kind: 'image',
            content: `data:image/png;base64,${out.data['image/png'].replace(/\s+/g, '')}`,
          });
        } else if (typeof out.data['image/jpeg'] === 'string') {
          outputs.push({
            kind: 'image',
            content: `data:image/jpeg;base64,${out.data['image/jpeg'].replace(/\s+/g, '')}`,
          });
        } else if (out.data['text/html'] !== undefined) {
          const san = sanitizeUntrustedHtml(joinSource(out.data['text/html']), { allowRemoteResources: false });
          outputs.push({ kind: 'html', content: san.html.slice(0, 50_000) });
        } else if (out.data['text/plain'] !== undefined) {
          outputs.push({ kind: 'text', content: joinSource(out.data['text/plain']).slice(0, 20_000) });
        }
      }
    }

    return {
      cellType,
      source,
      executionCount: typeof c.execution_count === 'number' ? c.execution_count : null,
      outputs,
    };
  });

  const mdBody = cells
    .map((c, idx) => {
      if (c.cellType === 'markdown') {
        return escapeUntrustedMarkdownText(c.source);
      }
      return `**Cell ${idx + 1} (${c.cellType})**\n\n\`\`\`\n${escapeUntrustedMarkdownText(c.source)}\n\`\`\``;
    })
    .join('\n\n');

  return {
    kind: 'notebook',
    kernel,
    cells,
    warnings: rawCells.length > 1000 ? [`Notebook truncated to first 1000 of ${rawCells.length} cells.`] : [],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'ipynb',
      sha256Short,
      bodyMarkdown: mdBody,
    }),
  };
}
