// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { zipSync } from 'fflate';
import {
  DEFAULT_ARCHIVE_LIMITS,
  isUnsafeArchivePath,
  safeUnzipEntries,
  type ArchiveGuardLimits,
} from './archiveGuard';
import type { PresentationSlide, SpreadsheetCell } from './protocol';
import type { ParsedSheetData } from '../adapters/spreadsheetAdapter';

function strBytes(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'utf8'));
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetters(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Serializes workbook sheets into a standards-compliant OOXML `.xlsx` archive using `fflate`.
 */
export function serializeWorkbookToXlsx(sheets: ParsedSheetData[]): Uint8Array {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [], colCount: 1 }];
  const sharedStrings: string[] = [];
  const ssIndexMap = new Map<string, number>();

  const getSharedStringIdx = (val: string): number => {
    const existing = ssIndexMap.get(val);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(val);
    ssIndexMap.set(val, idx);
    return idx;
  };

  const zipFiles: Record<string, Uint8Array> = {};
  const sheetEntriesXml: string[] = [];
  const wbRelsXml: string[] = [];
  const contentOverrides: string[] = [];

  for (let sIdx = 0; sIdx < safeSheets.length; sIdx++) {
    const sheet = safeSheets[sIdx];
    const sheetNum = sIdx + 1;
    const safeName = (sheet.name || `Sheet${sheetNum}`).replace(/[\\/*?:[\]]/g, '_').slice(0, 31);

    sheetEntriesXml.push(
      `<sheet name="${escapeXml(safeName)}" sheetId="${sheetNum}" r:id="rId${sheetNum}"/>`,
    );
    wbRelsXml.push(
      `<Relationship Id="rId${sheetNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`,
    );
    contentOverrides.push(
      `<Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );

    const rowXmlParts: string[] = [];
    for (let rIdx = 0; rIdx < sheet.rows.length; rIdx++) {
      const row = sheet.rows[rIdx];
      if (!row || row.length === 0) continue;
      const cellParts: string[] = [];

      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        const cell: SpreadsheetCell | undefined = row[cIdx];
        if (!cell || (cell.value === '' && !cell.formula)) continue;

        const ref = `${colIndexToLetters(cIdx)}${rIdx + 1}`;
        if (cell.formula) {
          const isNumeric = /^-?\d+(?:\.\d+)?$/.test(cell.value.trim());
          if (isNumeric) {
            cellParts.push(`<c r="${ref}"><f>${escapeXml(cell.formula)}</f><v>${escapeXml(cell.value.trim())}</v></c>`);
          } else {
            cellParts.push(`<c r="${ref}" t="str"><f>${escapeXml(cell.formula)}</f><v>${escapeXml(cell.value)}</v></c>`);
          }
        } else if (cell.type === 'number' && /^-?\d+(?:\.\d+)?$/.test(cell.value.trim())) {
          cellParts.push(`<c r="${ref}"><v>${escapeXml(cell.value.trim())}</v></c>`);
        } else if (cell.type === 'boolean' && (cell.value === 'TRUE' || cell.value === 'FALSE')) {
          cellParts.push(`<c r="${ref}" t="b"><v>${cell.value === 'TRUE' ? '1' : '0'}</v></c>`);
        } else {
          const ssIdx = getSharedStringIdx(cell.value);
          cellParts.push(`<c r="${ref}" t="s"><v>${ssIdx}</v></c>`);
        }
      }

      if (cellParts.length > 0) {
        rowXmlParts.push(`<row r="${rIdx + 1}">${cellParts.join('')}</row>`);
      }
    }

    zipFiles[`xl/worksheets/sheet${sheetNum}.xml`] = strBytes(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<sheetData>${rowXmlParts.join('')}</sheetData></worksheet>`,
    );
  }

  const ssRelId = safeSheets.length + 1;
  wbRelsXml.push(
    `<Relationship Id="rId${ssRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
  );

  zipFiles['[Content_Types].xml'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
      contentOverrides.join('') +
      `</Types>`,
  );

  zipFiles['_rels/.rels'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
  );

  zipFiles['xl/workbook.xml'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${sheetEntriesXml.join('')}</sheets></workbook>`,
  );

  zipFiles['xl/_rels/workbook.xml.rels'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRelsXml.join('')}</Relationships>`,
  );

  zipFiles['xl/sharedStrings.xml'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
      sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
      `</sst>`,
  );

  return zipSync(zipFiles, { level: 6 });
}

export function serializeSheetToDelimited(sheet: ParsedSheetData, delimiter: ',' | '\t'): Uint8Array {
  const lines: string[] = [];
  for (const row of sheet.rows) {
    const cells = row.map((c) => {
      const val = c?.value ?? '';
      if (val.includes(delimiter) || val.includes('"') || val.includes('\n') || val.includes('\r')) {
        return `"${val.replace(/"/g, '""')}"`;
      }
      return val;
    });
    lines.push(cells.join(delimiter));
  }
  return strBytes(lines.join('\r\n') + '\r\n');
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function htmlBlockToRunsXml(innerHtml: string): string {
  // Parse inline formatting tokens: strong/b, em/i, u, br
  const tokens = innerHtml.split(/(<\/?(?:strong|b|em|i|u|br)\b[^>]*>)/gi);
  let bold = false;
  let italic = false;
  let underline = false;
  const runs: string[] = [];

  for (const tok of tokens) {
    if (!tok) continue;
    const lower = tok.toLowerCase();
    if (/^<(?:strong|b)\b/.test(lower)) {
      bold = true;
      continue;
    }
    if (/^<\/(?:strong|b)>/.test(lower)) {
      bold = false;
      continue;
    }
    if (/^<(?:em|i)\b/.test(lower)) {
      italic = true;
      continue;
    }
    if (/^<\/(?:em|i)>/.test(lower)) {
      italic = false;
      continue;
    }
    if (/^<u\b/.test(lower)) {
      underline = true;
      continue;
    }
    if (/^<\/u>/.test(lower)) {
      underline = false;
      continue;
    }
    if (/^<br\b/.test(lower)) {
      runs.push('<w:r><w:br/></w:r>');
      continue;
    }

    const plain = decodeHtmlEntities(tok.replace(/<[^>]+>/g, ''));
    if (!plain) continue;
    const rPrParts: string[] = [];
    if (bold) rPrParts.push('<w:b/>');
    if (italic) rPrParts.push('<w:i/>');
    if (underline) rPrParts.push('<w:u w:val="single"/>');
    const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
    runs.push(`<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(plain)}</w:t></w:r>`);
  }

  return runs.join('') || '<w:r><w:t></w:t></w:r>';
}

/**
 * Serializes sanitized HTML from Word Mini WYSIWYG editor into a valid OOXML `.docx` archive.
 */
export function serializeHtmlToDocx(sanitizedHtml: string): Uint8Array {
  const bodyBlocks: string[] = [];
  const blockRe = /<(h[1-3]|p|li|table|div)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRe.exec(sanitizedHtml)) !== null) {
    const tag = match[1].toLowerCase();
    const inner = match[2];

    if (tag === 'table') {
      const trMatches = inner.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
      const rowXmls = trMatches.map((tr) => {
        const cellMatches = tr.match(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi) ?? [];
        const cellXmls = cellMatches.map((c) => {
          const cellInner = c.replace(/^<t[dh]\b[^>]*>/i, '').replace(/<\/t[dh]>$/i, '');
          return `<w:tc><w:p>${htmlBlockToRunsXml(cellInner)}</w:p></w:tc>`;
        });
        return `<w:tr>${cellXmls.join('')}</w:tr>`;
      });
      if (rowXmls.length > 0) {
        bodyBlocks.push(
          `<w:tbl><w:tblPr><w:tblBorders>` +
            `<w:top w:val="single" w:sz="4" w:color="auto"/><w:left w:val="single" w:sz="4" w:color="auto"/>` +
            `<w:bottom w:val="single" w:sz="4" w:color="auto"/><w:right w:val="single" w:sz="4" w:color="auto"/>` +
            `<w:insideH w:val="single" w:sz="4" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:color="auto"/>` +
            `</w:tblBorders></w:tblPr>${rowXmls.join('')}</w:tbl>`,
        );
      }
    } else if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const sz = tag === 'h1' ? 36 : tag === 'h2' ? 28 : 24;
      const plain = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
      bodyBlocks.push(
        `<w:p><w:r><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${escapeXml(plain)}</w:t></w:r></w:p>`,
      );
    } else if (tag === 'li') {
      bodyBlocks.push(`<w:p><w:r><w:t xml:space="preserve">• </w:t></w:r>${htmlBlockToRunsXml(inner)}</w:p>`);
    } else {
      bodyBlocks.push(`<w:p>${htmlBlockToRunsXml(inner)}</w:p>`);
    }
  }

  if (bodyBlocks.length === 0) {
    const plain = decodeHtmlEntities(sanitizedHtml.replace(/<[^>]+>/g, '')).trim();
    for (const line of plain.split(/\n+/)) {
      bodyBlocks.push(`<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`);
    }
  }

  const docXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${bodyBlocks.join('')}<w:sectPr/></w:body></w:document>`;

  return zipSync(
    {
      '[Content_Types].xml': strBytes(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
          `</Types>`,
      ),
      '_rels/.rels': strBytes(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
          `</Relationships>`,
      ),
      'word/document.xml': strBytes(docXml),
    },
    { level: 6 },
  );
}

export function serializeHtmlToRtf(sanitizedHtml: string): Uint8Array {
  const plain = decodeHtmlEntities(
    sanitizedHtml
      .replace(/<\/(?:p|div|h[1-3]|li|tr)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  ).trim();

  let rtfBody = '';
  for (let i = 0; i < plain.length; i++) {
    const code = plain.charCodeAt(i);
    if (plain[i] === '\\' || plain[i] === '{' || plain[i] === '}') {
      rtfBody += '\\' + plain[i];
    } else if (plain[i] === '\n') {
      rtfBody += '\\par\n';
    } else if (code < 128) {
      rtfBody += plain[i];
    } else {
      const signed = code > 32767 ? code - 65536 : code;
      rtfBody += `\\u${signed}?`;
    }
  }
  return strBytes(`{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Calibri;}}\\uc1\\f0\\fs22 ${rtfBody}}`);
}

/**
 * Serializes presentation slides + speaker notes + embedded images into a standards-compliant `.pptx` archive.
 */
export function serializeSlidesToPptx(slides: PresentationSlide[]): Uint8Array {
  const safeSlides =
    slides.length > 0 ? slides : [{ index: 1, title: 'New Slide', texts: [], notes: '', images: [] }];
  const zipFiles: Record<string, Uint8Array> = {};
  const sldIdList: string[] = [];
  const presRels: string[] = [];
  const contentOverrides: string[] = [];
  let mediaCounter = 0;

  for (let i = 0; i < safeSlides.length; i++) {
    const slide = safeSlides[i];
    const num = i + 1;
    const relId = `rId${num}`;
    sldIdList.push(`<p:sldId id="${255 + num}" r:id="${relId}"/>`);
    presRels.push(
      `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${num}.xml"/>`,
    );
    contentOverrides.push(
      `<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );

    const slideRels: string[] = [];
    const picXmls: string[] = [];

    for (const img of slide.images) {
      const m = img.dataUri.match(/^data:image\/(png|jpeg|jpg|gif|webp);base64,(.+)$/i);
      if (!m) continue;
      mediaCounter++;
      const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
      const mediaPath = `ppt/media/image${mediaCounter}.${ext}`;
      zipFiles[mediaPath] = new Uint8Array(Buffer.from(m[2], 'base64'));
      const imgRelId = `rIdImg${mediaCounter}`;
      slideRels.push(
        `<Relationship Id="${imgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${mediaCounter}.${ext}"/>`,
      );
      picXmls.push(
        `<p:pic><p:nvPicPr><p:cNvPr id="${100 + mediaCounter}" name="${escapeXml(img.alt || `Image ${mediaCounter}`)}"/>` +
          `<p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${imgRelId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
          `<p:spPr><a:xfrm><a:off x="685800" y="${2500000 + (mediaCounter - 1) * 400000}"/><a:ext cx="3600000" cy="2400000"/></a:xfrm>` +
          `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,
      );
    }

    if (slide.notes.trim()) {
      const notesRelId = 'rIdNotes';
      slideRels.push(
        `<Relationship Id="${notesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>`,
      );
      contentOverrides.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      );
      const notesParas = slide.notes
        .split(/\n+/)
        .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
        .join('');
      zipFiles[`ppt/notesSlides/notesSlide${num}.xml`] = strBytes(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
          `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
          `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>` +
          `<p:txBody><a:bodyPr/><a:lstStyle/>${notesParas}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      );
    }

    const bodyParas = slide.texts
      .map((line) => `<a:p><a:r><a:rPr lang="vi-VN" sz="1800"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
      .join('');

    zipFiles[`ppt/slides/slide${num}.xml`] = strBytes(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
        `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="vi-VN" sz="3200" b="1"/><a:t>${escapeXml(slide.title)}</a:t></a:r></a:p></p:txBody></p:sp>` +
        `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="457200" y="1500000"/><a:ext cx="8229600" cy="4500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
        `<p:txBody><a:bodyPr/><a:lstStyle/>${bodyParas || '<a:p><a:endParaRPr lang="vi-VN"/></a:p>'}</p:txBody></p:sp>` +
        picXmls.join('') +
        `</p:spTree></p:cSld></p:sld>`,
    );

    if (slideRels.length > 0) {
      zipFiles[`ppt/slides/_rels/slide${num}.xml.rels`] = strBytes(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join('')}</Relationships>`,
      );
    }
  }

  zipFiles['[Content_Types].xml'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Default Extension="png" ContentType="image/png"/>` +
      `<Default Extension="jpg" ContentType="image/jpeg"/>` +
      `<Default Extension="gif" ContentType="image/gif"/>` +
      `<Default Extension="webp" ContentType="image/webp"/>` +
      `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
      contentOverrides.join('') +
      `</Types>`,
  );

  zipFiles['_rels/.rels'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
      `</Relationships>`,
  );

  zipFiles['ppt/presentation.xml'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<p:sldIdLst>${sldIdList.join('')}</p:sldIdLst>` +
      `<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/>` +
      `</p:presentation>`,
  );

  zipFiles['ppt/_rels/presentation.xml.rels'] = strBytes(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join('')}</Relationships>`,
  );

  return zipSync(zipFiles, { level: 6 });
}

export interface ZipMutation {
  type: 'add' | 'delete' | 'rename';
  path: string;
  newPath?: string;
  contentBytes?: Uint8Array;
}

/**
 * Applies add / delete / rename mutations to a ZIP archive safely (enforcing archiveGuard & path traversal checks).
 */
export function applyZipMutations(
  originalZipBytes: Uint8Array,
  mutations: ZipMutation[],
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): Uint8Array {
  const { files } = safeUnzipEntries(originalZipBytes, limits);
  const nextFiles: Record<string, Uint8Array> = { ...files };

  for (const mut of mutations) {
    if (isUnsafeArchivePath(mut.path)) {
      throw new Error(`Unsafe archive path rejected: ${mut.path}`);
    }
    if (mut.type === 'delete') {
      delete nextFiles[mut.path];
    } else if (mut.type === 'rename') {
      if (!mut.newPath || isUnsafeArchivePath(mut.newPath)) {
        throw new Error(`Unsafe target rename path rejected: ${mut.newPath ?? ''}`);
      }
      const existing = nextFiles[mut.path];
      if (existing !== undefined) {
        delete nextFiles[mut.path];
        nextFiles[mut.newPath] = existing;
      }
    } else if (mut.type === 'add') {
      if (!mut.contentBytes) {
        throw new Error(`Missing content bytes for added entry: ${mut.path}`);
      }
      nextFiles[mut.path] = mut.contentBytes;
    }
  }

  return zipSync(nextFiles, { level: 6 });
}
