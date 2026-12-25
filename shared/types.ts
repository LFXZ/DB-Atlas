export type DbType =
  | 'mysql'
  | 'mariadb'
  | 'postgres'
  | 'sqlserver'
  | 'oracle'
  | 'sqlite'
  | 'mongodb'
  | 'redis'
  | 'snowflake';

export type DbFamily = 'relational' | 'document' | 'keyvalue';

export interface DbTypeMeta {
  type: DbType;
  label: string;
  family: DbFamily;
  defaultPort?: number;
  color: string;
  hint?: string;
}

export const DB_TYPES: DbTypeMeta[] = [
  { type: 'mysql', label: 'MySQL', family: 'relational', defaultPort: 3306, color: '#4FA8E0' },
  { type: 'mariadb', label: 'MariaDB', family: 'relational', defaultPort: 3306, color: '#C0765B' },
  { type: 'postgres', label: 'PostgreSQL', family: 'relational', defaultPort: 5432, color: '#5B8DEF' },
  { type: 'sqlserver', label: 'SQL Server', family: 'relational', defaultPort: 1433, color: '#E0605E' },
  { type: 'oracle', label: 'Oracle', family: 'relational', defaultPort: 1521, color: '#E2574C' },
  { type: 'sqlite', label: 'SQLite', family: 'relational', color: '#8FBF6A' },
  { type: 'mongodb', label: 'MongoDB', family: 'document', defaultPort: 27017, color: '#6BBF59' },
  { type: 'redis', label: 'Redis', family: 'keyvalue', defaultPort: 6379, color: '#E05C5C' },
  { type: 'snowflake', label: 'Snowflake', family: 'relational', defaultPort: 443, color: '#49B3E8' }
];

export function dbMeta(type: DbType): DbTypeMeta {
  return DB_TYPES.find((t) => t.type === type) || DB_TYPES[0];
}

export interface ConnectionConfig {
  id: string;
  name: string;
  type: DbType;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  filePath?: string;
  ssl?: boolean;
  /** 只读模式：主进程会拒绝所有写 SQL 与行级写操作 */
  readOnly?: boolean;
  options?: Record<string, string>;
  color?: string;
  demo?: boolean;
  lastUsedAt?: number;
  /** 连接分组，用于侧边栏归类 */
  group?: string;
  /** 连接标签 */
  tags?: string[];
}

export interface SavedConnection extends ConnectionConfig {
  hasPassword?: boolean;
}

export interface ConnectionInput extends ConnectionConfig {
  password?: string;
}

export interface SessionInfo {
  sessionId: string;
  connectionId: string;
  name: string;
  type: DbType;
  serverVersion: string;
  database?: string;
  /** 连接为只读模式，主进程拒绝写操作 */
  readOnly?: boolean;
}

export type TableKind = 'table' | 'view' | 'collection' | 'keygroup';

export interface TableInfo {
  name: string;
  schema: string;
  kind: TableKind;
  rowCount?: number;
  comment?: string;
  /** 离线数据字典中的中文名称 */
  displayName?: string;
  /** 是否命中离线数据字典 */
  dictionary?: boolean;
}

export interface TablePage {
  tables: TableInfo[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

/** 单张表的统计信息；无法获取的指标为 null。 */
export interface TableStat {
  schema: string;
  table: string;
  kind: TableKind;
  rows: number | null;
  dataBytes: number | null;
  indexBytes: number | null;
  totalBytes: number | null;
  engine?: string;
  collation?: string;
  updatedAt?: string | null;
  analyzedAt?: string | null;
  comment?: string;
  /** 行数来自数据库统计估算而非精确计数 */
  estimated?: boolean;
}

export interface DatabaseStats {
  schema: string;
  type: DbType;
  generatedAt: number;
  tables: TableStat[];
  totals: {
    tables: number;
    rows: number | null;
    dataBytes: number | null;
    indexBytes: number | null;
    totalBytes: number | null;
  };
  /** 降级 / 不支持说明 */
  note?: string;
  unsupported?: boolean;
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue?: string | null;
  extra?: string;
  comment?: string;
  /** 离线数据字典中的中文名称 */
  displayName?: string;
  /** 是否命中离线数据字典 */
  dictionary?: boolean;
  /** 字典标注为必填 */
  required?: boolean;
  /** 字典中的取值范围 / 枚举 */
  enumValues?: string;
  /** 字典标签 */
  tag?: string;
  /** 主键来自字典补全（数据库中未声明主键） */
  pkFromDictionary?: boolean;
  /** 字典中标注的引用表（若存在） */
  referenceTable?: string;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface ForeignKeyInfo {
  name: string;
  fromTable: string;
  fromColumns: string[];
  toTable: string;
  toColumns: string[];
  /** 来源：数据库真实约束 / 字典引用 / 名称推断 */
  source?: 'db' | 'dictionary' | 'inferred';
  /** 推断置信度（0-1） */
  confidence?: number;
  /** 推断依据 */
  reason?: string;
}

export interface TableMeta {
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  ddl: string;
}

export type CellValue = string | number | boolean | null;

export interface DataSet {
  columns: string[];
  rows: CellValue[][];
  total?: number;
  page?: number;
  pageSize?: number;
  elapsedMs?: number;
  message?: string;
  truncated?: boolean;
}

export type FilterOperator =
  | 'contains'
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'is-null'
  | 'not-null';

export interface ColumnFilter {
  column: string;
  op: FilterOperator;
  value?: CellValue;
  /** 与前一条件的组合方式，默认 AND */
  connector?: 'and' | 'or';
}

export interface SortSpec {
  column: string;
  dir: 'asc' | 'desc';
}

/** 预览表数据时的服务端排序与列筛选条件 */
export interface PreviewOptions {
  sort?: SortSpec | null;
  filters?: ColumnFilter[];
}

export interface UpdateCellRequest {
  schema: string;
  table: string;
  column: string;
  value: CellValue;
  key: Record<string, CellValue>;
}

export interface InsertRowRequest {
  schema: string;
  table: string;
  values: Record<string, CellValue>;
}

export interface DeleteRowRequest {
  schema: string;
  table: string;
  key: Record<string, CellValue>;
}

export interface MutationResult {
  affectedRows: number;
  message: string;
}

export interface TableExportProgress {
  rows: number;
  total?: number;
}

export interface TableExportResult {
  path: string;
  rows: number;
  format: 'csv' | 'json';
}

export interface DictionaryColumnGap {
  table: string;
  column: string;
  dataType: string;
}

export interface DictionaryTypeMismatch {
  table: string;
  column: string;
  dbType: string;
  dictType: string;
}

/** 手动列映射：值为原始表格中的列下标，-1 表示不映射 */
export interface DictionaryColumnMapping {
  headerRow: number;
  table?: number;
  tableDisplay?: number;
  tableComment?: number;
  module?: number;
  column: number;
  columnDisplay?: number;
  dataType?: number;
  required?: number;
  defaultValue?: number;
  enumValues?: number;
  tag?: number;
  isPk?: number;
  refTable?: number;
}

export interface DictionaryPreview {
  supported: boolean;
  path: string;
  fileName: string;
  sheet?: string;
  headerRow: number;
  /** 原始前若干行，便于用户切换表头行 */
  sampleRows: string[][];
  rowCount: number;
  suggested: Partial<DictionaryColumnMapping>;
  message?: string;
}

export interface DictionaryDiff {
  schema: string;
  tablesInDb: number;
  tablesInDictionary: number;
  /** 数据库中存在、字典未收录的表 */
  missingTables: string[];
  /** 数据库中存在、字典未收录的字段 */
  missingColumns: DictionaryColumnGap[];
  /** 字典收录、但当前数据库中不存在的表 */
  extraDictionaryTables: string[];
  /** 字段类型与字典不一致 */
  typeMismatches: DictionaryTypeMismatch[];
  truncated?: boolean;
}

export type SchemaCompareChange = 'added' | 'removed' | 'changed' | 'same';

export interface SchemaCompareColumnDiff {
  name: string;
  change: SchemaCompareChange;
  leftType?: string;
  rightType?: string;
}

export interface SchemaCompareTableDiff {
  name: string;
  change: SchemaCompareChange;
  columns: SchemaCompareColumnDiff[];
  indexDiff: string[];
}

export interface SchemaCompareResult {
  left: string;
  right: string;
  tables: SchemaCompareTableDiff[];
  migrationSql: string[];
  summary: { total: number; added: number; removed: number; changed: number; same: number };
  truncated?: boolean;
}

export interface QueryResult extends DataSet {
  affectedRows?: number;
}

/** 执行查询时的超时控制；0 或未设置表示不限制。 */
export interface QueryRunOptions {
  timeoutMs?: number;
}

/** AI 只读执行请求：行数与超时均由主进程兜底限制。 */
export interface AiQueryRequest {
  sql: string;
  maxRows?: number;
  timeoutMs?: number;
}

export interface AiQueryResult {
  columns: string[];
  rows: CellValue[][];
  /** 实际返回的总行数（截断前） */
  rowCount: number;
  /** 是否因行数上限被截断 */
  truncated: boolean;
  elapsedMs: number;
}

export interface QueryHistoryEntry {
  id: string;
  sql: string;
  connectionId?: string;
  connectionName?: string;
  type?: DbType;
  schema?: string;
  executedAt: number;
  elapsedMs?: number;
  rowCount?: number;
  error?: string;
  favorite: boolean;
}

export type AuditAction = 'query' | 'update' | 'insert' | 'delete' | 'import';

export interface AuditEntry {
  id: string;
  at: number;
  connectionId?: string;
  connectionName?: string;
  action: AuditAction;
  target?: string;
  sql?: string;
  affectedRows?: number;
  error?: string;
}

export interface AIConfig {
  baseUrl: string;
  model: string;
  temperature: number;
  apiKey?: string;
  hasApiKey?: boolean;
}

export interface GeneralSettings {
  pageSize: number;
  accent: string;
  theme: 'dark' | 'light';
  confirmWrites: boolean;
  /** 紧凑模式 */
  compact: boolean;
  /** 界面动效开关 */
  motion: boolean;
  /** 启动后自动恢复上次会话 */
  autoRestore: boolean;
}

export interface AppSettings {
  ai: AIConfig;
  general: GeneralSettings;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  error?: boolean;
  streaming?: boolean;
}

export interface AIChatRequest {
  messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
  context?: string;
  requestId: string;
}

export interface AIStreamEvent {
  requestId: string;
  delta?: string;
  done?: boolean;
  error?: string;
}

/** 向表中导入 CSV / JSON 数据的冲突策略 */
export type ImportMode = 'append' | 'replace' | 'upsert';

export interface ImportRowsRequest {
  schema: string;
  table: string;
  rows: Record<string, CellValue>[];
  mode: ImportMode;
}

export interface ImportRowsResult {
  inserted: number;
  deleted: number;
  skipped: number;
  errors: { row: number; message: string }[];
}

export interface ImportProgress {
  done: number;
  total: number;
}

export type TabKind = 'welcome' | 'table' | 'er' | 'query' | 'health' | 'stats' | 'dictionary';

export interface WorkspaceTabState {
  kind: Exclude<TabKind, 'welcome'>;
  title: string;
  schema?: string;
  table?: string;
  mode?: 'data' | 'structure' | 'indexes' | 'relations';
}

export interface Workspace {
  id: string;
  name: string;
  connectionId: string;
  tabs: WorkspaceTabState[];
  activeIndex: number;
  erPositions: Record<string, Record<string, { x: number; y: number }>>;
  savedAt: number;
}

export interface TestResult {
  ok: boolean;
  message: string;
  version?: string;
}

export interface SchemaSnapshot {
  schema: string;
  tables: {
    table: TableInfo;
    columns: ColumnInfo[];
    indexes: IndexInfo[];
    foreignKeys: ForeignKeyInfo[];
  }[];
  /** 是否因表数量过多而截断 */
  truncated?: boolean;
  /** 当前 Schema 的表总数 */
  totalTables?: number;
}

export type HealthIssueKind =
  | 'empty'
  | 'no-primary-key'
  | 'no-index'
  | 'duplicate-index'
  | 'orphan-foreign-key'
  | 'long-text'
  | 'no-comment';

export interface TableHealth {
  table: TableInfo;
  rowCount?: number;
  columnCount: number;
  hasPrimaryKey: boolean;
  indexCount: number;
  foreignKeyCount: number;
  issues: HealthIssueKind[];
}

export interface SchemaHealth {
  schema: string;
  tables: TableHealth[];
  summary: {
    total: number;
    healthy: number;
    empty: number;
    noPrimaryKey: number;
    noIndex: number;
    /** 重复索引 */
    duplicateIndex?: number;
    /** 指向不存在表的外键 */
    orphanForeignKey?: number;
    /** 超长文本字段 */
    longText?: number;
    /** 表/字段缺少注释 */
    noComment?: number;
    /** 命中离线数据字典的表数 */
    dictionary?: number;
  };
  /** 是否只检查了部分表 */
  truncated?: boolean;
  /** 当前 Schema 的表总数 */
  totalTables?: number;
  /** 是否为全量扫描结果 */
  full?: boolean;
  /** 全量扫描因数量过大而未列入明细的通过表数量 */
  omitted?: number;
  /** 全量扫描被取消（返回已完成部分） */
  cancelled?: boolean;
}

export interface HealthScanProgress {
  scanId: string;
  phase: 'preparing' | 'scanning' | 'done' | 'cancelled';
  processed: number;
  total: number;
  table?: string;
}

export interface ColumnSearchHit {
  schema: string;
  table: string;
  tableKind: TableKind;
  column: string;
  dataType: string;
  comment?: string;
  dictionary?: boolean;
}

export interface DictionaryTableSummary {
  table: string;
  displayName?: string;
  module?: string;
  comment?: string;
  columnCount: number;
}

export interface DictionaryTablePage {
  tables: DictionaryTableSummary[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface DictionaryColumnDetail {
  name: string;
  displayName?: string;
  dataType?: string;
  required: boolean;
  defaultValue?: string;
  enumValues?: string;
  tag?: string;
  isPk: boolean;
  referenceTable?: string;
}

export interface DictionaryTableDetail {
  table: string;
  displayName?: string;
  module?: string;
  comment?: string;
  columns: DictionaryColumnDetail[];
}

export interface DictionaryStatus {
  imported: boolean;
  fileName?: string;
  sourcePath?: string;
  title?: string;
  importedAt?: number;
  tableCount: number;
  columnCount: number;
  moduleCount: number;
  sizeBytes?: number;
  /** 导入时跳过或无法解析的记录数 */
  warnings?: number;
}

export type DictionaryPhase = 'reading' | 'index' | 'models' | 'writing' | 'done';

export interface DictionaryImportProgress {
  phase: DictionaryPhase;
  processed: number;
  total: number;
  message?: string;
}

export interface DictionaryImportResult {
  status: DictionaryStatus;
  elapsedMs: number;
  warnings: number;
  cancelled?: boolean;
}
