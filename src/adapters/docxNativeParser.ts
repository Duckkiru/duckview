// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { extname } from 'node:path';
import type { HiddenTextSegment } from '../core/protocol';
import { parseSafeXmlBytes } from '../core/safeXmlLoader';

type OrderedNode = Record<string, unknown>;

export interface NativeDocxResult {
  html: string;
  hiddenSegments: HiddenTextSegment[];
  warnings: string[];
}

const MAX_INLINE_IMAGE_BYTES = 3 * 1024 * 1024;
const SAFE_IMG_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getTagName(node: OrderedNode): string | null {
  for (const k of Object.keys(node)) {
    if (k !== ':@' && k !== '#text') return k;
  }
  return null;
}

function getChildren(node: OrderedNode, tag: string): OrderedNode[] {
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedNode[]) : [];
}

function getAttrs(node: OrderedNode): Record<string, string> {
  const raw = node[':@'];
  return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
}

function findChild(children: OrderedNode[], tag: string): OrderedNode | undefined {
  return children.find((c) => tag in c);
}

function findAllChildren(children: OrderedNode[], tag: string): OrderedNode[] {
  return children.filter((c) => tag in c);
}

function extractOrderedText(children: OrderedNode[]): string {
  let out = '';
  for (const c of children) {
    if (typeof c['#text'] === 'string') {
      out += c['#text'];
    } else {
      const tag = getTagName(c);
      if (tag) out += extractOrderedText(getChildren(c, tag));
    }
  }
  return out;
}

function parseRelsMap(relsBytes: Uint8Array | undefined): Map<string, { target: string; external: boolean }> {
  const map = new Map<string, { target: string; external: boolean }>();
  if (!relsBytes) return map;
  try {
    const { parsed } = parseSafeXmlBytes<{ Relationships?: { Relationship?: unknown } }>(relsBytes);
    const raw = parsed.Relationships?.Relationship;
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const item of list) {
      const rec = item as Record<string, string>;
      const id = rec['@_Id'];
      const target = rec['@_Target'];
      if (id && target) {
        map.set(id, {
          target,
          external: rec['@_TargetMode'] === 'External' || /^https?:|^mailto:/i.test(target),
        });
      }
    }
  } catch {
    // Ignore malformed rels
  }
  return map;
}

function parseStyleHeadingMap(stylesBytes: Uint8Array | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!stylesBytes) return map;
  try {
    const { parsed } = parseSafeXmlBytes<{ 'w:styles'?: { 'w:style'?: unknown } }>(stylesBytes);
    const raw = parsed['w:styles']?.['w:style'];
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const item of list) {
      const rec = item as Record<string, unknown>;
      const styleId = typeof rec['@_w:styleId'] === 'string' ? rec['@_w:styleId'] : '';
      const nameObj = rec['w:name'] as Record<string, string> | undefined;
      const styleName = nameObj?.['@_w:val'] ?? styleId;
      const pPr = rec['w:pPr'] as Record<string, unknown> | undefined;
      const outline = (pPr?.['w:outlineLvl'] as Record<string, string> | undefined)?.['@_w:val'];
      if (outline !== undefined && /^\d+$/.test(outline)) {
        const lvl = Math.min(6, Math.max(1, parseInt(outline, 10) + 1));
        if (styleId) map.set(styleId.toLowerCase(), lvl);
      } else {
        const hm = styleName.match(/^heading\s*([1-6])$/i) ?? styleId.match(/^heading([1-6])$/i);
        if (hm && styleId) {
          map.set(styleId.toLowerCase(), parseInt(hm[1], 10));
        } else if (/^title$/i.test(styleName) && styleId) {
          map.set(styleId.toLowerCase(), 1);
        }
      }
    }
  } catch {
    // Ignore optional styles.xml errors
  }
  return map;
}

function parseNumberingTypes(numberingBytes: Uint8Array | undefined): Map<string, 'ol' | 'ul'> {
  const map = new Map<string, 'ol' | 'ul'>();
  if (!numberingBytes) return map;
  try {
    const { parsed } = parseSafeXmlBytes<{
      'w:numbering'?: { 'w:abstractNum'?: unknown; 'w:num'?: unknown };
    }>(numberingBytes);
    const abstractMap = new Map<string, 'ol' | 'ul'>();
    const rawAbs = parsed['w:numbering']?.['w:abstractNum'];
    const absList = Array.isArray(rawAbs) ? rawAbs : rawAbs ? [rawAbs] : [];
    for (const a of absList) {
      const rec = a as Record<string, unknown>;
      const id = String(rec['@_w:abstractNumId'] ?? '');
      const lvls = Array.isArray(rec['w:lvl']) ? rec['w:lvl'] : rec['w:lvl'] ? [rec['w:lvl']] : [];
      const firstLvl = lvls[0] as Record<string, unknown> | undefined;
      const fmt = (firstLvl?.['w:numFmt'] as Record<string, string> | undefined)?.['@_w:val'] ?? '';
      abstractMap.set(id, fmt === 'bullet' ? 'ul' : 'ol');
    }

    const rawNums = parsed['w:numbering']?.['w:num'];
    const numList = Array.isArray(rawNums) ? rawNums : rawNums ? [rawNums] : [];
    for (const n of numList) {
      const rec = n as Record<string, unknown>;
      const numId = String(rec['@_w:numId'] ?? '');
      const absId = String((rec['w:abstractNumId'] as Record<string, string> | undefined)?.['@_w:val'] ?? '');
      if (numId) map.set(numId, abstractMap.get(absId) ?? 'ul');
    }
  } catch {
    // Ignore optional numbering.xml errors
  }
  return map;
}

function isEnabledToggle(node: OrderedNode | undefined): boolean {
  if (!node) return false;
  const val = getAttrs(node)['@_w:val'];
  return val !== '0' && val !== 'false';
}

function findBlipEmbedId(nodes: OrderedNode[]): string | undefined {
  for (const n of nodes) {
    const tag = getTagName(n);
    if (!tag) continue;
    if (tag === 'a:blip') {
      const attrs = getAttrs(n);
      return attrs['@_r:embed'] || attrs['@_r:link'];
    }
    const nested = findBlipEmbedId(getChildren(n, tag));
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Pure native OOXML `.docx` -> semantic HTML converter built on DuckView's `safeXmlLoader`.
 * Replaces `mammoth`, preserves headings, lists, alignment, merged table cells (`gridSpan`/`vMerge`),
 * offline embedded raster images, safe links, and detects hidden text runs in a single pass.
 */
export function convertDocxToHtmlNative(files: Record<string, Uint8Array>): NativeDocxResult {
  const docBytes = files['word/document.xml'];
  if (!docBytes) {
    return {
      html: '<p><em>DOCX archive missing word/document.xml.</em></p>',
      hiddenSegments: [],
      warnings: ['Missing word/document.xml'],
    };
  }

  const relsMap = parseRelsMap(files['word/_rels/document.xml.rels']);
  const headingMap = parseStyleHeadingMap(files['word/styles.xml']);
  const numMap = parseNumberingTypes(files['word/numbering.xml']);
  const hiddenSegments: HiddenTextSegment[] = [];
  const warnings: string[] = [];
  let paragraphCounter = 0;

  const { parsed } = parseSafeXmlBytes<OrderedNode[]>(docBytes, { preserveOrder: true });
  const docRoot = findChild(parsed, 'w:document');
  const docChildren = docRoot ? getChildren(docRoot, 'w:document') : [];
  const bodyNode = findChild(docChildren, 'w:body');
  const bodyChildren = bodyNode ? getChildren(bodyNode, 'w:body') : [];

  const renderRun = (runNode: OrderedNode, paraIdx: number): string => {
    const children = getChildren(runNode, 'w:r');
    const rPrNode = findChild(children, 'w:rPr');
    const rPr = rPrNode ? getChildren(rPrNode, 'w:rPr') : [];

    const bold = isEnabledToggle(findChild(rPr, 'w:b'));
    const italic = isEnabledToggle(findChild(rPr, 'w:i'));
    const underlineNode = findChild(rPr, 'w:u');
    const underline = Boolean(underlineNode && getAttrs(underlineNode)['@_w:val'] !== 'none');
    const strike = isEnabledToggle(findChild(rPr, 'w:strike'));
    const vertAlign = findChild(rPr, 'w:vertAlign');
    const vertVal = vertAlign ? getAttrs(vertAlign)['@_w:val'] : '';
    const colorNode = findChild(rPr, 'w:color');
    const colorHex = colorNode ? getAttrs(colorNode)['@_w:val']?.toUpperCase() : undefined;
    const szNode = findChild(rPr, 'w:sz');
    const szVal = szNode ? parseInt(getAttrs(szNode)['@_w:val'] ?? '', 10) : NaN;

    const hiddenReasons: string[] = [];
    if (isEnabledToggle(findChild(rPr, 'w:vanish'))) hiddenReasons.push('w:vanish');
    if (findChild(rPr, 'w:webHidden')) hiddenReasons.push('w:webHidden');
    if (colorHex === 'FFFFFF' || colorHex === 'FEFEFE') hiddenReasons.push(`white-text (#${colorHex})`);
    if (Number.isFinite(szVal) && szVal > 0 && szVal <= 2) hiddenReasons.push(`tiny-font (${szVal / 2}pt)`);

    let html = '';
    let plainRunText = '';

    for (const child of children) {
      const tag = getTagName(child);
      if (!tag) continue;
      if (tag === 'w:t') {
        const t = extractOrderedText(getChildren(child, 'w:t'));
        plainRunText += t;
        html += escapeHtml(t);
      } else if (tag === 'w:tab') {
        plainRunText += '\t';
        html += '&emsp;';
      } else if (tag === 'w:br' || tag === 'w:cr') {
        plainRunText += '\n';
        html += '<br />';
      } else if (tag === 'w:drawing' || tag === 'w:pict') {
        const rId = findBlipEmbedId(getChildren(child, tag));
        const rel = rId ? relsMap.get(rId) : undefined;
        if (rel && !rel.external) {
          const cleanTarget = rel.target.replace(/^\/+/, '');
          const mediaPath = cleanTarget.startsWith('word/') ? cleanTarget : `word/${cleanTarget}`;
          const imgBytes = files[mediaPath];
          const mime = SAFE_IMG_MIMES[extname(mediaPath).toLowerCase()];
          if (imgBytes && mime && imgBytes.byteLength <= MAX_INLINE_IMAGE_BYTES) {
            const b64 = Buffer.from(imgBytes).toString('base64');
            html += `<img src="data:${mime};base64,${b64}" alt="${escapeHtml(mediaPath)}" />`;
          }
        }
      }
    }

    if (hiddenReasons.length > 0 && plainRunText.trim()) {
      hiddenSegments.push({
        location: `Paragraph ${paraIdx}`,
        reason: hiddenReasons.join(', '),
        text: plainRunText.trim(),
      });
    }

    if (!html) return '';
    if (vertVal === 'superscript') html = `<sup>${html}</sup>`;
    else if (vertVal === 'subscript') html = `<sub>${html}</sub>`;
    if (strike) html = `<s>${html}</s>`;
    if (underline) html = `<u>${html}</u>`;
    if (italic) html = `<em>${html}</em>`;
    if (bold) html = `<strong>${html}</strong>`;
    if (colorHex && /^[0-9A-F]{6}$/.test(colorHex) && colorHex !== '000000' && colorHex !== 'FFFFFF' && colorHex !== 'FEFEFE') {
      html = `<span style="color:#${colorHex}">${html}</span>`;
    }
    return html;
  };

  const renderParagraphContent = (pChildren: OrderedNode[], paraIdx: number): string => {
    let out = '';
    for (const c of pChildren) {
      const tag = getTagName(c);
      if (tag === 'w:r') {
        out += renderRun(c, paraIdx);
      } else if (tag === 'w:hyperlink') {
        const attrs = getAttrs(c);
        const rId = attrs['@_r:id'];
        const rel = rId ? relsMap.get(rId) : undefined;
        const inner = renderParagraphContent(getChildren(c, 'w:hyperlink'), paraIdx);
        if (rel?.target && /^(https?:|mailto:)/i.test(rel.target)) {
          out += `<a href="${escapeHtml(rel.target)}" rel="noopener noreferrer">${inner}</a>`;
        } else {
          out += inner;
        }
      } else if (tag === 'w:ins' || tag === 'w:smartTag' || tag === 'w:sdt') {
        out += renderParagraphContent(getChildren(c, tag), paraIdx);
      }
    }
    return out;
  };

  const renderParagraphMeta = (pNode: OrderedNode): {
    tag: string;
    alignClass: string;
    listType: 'ol' | 'ul' | null;
    innerHtml: string;
  } => {
    paragraphCounter++;
    const pChildren = getChildren(pNode, 'w:p');
    const pPrNode = findChild(pChildren, 'w:pPr');
    const pPr = pPrNode ? getChildren(pPrNode, 'w:pPr') : [];

    const pStyleNode = findChild(pPr, 'w:pStyle');
    const pStyleId = pStyleNode ? (getAttrs(pStyleNode)['@_w:val'] ?? '').toLowerCase() : '';
    let headingLvl = headingMap.get(pStyleId);
    if (!headingLvl) {
      const directMatch = pStyleId.match(/^heading\s*([1-6])$/i);
      if (directMatch) headingLvl = parseInt(directMatch[1], 10);
      else if (pStyleId === 'title') headingLvl = 1;
    }

    const jcNode = findChild(pPr, 'w:jc');
    const jc = jcNode ? getAttrs(jcNode)['@_w:val'] : '';
    const alignClass =
      jc === 'center'
        ? ' class="ufv-align-center"'
        : jc === 'right' || jc === 'end'
          ? ' class="ufv-align-right"'
          : jc === 'both'
            ? ' class="ufv-align-justify"'
            : '';

    const numPrNode = findChild(pPr, 'w:numPr');
    let listType: 'ol' | 'ul' | null = null;
    if (numPrNode && !headingLvl) {
      const numPr = getChildren(numPrNode, 'w:numPr');
      const numIdNode = findChild(numPr, 'w:numId');
      const numId = numIdNode ? getAttrs(numIdNode)['@_w:val'] ?? '' : '';
      if (numId && numId !== '0') {
        listType = numMap.get(numId) ?? 'ul';
      }
    }

    const innerHtml = renderParagraphContent(pChildren, paragraphCounter);
    return {
      tag: headingLvl ? `h${headingLvl}` : 'p',
      alignClass,
      listType,
      innerHtml,
    };
  };

  const renderTable = (tblNode: OrderedNode): string => {
    const tblChildren = getChildren(tblNode, 'w:tbl');
    const trNodes = findAllChildren(tblChildren, 'w:tr');
    if (trNodes.length === 0) return '';

    interface CellInfo {
      html: string;
      colSpan: number;
      rowSpan: number;
      skip: boolean;
      isHeader: boolean;
    }

    const grid: CellInfo[][] = [];
    for (let rIdx = 0; rIdx < trNodes.length; rIdx++) {
      const trChildren = getChildren(trNodes[rIdx], 'w:tr');
      const trPr = findChild(trChildren, 'w:trPr');
      const isHeader = Boolean(trPr && findChild(getChildren(trPr, 'w:trPr'), 'w:tblHeader'));
      const tcNodes = findAllChildren(trChildren, 'w:tc');
      const rowCells: CellInfo[] = [];

      let colCursor = 0;
      for (const tc of tcNodes) {
        const tcChildren = getChildren(tc, 'w:tc');
        const tcPrNode = findChild(tcChildren, 'w:tcPr');
        const tcPr = tcPrNode ? getChildren(tcPrNode, 'w:tcPr') : [];
        const gridSpanNode = findChild(tcPr, 'w:gridSpan');
        const colSpan = Math.max(1, parseInt(gridSpanNode ? getAttrs(gridSpanNode)['@_w:val'] ?? '1' : '1', 10) || 1);
        const vMergeNode = findChild(tcPr, 'w:vMerge');
        const vMergeVal = vMergeNode ? getAttrs(vMergeNode)['@_w:val'] ?? 'continue' : null;

        const cellBlocks = renderBlockSequence(tcChildren);

        if (vMergeNode && vMergeVal !== 'restart') {
          // Extend rowSpan on nearest non-skipped cell above at same colCursor
          for (let up = rIdx - 1; up >= 0; up--) {
            const above = grid[up]?.[colCursor];
            if (above && !above.skip) {
              above.rowSpan++;
              break;
            }
          }
          rowCells[colCursor] = { html: '', colSpan, rowSpan: 1, skip: true, isHeader };
        } else {
          rowCells[colCursor] = { html: cellBlocks || '&nbsp;', colSpan, rowSpan: 1, skip: false, isHeader };
        }
        colCursor += colSpan;
      }
      grid.push(rowCells);
    }

    const rowHtml = grid
      .map((row) => {
        const cells = row
          .filter((c) => c && !c.skip)
          .map((c) => {
            const tag = c.isHeader ? 'th' : 'td';
            const cs = c.colSpan > 1 ? ` colspan="${c.colSpan}"` : '';
            const rs = c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : '';
            return `<${tag}${cs}${rs}>${c.html}</${tag}>`;
          })
          .join('');
        return `<tr>${cells}</tr>`;
      })
      .join('');

    return `<table><tbody>${rowHtml}</tbody></table>`;
  };

  const renderBlockSequence = (nodes: OrderedNode[]): string => {
    const out: string[] = [];
    let openList: 'ol' | 'ul' | null = null;

    const closeList = () => {
      if (openList) {
        out.push(`</${openList}>`);
        openList = null;
      }
    };

    for (const n of nodes) {
      const tag = getTagName(n);
      if (tag === 'w:p') {
        const meta = renderParagraphMeta(n);
        if (meta.listType) {
          if (openList !== meta.listType) {
            closeList();
            openList = meta.listType;
            out.push(`<${openList}>`);
          }
          out.push(`<li${meta.alignClass}>${meta.innerHtml || '&nbsp;'}</li>`);
        } else {
          closeList();
          if (meta.innerHtml.trim()) {
            out.push(`<${meta.tag}${meta.alignClass}>${meta.innerHtml}</${meta.tag}>`);
          }
        }
      } else if (tag === 'w:tbl') {
        closeList();
        out.push(renderTable(n));
      } else if (tag === 'w:sdt') {
        const sdtContent = findChild(getChildren(n, 'w:sdt'), 'w:sdtContent');
        if (sdtContent) {
          closeList();
          out.push(renderBlockSequence(getChildren(sdtContent, 'w:sdtContent')));
        }
      }
    }

    closeList();
    return out.join('\n');
  };

  const html = renderBlockSequence(bodyChildren) || '<p><em>(Tài liệu trống)</em></p>';
  return { html, hiddenSegments, warnings };
}
