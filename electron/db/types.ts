import type {
  ColumnInfo,
  DataSet,
  DbType,
  DeleteRowRequest,
  ForeignKeyInfo,
  ImportRowsRequest,
  IndexInfo,
  InsertRowRequest,
  MutationResult,
  PreviewOptions,
  QueryResult,
  TableInfo,
  UpdateCellRequest
} from '../../shared/types';

/** 一次查询返回整个 Schema 的字段与索引，避免逐表 N+1 查询。 */
export interface SchemaMeta {
  columnsByTable: Map<string, ColumnInfo[]>;
  indexesByTable: Map<string, IndexInfo[]>;
}

export interface DbAdapter {
  readonly type: DbType;
  readonly kind: 'sql' | 'mongo' | 'redis';
  connect(): Promise<string>;
  close(): Promise<void>;
  listSchemas(): Promise<string[]>;
  listTables(schema: string): Promise<TableInfo[]>;
  listColumns(schema: string, table: string): Promise<ColumnInfo[]>;
  listIndexes(schema: string, table: string): Promise<IndexInfo[]>;
  /** 可选：关系型数据库批量读取字段与索引，供大 Schema 场景使用 */
  listSchemaMeta?(schema: string): Promise<SchemaMeta>;
  listForeignKeys(schema: string): Promise<ForeignKeyInfo[]>;
  getDDL(schema: string, table: string): Promise<string>;
  preview(
    schema: string,
    table: string,
    page: number,
    pageSize: number,
    options?: PreviewOptions
  ): Promise<DataSet>;
  query(sql: string): Promise<QueryResult>;
  /** 关系型数据库可选实现：行级在线编辑 */
  updateCell?(request: UpdateCellRequest): Promise<MutationResult>;
  insertRow?(request: InsertRowRequest): Promise<MutationResult>;
  deleteRow?(request: DeleteRowRequest): Promise<MutationResult>;
  /** 批量插入（CSV/JSON 导入），内部复用一次字段元数据查询 */
  insertRows?(request: ImportRowsRequest): Promise<MutationResult>;
  /** 可选：取消当前正在执行的查询，返回是否真正尝试了取消 */
  cancelQuery?(): Promise<boolean>;
}

export class AdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdapterError';
  }
}
