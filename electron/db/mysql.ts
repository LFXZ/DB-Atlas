import mysql, {
  type Connection,
  type FieldPacket,
  type ResultSetHeader,
  type RowDataPacket
} from 'mysql2/promise';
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
  buildKeyClause,
  buildOrderClause,
  buildWhereClause,
  coerceValue,
  findColumn,
  groupByTable,
  groupForeignKeys,
  groupIndexes,
  normalizeRows,
  qualified,
  quoteId,
  rowsToCells
} from './sqlUtils';

export class MySqlAdapter implements DbAdapter {
  readonly type: DbType;
  readonly kind = 'sql' as const;
  private conn: Connection | null = null;

  constructor(private cfg: ConnectionConfig, private password: string) {
    this.type = cfg.type;
  }

  private db(): Connection {
    if (!this.conn) throw new Error('数据库连接尚未建立');
    return this.conn;
  }

  async connect(): Promise<string> {
    this.conn = await mysql.createConnection({
      host: this.cfg.host || '127.0.0.1',
      port: this.cfg.port || 3306,
      user: this.cfg.username || 'root',
      password: this.password,
      database: this.cfg.database || undefined,
      ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      connectTimeout: 12000,
      multipleStatements: false
    });
    const [rows] = await this.conn.query<RowDataPacket[]>('SELECT VERSION() AS v');
    return String(rows[0]?.v || 'MySQL');
  }

  async close(): Promise<void> {
    if (this.conn) {
      await this.conn.end().catch(() => undefined);
      this.conn = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    const [rows] = await this.db().query<RowDataPacket[]>('SHOW DATABASES');
    return rows
      .map((r) => String(r.Database))
      .filter((name) => !['information_schema', 'mysql', 'performance_schema', 'sys'].includes(name.toLowerCase()));
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const [rows] = await this.db().query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, TABLE_ROWS AS rowCount, TABLE_COMMENT AS comment
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?
       ORDER BY (TABLE_TYPE = 'VIEW'), TABLE_NAME`,
      [schema]
    );
    return rows.map((r) => ({
      name: String(r.name),
      schema,
      kind: String(r.type).includes('VIEW') ? 'view' : 'table',
      rowCount: r.rowCount === null ? undefined : Number(r.rowCount),
      comment: r.comment || undefined
    }));
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const [rows] = await this.db().query<RowDataPacket[]>(
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable,
              COLUMN_KEY AS ckey, COLUMN_DEFAULT AS def, EXTRA AS extra, COLUMN_COMMENT AS comment
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [schema, table]
    );
    return rows.map((r) => ({
      name: String(r.name),
      dataType: String(r.type),
      nullable: String(r.nullable) === 'YES',
      primaryKey: String(r.ckey) === 'PRI',
      defaultValue: r.def === null ? null : String(r.def),
      extra: r.extra || undefined,
      comment: r.comment || undefined
    }));
  }

  async listIndexes(schema: string, table: string): Promise<IndexInfo[]> {
    const [rows] = await this.db().query<RowDataPacket[]>(
      `SELECT INDEX_NAME AS name, COLUMN_NAME AS col, NON_UNIQUE AS nonUnique
       FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [schema, table]
    );
    return groupIndexes(
      rows.map((r) => ({
        name: String(r.name),
        column: String(r.col),
        unique: Number(r.nonUnique) === 0,
        primary: String(r.name) === 'PRIMARY'
      }))
    );
  }

  async listSchemaMeta(schema: string): Promise<SchemaMeta> {
    const [columnRows] = await this.db().query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS tbl, COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable,
              COLUMN_KEY AS ckey, COLUMN_DEFAULT AS def, EXTRA AS extra, COLUMN_COMMENT AS comment
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [schema]
    );
    const [indexRows] = await this.db().query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS tbl, INDEX_NAME AS name, COLUMN_NAME AS col, NON_UNIQUE AS nonUnique
       FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
      [schema]
    );
    const columnsByTable = new Map<string, ColumnInfo[]>();
    for (const [table, rows] of groupByTable(columnRows, (r) => String(r.tbl))) {
      columnsByTable.set(
        table,
        rows.map((r) => ({
          name: String(r.name),
          dataType: String(r.type),
          nullable: String(r.nullable) === 'YES',
          primaryKey: String(r.ckey) === 'PRI',
          defaultValue: r.def === null ? null : String(r.def),
          extra: r.extra || undefined,
          comment: r.comment || undefined
        }))
      );
    }
    const indexesByTable = new Map<string, IndexInfo[]>();
    for (const [table, rows] of groupByTable(indexRows, (r) => String(r.tbl))) {
      indexesByTable.set(
        table,
        groupIndexes(
          rows.map((r) => ({
            name: String(r.name),
            column: String(r.col),
            unique: Number(r.nonUnique) === 0,
            primary: String(r.name) === 'PRIMARY'
          }))
        )
      );
    }
    return { columnsByTable, indexesByTable };
  }

  async listForeignKeys(schema: string): Promise<ForeignKeyInfo[]> {
    const [rows] = await this.db().query<RowDataPacket[]>(
      `SELECT CONSTRAINT_NAME AS name, TABLE_NAME AS fromTable, COLUMN_NAME AS fromColumn,
              REFERENCED_TABLE_NAME AS toTable, REFERENCED_COLUMN_NAME AS toColumn
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
      [schema]
    );
    return groupForeignKeys(
      rows.map((r) => ({
        name: String(r.name),
        fromTable: String(r.fromTable),
        fromColumn: String(r.fromColumn),
        toTable: String(r.toTable),
        toColumn: String(r.toColumn)
      }))
    );
  }

  async getDDL(schema: string, table: string): Promise<string> {
    const [rows] = await this.db().query<RowDataPacket[]>(`SHOW CREATE TABLE ${qualified(schema, table, 'backtick')}`);
    const row = rows[0] || {};
    const ddl = row['Create Table'] || row['Create View'] || '';
    if (ddl) return String(ddl);
    const [columns, indexes, fks] = await Promise.all([
      this.listColumns(schema, table),
      this.listIndexes(schema, table),
      this.listForeignKeys(schema)
    ]);
    return buildDDL({ dialect: 'backtick', schema, table, columns, indexes, foreignKeys: fks });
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
    const target = qualified(schema, table, 'backtick');
    const quote = (name: string) => quoteId(name, 'backtick');
    const tableColumns = await this.listColumns(schema, table);
    const where = buildWhereClause({
      filters: options?.filters,
      columns: tableColumns,
      quote,
      placeholder: () => '?'
    });
    const order = buildOrderClause(options?.sort, tableColumns, quote);
    const [rows, fields] = await this.db().query<RowDataPacket[]>(
      `SELECT * FROM ${target}${where.sql}${order} LIMIT ? OFFSET ?`,
      [...where.params, limit, offset]
    );
    let total: number | undefined;
    try {
      const [countRows] = await this.db().query<RowDataPacket[]>(
        `SELECT COUNT(*) AS c FROM ${target}${where.sql}`,
        where.params
      );
      total = Number(countRows[0]?.c || 0);
    } catch {
      total = undefined;
    }
    const columns = (fields as FieldPacket[]).map((f) => f.name);
    return {
      columns,
      rows: rowsToCells(rows as Record<string, unknown>[], columns),
      total,
      page,
      pageSize: limit,
      elapsedMs: Date.now() - started
    };
  }

  async updateCell(request: UpdateCellRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const column = findColumn(columns, request.column);
    const key = buildKeyClause({
      key: request.key,
      columns,
      quote: (name) => quoteId(name, 'backtick'),
      placeholder: () => '?'
    });
    const [result] = await this.db().query<ResultSetHeader>(
      `UPDATE ${qualified(request.schema, request.table, 'backtick')} SET ${quoteId(
        column.name,
        'backtick'
      )} = ? WHERE ${key.sql}`,
      [coerceValue(request.value), ...key.params]
    );
    return {
      affectedRows: result.affectedRows || 0,
      message: result.affectedRows ? `已更新 ${result.affectedRows} 行` : '没有行被更新'
    };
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
    const target = qualified(request.schema, request.table, 'backtick');
    const sql = entries.length
      ? `INSERT INTO ${target} (${entries
          .map((entry) => quoteId(entry.column.name, 'backtick'))
          .join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`
      : `INSERT INTO ${target} () VALUES ()`;
    const [result] = await this.db().query<ResultSetHeader>(
      sql,
      entries.map((entry) => coerceValue(entry.value))
    );
    return { affectedRows: result.affectedRows || 1, message: '已新增 1 行' };
  }

  async insertRows(request: ImportRowsRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const { columns: names, tuples } = normalizeRows(columns, request.rows);
    if (!tuples.length) return { affectedRows: 0, message: '没有可导入的数据' };
    const target = qualified(request.schema, request.table, 'backtick');
    const columnSql = names.map((name) => quoteId(name, 'backtick')).join(', ');
    const rowPlaceholder = `(${names.map(() => '?').join(', ')})`;
    const perBatch = Math.max(1, Math.floor(50000 / names.length));
    let inserted = 0;
    for (let index = 0; index < tuples.length; index += perBatch) {
      const chunk = tuples.slice(index, index + perBatch);
      const [result] = await this.db().query<ResultSetHeader>(
        `INSERT INTO ${target} (${columnSql}) VALUES ${chunk.map(() => rowPlaceholder).join(', ')}`,
        chunk.flat()
      );
      inserted += result.affectedRows || chunk.length;
    }
    return { affectedRows: inserted, message: `已导入 ${inserted} 行` };
  }

  async cancelQuery(): Promise<boolean> {
    const threadId = this.conn?.threadId;
    if (!threadId) return false;
    const admin = await mysql.createConnection({
      host: this.cfg.host || '127.0.0.1',
      port: this.cfg.port || 3306,
      user: this.cfg.username || 'root',
      password: this.password,
      database: this.cfg.database || undefined,
      ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectTimeout: 5000
    });
    try {
      await admin.query(`KILL QUERY ${Number(threadId)}`);
      return true;
    } catch {
      return false;
    } finally {
      await admin.end().catch(() => undefined);
    }
  }

  async deleteRow(request: DeleteRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const key = buildKeyClause({
      key: request.key,
      columns,
      quote: (name) => quoteId(name, 'backtick'),
      placeholder: () => '?'
    });
    const [result] = await this.db().query<ResultSetHeader>(
      `DELETE FROM ${qualified(request.schema, request.table, 'backtick')} WHERE ${key.sql}`,
      key.params
    );
    return {
      affectedRows: result.affectedRows || 0,
      message: result.affectedRows ? `已删除 ${result.affectedRows} 行` : '没有行被删除'
    };
  }

  async query(sql: string): Promise<QueryResult> {
    const started = Date.now();
    const [rows, fields] = await this.db().query(sql);
    if (Array.isArray(rows) && Array.isArray(fields)) {
      const columns = (fields as FieldPacket[]).map((f) => f.name);
      return {
        columns,
        rows: rowsToCells(rows as Record<string, unknown>[], columns),
        elapsedMs: Date.now() - started,
        message: `${rows.length} 行`
      };
    }
    const header = rows as { affectedRows?: number; info?: string };
    return {
      columns: ['affectedRows'],
      rows: [[header.affectedRows ?? 0]],
      affectedRows: header.affectedRows,
      elapsedMs: Date.now() - started,
      message: header.info || '执行成功'
    };
  }
}
