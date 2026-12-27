// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

export type UiThemeMode = 'auto' | 'light' | 'dark';

export type ViewerKind =
  | 'spreadsheet'
  | 'word'
  | 'presentation'
  | 'pdf'
  | 'svg'
  | 'archive'
  | 'xapk'
  | 'sqlite'
  | 'epub'
  | 'notebook'
  | 'media'
  | 'font'
  | 'email'
  | 'cert'
  | 'encrypted'
  | 'text'
  | 'hex';

export interface FileMetadata {
  fileName: string;
  fileSize: number;
  mtimeMs: number;
  extension: string;
  detectedMime: string;
  detectedExt?: string;
  sha256Short?: string;
  encoding?: string;
  isWorkspaceTrusted: boolean;
  uiTheme?: UiThemeMode;
  isLegacyFormat?: boolean;
  saveTargetExt?: string;
  canDirectSave: boolean;
  viewerKind: ViewerKind;
  availableViews: ViewerKind[];
}

export interface HiddenTextSegment {
  location: string;
  reason: string;
  text: string;
}

export interface SafeMarkdownExport {
  markdown: string;
  hiddenSegments: HiddenTextSegment[];
  fenceId: string;
}

export interface SpreadsheetCell {
  value: string;
  fullLength: number;
  truncated: boolean;
  formula?: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'formula' | 'empty';
}

export interface SpreadsheetSheetSummary {
  name: string;
  rowCount: number;
  colCount: number;
}

export interface SpreadsheetPayload {
  kind: 'spreadsheet';
  sheets: SpreadsheetSheetSummary[];
  activeSheetIndex: number;
  rows: SpreadsheetCell[][];
  totalRows: number;
  startRow: number;
  encoding?: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface WordPayload {
  kind: 'word';
  sanitizedHtml: string;
  rawDocxBase64?: string;
  hasRemoteResources: boolean;
  remoteUrlsBlocked: string[];
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface PresentationSlide {
  index: number;
  title: string;
  texts: string[];
  notes: string;
  images: Array<{ dataUri: string; alt: string }>;
}

export interface PresentationPayload {
  kind: 'presentation';
  slides: PresentationSlide[];
  libreOfficeAvailable: boolean;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface PdfPayload {
  kind: 'pdf';
  pdfBase64?: string;
  pdfWebviewUri?: string;
  fileSize: number;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface SvgPayload {
  kind: 'svg';
  safeDataUri: string;
  rawXml: string;
  encoding: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface ArchiveEntryInfo {
  path: string;
  compressedSize: number;
  uncompressedSize: number;
  isDirectory: boolean;
  isEncrypted?: boolean;
  encryptionMethod?: 'none' | 'zipcrypto' | 'aes-128' | 'aes-192' | 'aes-256';
}

export interface ArchivePayload {
  kind: 'archive';
  entries: ArchiveEntryInfo[];
  totalCompressed: number;
  totalUncompressed: number;
  hasEncryptedEntries?: boolean;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export type XapkPackageFormat = 'xapk' | 'apkm' | 'apks' | 'aab' | 'apk';

export type XapkEntryCategory =
  | 'manifest'
  | 'apk'
  | 'obb'
  | 'dex'
  | 'res'
  | 'native'
  | 'asset'
  | 'signature'
  | 'icon'
  | 'other';

export interface XapkSplitInfo {
  id: string;
  file: string;
  size?: number;
}

export interface XapkObbInfo {
  file: string;
  id: string;
  installLocation?: string;
  installPath?: string;
  size?: number;
}

export interface XapkEntryInfo {
  path: string;
  compressedSize: number;
  uncompressedSize: number;
  isDirectory: boolean;
  isEncrypted: boolean;
  category: XapkEntryCategory;
}

export interface XapkPayload {
  kind: 'xapk';
  packageFormat: XapkPackageFormat;
  appName?: string;
  packageName?: string;
  versionName?: string;
  versionCode?: string;
  minSdk?: string;
  targetSdk?: string;
  totalSize: number;
  declaredTotalSize?: number;
  iconDataUri?: string;
  permissions: string[];
  splitApks: XapkSplitInfo[];
  expansions: XapkObbInfo[];
  locales: string[];
  nativeAbis: string[];
  arscMetadata: Record<string, string>;
  entries: XapkEntryInfo[];
  totalCompressed: number;
  totalUncompressed: number;
  hasEncryptedEntries: boolean;
  encryptedEntryCount: number;
  hasBinaryAndroidManifest: boolean;
  hasDexFiles: boolean;
  dexCount: number;
  manifestWarning?: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export type EncryptedFormatKind =
  | 'openpgp-binary'
  | 'openpgp-armored'
  | 'age'
  | 'keepass'
  | 'generic-encrypted';

export interface EncryptedMetadataItem {
  label: string;
  value: string;
}

export interface EncryptedPayload {
  kind: 'encrypted';
  formatKind: EncryptedFormatKind;
  formatLabel: string;
  locked: boolean;
  fileSize: number;
  entropy: number;
  entropyLevel: 'high' | 'medium' | 'low';
  summary: string;
  metadata: EncryptedMetadataItem[];
  headerPreview?: string;
  securityNote: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface SqlitePayload {
  kind: 'sqlite';
  dbBase64?: string;
  fileSize: number;
  overWasmCap: boolean;
  headerSummary: string;
  warnings: string[];
}

export interface TextPayload {
  kind: 'text';
  content: string;
  encoding: string;
  lineCount: number;
  truncated: boolean;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface HexChunkData {
  offset: number;
  totalSize: number;
  bytesBase64: string;
}

export interface HexPayload {
  kind: 'hex';
  totalSize: number;
  initialChunk: HexChunkData;
  stringsSample: string[];
  entropy?: number;
  warnings: string[];
}

export interface EpubChapter {
  index: number;
  title: string;
  sanitizedHtml: string;
}

export interface EpubPayload {
  kind: 'epub';
  title: string;
  author: string;
  chapters: EpubChapter[];
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface NotebookCell {
  cellType: 'markdown' | 'code' | 'raw';
  source: string;
  executionCount: number | null;
  outputs: Array<{ kind: 'text' | 'html' | 'image' | 'error'; content: string }>;
}

export interface NotebookPayload {
  kind: 'notebook';
  kernel: string;
  cells: NotebookCell[];
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface MediaPayload {
  kind: 'media';
  mediaKind: 'image' | 'audio' | 'video';
  mimeType: string;
  srcUri: string;
  fileSize: number;
  exif: Record<string, string>;
  warnings: string[];
}

export interface FontPayload {
  kind: 'font';
  fontUri: string;
  familyName: string;
  fileSize: number;
  meta: Record<string, string>;
  glyphs: string[];
  warnings: string[];
}

export interface EmailAttachmentInfo {
  filename: string;
  mimeType: string;
  size: number;
}

export interface CalendarEventItem {
  kind: 'event' | 'contact';
  title: string;
  start?: string;
  end?: string;
  location?: string;
  description?: string;
  email?: string;
  phone?: string;
  organization?: string;
}

export interface EmailPayload {
  kind: 'email';
  isCalendarOrContact: boolean;
  subject: string;
  from: string;
  to: string;
  date: string;
  sanitizedHtml: string;
  plainText: string;
  blockedRemoteUrls: string[];
  attachments: EmailAttachmentInfo[];
  calendarItems?: CalendarEventItem[];
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface CertInfo {
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  serialNumber: string;
  fingerprint256: string;
  subjectAltName?: string;
  publicKeyType: string;
  isExpired: boolean;
  daysRemaining?: number;
}

export interface CertPayload {
  kind: 'cert';
  certificates: CertInfo[];
  isPkcs12: boolean;
  rawPreview?: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export type ViewerPayload =
  | SpreadsheetPayload
  | WordPayload
  | PresentationPayload
  | PdfPayload
  | SvgPayload
  | ArchivePayload
  | XapkPayload
  | SqlitePayload
  | EpubPayload
  | NotebookPayload
  | MediaPayload
  | FontPayload
  | EmailPayload
  | CertPayload
  | EncryptedPayload
  | TextPayload
  | HexPayload;

export type SpreadsheetMutation =
  | { op: 'setCell'; sheetIndex: number; row: number; col: number; value: string; formula?: string }
  | { op: 'insertRow'; sheetIndex: number; atRow: number }
  | { op: 'deleteRow'; sheetIndex: number; atRow: number }
  | { op: 'insertCol'; sheetIndex: number; atCol: number }
  | { op: 'deleteCol'; sheetIndex: number; atCol: number }
  | { op: 'addSheet'; name: string }
  | { op: 'renameSheet'; sheetIndex: number; name: string }
  | { op: 'deleteSheet'; sheetIndex: number }
  | { op: 'sortCol'; sheetIndex: number; col: number; asc: boolean }
  | { op: 'replaceAll'; sheetIndex: number; find: string; replace: string };

export type HostToWebviewMessage =
  | { type: 'init'; metadata: FileMetadata; payload: ViewerPayload }
  | { type: 'status'; state: 'loading' | 'queued' | 'error' | 'blocked'; message: string; detail?: string; canOpenAsHex?: boolean }
  | { type: 'hexChunk'; requestId: string; chunk: HexChunkData }
  | { type: 'spreadsheetPage'; requestId: string; sheetIndex: number; startRow: number; rows: SpreadsheetCell[][]; totalRows: number; sheets?: SpreadsheetSheetSummary[] }
  | { type: 'archiveFilePreview'; requestId: string; entryPath: string; contentType: 'text' | 'image' | 'binary'; content: string; truncated?: boolean; passwordRequired?: boolean; wrongPassword?: boolean }
  | { type: 'archiveUpdated'; entries: ArchiveEntryInfo[]; totalCompressed: number; totalUncompressed: number }
  | { type: 'saved'; message: string; savedPath?: string }
  | { type: 'dirtyState'; dirty: boolean }
  | { type: 'fileChanged'; mtimeMs: number; fileSize: number }
  | { type: 'markdownCopied'; includeHidden: boolean }
  | { type: 'themeChanged'; theme: UiThemeMode }
  | { type: 'dispose' };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'requestReload'; forceEncoding?: string; switchView?: ViewerKind }
  | { type: 'requestHexChunk'; requestId: string; offset: number; length: number }
  | { type: 'requestSpreadsheetPage'; requestId: string; sheetIndex: number; startRow: number; rowCount: number }
  | { type: 'mutateSpreadsheet'; mutation: SpreadsheetMutation; viewStartRow: number; pageSize: number }
  | { type: 'updateWordHtml'; html: string }
  | { type: 'updatePresentationSlides'; slides: PresentationSlide[] }
  | { type: 'pdfEdit'; op: 'rotate' | 'delete' | 'move' | 'annotate' | 'extract'; pageIndex: number; deltaDegrees?: 90 | -90 | 180; toIndex?: number; text?: string }
  | { type: 'requestArchiveEntry'; requestId: string; entryPath: string; password?: string }
  | { type: 'archiveMutate'; op: 'delete' | 'rename' | 'addFromDisk' | 'extractAll' | 'extractEntry'; entryPath?: string; newPath?: string }
  | { type: 'updateSqliteBytes'; dbBase64: string }
  | { type: 'updateTextContent'; content: string }
  | { type: 'hexPatch'; patches: Array<{ offset: number; byte: number }> }
  | { type: 'requestSave'; saveAs?: boolean }
  | { type: 'copyMarkdown'; includeHidden: boolean }
  | { type: 'exportMarkdownFile'; includeHidden: boolean }
  | { type: 'openAsHex' }
  | { type: 'setTheme'; theme: UiThemeMode }
  | { type: 'requestLibreOfficeRender' };
