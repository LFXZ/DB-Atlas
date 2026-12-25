import { ipcMain, app, BrowserWindow, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type {
  AiQueryRequest,
  AiQueryResult,
  AppSettings,
  CellValue,
  ColumnInfo,
  ColumnSearchHit,
  ConnectionInput,
  DatabaseStats,
  DbType,
  DictionaryColumnMapping,
  DictionaryDiff,
  DictionaryPreview,
  DictionaryTableDetail,
  DictionaryTablePage,
  DeleteRowRequest,
  ForeignKeyInfo,
  HealthScanProgress,
  ImportProgress,
  ImportRowsRequest,
  ImportRowsResult,
  IndexInfo,
  InsertRowRequest,
  MutationResult,
  PreviewOptions,
  QueryResult,
  QueryRunOptions,
  SchemaCompareColumnDiff,
  SchemaCompareResult,
  SchemaCompareTableDiff,
  SchemaHealth,
  SchemaSnapshot,
  SessionInfo,
  TableExportProgress,
  TableExportResult,
  TableHealth,
  TableInfo,
  TableStat,
  TablePage,
  TestResult,
  UpdateCellRequest,
  Workspace
} from '../shared/types';
import { IPC } from '../shared/ipc';
import { createAdapter } from './db';
import type { DbAdapter, SchemaMeta } from './db/types';
import { buildDDL, mapLimit, qualified, quoteId, type QuoteStyle } from './db/sqlUtils';
import {
  clearAudit,
  clearQueryHistory,
  deleteConnection,
  deleteQueryHistory,
  deleteWorkspace,
  duplicateConnection,
  ensureDemoConnection,
  exportConnectionsWithSecrets,
  getConnectionSecret,
  getSettings,
  importConnectionBundle,
  listAudit,
  listConnections,
  listQueryHistory,
  listWorkspaces,
  recordAudit,
  recordQueryHistory,
  saveConnection,
  saveSettings,
  saveWorkspace,
  toggleQueryHistoryFavorite,
  touchConnection
} from './store';
import { openSshTunnel, type SshTunnel } from './sshTunnel';
import { buildDemoConnection, DEMO_CONNECTION_ID, ensureDemoDatabase } from './demo';
import { cancelAi, streamChat } from './ai';
import {
  browseDictionaryTables,
  clearDictionary,
  getDictionaryColumns,
  getDictionaryTableDetail,
  getDictionaryStatus,
  importDictionary,
  inferForeignKeys,
  isDictionaryReady,
  listDictionaryTables,
  lookupDictionaryTable,
  overlayColumns,
  overlayTableInfo,
  previewTabularDictionary,
  requestCancelDictionaryImport,
  searchDictionaryColumns,
  suggestRelationsForTable
} from './dictionary';

interface Session {
  adapter: DbAdapter;
  info: SessionInfo;
  /** 连接为只读模式，主进程拒绝所有写操作 */
  readOnly: boolean;
  /** SSH 隧道句柄，关闭会话时回收 */
  tunnel?: SshTunnel;
}

const sessions = new Map<string, Session>();

/** 只读连接下拒绝写操作；渲染层无法绕过。 */
function assertWritable(sessionId: string): Session {
  const session = sessions.get(sessionId);
  if (!session) throw new Error('会话不存在，请重新连接数据库');
  if (session.readOnly) throw new Error('当前连接为只读模式，已阻止写操作');
  return session;
}

interface ActiveQuery {
  adapter: DbAdapter;
  cancel: (error: Error) => void;
}

/** 每个会话同一时刻只跟踪一个可取消的查询。 */
const activeQueries = new Map<string, ActiveQuery>();

const RELATIONAL_TYPES = new Set<DbType>([
  'mysql',
  'mariadb',
  'postgres',
  'sqlserver',
  'oracle',
  'sqlite',
  'snowflake'
]);

/** 写操作关键字黑名单：AI 只读执行与导入之外的安全兜底。 */
const WRITE_KEYWORDS =
  /\b(insert|update|delete|merge|create|drop|alter|truncate|grant|revoke|call|do|copy|into|for\s+update|lock\s+in\s+share\s+mode)\b/i;

/**
 * 主进程只读白名单：仅允许单条 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN / VALUES，
 * 并拒绝任何写操作关键字，渲染层无法绕过。
 */
function assertReadonlySql(sqlText: string, scope = 'AI 只读执行'): string {
  const stripped = sqlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  if (!stripped) throw new Error('SQL 为空');
  const single = stripped.replace(/;+\s*$/, '');
  if (single.includes(';')) throw new Error(`${scope}仅允许单条语句`);
  if (!/^(select|with|show|desc|describe|explain|values)\b/i.test(single)) {
    throw new Error('仅允许只读查询（SELECT / WITH / SHOW / EXPLAIN）');
  }
  if (WRITE_KEYWORDS.test(single)) {
    throw new Error(`检测到写操作关键字，${scope}已拒绝`);
  }
  return single;
}

function quoteStyleFor(type: DbType): QuoteStyle {
  if (type === 'mysql' || type === 'mariadb') return 'backtick';
  if (type === 'sqlserver') return 'bracket';
  return 'double';
}

/**
 * 用 Promise.race 给查询加上可取消/超时控制。底层查询可能无法真正中断，
 * 因此先返回明确错误，再尽力调用适配器的 cancelQuery。
 */
async function runWithCancel<T>(
  sessionId: string,
  adapter: DbAdapter,
  work: Promise<T>,
  timeoutMs?: number
): Promise<T> {
  let settle: ((error: Error) => void) | null = null;
  const cancelPromise = new Promise<never>((_resolve, reject) => {
    settle = reject;
  });
  const entry: ActiveQuery = {
    adapter,
    cancel: (error) => {
      settle?.(error);
    }
  };
  activeQueries.set(sessionId, entry);
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs && timeoutMs > 0) {
    timer = setTimeout(() => {
      const supported = typeof adapter.cancelQuery === 'function';
      void adapter.cancelQuery?.().catch(() => false);
      entry.cancel(
        new Error(
          `查询超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）${
            supported ? '，已尝试取消' : '，当前数据库不支持取消，查询可能仍在后台执行'
          }`
        )
      );
    }, timeoutMs);
  }
  // 竞速失败后底层查询仍可能抛错，提前挂接 catch 避免未处理拒绝。
  work.catch(() => undefined);
  try {
    return await Promise.race([work, cancelPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (activeQueries.get(sessionId) === entry) activeQueries.delete(sessionId);
  }
}

interface ColumnIndexEntry {
  table: TableInfo;
  columns: ColumnInfo[];
}

interface SchemaTableCache {
  at: number;
  tables: TableInfo[];
  byName: Map<string, TableInfo>;
  overlay?: TableInfo[];
}

const columnIndexCache = new Map<string, { at: number; entries: ColumnIndexEntry[] }>();
const schemaTableCache = new Map<string, SchemaTableCache>();
const tableColumnsCache = new Map<string, { at: number; columns: ColumnInfo[] }>();
const schemaFkCache = new Map<string, { at: number; fks: ForeignKeyInfo[] }>();
const schemaMetaCache = new Map<string, { at: number; meta: SchemaMeta }>();
const SCHEMA_META_TTL = 60_000;
const COLUMN_INDEX_TTL = 30_000;
const SCHEMA_TABLE_TTL = 60_000;
const TABLE_COLUMNS_TTL = 30_000;
const SCHEMA_FK_TTL = 60_000;
/** 全量健康扫描可同时取消的任务 */
const healthScanJobs = new Map<string, { cancelRequested: boolean }>();

/**
 * 缓存整个 Schema 的表清单。几十万张表时，快照 / 健康 / 字段检索会反复读取元数据，
 * 统一缓存后只查询一次，并通过 byName 提供 O(1) 的表名映射。
 */
async function loadSchemaTables(
  sessionId: string,
  adapter: DbAdapter,
  schema: string,
  force = false
): Promise<SchemaTableCache> {
  const key = `${sessionId}:${schema}`;
  const cached = schemaTableCache.get(key);
  if (!force && cached && Date.now() - cached.at < SCHEMA_TABLE_TTL) return cached;
  const tables = await adapter.listTables(schema);
  const byName = new Map<string, TableInfo>();
  for (const table of tables) {
    const lower = table.name.toLowerCase();
    if (!byName.has(lower)) byName.set(lower, table);
  }
  const entry: SchemaTableCache = { at: Date.now(), tables, byName };
  schemaTableCache.set(key, entry);
  return entry;
}

/** 按需叠加字典信息并缓存结果，避免每次打开对象树都重新遍历全量表。 */
function overlaidTables(entry: SchemaTableCache): TableInfo[] {
  if (!isDictionaryReady()) return entry.tables;
  if (!entry.overlay) entry.overlay = entry.tables.map(overlayTableInfo);
  return entry.overlay;
}

/**
 * 批量读取整个 Schema 的字段与索引：几十万张表时避免逐表 N+1 查询。
 * 表数量超过 3000 时直接放弃批量，回退到按需读取，避免元数据撑爆内存。
 */
async function loadSchemaMeta(
  sessionId: string,
  adapter: DbAdapter,
  schema: string
): Promise<SchemaMeta | null> {
  if (!adapter.listSchemaMeta) return null;
  const key = `${sessionId}:${schema}`;
  const cached = schemaMetaCache.get(key);
  if (cached && Date.now() - cached.at < SCHEMA_META_TTL) return cached.meta;
  const entry = await loadSchemaTables(sessionId, adapter, schema);
  if (entry.tables.length > 3000) return null;
  const meta = await adapter.listSchemaMeta(schema).catch(() => null);
  if (meta) {
    if (schemaMetaCache.size > 20) schemaMetaCache.clear();
    schemaMetaCache.set(key, { at: Date.now(), meta });
  }
  return meta;
}

/** 缓存单表字段元数据：ER 聚焦切换会重复读取相邻表，避免每次都查询数据库。 */
async function loadTableColumns(
  sessionId: string,
  adapter: DbAdapter,
  schema: string,
  table: string
): Promise<ColumnInfo[]> {
  const key = `${sessionId}:${schema}:${table}`;
  const cached = tableColumnsCache.get(key);
  if (cached && Date.now() - cached.at < TABLE_COLUMNS_TTL) return cached.columns;
  const meta = await loadSchemaMeta(sessionId, adapter, schema);
  const bulk = meta?.columnsByTable.get(table.toLowerCase());
  const columns = bulk ?? (await adapter.listColumns(schema, table).catch(() => [] as ColumnInfo[]));
  if (tableColumnsCache.size > 400) tableColumnsCache.clear();
  tableColumnsCache.set(key, { at: Date.now(), columns });
  return columns;
}

/** 优先使用批量索引元数据，回退到单表查询。 */
async function loadTableIndexes(
  sessionId: string,
  adapter: DbAdapter,
  schema: string,
  table: string
): Promise<IndexInfo[]> {
  const meta = await loadSchemaMeta(sessionId, adapter, schema);
  const bulk = meta?.indexesByTable.get(table.toLowerCase());
  if (bulk) return bulk;
  return adapter.listIndexes(schema, table).catch(() => [] as IndexInfo[]);
}

/** 缓存整个 Schema 的外键，几十万张表时避免快照/健康检查重复扫描约束元数据。 */
async function loadSchemaForeignKeys(
  sessionId: string,
  adapter: DbAdapter,
  schema: string
): Promise<ForeignKeyInfo[]> {
  const key = `${sessionId}:${schema}`;
  const cached = schemaFkCache.get(key);
  if (cached && Date.now() - cached.at < SCHEMA_FK_TTL) return cached.fks;
  const fks = await adapter.listForeignKeys(schema).catch(() => [] as ForeignKeyInfo[]);
  schemaFkCache.set(key, { at: Date.now(), fks });
  return fks;
}

async function loadColumnIndex(
  sessionId: string,
  adapter: DbAdapter,
  schema: string
): Promise<ColumnIndexEntry[]> {
  const key = `${sessionId}:${schema}`;
  const cached = columnIndexCache.get(key);
  if (cached && Date.now() - cached.at < COLUMN_INDEX_TTL) return cached.entries;
  const tables = (await loadSchemaTables(sessionId, adapter, schema)).tables
    .filter((t) => t.kind !== 'keygroup')
    .slice(0, 80);
  const entries = await mapLimit(tables, 5, async (table) => {
    const columns = await loadTableColumns(sessionId, adapter, schema, table.name);
    return {
      table: isDictionaryReady() ? overlayTableInfo(table) : table,
      columns: isDictionaryReady() ? overlayColumns(table.name, columns) : columns
    };
  });
  columnIndexCache.set(key, { at: Date.now(), entries });
  return entries;
}

function fail(error: unknown): never {
  const message =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : JSON.stringify(error);
  throw new Error(message.length > 900 ? message.slice(0, 900) + '…' : message);
}

function summarizeHealth(entries: TableHealth[]): SchemaHealth['summary'] {
  const summary = {
    total: entries.length,
    healthy: 0,
    empty: 0,
    noPrimaryKey: 0,
    noIndex: 0,
    duplicateIndex: 0,
    orphanForeignKey: 0,
    longText: 0,
    noComment: 0,
    dictionary: 0
  };
  for (const entry of entries) {
    if (!entry.issues.length) summary.healthy += 1;
    if (entry.issues.includes('empty')) summary.empty += 1;
    if (entry.issues.includes('no-primary-key')) summary.noPrimaryKey += 1;
    if (entry.issues.includes('no-index')) summary.noIndex += 1;
    if (entry.issues.includes('duplicate-index')) summary.duplicateIndex += 1;
    if (entry.issues.includes('orphan-foreign-key')) summary.orphanForeignKey += 1;
    if (entry.issues.includes('long-text')) summary.longText += 1;
    if (entry.issues.includes('no-comment')) summary.noComment += 1;
    if (entry.table.dictionary) summary.dictionary += 1;
  }
  return summary;
}

/** 计算单张表的健康信息；probeRows 为 false 时不做行数探测，避免超大 Schema 全量扫描过慢。 */
async function computeTableHealth(
  sessionId: string,
  adapter: DbAdapter,
  schema: string,
  table: TableInfo,
  fks: ForeignKeyInfo[],
  probeRows: boolean,
  tableNames?: Set<string>
): Promise<TableHealth> {
  const [rawColumns, indexes] = await Promise.all([
    loadTableColumns(sessionId, adapter, schema, table.name),
    loadTableIndexes(sessionId, adapter, schema, table.name)
  ]);
  const columns = isDictionaryReady() ? overlayColumns(table.name, rawColumns) : rawColumns;
  let rowCount = table.rowCount;
  if (rowCount === undefined && table.kind === 'table' && probeRows) {
    rowCount = await adapter
      .preview(schema, table.name, 1, 1)
      .then((result) => result.total)
      .catch(() => undefined);
  }
  const isTable = table.kind === 'table';
  const hasPrimaryKey = columns.some((column) => column.primaryKey);
  const secondIndexes = indexes.filter((index) => !index.primary);
  const indexCount = secondIndexes.length;
  const issues: TableHealth['issues'] = [];
  if (isTable && rowCount === 0) issues.push('empty');
  if (isTable && !hasPrimaryKey) issues.push('no-primary-key');
  if (isTable && indexCount === 0) issues.push('no-index');
  // 重复索引：字段组合完全相同的多个二级索引
  const seenIndex = new Set<string>();
  let duplicateIndex = false;
  for (const index of secondIndexes) {
    const signature = index.columns.map((column) => column.toLowerCase()).join(',');
    if (!signature) continue;
    if (seenIndex.has(signature)) {
      duplicateIndex = true;
      break;
    }
    seenIndex.add(signature);
  }
  if (isTable && duplicateIndex) issues.push('duplicate-index');
  // 孤儿外键：引用的表不在当前 Schema
  if (tableNames && fks.some((fk) => fk.fromTable === table.name && !tableNames.has(fk.toTable.toLowerCase()))) {
    issues.push('orphan-foreign-key');
  }
  // 超长文本字段：显式长度 >= 2000，或数据库明确标注为大文本类型。
  // 注意 SQLite 的 TEXT 不区分长度，不能一律视为超长。
  const longText = columns.some((column) => {
    const type = (column.dataType || '').toLowerCase();
    const match = /\((\d+)\)/.exec(type);
    if (match) return /(char|text|clob)/.test(type) && Number(match[1]) >= 2000;
    return /(longtext|mediumtext|clob|ntext|long varchar|long raw)/.test(type);
  });
  if (isTable && longText) issues.push('long-text');
  // 注释不完整：已有部分字段注释，但仍有字段缺少注释
  const commentedColumns = columns.filter((column) => column.comment || column.displayName).length;
  if (isTable && commentedColumns > 0 && commentedColumns < columns.length) {
    issues.push('no-comment');
  }
  return {
    table: {
      ...(isDictionaryReady() ? overlayTableInfo(table) : table),
      rowCount
    },
    rowCount,
    columnCount: columns.length,
    hasPrimaryKey,
    indexCount,
    foreignKeyCount: fks.filter((fk) => fk.fromTable === table.name).length,
    issues
  };
}
function adapterOf(sessionId: string): DbAdapter {
  const session = sessions.get(sessionId);
  if (!session) throw new Error('会话已失效，请重新连接数据库');
  return session.adapter;
}

/** 统计查询只拼接 Schema 名，统一做单引号转义避免注入。 */
function sqlLiteral(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** 把查询结果按小写列名归一化，屏蔽各方言返回列名大小写差异。 */
function statRows(result: QueryResult): Record<string, CellValue>[] {
  const keys = result.columns.map((column) => column.toLowerCase());
  return result.rows.map((row) => {
    const item: Record<string, CellValue> = {};
    keys.forEach((key, index) => {
      item[key] = row[index] ?? null;
    });
    return item;
  });
}

function statNum(row: Record<string, CellValue>, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function statStr(row: Record<string, CellValue>, key: string): string | undefined {
  const value = row[key];
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function statKind(raw: string | undefined): TableStat['kind'] {
  const value = (raw || '').toUpperCase();
  if (value.includes('VIEW')) return 'view';
  return 'table';
}

function summarizeStats(tables: TableStat[]): DatabaseStats['totals'] {
  let rows = 0;
  let dataBytes = 0;
  let indexBytes = 0;
  let totalBytes = 0;
  let hasRows = false;
  let hasData = false;
  let hasIndex = false;
  let hasTotal = false;
  for (const table of tables) {
    if (table.rows !== null) {
      rows += table.rows;
      hasRows = true;
    }
    if (table.dataBytes !== null) {
      dataBytes += table.dataBytes;
      hasData = true;
    }
    if (table.indexBytes !== null) {
      indexBytes += table.indexBytes;
      hasIndex = true;
    }
    if (table.totalBytes !== null) {
      totalBytes += table.totalBytes;
      hasTotal = true;
    }
  }
  return {
    tables: tables.length,
    rows: hasRows ? rows : null,
    dataBytes: hasData ? dataBytes : null,
    indexBytes: hasIndex ? indexBytes : null,
    totalBytes: hasTotal ? totalBytes : null
  };
}

function statsResult(
  schema: string,
  type: DbType,
  tables: TableStat[],
  note?: string
): DatabaseStats {
  return {
    schema,
    type,
    generatedAt: Date.now(),
    tables: tables.filter((table) => table.table),
    totals: summarizeStats(tables.filter((table) => table.table)),
    note
  };
}

/** 按方言读取表级统计信息；所有查询只读，失败时由调用方降级。 */
async function collectDatabaseStats(
  sessionId: string,
  type: DbType,
  schema: string
): Promise<DatabaseStats> {
  const adapter = adapterOf(sessionId);
  const target = sqlLiteral(schema);

  if (type === 'mysql' || type === 'mariadb') {
    const result = await adapter.query(
      `SELECT table_name AS table_name,
              table_type AS table_type,
              engine AS engine,
              table_rows AS row_count,
              data_length AS data_bytes,
              index_length AS index_bytes,
              table_collation AS collation,
              update_time AS updated_at,
              check_time AS analyzed_at,
              table_comment AS comment
       FROM information_schema.TABLES
       WHERE table_schema = ${target}
       ORDER BY COALESCE(data_length, 0) + COALESCE(index_length, 0) DESC`
    );
    const tables = statRows(result).map((row) => {
      const data = statNum(row, 'data_bytes');
      const index = statNum(row, 'index_bytes');
      return {
        schema,
        table: statStr(row, 'table_name') || '',
        kind: statKind(statStr(row, 'table_type')),
        rows: statNum(row, 'row_count'),
        dataBytes: data,
        indexBytes: index,
        totalBytes: data !== null || index !== null ? (data || 0) + (index || 0) : null,
        engine: statStr(row, 'engine'),
        collation: statStr(row, 'collation'),
        updatedAt: statStr(row, 'updated_at') || null,
        analyzedAt: statStr(row, 'analyzed_at') || null,
        comment: statStr(row, 'comment'),
        estimated: true
      } satisfies TableStat;
    });
    return statsResult(schema, type, tables, '行数为 information_schema 统计估算值，可能与实际行数存在偏差');
  }

  if (type === 'postgres') {
    const result = await adapter.query(
      `SELECT c.relname AS table_name,
              c.relkind AS relkind,
              COALESCE(st.n_live_tup, 0) AS row_count,
              pg_table_size(c.oid) AS data_bytes,
              pg_indexes_size(c.oid) AS index_bytes,
              pg_total_relation_size(c.oid) AS total_bytes,
              COALESCE(st.last_analyze, st.last_autoanalyze) AS analyzed_at,
              obj_description(c.oid, 'pg_class') AS comment
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_stat_user_tables st ON st.relid = c.oid
       WHERE n.nspname = ${target}
         AND c.relkind IN ('r', 'p', 'm', 'v', 'f')
       ORDER BY pg_total_relation_size(c.oid) DESC`
    );
    const tables = statRows(result).map((row) => {
      const relkind = statStr(row, 'relkind');
      const isView = relkind === 'v' || relkind === 'm';
      return {
        schema,
        table: statStr(row, 'table_name') || '',
        kind: isView ? 'view' : 'table',
        rows: isView ? null : statNum(row, 'row_count'),
        dataBytes: isView ? null : statNum(row, 'data_bytes'),
        indexBytes: isView ? null : statNum(row, 'index_bytes'),
        totalBytes: isView ? null : statNum(row, 'total_bytes'),
        analyzedAt: statStr(row, 'analyzed_at') || null,
        comment: statStr(row, 'comment'),
        estimated: true
      } satisfies TableStat;
    });
    return statsResult(schema, type, tables, '行数来自 pg_stat_user_tables 估算，执行 ANALYZE 后可刷新');
  }

  if (type === 'sqlserver') {
    const result = await adapter.query(
      `SELECT o.name AS table_name,
              o.type AS object_type,
              SUM(CASE WHEN p.index_id IN (0, 1) THEN p.rows ELSE 0 END) AS row_count,
              SUM(CASE WHEN p.index_id IN (0, 1) THEN p.used_page_count ELSE 0 END) * 8192 AS data_bytes,
              SUM(CASE WHEN p.index_id > 1 THEN p.used_page_count ELSE 0 END) * 8192 AS index_bytes
       FROM sys.objects o
       JOIN sys.schemas s ON s.schema_id = o.schema_id
       JOIN sys.partitions p ON p.object_id = o.object_id
       WHERE s.name = ${target} AND o.type IN ('U', 'V')
       GROUP BY o.object_id, o.name, o.type
       ORDER BY data_bytes DESC`
    );
    const tables = statRows(result).map((row) => {
      const isView = (statStr(row, 'object_type') || '').toUpperCase() === 'V';
      const data = isView ? null : statNum(row, 'data_bytes');
      const index = isView ? null : statNum(row, 'index_bytes');
      return {
        schema,
        table: statStr(row, 'table_name') || '',
        kind: isView ? 'view' : 'table',
        rows: isView ? null : statNum(row, 'row_count'),
        dataBytes: data,
        indexBytes: index,
        totalBytes: data !== null || index !== null ? (data || 0) + (index || 0) : null,
        estimated: true
      } satisfies TableStat;
    });
    return statsResult(schema, type, tables, '行数为 sys.partitions 估算值；大小为已分配页大小');
  }

  if (type === 'oracle') {
    const [tableResult, indexResult] = await Promise.all([
      adapter.query(
        `SELECT table_name AS table_name,
                num_rows AS row_count,
                blocks * 8192 AS data_bytes,
                last_analyzed AS analyzed_at
         FROM all_tables
         WHERE owner = ${target}
         ORDER BY NVL(blocks, 0) DESC`
      ),
      adapter
        .query(
          `SELECT i.table_name AS table_name, SUM(NVL(s.bytes, 0)) AS index_bytes
           FROM all_indexes i
           LEFT JOIN all_segments s
             ON s.owner = i.owner AND s.segment_name = i.index_name AND s.segment_type = 'INDEX'
           WHERE i.owner = ${target}
           GROUP BY i.table_name`
        )
        .catch(() => null)
    ]);
    const indexMap = new Map<string, number>();
    if (indexResult) {
      for (const row of statRows(indexResult)) {
        const name = statStr(row, 'table_name');
        const bytes = statNum(row, 'index_bytes');
        if (name && bytes !== null) indexMap.set(name.toLowerCase(), bytes);
      }
    }
    const tables = statRows(tableResult).map((row) => {
      const name = statStr(row, 'table_name') || '';
      const data = statNum(row, 'data_bytes');
      const index = indexMap.get(name.toLowerCase()) ?? null;
      return {
        schema,
        table: name,
        kind: 'table',
        rows: statNum(row, 'row_count'),
        dataBytes: data,
        indexBytes: index,
        totalBytes: data !== null || index !== null ? (data || 0) + (index || 0) : null,
        analyzedAt: statStr(row, 'analyzed_at') || null,
        estimated: true
      } satisfies TableStat;
    });
    return statsResult(schema, type, tables, 'Oracle 仅统计表；行数与大小来自数据字典统计，可能过期');
  }

  if (type === 'sqlite') {
    const pageCount = statNum(statRows(await adapter.query('PRAGMA page_count'))[0] || {}, 'page_count');
    const pageSize = statNum(statRows(await adapter.query('PRAGMA page_size'))[0] || {}, 'page_size');
    const fileBytes = pageCount !== null && pageSize !== null ? pageCount * pageSize : null;
    const listResult = await adapter.query(
      `SELECT name AS table_name, type AS object_type
       FROM sqlite_master
       WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
       ORDER BY name`
    );
    const sizeMap = new Map<string, number>();
    try {
      const dbstat = await adapter.query(
        'SELECT name AS table_name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name'
      );
      for (const row of statRows(dbstat)) {
        const name = statStr(row, 'table_name');
        const bytes = statNum(row, 'bytes');
        if (name && bytes !== null) sizeMap.set(name.toLowerCase(), bytes);
      }
    } catch {
      // dbstat 未编译进 SQLite 时忽略，单表大小显示为 —
    }
    const all = statRows(listResult)
      .map((row) => ({
        name: statStr(row, 'table_name') || '',
        kind: statKind(statStr(row, 'object_type'))
      }))
      .filter((item) => item.name);
    const limited = all.slice(0, 500);
    const rowCounts = await mapLimit(limited, 4, async (item) => {
      try {
        const counted = await adapter.query(
          `SELECT COUNT(*) AS row_count FROM ${quoteId(item.name, 'double')}`
        );
        return statNum(statRows(counted)[0] || {}, 'row_count');
      } catch {
        return null;
      }
    });
    const tables = limited.map((item, index) => {
      const bytes = sizeMap.get(item.name.toLowerCase()) ?? null;
      return {
        schema,
        table: item.name,
        kind: item.kind,
        rows: rowCounts[index] ?? null,
        dataBytes: bytes,
        indexBytes: null,
        totalBytes: bytes,
        estimated: false
      } satisfies TableStat;
    });
    const notes = ['总大小为 SQLite 数据库文件大小；单表大小来自 dbstat，未启用时显示 —'];
    if (all.length > limited.length) {
      notes.push(`行数统计限制为前 ${limited.length} 张表，其余表仅展示大小`);
    }
    const summary = statsResult(schema, type, tables, notes.join('；'));
    if (fileBytes !== null) summary.totals.totalBytes = fileBytes;
    return summary;
  }

  if (type === 'snowflake') {
    const result = await adapter.query(
      `SELECT table_name AS table_name,
              table_type AS table_type,
              row_count AS row_count,
              bytes AS total_bytes,
              last_altered AS updated_at,
              comment AS comment
       FROM information_schema.tables
       WHERE table_schema = ${target}
       ORDER BY bytes DESC NULLS LAST`
    );
    const tables = statRows(result).map((row) => {
      const total = statNum(row, 'total_bytes');
      return {
        schema,
        table: statStr(row, 'table_name') || '',
        kind: statKind(statStr(row, 'table_type')),
        rows: statNum(row, 'row_count'),
        dataBytes: total,
        indexBytes: null,
        totalBytes: total,
        updatedAt: statStr(row, 'updated_at') || null,
        comment: statStr(row, 'comment'),
        estimated: true
      } satisfies TableStat;
    });
    return statsResult(schema, type, tables, '行数与大小为 Snowflake 元数据统计值');
  }

  return {
    schema,
    type,
    generatedAt: Date.now(),
    tables: [],
    totals: { tables: 0, rows: null, dataBytes: null, indexBytes: null, totalBytes: null },
    unsupported: true,
    note: '当前数据库类型暂不提供统计信息，已支持 MySQL / MariaDB / PostgreSQL / SQL Server / Oracle / SQLite / Snowflake'
  };
}

function quoteStyleOf(type: DbType): QuoteStyle {
  if (type === 'mysql' || type === 'mariadb') return 'backtick';
  if (type === 'sqlserver') return 'bracket';
  return 'double';
}

function normalizeTypeName(type?: string): string {
  return String(type || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, '')
    .replace(/^n(?=varchar|char|text)/, '');
}

/** 对比同连接下的两个 Schema，输出结构差异与可参考的迁移 SQL。 */
async function compareSchemas(
  sessionId: string,
  adapter: DbAdapter,
  left: string,
  right: string
): Promise<SchemaCompareResult> {
  const [leftEntry, rightEntry] = await Promise.all([
    loadSchemaTables(sessionId, adapter, left),
    loadSchemaTables(sessionId, adapter, right)
  ]);
  const names = new Set<string>();
  for (const table of leftEntry.tables) names.add(table.name);
  for (const table of rightEntry.tables) names.add(table.name);
  const LIMIT = 300;
  const list = [...names].slice(0, LIMIT);
  const style = quoteStyleOf(adapter.type);

  const diffs = await mapLimit(list, 4, async (name): Promise<SchemaCompareTableDiff | null> => {
    const leftTable = leftEntry.byName.get(name.toLowerCase());
    const rightTable = rightEntry.byName.get(name.toLowerCase());
    if (!leftTable && !rightTable) return null;
    const [leftColumns, rightColumns, leftIndexes, rightIndexes] = await Promise.all([
      leftTable ? loadTableColumns(sessionId, adapter, left, leftTable.name) : Promise.resolve([]),
      rightTable ? loadTableColumns(sessionId, adapter, right, rightTable.name) : Promise.resolve([]),
      leftTable ? loadTableIndexes(sessionId, adapter, left, leftTable.name) : Promise.resolve([]),
      rightTable ? loadTableIndexes(sessionId, adapter, right, rightTable.name) : Promise.resolve([])
    ]);
    const leftMap = new Map(leftColumns.map((column) => [column.name.toLowerCase(), column]));
    const rightMap = new Map(rightColumns.map((column) => [column.name.toLowerCase(), column]));
    const columns: SchemaCompareColumnDiff[] = [];
    for (const [key, column] of leftMap) {
      const other = rightMap.get(key);
      if (!other) {
        columns.push({ name: column.name, change: 'added', leftType: column.dataType });
      } else if (normalizeTypeName(column.dataType) !== normalizeTypeName(other.dataType)) {
        columns.push({
          name: column.name,
          change: 'changed',
          leftType: column.dataType,
          rightType: other.dataType
        });
      }
    }
    for (const [key, column] of rightMap) {
      if (!leftMap.has(key)) {
        columns.push({ name: column.name, change: 'removed', rightType: column.dataType });
      }
    }
    const signature = (index: { name: string; columns: string[] }) =>
      `${index.name.toLowerCase()}|${index.columns.map((column) => column.toLowerCase()).join(',')}`;
    const leftSignatures = new Set(leftIndexes.map(signature));
    const rightSignatures = new Set(rightIndexes.map(signature));
    const indexDiff: string[] = [];
    for (const index of leftIndexes) {
      if (!rightSignatures.has(signature(index))) indexDiff.push(`+ ${index.name} (${index.columns.join(', ')})`);
    }
    for (const index of rightIndexes) {
      if (!leftSignatures.has(signature(index))) indexDiff.push(`- ${index.name} (${index.columns.join(', ')})`);
    }
    const change: SchemaCompareTableDiff['change'] = !leftTable
      ? 'removed'
      : !rightTable
        ? 'added'
        : columns.length || indexDiff.length
          ? 'changed'
          : 'same';
    return { name: leftTable?.name || rightTable!.name, change, columns, indexDiff };
  });

  const tables = diffs.filter((item): item is SchemaCompareTableDiff => Boolean(item));
  const summary = { total: tables.length, added: 0, removed: 0, changed: 0, same: 0 };
  for (const table of tables) summary[table.change] += 1;

  const migrationSql: string[] = [];
  for (const diff of tables) {
    if (diff.change === 'same') continue;
    const target = `${quoteId(right, style)}.${quoteId(diff.name, style)}`;
    if (diff.change === 'added') {
      const table = leftEntry.byName.get(diff.name.toLowerCase());
      if (!table) continue;
      const [columns, indexes, fks] = await Promise.all([
        loadTableColumns(sessionId, adapter, left, table.name),
        loadTableIndexes(sessionId, adapter, left, table.name),
        loadSchemaForeignKeys(sessionId, adapter, left).catch(() => [])
      ]);
      migrationSql.push(
        buildDDL({
          dialect: style,
          schema: right,
          table: diff.name,
          columns,
          indexes,
          foreignKeys: fks,
          kind: table.kind === 'view' ? 'view' : 'table'
        })
      );
    } else if (diff.change === 'removed') {
      migrationSql.push(
        `-- ${diff.name} 仅在 ${right} 中存在，如需与 ${left} 对齐请手动确认：DROP TABLE ${target};`
      );
    } else {
      for (const column of diff.columns) {
        if (column.change === 'added' && column.leftType) {
          migrationSql.push(
            `ALTER TABLE ${target} ADD COLUMN ${quoteId(column.name, style)} ${column.leftType};`
          );
        } else if (column.change === 'removed') {
          migrationSql.push(
            `-- ${diff.name}.${column.name} 仅在 ${right} 中存在，可选：ALTER TABLE ${target} DROP COLUMN ${quoteId(
              column.name,
              style
            )};`
          );
        } else if (column.change === 'changed') {
          migrationSql.push(
            `ALTER TABLE ${target} ALTER COLUMN ${quoteId(column.name, style)} TYPE ${
              column.leftType
            }; -- 当前 ${column.rightType}`
          );
        }
      }
      if (diff.indexDiff.length) {
        migrationSql.push(`-- ${diff.name} 索引差异：${diff.indexDiff.join('；')}`);
      }
    }
  }

  return {
    left,
    right,
    tables,
    migrationSql,
    summary,
    truncated: names.size > LIMIT || undefined
  };
}

/** 对比数据库元数据与离线字典，列出缺失表、缺失字段与类型冲突。 */
async function computeDictionaryDiff(
  sessionId: string,
  adapter: DbAdapter,
  schema: string
): Promise<DictionaryDiff> {
  if (!isDictionaryReady()) throw new Error('请先导入离线数据字典');
  const entry = await loadSchemaTables(sessionId, adapter, schema);
  const tables = entry.tables.filter((table) => table.kind !== 'keygroup');
  const LIMIT = 2000;
  const slice = tables.slice(0, LIMIT);
  const missingTables: string[] = [];
  const missingColumns: DictionaryDiff['missingColumns'] = [];
  const typeMismatches: DictionaryDiff['typeMismatches'] = [];
  await mapLimit(slice, 6, async (table) => {
    const meta = lookupDictionaryTable(table.name);
    if (!meta) {
      missingTables.push(table.name);
      return;
    }
    const dictionaryColumns = getDictionaryColumns(meta.table);
    const dictionaryMap = new Map(
      dictionaryColumns.map((column) => [column.name.toLowerCase(), column])
    );
    const dbColumns = await loadTableColumns(sessionId, adapter, schema, table.name);
    for (const column of dbColumns) {
      const dictionary = dictionaryMap.get(column.name.toLowerCase());
      if (!dictionary) {
        if (missingColumns.length < 3000) {
          missingColumns.push({ table: table.name, column: column.name, dataType: column.dataType });
        }
        continue;
      }
      // 字典中的类型可能是中文描述或业务类型，只在两侧都像 SQL 类型时才比较，避免误报。
      const dictionaryType = dictionary.dataType || '';
      const sqlTypeLike =
        /^[a-z0-9_ ()[\],.]+$/i.test(dictionaryType) && !/[\u4e00-\u9fa5]/.test(dictionaryType);
      if (
        dictionaryType &&
        sqlTypeLike &&
        normalizeTypeName(dictionaryType) !== normalizeTypeName(column.dataType) &&
        typeMismatches.length < 1000
      ) {
        typeMismatches.push({
          table: table.name,
          column: column.name,
          dbType: column.dataType,
          dictType: dictionaryType
        });
      }
    }
  });
  const dbNames = new Set(tables.map((table) => table.name.toLowerCase()));
  const dictionaryTables = listDictionaryTables();
  const extraDictionaryTables = dictionaryTables
    .filter((name) => !dbNames.has(name.toLowerCase()))
    .slice(0, 500);
  return {
    schema,
    tablesInDb: tables.length,
    tablesInDictionary: dictionaryTables.length,
    missingTables: missingTables.slice(0, 1000),
    missingColumns,
    extraDictionaryTables,
    typeMismatches,
    truncated: tables.length > LIMIT || undefined
  };
}

function csvCell(value: CellValue): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * 分页读取表数据并流式写入文件，避免一次性把大表读进内存。
 * CSV 逐行写，JSON 逐对象写，均按 1000 行一批。
 */
async function writeTableExport(
  adapter: DbAdapter,
  schema: string,
  table: string,
  format: 'csv' | 'json',
  options: PreviewOptions | undefined,
  filePath: string,
  onProgress: (progress: TableExportProgress) => void
): Promise<TableExportResult> {
  const pageSize = 1000;
  const handle = await fs.open(filePath, 'w');
  let columns: string[] = [];
  let page = 1;
  let rowsWritten = 0;
  try {
    await handle.write(format === 'csv' ? '\uFEFF' : '[\n');
    for (;;) {
      const data = await adapter.preview(schema, table, page, pageSize, options);
      if (!columns.length) {
        columns = data.columns;
        if (format === 'csv') {
          await handle.write(columns.map((column) => csvCell(column)).join(',') + '\r\n');
        }
      }
      if (!data.rows.length) break;
      if (format === 'csv') {
        const lines = data.rows.map((row) => row.map((cell) => csvCell(cell)).join(','));
        await handle.write(lines.join('\r\n') + '\r\n');
      } else {
        const objects = data.rows.map((row) => {
          const item: Record<string, CellValue> = {};
          columns.forEach((column, index) => {
            item[column] = row[index] ?? null;
          });
          return JSON.stringify(item);
        });
        for (const [index, text] of objects.entries()) {
          await handle.write(`${rowsWritten === 0 && index === 0 ? '  ' : ',\n  '}${text}`);
        }
      }
      rowsWritten += data.rows.length;
      onProgress({ rows: rowsWritten, total: data.total });
      if (data.rows.length < pageSize) break;
      if (data.total !== undefined && rowsWritten >= data.total) break;
      page += 1;
      // 防御性上限，避免异常数据导致无限分页
      if (page > 100_000) break;
    }
    if (format === 'json') await handle.write('\n]\n');
  } finally {
    await handle.close();
  }
  return { path: filePath, rows: rowsWritten, format };
}

export function registerIpcHandlers() {
  ipcMain.handle(IPC.connectionsList, () => listConnections());

  ipcMain.handle(IPC.connectionsSave, (_e, input: ConnectionInput) => {
    try {
      return saveConnection(input);
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.connectionsDelete, (_e, id: string) => {
    deleteConnection(id);
    return true;
  });

  ipcMain.handle(IPC.connectionsDuplicate, (_e, id: string) => {
    try {
      return duplicateConnection(id);
    } catch (error) {
      fail(error);
    }
  });

  /** 将常见连接错误翻译成可操作的中文提示，并保留原始信息便于排查。 */
  function describeConnectionError(error: unknown, input: ConnectionInput): string {
    const raw = error instanceof Error ? error.message : String(error);
    const target = `${input.host || input.filePath || ''}${input.port ? `:${input.port}` : ''}`;
    if (/ECONNREFUSED/i.test(raw)) {
      return `无法连接到 ${target}，请确认数据库已启动、地址与端口正确（${raw}）`;
    }
    if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(raw)) {
      return `找不到主机 ${input.host || target}，请检查地址或网络（${raw}）`;
    }
    if (/ETIMEDOUT|timeout/i.test(raw)) {
      return `连接 ${target} 超时，请检查网络、防火墙或端口（${raw}）`;
    }
    if (/access denied|authentication|password|28P01/i.test(raw)) {
      return `认证失败，请检查用户名与密码（${raw}）`;
    }
    if (/unknown database|does not exist|3D000/i.test(raw)) {
      return `数据库不存在，请检查库名（${raw}）`;
    }
    return raw;
  }

  ipcMain.handle(IPC.connectionsTest, async (_e, input: ConnectionInput): Promise<TestResult> => {
    let adapter: DbAdapter | null = null;
    let tunnel: SshTunnel | null = null;
    try {
      let password = input.password || '';
      if (!password && input.id) {
        try {
          password = getConnectionSecret(input.id).password;
        } catch {
          password = '';
        }
      }
      if (input.options?.sshHost) {
        tunnel = await openSshTunnel(input);
      }
      const target = tunnel ? { ...input, host: tunnel.host, port: tunnel.port } : input;
      adapter = createAdapter(target, password);
      const version = await adapter.connect();
      return { ok: true, message: `连接成功：${version}`, version };
    } catch (error) {
      return {
        ok: false,
        message: describeConnectionError(error, input)
      };
    } finally {
      await adapter?.close().catch(() => undefined);
      tunnel?.close();
    }
  });

  ipcMain.handle(IPC.sessionOpen, async (_e, connectionId: string): Promise<SessionInfo> => {
    let tunnel: SshTunnel | null = null;
    try {
      const { config, password } = getConnectionSecret(connectionId);
      if (config.options?.sshHost) {
        tunnel = await openSshTunnel(config);
      }
      const target = tunnel ? { ...config, host: tunnel.host, port: tunnel.port } : config;
      const adapter = createAdapter(target, password);
      const version = await adapter.connect();
      const sessionId = randomUUID();
      const info: SessionInfo = {
        sessionId,
        connectionId,
        name: config.name,
        type: config.type,
        serverVersion: version,
        database: config.database,
        readOnly: Boolean(config.readOnly)
      };
      sessions.set(sessionId, { adapter, info, readOnly: Boolean(config.readOnly), tunnel: tunnel || undefined });
      touchConnection(connectionId);
      return info;
    } catch (error) {
      tunnel?.close();
      fail(error);
    }
  });

  ipcMain.handle(IPC.sessionClose, async (_e, sessionId: string) => {
    const session = sessions.get(sessionId);
    if (session) {
      await session.adapter.close().catch(() => undefined);
      session.tunnel?.close();
      sessions.delete(sessionId);
    }
    for (const key of [...columnIndexCache.keys()]) {
      if (key.startsWith(`${sessionId}:`)) columnIndexCache.delete(key);
    }
    for (const key of [...schemaTableCache.keys()]) {
      if (key.startsWith(`${sessionId}:`)) schemaTableCache.delete(key);
    }
    for (const key of [...tableColumnsCache.keys()]) {
      if (key.startsWith(`${sessionId}:`)) tableColumnsCache.delete(key);
    }
    for (const key of [...schemaFkCache.keys()]) {
      if (key.startsWith(`${sessionId}:`)) schemaFkCache.delete(key);
    }
    for (const key of [...schemaMetaCache.keys()]) {
      if (key.startsWith(`${sessionId}:`)) schemaMetaCache.delete(key);
    }
    return true;
  });

  ipcMain.handle(IPC.dbSchemas, async (_e, sessionId: string) => {
    try {
      return await adapterOf(sessionId).listSchemas();
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(
    IPC.dbStats,
    async (_e, sessionId: string, schema: string): Promise<DatabaseStats> => {
      const session = sessions.get(sessionId);
      if (!session) throw new Error('会话已失效，请重新连接数据库');
      try {
        return await collectDatabaseStats(sessionId, session.info.type, schema);
      } catch (error) {
        return {
          schema,
          type: session.info.type,
          generatedAt: Date.now(),
          tables: [],
          totals: { tables: 0, rows: null, dataBytes: null, indexBytes: null, totalBytes: null },
          note: `读取统计信息失败：${error instanceof Error ? error.message : String(error)}`
        };
      }
    }
  );

  ipcMain.handle(
    IPC.dbTables,
    async (_e, sessionId: string, schema: string, refresh?: boolean) => {
      try {
        const adapter = adapterOf(sessionId);
        if (refresh) {
          for (const key of [...tableColumnsCache.keys()]) {
            if (key.startsWith(`${sessionId}:${schema}:`)) tableColumnsCache.delete(key);
          }
          schemaFkCache.delete(`${sessionId}:${schema}`);
        }
        const entry = await loadSchemaTables(sessionId, adapter, schema, Boolean(refresh));
        return overlaidTables(entry);
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbTablesPage,
    async (
      _e,
      sessionId: string,
      schema: string,
      options?: { offset?: number; limit?: number; keyword?: string; refresh?: boolean }
    ): Promise<TablePage> => {
      try {
        const adapter = adapterOf(sessionId);
        if (options?.refresh) {
          for (const key of [...tableColumnsCache.keys()]) {
            if (key.startsWith(`${sessionId}:${schema}:`)) tableColumnsCache.delete(key);
          }
          schemaFkCache.delete(`${sessionId}:${schema}`);
        }
        const entry = await loadSchemaTables(
          sessionId,
          adapter,
          schema,
          Boolean(options?.refresh)
        );
        const offset = Math.max(0, Math.floor(Number(options?.offset) || 0));
        const limit = Math.max(1, Math.min(2000, Math.floor(Number(options?.limit) || 400)));
        const keyword = String(options?.keyword || '').trim().toLowerCase();
        let matched = entry.tables;
        if (keyword) {
          matched = [];
          const dictReady = isDictionaryReady();
          for (const table of entry.tables) {
            let hit =
              table.name.toLowerCase().includes(keyword) ||
              (table.comment || '').toLowerCase().includes(keyword);
            if (!hit && dictReady) {
              const info = lookupDictionaryTable(table.name);
              hit = Boolean(
                (info?.displayName && info.displayName.toLowerCase().includes(keyword)) ||
                  (info?.comment && info.comment.toLowerCase().includes(keyword))
              );
            }
            if (hit) matched.push(table);
          }
        }
        const total = matched.length;
        const slice = matched.slice(offset, offset + limit);
        const dictReady = isDictionaryReady();
        return {
          tables: dictReady ? slice.map(overlayTableInfo) : slice,
          total,
          offset,
          limit,
          hasMore: offset + slice.length < total
        };
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbTableSearch,
    async (_e, sessionId: string, schema: string, keyword: string, limit?: number) => {
      try {
        const kw = String(keyword || '').trim().toLowerCase();
        if (!kw) return [] as TableInfo[];
        const adapter = adapterOf(sessionId);
        const entry = await loadSchemaTables(sessionId, adapter, schema);
        const max = Math.max(1, Math.min(50, Math.floor(Number(limit) || 8)));
        const result: TableInfo[] = [];
        for (const table of entry.tables) {
          if (result.length >= max) break;
          if (table.name.toLowerCase().includes(kw)) {
            result.push(isDictionaryReady() ? overlayTableInfo(table) : table);
            continue;
          }
          if (!isDictionaryReady()) continue;
          const info = lookupDictionaryTable(table.name);
          if (info?.displayName && info.displayName.toLowerCase().includes(kw)) {
            result.push(overlayTableInfo(table));
          }
        }
        return result;
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(IPC.dbColumns, async (_e, sessionId: string, schema: string, table: string) => {
    try {
      const columns = await adapterOf(sessionId).listColumns(schema, table);
      return isDictionaryReady() ? overlayColumns(table, columns) : columns;
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.dbIndexes, async (_e, sessionId: string, schema: string, table: string) => {
    try {
      return await adapterOf(sessionId).listIndexes(schema, table);
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.dbForeignKeys, async (_e, sessionId: string, schema: string) => {
    try {
      return await loadSchemaForeignKeys(sessionId, adapterOf(sessionId), schema);
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.dbDdl, async (_e, sessionId: string, schema: string, table: string) => {
    try {
      return await adapterOf(sessionId).getDDL(schema, table);
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(
    IPC.dbPreview,
    async (
      _e,
      sessionId: string,
      schema: string,
      table: string,
      page: number,
      pageSize: number,
      options?: PreviewOptions
    ) => {
      try {
        return await adapterOf(sessionId).preview(schema, table, page, pageSize, options);
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbExportTable,
    async (
      event,
      sessionId: string,
      schema: string,
      table: string,
      format: 'csv' | 'json',
      options?: PreviewOptions
    ): Promise<TableExportResult | null> => {
      try {
        const adapter = adapterOf(sessionId);
        const win = BrowserWindow.fromWebContents(event.sender);
        const ext = format === 'json' ? 'json' : 'csv';
        const saveOptions = {
          title: `导出 ${table} 全部数据`,
          defaultPath: `${table}.${ext}`,
          filters: [{ name: ext === 'csv' ? 'CSV 文件' : 'JSON 文件', extensions: [ext] }]
        };
        const result = win
          ? await dialog.showSaveDialog(win, saveOptions)
          : await dialog.showSaveDialog(saveOptions);
        if (result.canceled || !result.filePath) return null;
        const sender = event.sender;
        return await writeTableExport(
          adapter,
          schema,
          table,
          format,
          options,
          result.filePath,
          (progress) => {
            if (!sender.isDestroyed()) sender.send(IPC.dbExportProgress, progress);
          }
        );
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbUpdateCell,
    async (_e, sessionId: string, request: UpdateCellRequest): Promise<MutationResult> => {
      try {
        const session = assertWritable(sessionId);
        const adapter = adapterOf(sessionId);
        if (!adapter.updateCell) throw new Error('当前数据库类型暂不支持在线编辑');
        const result = await adapter.updateCell(request);
        tableColumnsCache.delete(`${sessionId}:${request.schema}:${request.table}`);
        recordAudit({
          connectionId: session.info.connectionId,
          connectionName: session.info.name,
          action: 'update',
          target: `${request.schema}.${request.table}`,
          affectedRows: result.affectedRows
        });
        return result;
      } catch (error) {
        const session = sessions.get(sessionId);
        if (session) {
          recordAudit({
            connectionId: session.info.connectionId,
            connectionName: session.info.name,
            action: 'update',
            target: `${request.schema}.${request.table}`,
            error: error instanceof Error ? error.message : String(error)
          });
        }
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbInsertRow,
    async (_e, sessionId: string, request: InsertRowRequest): Promise<MutationResult> => {
      try {
        const session = assertWritable(sessionId);
        const adapter = adapterOf(sessionId);
        if (!adapter.insertRow) throw new Error('当前数据库类型暂不支持在线编辑');
        const result = await adapter.insertRow(request);
        tableColumnsCache.delete(`${sessionId}:${request.schema}:${request.table}`);
        recordAudit({
          connectionId: session.info.connectionId,
          connectionName: session.info.name,
          action: 'insert',
          target: `${request.schema}.${request.table}`,
          affectedRows: result.affectedRows
        });
        return result;
      } catch (error) {
        const session = sessions.get(sessionId);
        if (session) {
          recordAudit({
            connectionId: session.info.connectionId,
            connectionName: session.info.name,
            action: 'insert',
            target: `${request.schema}.${request.table}`,
            error: error instanceof Error ? error.message : String(error)
          });
        }
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbDeleteRow,
    async (_e, sessionId: string, request: DeleteRowRequest): Promise<MutationResult> => {
      try {
        const session = assertWritable(sessionId);
        const adapter = adapterOf(sessionId);
        if (!adapter.deleteRow) throw new Error('当前数据库类型暂不支持在线编辑');
        const result = await adapter.deleteRow(request);
        tableColumnsCache.delete(`${sessionId}:${request.schema}:${request.table}`);
        recordAudit({
          connectionId: session.info.connectionId,
          connectionName: session.info.name,
          action: 'delete',
          target: `${request.schema}.${request.table}`,
          affectedRows: result.affectedRows
        });
        return result;
      } catch (error) {
        const session = sessions.get(sessionId);
        if (session) {
          recordAudit({
            connectionId: session.info.connectionId,
            connectionName: session.info.name,
            action: 'delete',
            target: `${request.schema}.${request.table}`,
            error: error instanceof Error ? error.message : String(error)
          });
        }
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbQuery,
    async (_e, sessionId: string, sql: string, options?: QueryRunOptions): Promise<QueryResult> => {
      const session = sessions.get(sessionId);
      const started = Date.now();
      try {
        // 只读连接只允许单条只读语句，主进程兜底拦截写 SQL。
        const statement = session?.readOnly ? assertReadonlySql(sql, '只读连接') : sql;
        const adapter = adapterOf(sessionId);
        const result = await runWithCancel(
          sessionId,
          adapter,
          adapter.query(statement),
          options?.timeoutMs
        );
        if (session) {
          try {
            recordQueryHistory({
              sql: statement,
              connectionId: session.info.connectionId,
              connectionName: session.info.name,
              type: session.info.type,
              schema: session.info.database,
              executedAt: Date.now(),
              elapsedMs: result.elapsedMs ?? Date.now() - started,
              rowCount: result.rows?.length
            });
          } catch {
            // 历史记录失败不影响查询结果
          }
          if (/^\s*(insert|update|delete|drop|alter|truncate|create|replace|merge|grant|revoke)\b/i.test(statement.trim())) {
            try {
              recordAudit({
                connectionId: session.info.connectionId,
                connectionName: session.info.name,
                action: 'query',
                sql: statement,
                affectedRows: result.affectedRows
              });
            } catch {
              // 审计失败不影响查询
            }
          }
        }
        return result;
      } catch (error) {
        if (session) {
          try {
            const message = error instanceof Error ? error.message || error.name : String(error);
            recordQueryHistory({
              sql,
              connectionId: session.info.connectionId,
              connectionName: session.info.name,
              type: session.info.type,
              schema: session.info.database,
              executedAt: Date.now(),
              elapsedMs: Date.now() - started,
              error: message.slice(0, 900)
            });
            if (/^\s*(insert|update|delete|drop|alter|truncate|create|replace|merge|grant|revoke)\b/i.test(sql.trim())) {
              recordAudit({
                connectionId: session.info.connectionId,
                connectionName: session.info.name,
                action: 'query',
                sql,
                error: message.slice(0, 900)
              });
            }
          } catch {
            // 历史记录失败不影响错误返回
          }
        }
        fail(error);
      }
    }
  );

  ipcMain.handle(IPC.dbCancelQuery, async (_e, sessionId: string): Promise<boolean> => {
    const entry = activeQueries.get(sessionId);
    if (!entry) return false;
    const supported = typeof entry.adapter.cancelQuery === 'function';
    const applied = supported
      ? await entry.adapter.cancelQuery!().catch(() => false)
      : false;
    entry.cancel(
      new Error(
        applied || supported
          ? '查询已取消'
          : '已停止等待；当前数据库不支持取消，查询可能仍在后台执行'
      )
    );
    return supported;
  });

  ipcMain.handle(
    IPC.dbAiQuery,
    async (_e, sessionId: string, request: AiQueryRequest): Promise<AiQueryResult> => {
      try {
        const session = sessions.get(sessionId);
        if (!session) throw new Error('会话不存在，请重新连接数据库');
        if (!RELATIONAL_TYPES.has(session.info.type)) {
          throw new Error('AI 只读执行仅支持关系型数据库');
        }
        const sqlText = assertReadonlySql(request.sql || '');
        const maxRows = Math.min(Math.max(request.maxRows ?? 50, 1), 200);
        const timeoutMs = Math.min(Math.max(request.timeoutMs ?? 20000, 1000), 60000);
        const adapter = adapterOf(sessionId);
        const result = await runWithCancel(sessionId, adapter, adapter.query(sqlText), timeoutMs);
        const rows = result.rows.slice(0, maxRows);
        return {
          columns: result.columns,
          rows,
          rowCount: result.rows.length,
          truncated: result.rows.length > maxRows,
          elapsedMs: result.elapsedMs ?? 0
        };
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbImportRows,
    async (event, sessionId: string, request: ImportRowsRequest): Promise<ImportRowsResult> => {
      const result: ImportRowsResult = { inserted: 0, deleted: 0, skipped: 0, errors: [] };
      try {
        const session = assertWritable(sessionId);
        if (!RELATIONAL_TYPES.has(session.info.type)) {
          throw new Error('仅关系型数据库支持数据导入');
        }
        const adapter = adapterOf(sessionId);
        if (!adapter.insertRows || !adapter.deleteRow) {
          throw new Error('当前数据库类型暂不支持导入');
        }
        const rows = Array.isArray(request.rows) ? request.rows : [];
        if (!rows.length) throw new Error('没有可导入的数据');
        if (rows.length > 20000) throw new Error('单次最多导入 20000 行，请拆分文件后重试');
        const mode = request.mode === 'replace' || request.mode === 'upsert' ? request.mode : 'append';
        const table = qualified(request.schema, request.table, quoteStyleFor(session.info.type));
        const sendProgress = (done: number) => {
          if (!event.sender.isDestroyed()) {
            const payload: ImportProgress = { done, total: rows.length };
            event.sender.send(IPC.dbImportProgress, payload);
          }
        };

        if (mode === 'replace') {
          const cleared = await adapter.query(`DELETE FROM ${table}`);
          result.deleted = cleared.affectedRows ?? 0;
        }

        if (mode === 'upsert') {
          const columns = await adapter.listColumns(request.schema, request.table);
          const keys = columns.filter((column) => column.primaryKey).map((column) => column.name);
          if (keys.length) {
            for (let index = 0; index < rows.length; index += 1) {
              if (index % 50 === 0) sendProgress(index);
              const row = rows[index] || {};
              const key: Record<string, CellValue> = {};
              let complete = true;
              for (const name of keys) {
                const value = Object.entries(row).find(
                  ([column]) => column.toLowerCase() === name.toLowerCase()
                )?.[1];
                if (value === undefined || value === null || value === '') {
                  complete = false;
                  break;
                }
                key[name] = value;
              }
              if (!complete) continue;
              const removed = await adapter.deleteRow({ schema: request.schema, table: request.table, key });
              result.deleted += removed.affectedRows || 0;
            }
          }
        }

        const inserted = await adapter.insertRows({ ...request, mode });
        result.inserted = inserted.affectedRows || 0;
        sendProgress(rows.length);
        recordAudit({
          connectionId: session.info.connectionId,
          connectionName: session.info.name,
          action: 'import',
          target: `${request.schema}.${request.table}`,
          affectedRows: result.inserted
        });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message || error.name : String(error);
        result.errors.push({ row: result.inserted + 1, message });
        const session = sessions.get(sessionId);
        if (session) {
          recordAudit({
            connectionId: session.info.connectionId,
            connectionName: session.info.name,
            action: 'import',
            target: `${request.schema}.${request.table}`,
            error: message
          });
        }
        return result;
      }
    }
  );

  ipcMain.handle(IPC.queryHistoryList, (_e, connectionId?: string) =>
    listQueryHistory(connectionId)
  );

  ipcMain.handle(IPC.queryHistoryToggleFavorite, (_e, id: string) =>
    toggleQueryHistoryFavorite(id)
  );

  ipcMain.handle(IPC.queryHistoryDelete, (_e, id: string) => deleteQueryHistory(id));

  ipcMain.handle(IPC.queryHistoryClear, (_e, connectionId?: string) =>
    clearQueryHistory(connectionId)
  );

  ipcMain.handle(IPC.auditList, (_e, connectionId?: string) => listAudit(connectionId));

  ipcMain.handle(IPC.auditClear, () => clearAudit());

  ipcMain.handle(IPC.connectionsExportSecure, () => exportConnectionsWithSecrets());

  ipcMain.handle(IPC.connectionsImport, (_e, list: ConnectionInput[]) =>
    importConnectionBundle(Array.isArray(list) ? list : [])
  );

  ipcMain.handle(
    IPC.dbSchemaSnapshot,
    async (
      _e,
      sessionId: string,
      schema: string,
      focus?: string
    ): Promise<SchemaSnapshot> => {
      try {
        const adapter = adapterOf(sessionId);
        const entry = await loadSchemaTables(sessionId, adapter, schema);
        const allTables = entry.tables.filter((t) => t.kind !== 'keygroup');
        const totalTables = allTables.length;
        const fks = await loadSchemaForeignKeys(sessionId, adapter, schema);

        // 聚焦某张表时，把它与外键/字典引用相邻的表排到前面，再补足到 80 张。
        const focusTable = focus
          ? allTables.find((table) => table.name === focus) ||
            allTables.find((table) => table.name.toLowerCase() === focus.toLowerCase())
          : undefined;
        let ordered = allTables;
        if (focusTable) {
          const related = new Set<string>([focusTable.name]);
          for (const fk of fks) {
            if (fk.fromTable === focusTable.name) related.add(fk.toTable);
            else if (fk.toTable === focusTable.name) related.add(fk.fromTable);
          }
          const byName = entry.byName;
          const focusRaw = await loadTableColumns(sessionId, adapter, schema, focusTable.name);
          const focusColumns = isDictionaryReady()
            ? overlayColumns(focusTable.name, focusRaw)
            : focusRaw;
          for (const column of focusColumns) {
            if (column.referenceTable) {
              const ref = byName.get(column.referenceTable.toLowerCase());
              if (ref) related.add(ref.name);
            }
            const match = /^(.+)_id$/i.exec(column.name);
            if (!match) continue;
            const base = match[1].toLowerCase();
            for (const candidate of [
              base,
              `${base}s`,
              `${base}es`,
              base.replace(/s$/, ''),
              base.replace(/ies$/, 'y')
            ]) {
              const hit = byName.get(candidate);
              if (hit) {
                related.add(hit.name);
                break;
              }
            }
          }
          ordered = [
            ...allTables.filter((table) => related.has(table.name)),
            ...allTables.filter((table) => !related.has(table.name))
          ];
        }

        const tables = ordered.slice(0, 80);
        const entries = await mapLimit(tables, 5, async (table) => {
          const rawColumns = await loadTableColumns(sessionId, adapter, schema, table.name);
          const columns = isDictionaryReady() ? overlayColumns(table.name, rawColumns) : rawColumns;
          return {
            table: isDictionaryReady() ? overlayTableInfo(table) : table,
            columns,
            indexes: [],
            foreignKeys: fks.filter((fk) => fk.fromTable === table.name)
          };
        });
        if (isDictionaryReady()) {
          const suggestions = inferForeignKeys(
            entries.map((entry) => ({ table: entry.table.name, columns: entry.columns }))
          );
          const existing = new Set<string>();
          for (const entry of entries) {
            for (const fk of entry.foreignKeys) {
              existing.add(
                `${fk.fromTable}|${[...fk.fromColumns].sort().join(',')}|${fk.toTable}`
              );
            }
          }
          const bySource = new Map<string, typeof suggestions>();
          for (const suggestion of suggestions) {
            const key = `${suggestion.fromTable}|${[...suggestion.fromColumns].sort().join(',')}|${suggestion.toTable}`;
            if (existing.has(key)) continue;
            const list = bySource.get(suggestion.fromTable) || [];
            list.push(suggestion);
            bySource.set(suggestion.fromTable, list);
          }
          for (const entry of entries) {
            entry.foreignKeys = [...entry.foreignKeys, ...(bySource.get(entry.table.name) || [])];
          }
        }
        return {
          schema,
          tables: entries,
          truncated: totalTables > tables.length,
          totalTables
        };
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbHealth,
    async (_e, sessionId: string, schema: string): Promise<SchemaHealth> => {
      try {
        const adapter = adapterOf(sessionId);
        const entry = await loadSchemaTables(sessionId, adapter, schema);
        const allTables = entry.tables.filter((t) => t.kind !== 'keygroup');
        const totalTables = allTables.length;
        const tables = allTables.slice(0, 80);
        const fks = await loadSchemaForeignKeys(sessionId, adapter, schema);
        const tableNames = new Set(allTables.map((table) => table.name.toLowerCase()));
        const entries = await mapLimit(tables, 4, (table) =>
          computeTableHealth(sessionId, adapter, schema, table, fks, true, tableNames)
        );
        return {
          schema,
          tables: entries,
          summary: summarizeHealth(entries),
          truncated: totalTables > tables.length,
          totalTables
        };
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbHealthScan,
    async (event, sessionId: string, schema: string, scanId: string): Promise<SchemaHealth> => {
      const job = { cancelRequested: false };
      healthScanJobs.set(scanId, job);
      const sender = event.sender;
      const emit = (progress: HealthScanProgress) => {
        if (!sender.isDestroyed()) sender.send(IPC.dbHealthProgress, progress);
      };
      try {
        const adapter = adapterOf(sessionId);
        const entry = await loadSchemaTables(sessionId, adapter, schema);
        const allTables = entry.tables.filter((t) => t.kind !== 'keygroup');
        const total = allTables.length;
        emit({ scanId, phase: 'preparing', processed: 0, total });
        const fks = await loadSchemaForeignKeys(sessionId, adapter, schema);
        const tableNames = new Set(allTables.map((table) => table.name.toLowerCase()));
        // 表数量过大时跳过逐表行数探测，避免几十万次 preview 拖垮数据库。
        const probeRows = total <= 2000;
        // 明细过多时只保留有问题的表，统计计数仍按全量累加，避免占用大量内存。
        const LIST_LIMIT = 5000;
        const collectAll = total <= LIST_LIMIT;
        const entries: TableHealth[] = [];
        const summary = {
          total: 0,
          healthy: 0,
          empty: 0,
          noPrimaryKey: 0,
          noIndex: 0,
          duplicateIndex: 0,
          orphanForeignKey: 0,
          longText: 0,
          noComment: 0,
          dictionary: 0
        };
        const batchSize = 12;
        for (let index = 0; index < total; index += batchSize) {
          if (job.cancelRequested) break;
          const slice = allTables.slice(index, index + batchSize);
          const batch = await mapLimit(slice, 4, (table) =>
            computeTableHealth(sessionId, adapter, schema, table, fks, probeRows, tableNames)
          );
          for (const item of batch) {
            summary.total += 1;
            if (!item.issues.length) summary.healthy += 1;
            if (item.issues.includes('empty')) summary.empty += 1;
            if (item.issues.includes('no-primary-key')) summary.noPrimaryKey += 1;
            if (item.issues.includes('no-index')) summary.noIndex += 1;
            if (item.issues.includes('duplicate-index')) summary.duplicateIndex += 1;
            if (item.issues.includes('orphan-foreign-key')) summary.orphanForeignKey += 1;
            if (item.issues.includes('long-text')) summary.longText += 1;
            if (item.issues.includes('no-comment')) summary.noComment += 1;
            if (item.table.dictionary) summary.dictionary += 1;
            if (collectAll || item.issues.length) {
              if (entries.length < LIST_LIMIT) entries.push(item);
            }
          }
          emit({
            scanId,
            phase: 'scanning',
            processed: summary.total,
            total,
            table: slice[slice.length - 1]?.name
          });
          // 让出事件循环，保证进度事件和取消请求能及时送达。
          await new Promise((resolve) => setImmediate(resolve));
        }
        const cancelled = job.cancelRequested;
        emit({
          scanId,
          phase: cancelled ? 'cancelled' : 'done',
          processed: summary.total,
          total
        });
        return {
          schema,
          tables: entries,
          summary,
          truncated: false,
          totalTables: total,
          full: cancelled ? undefined : true,
          omitted: summary.total > entries.length ? summary.total - entries.length : undefined,
          cancelled: cancelled || undefined
        };
      } catch (error) {
        fail(error);
      } finally {
        healthScanJobs.delete(scanId);
      }
    }
  );

  ipcMain.handle(IPC.dbHealthCancel, (_e, scanId: string) => {
    const job = healthScanJobs.get(scanId);
    if (!job) return false;
    job.cancelRequested = true;
    return true;
  });

  ipcMain.handle(
    IPC.dbColumnSearch,
    async (_e, sessionId: string, schema: string, keyword: string): Promise<ColumnSearchHit[]> => {
      try {
        const kw = String(keyword || '').trim().toLowerCase();
        if (kw.length < 2) return [];
        const adapter = adapterOf(sessionId);
        const entries = await loadColumnIndex(sessionId, adapter, schema);
        const hits: ColumnSearchHit[] = [];
        const seen = new Set<string>();
        const push = (hit: ColumnSearchHit) => {
          if (hits.length >= 200) return;
          const key = `${hit.table.toLowerCase()}|${hit.column.toLowerCase()}`;
          if (seen.has(key)) return;
          seen.add(key);
          hits.push(hit);
        };
        // 先收集当前已索引表的命中（保留前 120 个，给字典全量检索留出空间）。
        for (const entry of entries) {
          if (hits.length >= 120) break;
          for (const column of entry.columns) {
            if (hits.length >= 120) break;
            const haystack = `${column.name} ${column.displayName || ''} ${column.comment || ''}`.toLowerCase();
            if (!haystack.includes(kw)) continue;
            push({
              schema,
              table: entry.table.name,
              tableKind: entry.table.kind,
              column: column.name,
              dataType: column.dataType,
              comment: column.comment,
              dictionary: column.dictionary
            });
          }
        }
        // 再补充全量字典检索结果，映射回当前 Schema 中真实存在的表。
        if (isDictionaryReady() && hits.length < 200) {
          const entry = await loadSchemaTables(sessionId, adapter, schema);
          for (const dictHit of searchDictionaryColumns(kw, 400)) {
            if (hits.length >= 200) break;
            const table = entry.byName.get(dictHit.table.toLowerCase());
            if (!table) continue;
            push({
              schema,
              table: table.name,
              tableKind: table.kind,
              column: dictHit.column,
              dataType: dictHit.dataType || '',
              comment: dictHit.comment,
              dictionary: true
            });
          }
        }
        return hits;
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dbRelationSuggestions,
    async (_e, sessionId: string, schema: string, table: string) => {
      try {
        if (!isDictionaryReady()) return [];
        const adapter = adapterOf(sessionId);
        const rawColumns = await loadTableColumns(sessionId, adapter, schema, table);
        const columns = overlayColumns(table, rawColumns);
        const entry = await loadSchemaTables(sessionId, adapter, schema);
        return suggestRelationsForTable(table, columns, new Set(entry.byName.keys()));
      } catch {
        return [];
      }
    }
  );

  ipcMain.handle(
    IPC.dbSchemaCompare,
    async (_e, sessionId: string, left: string, right: string): Promise<SchemaCompareResult> => {
      try {
        if (!left || !right) throw new Error('请选择要对比的两个 Schema');
        if (left === right) throw new Error('请选择不同的 Schema 进行对比');
        return await compareSchemas(sessionId, adapterOf(sessionId), left, right);
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(
    IPC.dictDiff,
    async (_e, sessionId: string, schema: string): Promise<DictionaryDiff> => {
      try {
        return await computeDictionaryDiff(sessionId, adapterOf(sessionId), schema);
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(IPC.settingsGet, () => getSettings());

  ipcMain.handle(IPC.settingsSave, (_e, settings: AppSettings) => {
    try {
      return saveSettings(settings);
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.workspacesList, () => listWorkspaces());

  ipcMain.handle(IPC.workspacesSave, (_e, workspace: Workspace) => saveWorkspace(workspace));

  ipcMain.handle(IPC.workspacesDelete, (_e, id: string) => {
    deleteWorkspace(id);
    return true;
  });

  ipcMain.handle(IPC.demoEnsure, async () => {
    try {
      const file = await ensureDemoDatabase(app.getPath('userData'));
      const config = buildDemoConnection(file);
      const saved = ensureDemoConnection(config);
      return { connection: saved, id: DEMO_CONNECTION_ID };
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.dialogPickFile, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: '选择 SQLite 数据库文件',
      properties: ['openFile'] as const,
      filters: [
        { name: 'SQLite 数据库', extensions: ['db', 'sqlite', 'sqlite3', 'db3'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    };
    const result = win
      ? await dialog.showOpenDialog(win, { ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog({ ...options, properties: [...options.properties] });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle(IPC.dictStatus, () => getDictionaryStatus());

  ipcMain.handle(
    IPC.dictTables,
    (
      _e,
      options?: { keyword?: string; offset?: number; limit?: number }
    ): DictionaryTablePage => browseDictionaryTables(options)
  );

  ipcMain.handle(
    IPC.dictTableDetail,
    (_e, table: string): DictionaryTableDetail | null => getDictionaryTableDetail(table)
  );

  ipcMain.handle(
    IPC.dictPreview,
    async (event): Promise<DictionaryPreview | null> => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        title: '选择离线数据字典文件（预览列映射）',
        properties: ['openFile'] as const,
        filters: [
          { name: '数据字典（ZIP / Excel / CSV / JSON）', extensions: ['zip', 'xlsx', 'csv', 'json'] }
        ]
      };
      const result = win
        ? await dialog.showOpenDialog(win, { ...options, properties: [...options.properties] })
        : await dialog.showOpenDialog({ ...options, properties: [...options.properties] });
      if (result.canceled || !result.filePaths.length) return null;
      try {
        return await previewTabularDictionary(result.filePaths[0]);
      } catch (error) {
        fail(error);
      }
    }
  );

  ipcMain.handle(IPC.dictImport, async (event, presetPath?: string, mapping?: DictionaryColumnMapping) => {
    let target = presetPath;
    if (!target) {
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        title: '选择离线数据字典文件',
        properties: ['openFile'] as const,
        filters: [
          { name: '数据字典（ZIP / Excel / CSV / JSON）', extensions: ['zip', 'xlsx', 'csv', 'json'] },
          { name: 'HTML 字典压缩包', extensions: ['zip'] },
          { name: 'Excel 工作簿', extensions: ['xlsx'] },
          { name: 'CSV / JSON', extensions: ['csv', 'json'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      };
      const result = win
        ? await dialog.showOpenDialog(win, { ...options, properties: [...options.properties] })
        : await dialog.showOpenDialog({ ...options, properties: [...options.properties] });
      if (result.canceled || !result.filePaths.length) return null;
      target = result.filePaths[0];
    }
    try {
      const sender = event.sender;
      const result = await importDictionary(
        target,
        (progress) => {
          if (!sender.isDestroyed()) sender.send(IPC.dictProgress, progress);
        },
        mapping
      );
      columnIndexCache.clear();
      schemaTableCache.clear();
      return result;
    } catch (error) {
      fail(error);
    }
  });

  ipcMain.handle(IPC.dictCancel, () => requestCancelDictionaryImport());

  ipcMain.handle(IPC.dictClear, async () => {
    const result = await clearDictionary();
    columnIndexCache.clear();
    schemaTableCache.clear();
    return result;
  });

  ipcMain.handle(IPC.appInfo, () => ({
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    node: process.versions.node
  }));

  ipcMain.handle(IPC.aiChat, (event, request) => {
    void streamChat(request, event.sender);
    return { started: true };
  });

  ipcMain.handle(IPC.aiCancel, (_e, requestId: string) => {
    cancelAi(requestId);
    return true;
  });
}

export async function closeAllSessions() {
  await Promise.all([...sessions.values()].map((s) => s.adapter.close().catch(() => undefined)));
  sessions.clear();
}
