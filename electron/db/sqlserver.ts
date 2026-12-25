import sql from 'mssql';
import type {
  CellValue,
  ColumnInfo,
  ConnectionConfig,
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
import type { DbAdapter, SchemaMeta } from './types';
import {
  buildDDL,
  buildOrderClause,
  buildWhereClause,
  findColumn,
  groupByTable,
  groupForeignKeys,
  groupIndexes,
  normalizeRows,
  qualified,
  quoteId,
  rowsToCells,
  sqlLiteral
} from './sqlUtils';

export class SqlServerAdapter implements DbAdapter {
  readonly type: DbType = 'sqlserver';
  readonly kind = 'sql' as const;
  private pool: sql.ConnectionPool | null = null;
  private activeRequest: sql.Request | null = null;

  constructor(private cfg: ConnectionConfig, private password: string) {}

  private db(): sql.ConnectionPool {
    if (!this.pool) throw new Error('数据库连接尚未建立');
    return this.pool;
  }

  async connect(): Promise<string> {
    this.pool = new sql.ConnectionPool({
      server: this.cfg.host || '127.0.0.1',
      port: this.cfg.port || 1433,
      user: this.cfg.username || 'sa',
      password: this.password,
      database: this.cfg.database || 'master',
      options: {
        encrypt: Boolean(this.cfg.ssl),
        trustServerCertificate: true,
        enableArithAbort: true
      },
      pool: { max: 4, min: 0, idleTimeoutMillis: 30000 },
      connectionTimeout: 15000,
      requestTimeout: 120000
    });
    await this.pool.connect();
    const res = await this.pool.request().query('SELECT @@VERSION AS v');
    const version = String(res.recordset?.[0]?.v || '').split('\n')[0];
    return version || 'SQL Server';
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.close().catch(() => undefined);
      this.pool = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    const res = await this.db().request().query(
      `SELECT name FROM sys.schemas
       WHERE schema_id BETWEEN 1 AND 16383
         AND name NOT IN ('sys','INFORMATION_SCHEMA','guest')
         AND name NOT LIKE 'db[_]%'
       ORDER BY name`
    );
    return (res.recordset || []).map((r: { name: string }) => String(r.name));
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const res = await this.db()
      .request()
      .input('schema', sql.NVarChar, schema)
      .query(
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = @schema ORDER BY (TABLE_TYPE = 'VIEW'), TABLE_NAME`
      );
    return (res.recordset || []).map((r: { name: string; type: string }) => ({
      name: String(r.name),
      schema,
      kind: String(r.type).includes('VIEW') ? 'view' : 'table'
    }));
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const res = await this.db()
      .request()
      .input('schema', sql.NVarChar, schema)
      .input('table', sql.NVarChar, table)
      .query(
        `SELECT c.COLUMN_NAME AS name, c.DATA_TYPE AS type, c.CHARACTER_MAXIMUM_LENGTH AS len,
                c.IS_NULLABLE AS nullable, c.COLUMN_DEFAULT AS def,
                CASE WHEN pk.COLUMN_NAME IS NULL THEN 0 ELSE 1 END AS isPk
         FROM INFORMATION_SCHEMA.COLUMNS c
         LEFT JOIN (
           SELECT kcu.TABLE_SCHEMA, kcu.TABLE_NAME, kcu.COLUMN_NAME
           FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
           JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
             ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
            AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
            AND kcu.TABLE_NAME = tc.TABLE_NAME
           WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
         ) pk ON pk.TABLE_SCHEMA = c.TABLE_SCHEMA AND pk.TABLE_NAME = c.TABLE_NAME AND pk.COLUMN_NAME = c.COLUMN_NAME
         WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
         ORDER BY c.ORDINAL_POSITION`
      );
    return (res.recordset || []).map((r: Record<string, unknown>) => ({
      name: String(r.name),
      dataType: r.len ? `${r.type}(${r.len})` : String(r.type),
      nullable: String(r.nullable) === 'YES',
      primaryKey: Boolean(r.isPk),
      defaultValue: r.def === null || r.def === undefined ? null : String(r.def)
    }));
  }

  async listIndexes(schema: string, table: string): Promise<IndexInfo[]> {
    const res = await this.db()
      .request()
      .input('schema', sql.NVarChar, schema)
      .input('table', sql.NVarChar, table)
      .query(
        `SELECT i.name AS name, i.is_unique AS [unique], i.is_primary_key AS [primary], c.name AS col
         FROM sys.indexes i
         JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
         JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         JOIN sys.tables t ON t.object_id = i.object_id
         JOIN sys.schemas s ON s.schema_id = t.schema_id
         WHERE s.name = @schema AND t.name = @table AND i.name IS NOT NULL
         ORDER BY i.name, ic.key_ordinal`
      );
    return groupIndexes(
      (res.recordset || []).map((r: Record<string, unknown>) => ({
        name: String(r.name),
        column: String(r.col),
        unique: Boolean(r.unique),
        primary: Boolean(r.primary)
      }))
    );
  }

  async listSchemaMeta(schema: string): Promise<SchemaMeta> {
    const [columnsRes, indexesRes] = await Promise.all([
      this.db()
        .request()
        .input('schema', sql.NVarChar, schema)
        .query(
          `SELECT c.TABLE_NAME AS tbl, c.COLUMN_NAME AS name, c.DATA_TYPE AS type,
                  c.CHARACTER_MAXIMUM_LENGTH AS len, c.IS_NULLABLE AS nullable, c.COLUMN_DEFAULT AS def,
                  CASE WHEN pk.COLUMN_NAME IS NULL THEN 0 ELSE 1 END AS isPk
           FROM INFORMATION_SCHEMA.COLUMNS c
           LEFT JOIN (
             SELECT kcu.TABLE_SCHEMA, kcu.TABLE_NAME, kcu.COLUMN_NAME
             FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
             JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
               ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
              AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
              AND kcu.TABLE_NAME = tc.TABLE_NAME
             WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
           ) pk ON pk.TABLE_SCHEMA = c.TABLE_SCHEMA AND pk.TABLE_NAME = c.TABLE_NAME AND pk.COLUMN_NAME = c.COLUMN_NAME
           WHERE c.TABLE_SCHEMA = @schema
           ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`
        ),
      this.db()
        .request()
        .input('schema', sql.NVarChar, schema)
        .query(
          `SELECT t.name AS tbl, i.name AS name, i.is_unique AS [unique],
                  i.is_primary_key AS [primary], c.name AS col
           FROM sys.indexes i
           JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
           JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
           JOIN sys.tables t ON t.object_id = i.object_id
           JOIN sys.schemas s ON s.schema_id = t.schema_id
           WHERE s.name = @schema AND i.name IS NOT NULL
           ORDER BY t.name, i.name, ic.key_ordinal`
        )
    ]);
    const columnsByTable = new Map<string, ColumnInfo[]>();
    for (const [table, rows] of groupByTable(
      columnsRes.recordset || [],
      (r: Record<string, unknown>) => String(r.tbl)
    )) {
      columnsByTable.set(
        table,
        rows.map((r) => ({
          name: String(r.name),
          dataType: r.len ? `${r.type}(${r.len})` : String(r.type),
          nullable: String(r.nullable) === 'YES',
          primaryKey: Boolean(r.isPk),
          defaultValue: r.def === null || r.def === undefined ? null : String(r.def)
        }))
      );
    }
    const indexesByTable = new Map<string, IndexInfo[]>();
    for (const [table, rows] of groupByTable(
      indexesRes.recordset || [],
      (r: Record<string, unknown>) => String(r.tbl)
    )) {
      indexesByTable.set(
        table,
        groupIndexes(
          rows.map((r) => ({
            name: String(r.name),
            column: String(r.col),
            unique: Boolean(r.unique),
            primary: Boolean(r.primary)
          }))
        )
      );
    }
    return { columnsByTable, indexesByTable };
  }

  async listForeignKeys(schema: string): Promise<ForeignKeyInfo[]> {
    const res = await this.db()
      .request()
      .input('schema', sql.NVarChar, schema)
      .query(
        `SELECT fk.name AS name, tp.name AS fromTable, cp.name AS fromColumn,
                tr.name AS toTable, cr.name AS toColumn
         FROM sys.foreign_keys fk
         JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
         JOIN sys.tables tp ON tp.object_id = fk.parent_object_id
         JOIN sys.tables tr ON tr.object_id = fk.referenced_object_id
         JOIN sys.columns cp ON cp.object_id = fkc.parent_object_id AND cp.column_id = fkc.parent_column_id
         JOIN sys.columns cr ON cr.object_id = fkc.referenced_object_id AND cr.column_id = fkc.referenced_column_id
         JOIN sys.schemas s ON s.schema_id = tp.schema_id
         WHERE s.name = @schema
         ORDER BY fk.name, fkc.constraint_column_id`
      );
    return groupForeignKeys(
      (res.recordset || []).map((r: Record<string, unknown>) => ({
        name: String(r.name),
        fromTable: String(r.fromTable),
        fromColumn: String(r.fromColumn),
        toTable: String(r.toTable),
        toColumn: String(r.toColumn)
      }))
    );
  }

  async getDDL(schema: string, table: string): Promise<string> {
    const [columns, indexes, fks] = await Promise.all([
      this.listColumns(schema, table),
      this.listIndexes(schema, table),
      this.listForeignKeys(schema)
    ]);
    return buildDDL({ dialect: 'bracket', schema, table, columns, indexes, foreignKeys: fks });
  }

  async preview(
    schema: string,
    table: string,
    page: number,
    pageSize: number,
    options?: PreviewOptions
  ): Promise<DataSet> {
    const started = Date.now();
    const limit = Math.max(1, Math.min(1000, Math.floor(pageSize)));
    const offset = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * limit);
    const target = qualified(schema, table, 'bracket');
    const quote = (name: string) => quoteId(name, 'bracket');
    const tableColumns = await this.listColumns(schema, table);
    const where = buildWhereClause({
      filters: options?.filters,
      columns: tableColumns,
      quote,
      placeholder: (index) => `@f${index}`
    });
    const order = buildOrderClause(options?.sort, tableColumns, quote) || ' ORDER BY (SELECT NULL)';
    const request = this.db().request();
    where.params.forEach((value, index) => request.input(`f${index + 1}`, value));
    const res = await request.query(
      `SELECT * FROM ${target}${where.sql}${order} OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`
    );
    let total: number | undefined;
    try {
      const countRequest = this.db().request();
      where.params.forEach((value, index) => countRequest.input(`f${index + 1}`, value));
      const countRes = await countRequest.query(
        `SELECT COUNT_BIG(*) AS c FROM ${target}${where.sql}`
      );
      total = Number(countRes.recordset?.[0]?.c || 0);
    } catch {
      total = undefined;
    }
    const columns = res.recordset?.columns ? Object.keys(res.recordset.columns) : [];
    return {
      columns,
      rows: rowsToCells(res.recordset || [], columns),
      total,
      page,
      pageSize: limit,
      elapsedMs: Date.now() - started
    };
  }

  private keyLiteral(columns: ColumnInfo[], key: Record<string, CellValue>): string {
    const parts: string[] = [];
    for (const [name, value] of Object.entries(key || {})) {
      const column = findColumn(columns, name);
      if (value === null || value === undefined) {
        parts.push(`${quoteId(column.name, 'bracket')} IS NULL`);
      } else {
        parts.push(`${quoteId(column.name, 'bracket')} = ${sqlLiteral(value, true)}`);
      }
    }
    if (!parts.length) throw new Error('缺少用于定位行的主键字段');
    return parts.join(' AND ');
  }

  async updateCell(request: UpdateCellRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const column = findColumn(columns, request.column);
    const res = await this.db()
      .request()
      .query(
        `UPDATE ${qualified(request.schema, request.table, 'bracket')} SET ${quoteId(
          column.name,
          'bracket'
        )} = ${sqlLiteral(request.value, true)} WHERE ${this.keyLiteral(columns, request.key)}`
      );
    const affected = (res.rowsAffected || []).reduce((sum, value) => sum + value, 0);
    return { affectedRows: affected, message: affected ? `已更新 ${affected} 行` : '没有行被更新' };
  }

  async insertRow(request: InsertRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const entries: { column: ColumnInfo; value: CellValue }[] = [];
    for (const [name, value] of Object.entries(request.values || {})) {
      if (value === undefined) continue;
      try {
        entries.push({ column: findColumn(columns, name), value });
      } catch {
        // 忽略未知字段
      }
    }
    if (!entries.length) throw new Error('请至少填写一个字段');
    const res = await this.db()
      .request()
      .query(
        `INSERT INTO ${qualified(request.schema, request.table, 'bracket')} (${entries
          .map((entry) => quoteId(entry.column.name, 'bracket'))
          .join(', ')}) VALUES (${entries.map((entry) => sqlLiteral(entry.value, true)).join(', ')})`
      );
    const affected = (res.rowsAffected || []).reduce((sum, value) => sum + value, 0);
    return { affectedRows: affected || 1, message: '已新增 1 行' };
  }

  async insertRows(request: ImportRowsRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const { columns: names, tuples } = normalizeRows(columns, request.rows);
    if (!tuples.length) return { affectedRows: 0, message: '没有可导入的数据' };
    const target = qualified(request.schema, request.table, 'bracket');
    const columnSql = names.map((name) => quoteId(name, 'bracket')).join(', ');
    const perBatch = 200;
    let inserted = 0;
    for (let index = 0; index < tuples.length; index += perBatch) {
      const chunk = tuples.slice(index, index + perBatch);
      const valuesSql = chunk
        .map((tuple) => `(${tuple.map((value) => sqlLiteral(value, true)).join(', ')})`)
        .join(', ');
      const res = await this.db()
        .request()
        .query(`INSERT INTO ${target} (${columnSql}) VALUES ${valuesSql}`);
      inserted += (res.rowsAffected || []).reduce((sum, value) => sum + value, 0) || chunk.length;
    }
    return { affectedRows: inserted, message: `已导入 ${inserted} 行` };
  }

  async deleteRow(request: DeleteRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const res = await this.db()
      .request()
      .query(
        `DELETE FROM ${qualified(request.schema, request.table, 'bracket')} WHERE ${this.keyLiteral(
          columns,
          request.key
        )}`
      );
    const affected = (res.rowsAffected || []).reduce((sum, value) => sum + value, 0);
    return { affectedRows: affected, message: affected ? `已删除 ${affected} 行` : '没有行被删除' };
  }

  async query(sqlText: string): Promise<QueryResult> {
    const started = Date.now();
    const request = this.db().request();
    this.activeRequest = request;
    try {
      const res = await request.query(sqlText);
      const recordset = res.recordset;
      if (recordset && recordset.columns) {
        const columns = Object.keys(recordset.columns);
        return {
          columns,
          rows: rowsToCells(recordset, columns),
          elapsedMs: Date.now() - started,
          message: `${recordset.length} 行`
        };
      }
      const affected = (res.rowsAffected || []).reduce((a, b) => a + b, 0);
      return {
        columns: ['affectedRows'],
        rows: [[affected]],
        affectedRows: affected,
        elapsedMs: Date.now() - started,
        message: '执行成功'
      };
    } finally {
      if (this.activeRequest === request) this.activeRequest = null;
    }
  }

  async cancelQuery(): Promise<boolean> {
    const request = this.activeRequest;
    if (!request) return false;
    try {
      request.cancel();
      return true;
    } catch {
      return false;
    }
  }
}
