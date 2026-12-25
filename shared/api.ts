import type {
  AIStreamEvent,
  AiQueryRequest,
  AiQueryResult,
  AppSettings,
  AuditEntry,
  ColumnSearchHit,
  ConnectionInput,
  DatabaseStats,
  DataSet,
  DeleteRowRequest,
  DictionaryColumnMapping,
  DictionaryDiff,
  DictionaryImportProgress,
  DictionaryImportResult,
  DictionaryPreview,
  DictionaryStatus,
  DictionaryTableDetail,
  DictionaryTablePage,
  ForeignKeyInfo,
  ColumnInfo,
  HealthScanProgress,
  ImportProgress,
  ImportRowsRequest,
  ImportRowsResult,
  IndexInfo,
  InsertRowRequest,
  MutationResult,
  PreviewOptions,
  QueryResult,
  QueryHistoryEntry,
  QueryRunOptions,
  SchemaCompareResult,
  TableExportProgress,
  TableExportResult,
  UpdateCellRequest,
  SavedConnection,
  SchemaHealth,
  SchemaSnapshot,
  SessionInfo,
  TableInfo,
  TablePage,
  TestResult,
  Workspace
} from './types';

export interface AppInfo {
  version: string;
  platform: string;
  electron: string;
  node: string;
}

export interface DemoResult {
  connection: SavedConnection;
  id: string;
}

export interface DbxApi {
  listConnections(): Promise<SavedConnection[]>;
  saveConnection(input: ConnectionInput): Promise<SavedConnection>;
  deleteConnection(id: string): Promise<boolean>;
  duplicateConnection(id: string): Promise<SavedConnection>;
  testConnection(input: ConnectionInput): Promise<TestResult>;
  openSession(connectionId: string): Promise<SessionInfo>;
  closeSession(sessionId: string): Promise<boolean>;
  listSchemas(sessionId: string): Promise<string[]>;
  listTables(sessionId: string, schema: string, refresh?: boolean): Promise<TableInfo[]>;
  listTablesPage(
    sessionId: string,
    schema: string,
    options?: { offset?: number; limit?: number; keyword?: string; refresh?: boolean }
  ): Promise<TablePage>;
  searchTables(sessionId: string, schema: string, keyword: string, limit?: number): Promise<TableInfo[]>;
  listColumns(sessionId: string, schema: string, table: string): Promise<ColumnInfo[]>;
  listIndexes(sessionId: string, schema: string, table: string): Promise<IndexInfo[]>;
  listForeignKeys(sessionId: string, schema: string): Promise<ForeignKeyInfo[]>;
  getDDL(sessionId: string, schema: string, table: string): Promise<string>;
  preview(
    sessionId: string,
    schema: string,
    table: string,
    page: number,
    pageSize: number,
    options?: PreviewOptions
  ): Promise<DataSet>;
  exportTable(
    sessionId: string,
    schema: string,
    table: string,
    format: 'csv' | 'json',
    options?: PreviewOptions
  ): Promise<TableExportResult | null>;
  onExportProgress(callback: (progress: TableExportProgress) => void): () => void;
  updateCell(sessionId: string, request: UpdateCellRequest): Promise<MutationResult>;
  insertRow(sessionId: string, request: InsertRowRequest): Promise<MutationResult>;
  deleteRow(sessionId: string, request: DeleteRowRequest): Promise<MutationResult>;
  query(sessionId: string, sql: string, options?: QueryRunOptions): Promise<QueryResult>;
  cancelQuery(sessionId: string): Promise<boolean>;
  aiQuery(sessionId: string, request: AiQueryRequest): Promise<AiQueryResult>;
  importRows(sessionId: string, request: ImportRowsRequest): Promise<ImportRowsResult>;
  onImportProgress(callback: (progress: ImportProgress) => void): () => void;
  listQueryHistory(connectionId?: string): Promise<QueryHistoryEntry[]>;
  toggleQueryHistoryFavorite(id: string): Promise<QueryHistoryEntry[]>;
  deleteQueryHistory(id: string): Promise<QueryHistoryEntry[]>;
  clearQueryHistory(connectionId?: string): Promise<QueryHistoryEntry[]>;
  listAudit(connectionId?: string): Promise<AuditEntry[]>;
  clearAudit(): Promise<AuditEntry[]>;
  exportConnectionsSecure(): Promise<ConnectionInput[]>;
  importConnections(list: ConnectionInput[]): Promise<number>;
  schemaSnapshot(sessionId: string, schema: string, focus?: string): Promise<SchemaSnapshot>;
  databaseStats(sessionId: string, schema: string): Promise<DatabaseStats>;
  schemaHealth(sessionId: string, schema: string): Promise<SchemaHealth>;
  scanSchemaHealth(sessionId: string, schema: string, scanId: string): Promise<SchemaHealth>;
  cancelHealthScan(scanId: string): Promise<boolean>;
  onHealthProgress(callback: (progress: HealthScanProgress) => void): () => void;
  searchColumns(sessionId: string, schema: string, keyword: string): Promise<ColumnSearchHit[]>;
  relationSuggestions(sessionId: string, schema: string, table: string): Promise<ForeignKeyInfo[]>;
  schemaCompare(sessionId: string, left: string, right: string): Promise<SchemaCompareResult>;
  dictionaryDiff(sessionId: string, schema: string): Promise<DictionaryDiff>;
  dictionaryStatus(): Promise<DictionaryStatus>;
  dictionaryTables(options?: {
    keyword?: string;
    offset?: number;
    limit?: number;
  }): Promise<DictionaryTablePage>;
  dictionaryTableDetail(table: string): Promise<DictionaryTableDetail | null>;
  previewDictionary(): Promise<DictionaryPreview | null>;
  importDictionary(
    filePath?: string,
    mapping?: DictionaryColumnMapping
  ): Promise<DictionaryImportResult | null>;
  cancelDictionaryImport(): Promise<boolean>;
  clearDictionary(): Promise<DictionaryStatus>;
  onDictionaryProgress(callback: (progress: DictionaryImportProgress) => void): () => void;
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<AppSettings>;
  listWorkspaces(): Promise<Workspace[]>;
  saveWorkspace(workspace: Workspace): Promise<Workspace>;
  deleteWorkspace(id: string): Promise<boolean>;
  ensureDemo(): Promise<DemoResult>;
  appInfo(): Promise<AppInfo>;
  pickSqliteFile(): Promise<string | null>;
  aiChat(request: { messages: { role: 'user' | 'assistant' | 'system'; content: string }[]; context?: string; requestId: string }): Promise<{ started: boolean }>;
  aiCancel(requestId: string): Promise<boolean>;
  onAiStream(callback: (event: AIStreamEvent) => void): () => void;
}
