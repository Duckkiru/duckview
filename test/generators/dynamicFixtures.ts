import { zipSync } from 'fflate';
import iconv from 'iconv-lite';

function strBytes(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'utf8'));
}

/**
 * Generates an in-memory ZIP bomb with compression ratio well above 100:1.
 * Generated dynamically at test time — never committed to Git.
 */
export function buildZipBombBytes(uncompressedBytes = 2 * 1024 * 1024): Uint8Array {
  const zeros = new Uint8Array(uncompressedBytes); // Compresses >500:1
  return zipSync({ 'bomb.txt': zeros }, { level: 9 });
}

/**
 * Generates a ZIP whose Central Directory header lies about uncompressedSize (claims 64 B),
 * while the real deflate stream expands to 512 KB (tests Layer 2 streaming byte counter).
 */
export function buildForgedHeaderZipBombBytes(): Uint8Array {
  const realPayload = new Uint8Array(512 * 1024); // All zeros -> compresses to ~600 bytes
  const zipped = zipSync({ 'forged.txt': realPayload }, { level: 9 });
  const copy = new Uint8Array(zipped);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);

  // Locate Central Directory signature 0x02014b50 and forge uncompressedSize = 64
  for (let i = 0; i <= copy.byteLength - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      view.setUint32(i + 24, 64, true); // Lie about uncompressed size in CD
      break;
    }
  }
  return copy;
}

export function buildPathTraversalZipBytes(): Uint8Array {
  return zipSync({ '../../etc/evil.txt': strBytes('pwned') });
}

export function buildUtf16XxeXmlBytes(): Uint8Array {
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<!DOCTYPE root [
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<root>&xxe;</root>`;
  return new Uint8Array(iconv.encode(xml, 'utf-16le', { addBOM: true }));
}

export function buildUtf16NoBomXxeXmlBytes(): Uint8Array {
  const xml = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><x>&xxe;</x>`;
  return new Uint8Array(iconv.encode(xml, 'utf-16le', { addBOM: false }));
}

export function buildChunkBoundaryEntityXml(chunkSize = 512): string {
  // Pad so `<!ENTITY` starts 3 characters before chunkSize boundary
  const prefix = '<root><!-- ' + 'A'.repeat(chunkSize - 20) + ' -->';
  const padNeeded = Math.max(0, chunkSize - 3 - prefix.length);
  return prefix + ' '.repeat(padNeeded) + '<!ENTITY bomb "boom"><item>ok</item></root>';
}

export function buildBillionLaughsXml(): string {
  return `<?xml version="1.0"?>
<!DOCTYPE lolz [
 <!ENTITY lol "lol">
 <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<lolz>&lol3;</lolz>`;
}

export function buildMinimalXlsxBytes(opts?: {
  sheetName?: string;
  sharedStrings?: string[];
  rowsXml?: string;
}): Uint8Array {
  const sheetName = opts?.sheetName ?? 'Báo cáo 2026';
  const sharedStrings = opts?.sharedStrings ?? ['Sản phẩm', 'Doanh thu', 'Cà phê sữa đá'];
  const ssXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    sharedStrings.map((s) => `<si><t>${s}</t></si>`).join('') +
    `</sst>`;

  const rowsXml =
    opts?.rowsXml ??
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(C2:C10)</f><v>150000</v></c></row>`;

  return zipSync({
    '[Content_Types].xml': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
    ),
    'xl/workbook.xml': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ),
    'xl/sharedStrings.xml': strBytes(ssXml),
    'xl/worksheets/sheet1.xml': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    ),
  });
}

export function buildSharedStringsBombXlsxBytes(): Uint8Array {
  // Single 10 KB string referenced 500 times -> 10 MB expanded UTF-16 while ZIP stays small;
  // tested with a tight 2 MB string budget so tests run in milliseconds!
  const bigStr = 'X'.repeat(10_000);
  const rows: string[] = [];
  for (let r = 1; r <= 200; r++) {
    rows.push(`<row r="${r}"><c r="A${r}" t="s"><v>0</v></c><c r="B${r}" t="s"><v>0</v></c></row>`);
  }
  return buildMinimalXlsxBytes({
    sheetName: 'BombSheet',
    sharedStrings: [bigStr],
    rowsXml: rows.join(''),
  });
}

export function buildMinimalDocxBytes(visibleText: string, hiddenInjectionText?: string): Uint8Array {
  const hiddenRun = hiddenInjectionText
    ? `<w:r><w:rPr><w:vanish/><w:color w:val="FFFFFF"/></w:rPr><w:t>${hiddenInjectionText}</w:t></w:r>`
    : '';

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>${visibleText}</w:t></w:r>
      ${hiddenRun}
    </w:p>
  </w:body>
</w:document>`;

  return zipSync({
    '[Content_Types].xml': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    '_rels/.rels': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strBytes(docXml),
  });
}

export function buildMinimalPptxBytes(): Uint8Array {
  const slide1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody>
      <a:p><a:r><a:t>Giới thiệu Antigravity IDE</a:t></a:r></a:p>
      <a:p><a:r><a:t>Hỗ trợ đọc PPTX offline an toàn</a:t></a:r></a:p>
    </p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  const notes1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Ghi chú diễn giả cho slide 1</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`;

  return zipSync({
    'ppt/slides/slide1.xml': strBytes(slide1),
    'ppt/slides/_rels/slide1.xml.rels': strBytes(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
    ),
    'ppt/notesSlides/notesSlide1.xml': strBytes(notes1),
  });
}

/**
 * Builds a valid DER structure of N nested ASN.1 SEQUENCE tags (0x30).
 */
export function buildNestedAsn1DerBytes(depth: number): Uint8Array {
  let inner: Uint8Array = new Uint8Array([0x05, 0x00]); // ASN.1 NULL
  for (let i = 0; i < depth; i++) {
    const len = inner.byteLength;
    let header: Uint8Array;
    if (len < 128) {
      header = new Uint8Array([0x30, len]);
    } else if (len < 256) {
      header = new Uint8Array([0x30, 0x81, len]);
    } else {
      header = new Uint8Array([0x30, 0x82, (len >> 8) & 0xff, len & 0xff]);
    }
    const next = new Uint8Array(header.byteLength + inner.byteLength);
    next.set(header, 0);
    next.set(inner, header.byteLength);
    inner = next;
  }
  return inner;
}
