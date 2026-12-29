// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { parseXlsxWorkbook, type ParsedWorkbook } from '../../src/adapters/spreadsheetAdapter';
import { applySpreadsheetMutation } from '../../src/adapters/spreadsheetMutations';
import { parseDocxToPayload } from '../../src/adapters/wordAdapter';
import { extractImageExif } from '../../src/core/exifReader';
import { evaluateFormula, recalculateWorkbookFormulas } from '../../src/core/formulaEngine';
import { formatExcelNumber, formatExcelSerialDate, type ParsedStylesInfo } from '../../src/core/numberFormat';

function cell(value: string, type: 'string' | 'number' | 'formula' | 'empty' = 'string', formula?: string) {
  return { value, fullLength: value.length, truncated: false, type, formula };
}

describe('Safe Formula Engine (30+ Excel functions, cross-sheet, cycle guard)', () => {
  const makeWb = (): ParsedWorkbook => ({
    warnings: [],
    sheets: [
      {
        name: 'Sales',
        colCount: 4,
        rows: [
          [cell('Item'), cell('Qty'), cell('Price'), cell('Total')],
          [cell('Apple'), cell('10', 'number'), cell('2500', 'number'), cell('', 'formula', 'B2*C2')],
          [cell('Banana'), cell('4', 'number'), cell('1500', 'number'), cell('', 'formula', 'B3*C3')],
          [cell('Apple'), cell('6', 'number'), cell('2500', 'number'), cell('', 'formula', 'B4*C4')],
          [cell('Total'), cell('', 'formula', 'SUM(B2:B4)'), cell('', 'formula', 'AVERAGE(C2:C4)'), cell('', 'formula', 'SUM(D2:D4)')],
        ],
      },
      {
        name: 'Lookup Table',
        colCount: 2,
        rows: [
          [cell('Code'), cell('Label')],
          [cell('Apple'), cell('Táo')],
          [cell('Banana'), cell('Chuối')],
        ],
      },
    ],
  });

  it('evaluates math, logical, text, conditional aggregate & lookup functions accurately', () => {
    const wb = makeWb();
    recalculateWorkbookFormulas(wb);

    expect(wb.sheets[0].rows[1][3].value).toBe('25000');
    expect(wb.sheets[0].rows[4][1].value).toBe('20');
    expect(wb.sheets[0].rows[4][3].value).toBe('46000');

    expect(evaluateFormula('=MIN(B2:B4)', wb, 0)).toBe('4');
    expect(evaluateFormula('=MAX(B2:B4)', wb, 0)).toBe('10');
    expect(evaluateFormula('=COUNT(B2:B4)', wb, 0)).toBe('3');
    expect(evaluateFormula('=COUNTA(A1:A5)', wb, 0)).toBe('5');
    expect(evaluateFormula('=IF(D5>40000,"High","Low")', wb, 0)).toBe('High');
    expect(evaluateFormula('=IFS(B2<5,"S",B2<=10,"M",TRUE,"L")', wb, 0)).toBe('M');
    expect(evaluateFormula('=AND(B2>5,C2>1000)', wb, 0)).toBe('TRUE');
    expect(evaluateFormula('=OR(B2=0,B3=4)', wb, 0)).toBe('TRUE');
    expect(evaluateFormula('=NOT(FALSE)', wb, 0)).toBe('TRUE');
    expect(evaluateFormula('=ROUND(AVERAGE(C2:C4), 2)', wb, 0)).toBe('2166.67');
    expect(evaluateFormula('=SUMIF(A2:A4, "Apple", D2:D4)', wb, 0)).toBe('40000');
    expect(evaluateFormula('=COUNTIF(B2:B4, ">=6")', wb, 0)).toBe('2');
    expect(evaluateFormula("=VLOOKUP(\"Apple\", 'Lookup Table'!A2:B3, 2, FALSE)", wb, 0)).toBe('Táo');
    expect(evaluateFormula("=INDEX('Lookup Table'!B2:B3, MATCH(\"Banana\", 'Lookup Table'!A2:A3, 0))", wb, 0)).toBe('Chuối');
    expect(evaluateFormula('=UPPER(TRIM("  xin   chào ")) & "!"', wb, 0)).toBe('XIN CHÀO!');
    expect(evaluateFormula('=LEFT("DuckView",4) & "-" & RIGHT("DuckView",4)', wb, 0)).toBe('Duck-View');
    expect(evaluateFormula('=IFERROR(10/0, "Safe")', wb, 0)).toBe('Safe');
    expect(evaluateFormula('=10/0', wb, 0)).toBe('#DIV/0!');
  });

  it('recalculates dependent cells live when editing via applySpreadsheetMutation and guards cycles', () => {
    const wb = makeWb();
    recalculateWorkbookFormulas(wb);
    expect(wb.sheets[0].rows[4][3].value).toBe('46000');

    // Change Banana Qty from 4 -> 10 => Total jumps by 6 * 1500 = +9000 => 55000
    applySpreadsheetMutation(wb, { op: 'setCell', sheetIndex: 0, row: 2, col: 1, value: '10' });
    expect(wb.sheets[0].rows[2][3].value).toBe('15000');
    expect(wb.sheets[0].rows[4][3].value).toBe('55000');

    // Cycle detection: A1 = B1, B1 = A1
    const cycleWb: ParsedWorkbook = {
      warnings: [],
      sheets: [{ name: 'S', colCount: 2, rows: [[cell('', 'formula', 'B1'), cell('', 'formula', 'A1')]] }],
    };
    recalculateWorkbookFormulas(cycleWb);
    expect(cycleWb.sheets[0].rows[0][0].value).toBe('#CYCLE!');
  });
});

describe('Excel Number / Date Formatter & Styles/Merge Parsing', () => {
  it('formats Excel serial dates, thousands separators, percentages, and currency', () => {
    expect(formatExcelSerialDate(46385, 'dd/mm/yyyy')).toBe('29/12/2026');
    expect(formatExcelSerialDate(46385, 'yyyy-mm-dd')).toBe('2026-12-29');

    const styles: ParsedStylesInfo = {
      xfNumFmtIds: [0, 14, 3, 10, 164],
      customNumFmts: new Map([[164, '#,##0 "₫"']]),
    };

    expect(formatExcelNumber(46385, 1, styles)).toEqual({ text: '29/12/2026', isDate: true });
    expect(formatExcelNumber(1250000, 2, styles)).toEqual({ text: '1,250,000', isDate: false });
    expect(formatExcelNumber(0.156, 3, styles)).toEqual({ text: '15.60%', isDate: false });
    expect(formatExcelNumber(50000, 4, styles)).toEqual({ text: '50,000 ₫', isDate: false });
  });

  it('parses styles.xml formatting and preserves safe merged cells from XLSX', () => {
    const xlsx = zipSync({
      'xl/workbook.xml': Buffer.from(
        `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': Buffer.from(
        `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      'xl/styles.xml': Buffer.from(
        `<?xml version="1.0"?><styleSheet><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="3"/></cellXfs></styleSheet>`,
      ),
      'xl/worksheets/sheet1.xml': Buffer.from(
        `<?xml version="1.0"?><worksheet><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Tiêu đề gộp</t></is></c></row><row r="2"><c r="A2" s="1"><v>46385</v></c><c r="B2" s="2"><v>1500000</v></c></row></sheetData></worksheet>`,
      ),
    });

    const wb = parseXlsxWorkbook(xlsx);
    expect(wb.sheets[0].merges).toEqual([{ sRow: 0, sCol: 0, eRow: 0, eCol: 1 }]);
    expect(wb.sheets[0].rows[1][0].value).toBe('29/12/2026');
    expect(wb.sheets[0].rows[1][0].type).toBe('date');
    expect(wb.sheets[0].rows[1][1].value).toBe('1,500,000');
  });
});

describe('Native .docx Parser (replaces mammoth)', () => {
  it('renders headings, formatting, lists, merged table cells, offline images, hidden text & lazy layout', async () => {
    const tinyPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const docx = zipSync({
      'word/styles.xml': Buffer.from(
        `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
      ),
      'word/numbering.xml': Buffer.from(
        `<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
      ),
      'word/_rels/document.xml.rels': Buffer.from(
        `<?xml version="1.0"?><Relationships><Relationship Id="rIdImg" Target="media/img1.png"/><Relationship Id="rIdLink" Target="https://example.com" TargetMode="External"/></Relationships>`,
      ),
      'word/media/img1.png': tinyPng,
      'word/document.xml': Buffer.from(
        `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr><w:r><w:t>Báo cáo DuckView</w:t></w:r></w:p>
          <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Đậm</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET PROMPT</w:t></w:r><w:hyperlink r:id="rIdLink"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>
          <w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Mục 1</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><a:blip r:embed="rIdImg"/></w:drawing></w:r></w:p>
          <w:tbl>
            <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Header Gộp</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Nhóm A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl>
        </w:body></w:document>`,
      ),
    });

    const payload = await parseDocxToPayload(docx, 'report.docx', 'deadbeef');
    expect(payload.hasRawDocx).toBe(true);
    expect(payload.rawDocxBase64).toBeUndefined(); // Lazy-loaded on demand!
    expect(payload.sanitizedHtml).toContain('<h1');
    expect(payload.sanitizedHtml).toContain('ufv-align-center');
    expect(payload.sanitizedHtml).toContain('<strong>Đậm</strong>');
    expect(payload.sanitizedHtml).toContain('<ul>');
    expect(payload.sanitizedHtml).toContain('<li>Mục 1</li>');
    expect(payload.sanitizedHtml).toContain('colspan="2"');
    expect(payload.sanitizedHtml).toContain('rowspan="2"');
    expect(payload.sanitizedHtml).toContain('data:image/png;base64,');
    expect(payload.sanitizedHtml).toContain('href="https://example.com"');
    expect(payload.markdownExport?.hiddenSegments.some((s) => s.text === 'SECRET PROMPT')).toBe(true);
    expect(payload.markdownExport?.markdown).not.toContain('SECRET PROMPT');
  });
});

describe('XMP metadata extraction in exifReader', () => {
  it('extracts Title, Creator, Rating, CreatorTool, and City/Country from embedded XMP packet', () => {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmp:Rating="5" xmp:CreatorTool="Adobe Lightroom" photoshop:City="Hà Nội" photoshop:Country="Vietnam"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Hoàng hôn Hồ Tây</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Duckkiru</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>`;
    const xmpBytes = Buffer.from(xmp, 'utf8');
    const fakeJpeg = new Uint8Array(4 + xmpBytes.byteLength);
    fakeJpeg[0] = 0xff;
    fakeJpeg[1] = 0xd8;
    fakeJpeg[2] = 0xff;
    fakeJpeg[3] = 0xe1;
    fakeJpeg.set(xmpBytes, 4);

    const meta = extractImageExif(fakeJpeg);
    expect(meta.XmpTitle).toBe('Hoàng hôn Hồ Tây');
    expect(meta.XmpCreator).toBe('Duckkiru');
    expect(meta.XmpRating).toBe('5★');
    expect(meta.XmpCreatorTool).toBe('Adobe Lightroom');
    expect(meta.XmpLocation).toBe('Hà Nội, Vietnam');
  });
});
