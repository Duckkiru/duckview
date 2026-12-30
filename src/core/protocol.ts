// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

export type UiThemeMode = 'auto' | 'light' | 'dark';
export type UiLanguageMode = 'auto' | 'en' | 'vi';
export type ResolvedLocale = 'en' | 'vi';
export type EditMode = 'view' | 'edit';

export type ViewerKind =
  | 'spreadsheet'
  | 'word'
  | 'presentation'
  | 'pdf'
  | 'svg'
  | 'archive'
  | 'xapk'
  | 'sqlite'
  | 'sqlDump'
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
  uiLanguage?: UiLanguageMode;
  resolvedLocale?: ResolvedLocale;
  editMode?: EditMode;
  editLockReason?: string;
  confirmBeforeEdit?: boolean;
  hotExitRestored?: boolean;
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

export interface SpreadsheetMergeRange {
  sRow: number;
  sCol: number;
  eRow: number;
  eCol: number;
}

export interface SpreadsheetFilterOptions {
  /** -1 or undefined = all columns; >= 0 = specific 0-based column index */
  columnIndex?: number;
  /** Keep row 0 header pinned at top during filtering (default true) */
  keepHeader?: boolean;
  /** Exact case & Vietnamese diacritics matching (default false = accent/case-insensitive) */
  matchExact?: boolean;
  /** Treat query as regular expression */
  useRegex?: boolean;
}

export interface SpreadsheetPayload {
  kind: 'spreadsheet';
  sheets: SpreadsheetSheetSummary[];
  activeSheetIndex: number;
  rows: SpreadsheetCell[][];
  rowIndices?: number[];
  headerRow?: SpreadsheetCell[];
  merges?: SpreadsheetMergeRange[];
  totalRows: number;
  filteredRows?: number;
  filterError?: string;
  startRow: number;
  encoding?: string;
  warnings: string[];
  markdownExport?: SafeMarkdownExport;
}

export interface WordPayload {
  kind: 'word';
  sanitizedHtml: string;
  rawDocxBase64?: string;
  hasRawDocx?: boolean;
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

export interface SqliteTableSummaryInfo {
  name: string;
  type: 'table' | 'view';
  rowCount: number;
  isWithoutRowid: boolean;
}

export interface SqliteOverviewInfo {
  sqliteVersion: string;
  userVersion: number;
  schemaVersion: number;
  encoding: string;
  pageSize: number;
  pageCount: number;
  journalMode: string;
  foreignKeysEnabled: boolean;
  tableCount: number;
  viewCount: number;
  indexCount: number;
  triggerCount: number;
  hasTriggers: boolean;
  tables: SqliteTableSummaryInfo[];
}

export interface SqliteColumnInfoDto {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  pk: number;
}

export interface SqliteForeignKeyInfoDto {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  onUpdate: string;
  onDelete: string;
}

export interface SqliteIndexInfoDto {
  name: string;
  unique: boolean;
  origin: string;
  partial: boolean;
  columns: string[];
  sql: string | null;
}

export interface SqliteTriggerInfoDto {
  name: string;
  tableName: string;
  sql: string | null;
}

export interface SqliteWritableOpsDto {
  canInsert: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}

export interface SqliteErdColumnDto {
  name: string;
  type: string;
  isPk: boolean;
  isFk: boolean;
  notNull: boolean;
}

export interface SqliteErdTableDto {
  name: string;
  type: 'table' | 'view';
  rowCount: number;
  isWithoutRowid: boolean;
  columns: SqliteErdColumnDto[];
}

export interface SqliteErdEdgeDto {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  onDelete?: string;
  onUpdate?: string;
  isSelfRef: boolean;
}

export interface SqliteErdData {
  tables: SqliteErdTableDto[];
  edges: SqliteErdEdgeDto[];
}

export interface SqliteStructureInfo {
  name: string;
  objectType: 'table' | 'view';
  ddl: string | null;
  isWithoutRowid: boolean;
  columns: SqliteColumnInfoDto[];
  foreignKeys: SqliteForeignKeyInfoDto[];
  indexes: SqliteIndexInfoDto[];
  triggers: SqliteTriggerInfoDto[];
  writableOps: SqliteWritableOpsDto;
}

export interface SqliteBrowseData {
  name: string;
  objectType: 'table' | 'view';
  isWithoutRowid: boolean;
  hasRowidColumn: boolean;
  rowidColumn: string | null;
  pkColumns: string[];
  columns: string[];
  rows: unknown[][];
  offset: number;
  limit: number;
  totalRows: number;
  truncated: boolean;
}

export interface SqliteSqlData {
  columns: string[];
  rows: unknown[][];
  totalRowsReturned: number;
  truncated: boolean;
  rowsModified: number;
  totalChangesDelta: number;
  hasTriggers: boolean;
}

export interface SqliteIntegrityData {
  ok: boolean;
  integrityMessages: string[];
  foreignKeyViolations: Array<{ table: string; rowid: number | string | null; parent: string; fkid: number }>;
}

export interface SqliteColumnDefDto {
  name: string;
  type?: string;
  notNull?: boolean;
  primaryKey?: boolean;
  autoIncrement?: boolean;
  unique?: boolean;
  defaultValue?: string;
}

export type SqliteAlterOp =
  | { action: 'createTable'; table: string; columns: SqliteColumnDefDto[]; withoutRowid?: boolean; ifNotExists?: boolean }
  | { action: 'dropTable'; table: string; ifExists?: boolean }
  | { action: 'addColumn'; table: string; column: SqliteColumnDefDto }
  | { action: 'dropColumn'; table: string; column: string }
  | { action: 'createIndex'; indexName: string; table: string; columns: string[]; unique?: boolean; ifNotExists?: boolean }
  | { action: 'dropIndex'; indexName: string; ifExists?: boolean };

export interface SqlitePayload {
  kind: 'sqlite';
  fileSize: number;
  overWasmCap: boolean;
  headerSummary: string;
  hasActiveWalSidecar?: boolean;
  walSidecars?: Array<{ path: string; size: number }>;
  overview?: SqliteOverviewInfo;
  warnings: string[];
}

export interface SqlDumpColumnDto {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  autoIncrement: boolean;
  unique: boolean;
  primaryKey: boolean;
  comment?: string;
}

export interface SqlDumpForeignKeyDto {
  name?: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  onDelete?: string;
  onUpdate?: string;
}

export interface SqlDumpCharSpan {
  start: number;
  end: number;
}

export interface SqlDumpRowSpan {
  tupleStart: number;
  tupleEnd: number;
  stmtStart: number;
  stmtDelimiterEnd: number;
  rowCountInStmt: number;
  prevCommaPos?: number;
  nextCommaPos?: number;
  cellSpans: SqlDumpCharSpan[];
}

export interface SqlDumpTableDto {
  name: string;
  columns: SqlDumpColumnDto[];
  primaryKey: string[];
  foreignKeys: SqlDumpForeignKeyDto[];
  withoutRowid: boolean;
  engine?: string;
  charset?: string;
  rawDdl: string;
  ddlSpan?: SqlDumpCharSpan;
  lastInsertEnd?: number;
  sampleRows: unknown[][];
  sampleRowSpans?: SqlDumpRowSpan[];
  sampleColumns: string[];
  totalInsertedRowsSeen: number;
  sampleTruncated: boolean;
}

export interface SqlDumpViewDto {
  name: string;
  rawDdl: string;
}

export interface SqlDumpTriggerDto {
  name: string;
  tableName: string;
  timing?: string;
  event?: string;
  rawDdl: string;
}

export interface SqlDumpIndexDto {
  name: string;
  tableName: string;
  columns: string[];
  unique: boolean;
  source: 'create-index' | 'alter-table' | 'create-table';
  rawDdl?: string;
}

export interface SqlDumpPayload {
  kind: 'sqlDump';
  fileName: string;
  dialect: 'mysql-mariadb' | 'sqlite' | 'postgresql' | 'unknown';
  dialectNote: string;
  serverVersion?: string;
  dumpToolVersion?: string;
  charset?: string;
  databaseName?: string;
  encoding?: string;
  tables: SqlDumpTableDto[];
  views: SqlDumpViewDto[];
  triggers: SqlDumpTriggerDto[];
  indexes: SqlDumpIndexDto[];
  warnings: string[];
  scanTruncated: boolean;
  totalBytesScanned: number;
  statementCount: number;
  rawSourcePreview?: string;
  rawSourceEditable?: boolean;
  markdownExport?: SafeMarkdownExport;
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
  | SqlDumpPayload
  | EpubPayload
  | NotebookPayload
  | MediaPayload
  | FontPayload
  | EmailPayload
  | CertPayload
  | EncryptedPayload
  | TextPayload
  | HexPayload;

export type SqlDumpMutation =
  | { op: 'updateCell'; tableName: string; rowIndex: number; colIndex: number; value: string | null }
  | { op: 'insertRow'; tableName: string; values: Record<string, string | null> }
  | { op: 'deleteRow'; tableName: string; rowIndex: number }
  | { op: 'updateTableDdl'; tableName: string; ddl: string }
  | { op: 'addColumn'; tableName: string; column: SqliteColumnDefDto }
  | { op: 'createTable'; tableName: string; columns: SqliteColumnDefDto[] }
  | { op: 'replaceSource'; content: string };

export type SpreadsheetMutation =
  | { op: 'setCell'; sheetIndex: number; row: number; col: number; value: string; formula?: string }
  | { op: 'setRange'; sheetIndex: number; cells: Array<{ row: number; col: number; value: string }> }
  | { op: 'insertRow'; sheetIndex: number; atRow: number }
  | { op: 'deleteRow'; sheetIndex: number; atRow: number }
  | { op: 'insertCol'; sheetIndex: number; atCol: number }
  | { op: 'deleteCol'; sheetIndex: number; atCol: number }
  | { op: 'addSheet'; name: string }
  | { op: 'renameSheet'; sheetIndex: number; name: string }
  | { op: 'deleteSheet'; sheetIndex: number }
  | { op: 'sortCol'; sheetIndex: number; col: number; asc: boolean }
  | { op: 'replaceAll'; sheetIndex: number; find: string; replace: string }
  | { op: 'recalculate'; sheetIndex: number };

export type HostToWebviewMessage =
  | { type: 'init'; metadata: FileMetadata; payload: ViewerPayload }
  | { type: 'status'; state: 'loading' | 'queued' | 'error' | 'blocked'; message: string; detail?: string; canOpenAsHex?: boolean }
  | { type: 'hexChunk'; requestId: string; chunk: HexChunkData }
  | { type: 'hexSearchResult'; requestId: string; matches: number[]; patternLength: number; capped: boolean; error?: string }
  | {
      type: 'spreadsheetPage';
      requestId: string;
      sheetIndex: number;
      startRow: number;
      rows: SpreadsheetCell[][];
      rowIndices?: number[];
      headerRow?: SpreadsheetCell[];
      merges?: SpreadsheetMergeRange[];
      totalRows: number;
      filteredRows?: number;
      filterError?: string;
      sheets?: SpreadsheetSheetSummary[];
    }
  | { type: 'docxLayoutBytes'; base64?: string; error?: string }
  | { type: 'emailAttachmentPreview'; index: number; filename: string; contentType: 'text' | 'image' | 'binary'; content: string; truncated?: boolean }
  | { type: 'archiveFilePreview'; requestId: string; entryPath: string; contentType: 'text' | 'image' | 'binary'; content: string; truncated?: boolean; passwordRequired?: boolean; wrongPassword?: boolean }
  | { type: 'archiveUpdated'; entries: ArchiveEntryInfo[]; totalCompressed: number; totalUncompressed: number }
  | { type: 'saved'; message: string; savedPath?: string }
  | { type: 'dirtyState'; dirty: boolean }
  | { type: 'fileChanged'; mtimeMs: number; fileSize: number }
  | { type: 'markdownCopied'; includeHidden: boolean }
  | { type: 'themeChanged'; theme: UiThemeMode }
  | { type: 'languageChanged'; language: UiLanguageMode; resolvedLocale: ResolvedLocale }
  | { type: 'editModeChanged'; mode: EditMode; reason?: string }
  | { type: 'siblingTabSaved'; message: string }
  | { type: 'sqliteOverview'; overview: SqliteOverviewInfo }
  | { type: 'sqliteStructure'; structure: SqliteStructureInfo }
  | { type: 'sqliteErdResult'; data?: SqliteErdData; error?: string }
  | { type: 'sqliteBrowseResult'; data: SqliteBrowseData }
  | { type: 'sqliteSqlResult'; queryId: string; data?: SqliteSqlData; error?: string; cancelled?: boolean }
  | { type: 'sqliteMutationResult'; op: string; rowsModified: number; totalChangesDelta: number; hasTriggers: boolean; warning?: string; error?: string }
  | { type: 'sqliteIntegrityResult'; data?: SqliteIntegrityData; error?: string }
  | { type: 'sqliteTriggerInvalidated'; message: string }
  | { type: 'sqlDumpUpdated'; payload: SqlDumpPayload; error?: string }
  | { type: 'dispose' };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'requestReload'; forceEncoding?: string; switchView?: ViewerKind }
  | { type: 'requestHexChunk'; requestId: string; offset: number; length: number }
  | { type: 'requestHexSearch'; requestId: string; query: string; mode: 'hex' | 'text'; caseInsensitive?: boolean; startOffset?: number }
  | {
      type: 'requestSpreadsheetPage';
      requestId: string;
      sheetIndex: number;
      startRow: number;
      rowCount: number;
      filterQuery?: string;
      filterOptions?: SpreadsheetFilterOptions;
    }
  | {
      type: 'mutateSpreadsheet';
      mutation: SpreadsheetMutation;
      viewStartRow: number;
      pageSize: number;
      filterQuery?: string;
      filterOptions?: SpreadsheetFilterOptions;
    }
  | {
      type: 'copyFilteredSpreadsheet';
      sheetIndex: number;
      filterQuery?: string;
      filterOptions?: SpreadsheetFilterOptions;
    }
  | { type: 'requestDocxLayout' }
  | { type: 'requestEmailAttachment'; index: number; mode: 'preview' | 'save' }
  | { type: 'saveErdSvg'; svg: string; suggestedName: string }
  | { type: 'copyPlainText'; text: string; label?: string }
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
  | { type: 'setLanguage'; language: UiLanguageMode }
  | { type: 'setEditMode'; mode: EditMode; skipConfirm?: boolean }
  | { type: 'sqliteGetOverview' }
  | { type: 'sqliteGetStructure'; name: string }
  | { type: 'sqliteGetErd' }
  | { type: 'sqliteBrowse'; table: string; offset?: number; limit?: number; filter?: string; filterCol?: string; sortCol?: string; sortAsc?: boolean }
  | { type: 'sqliteRunSql'; queryId: string; sql: string; maxRows?: number }
  | { type: 'sqliteCancelSql'; queryId: string }
  | { type: 'sqliteInsertRow'; table: string; values: Record<string, unknown> }
  | { type: 'sqliteUpdateCell'; table: string; column: string; value: unknown; isWithoutRowid: boolean; rowid?: number | string; pkWhere?: Array<{ col: string; val: unknown }> }
  | { type: 'sqliteDeleteRows'; table: string; isWithoutRowid: boolean; rowids?: Array<number | string>; pkRows?: Array<Array<{ col: string; val: unknown }>> }
  | { type: 'sqliteAlterStructure'; alter: SqliteAlterOp }
  | { type: 'sqliteIntegrityCheck' }
  | { type: 'sqliteCopyMarkdown'; tableName: string; columns: string[]; rows: unknown[][] }
  | { type: 'mutateSqlDump'; mutation: SqlDumpMutation }
  | { type: 'requestLibreOfficeRender' };
