import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type {
  AppSettings,
  ConnectionInput,
  AIStreamEvent,
  AiQueryRequest,
  DeleteRowRequest,
  DictionaryColumnMapping,
  DictionaryImportProgress,
  HealthScanProgress,
  ImportProgress,
  ImportRowsRequest,
  InsertRowRequest,
  PreviewOptions,
  QueryRunOptions,
  TableExportProgress,
  UpdateCellRequest,
  Workspace
} from '../shared/types';
import type { DbxApi } from '../shared/api';

const api: DbxApi = {
  listConnections: () => ipcRenderer.invoke(IPC.connectionsList),
  saveConnection: (input: ConnectionInput) => ipcRenderer.invoke(IPC.connectionsSave, input),
  deleteConnection: (id: string) => ipcRenderer.invoke(IPC.connectionsDelete, id),
  duplicateConnection: (id: string) => ipcRenderer.invoke(IPC.connectionsDuplicate, id),
  testConnection: (input: ConnectionInput) => ipcRenderer.invoke(IPC.connectionsTest, input),
  openSession: (connectionId: string) => ipcRenderer.invoke(IPC.sessionOpen, connectionId),
  closeSession: (sessionId: string) => ipcRenderer.invoke(IPC.sessionClose, sessionId),
  listSchemas: (sessionId: string) => ipcRenderer.invoke(IPC.dbSchemas, sessionId),
  listTables: (sessionId: string, schema: string, refresh?: boolean) =>
    ipcRenderer.invoke(IPC.dbTables, sessionId, schema, refresh),
  listTablesPage: (
    sessionId: string,
    schema: string,
    options?: { offset?: number; limit?: number; keyword?: string; refresh?: boolean }
  ) => ipcRenderer.invoke(IPC.dbTablesPage, sessionId, schema, options),
  searchTables: (sessionId: string, schema: string, keyword: string, limit?: number) =>
    ipcRenderer.invoke(IPC.dbTableSearch, sessionId, schema, keyword, limit),
  listColumns: (sessionId: string, schema: string, table: string) =>
    ipcRenderer.invoke(IPC.dbColumns, sessionId, schema, table),
  listIndexes: (sessionId: string, schema: string, table: string) =>
    ipcRenderer.invoke(IPC.dbIndexes, sessionId, schema, table),
  listForeignKeys: (sessionId: string, schema: string) =>
    ipcRenderer.invoke(IPC.dbForeignKeys, sessionId, schema),
  getDDL: (sessionId: string, schema: string, table: string) =>
    ipcRenderer.invoke(IPC.dbDdl, sessionId, schema, table),
  preview: (
    sessionId: string,
    schema: string,
    table: string,
    page: number,
    pageSize: number,
    options?: PreviewOptions
  ) => ipcRenderer.invoke(IPC.dbPreview, sessionId, schema, table, page, pageSize, options),
  exportTable: (
    sessionId: string,
    schema: string,
    table: string,
    format: 'csv' | 'json',
    options?: PreviewOptions
  ) => ipcRenderer.invoke(IPC.dbExportTable, sessionId, schema, table, format, options),
  onExportProgress: (callback: (progress: TableExportProgress) => void) => {
    const listener = (_event: unknown, progress: TableExportProgress) => callback(progress);
    ipcRenderer.on(IPC.dbExportProgress, listener);
    return () => ipcRenderer.removeListener(IPC.dbExportProgress, listener);
  },
  updateCell: (sessionId: string, request: UpdateCellRequest) =>
    ipcRenderer.invoke(IPC.dbUpdateCell, sessionId, request),
  insertRow: (sessionId: string, request: InsertRowRequest) =>
    ipcRenderer.invoke(IPC.dbInsertRow, sessionId, request),
  deleteRow: (sessionId: string, request: DeleteRowRequest) =>
    ipcRenderer.invoke(IPC.dbDeleteRow, sessionId, request),
  query: (sessionId: string, sql: string, options?: QueryRunOptions) =>
    ipcRenderer.invoke(IPC.dbQuery, sessionId, sql, options),
  cancelQuery: (sessionId: string) => ipcRenderer.invoke(IPC.dbCancelQuery, sessionId),
  aiQuery: (sessionId: string, request: AiQueryRequest) =>
    ipcRenderer.invoke(IPC.dbAiQuery, sessionId, request),
  importRows: (sessionId: string, request: ImportRowsRequest) =>
    ipcRenderer.invoke(IPC.dbImportRows, sessionId, request),
  onImportProgress: (callback: (progress: ImportProgress) => void) => {
    const listener = (_event: unknown, payload: ImportProgress) => callback(payload);
    ipcRenderer.on(IPC.dbImportProgress, listener);
    return () => ipcRenderer.removeListener(IPC.dbImportProgress, listener);
  },
  listQueryHistory: (connectionId?: string) => ipcRenderer.invoke(IPC.queryHistoryList, connectionId),
  toggleQueryHistoryFavorite: (id: string) =>
    ipcRenderer.invoke(IPC.queryHistoryToggleFavorite, id),
  deleteQueryHistory: (id: string) => ipcRenderer.invoke(IPC.queryHistoryDelete, id),
  clearQueryHistory: (connectionId?: string) =>
    ipcRenderer.invoke(IPC.queryHistoryClear, connectionId),
  listAudit: (connectionId?: string) => ipcRenderer.invoke(IPC.auditList, connectionId),
  clearAudit: () => ipcRenderer.invoke(IPC.auditClear),
  exportConnectionsSecure: () => ipcRenderer.invoke(IPC.connectionsExportSecure),
  importConnections: (list: ConnectionInput[]) => ipcRenderer.invoke(IPC.connectionsImport, list),
  schemaSnapshot: (sessionId: string, schema: string, focus?: string) =>
    ipcRenderer.invoke(IPC.dbSchemaSnapshot, sessionId, schema, focus),
  databaseStats: (sessionId: string, schema: string) =>
    ipcRenderer.invoke(IPC.dbStats, sessionId, schema),
  schemaHealth: (sessionId: string, schema: string) =>
    ipcRenderer.invoke(IPC.dbHealth, sessionId, schema),
  scanSchemaHealth: (sessionId: string, schema: string, scanId: string) =>
    ipcRenderer.invoke(IPC.dbHealthScan, sessionId, schema, scanId),
  cancelHealthScan: (scanId: string) => ipcRenderer.invoke(IPC.dbHealthCancel, scanId),
  onHealthProgress: (callback: (progress: HealthScanProgress) => void) => {
    const listener = (_event: unknown, payload: HealthScanProgress) => callback(payload);
    ipcRenderer.on(IPC.dbHealthProgress, listener);
    return () => ipcRenderer.removeListener(IPC.dbHealthProgress, listener);
  },
  searchColumns: (sessionId: string, schema: string, keyword: string) =>
    ipcRenderer.invoke(IPC.dbColumnSearch, sessionId, schema, keyword),
  relationSuggestions: (sessionId: string, schema: string, table: string) =>
    ipcRenderer.invoke(IPC.dbRelationSuggestions, sessionId, schema, table),
  schemaCompare: (sessionId: string, left: string, right: string) =>
    ipcRenderer.invoke(IPC.dbSchemaCompare, sessionId, left, right),
  dictionaryDiff: (sessionId: string, schema: string) =>
    ipcRenderer.invoke(IPC.dictDiff, sessionId, schema),
  dictionaryStatus: () => ipcRenderer.invoke(IPC.dictStatus),
  dictionaryTables: (options?: { keyword?: string; offset?: number; limit?: number }) =>
    ipcRenderer.invoke(IPC.dictTables, options),
  dictionaryTableDetail: (table: string) => ipcRenderer.invoke(IPC.dictTableDetail, table),
  previewDictionary: () => ipcRenderer.invoke(IPC.dictPreview),
  importDictionary: (filePath?: string, mapping?: DictionaryColumnMapping) =>
    ipcRenderer.invoke(IPC.dictImport, filePath, mapping),
  cancelDictionaryImport: () => ipcRenderer.invoke(IPC.dictCancel),
  clearDictionary: () => ipcRenderer.invoke(IPC.dictClear),
  onDictionaryProgress: (callback: (progress: DictionaryImportProgress) => void) => {
    const listener = (_event: unknown, payload: DictionaryImportProgress) => callback(payload);
    ipcRenderer.on(IPC.dictProgress, listener);
    return () => ipcRenderer.removeListener(IPC.dictProgress, listener);
  },
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke(IPC.settingsSave, settings),
  listWorkspaces: () => ipcRenderer.invoke(IPC.workspacesList),
  saveWorkspace: (workspace: Workspace) => ipcRenderer.invoke(IPC.workspacesSave, workspace),
  deleteWorkspace: (id: string) => ipcRenderer.invoke(IPC.workspacesDelete, id),
  ensureDemo: () => ipcRenderer.invoke(IPC.demoEnsure),
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
  pickSqliteFile: () => ipcRenderer.invoke(IPC.dialogPickFile),
  aiChat: (request) => ipcRenderer.invoke(IPC.aiChat, request),
  aiCancel: (requestId: string) => ipcRenderer.invoke(IPC.aiCancel, requestId),
  onAiStream: (callback: (event: AIStreamEvent) => void) => {
    const listener = (_event: unknown, payload: AIStreamEvent) => callback(payload);
    ipcRenderer.on(IPC.aiStream, listener);
    return () => ipcRenderer.removeListener(IPC.aiStream, listener);
  }
};

contextBridge.exposeInMainWorld('dbx', api);
