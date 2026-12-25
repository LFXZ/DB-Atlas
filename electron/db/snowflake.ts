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
import type { DbAdapter } from './types';
import {
  buildDDL,
  buildOrderClause,
  buildWhereClause,
  findColumn,
  groupForeignKeys,
  normalizeRows,
  qualified,
  quoteId,
  rowsToCells,
  sqlLiteral
} from './sqlUtils';

type SnowflakeSdk = {
  configure(options: Record<string, unknown>): void;
  createConnection(options: Record<string, unknown>): {
    connect(cb: (err: Error | null) => void): void;
    execute(options: {
      sqlText: string;
      binds?: unknown[];
      complete: (err: Error | null, statement: unknown, rows: Record<string, unknown>[] | undefined) => void;
    }): void;
    destroy(cb: (err: Error | null) => void): void;
  };
};

let sdk: SnowflakeSdk | null | undefined;

function loadSdk(): SnowflakeSdk {
  if (sdk === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      sdk = require('snowflake-sdk') as SnowflakeSdk;
      sdk.configure({ logLevel: 'ERROR' });
    } catch {
      sdk = null;
    }
  }
  if (!sdk) throw new Error('未安装 snowflake-sdk 依赖，请先安装后重试');
  return sdk;
}

export class SnowflakeAdapter implements DbAdapter {
  readonly type: DbType = 'snowflake';
  readonly kind = 'sql' as const;
  private conn: ReturnType<SnowflakeSdk['createConnection']> | null = null;

  constructor(private cfg: ConnectionConfig, private password: string) {}

  private execute(sqlText: string): Promise<Record<string, unknown>[]> {
    return new Promise((resolve, reject) => {
      if (!this.conn) return reject(new Error('数据库连接尚未建立'));
      this.conn.execute({
        sqlText,
        complete: (err, _stmt, rows) => (err ? reject(err) : resolve(rows || []))
      });
    });
  }

  async connect(): Promise<string> {
    const connection = loadSdk().createConnection({
      account: this.cfg.options?.account || this.cfg.host || '',
      username: this.cfg.username || '',
      password: this.password,
      database: this.cfg.database || undefined,
      warehouse: this.cfg.options?.warehouse || undefined,
      role: this.cfg.options?.role || undefined,
      application: 'DB_ATLAS'
    });
    await new Promise<void>((resolve, reject) => {
      connection.connect((err) => (err ? reject(err) : resolve()));
    });
    this.conn = connection;
    const rows = await this.execute('SELECT CURRENT_VERSION() AS V');
    return `Snowflake ${rows[0]?.V || ''}`.trim();
  }

  async close(): Promise<void> {
    if (this.conn) {
      await new Promise<void>((resolve) => this.conn!.destroy(() => resolve()));
      this.conn = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    const db = this.cfg.database;
    const rows = db
      ? await this.execute(`SHOW SCHEMAS IN DATABASE ${quoteId(db, 'double')}`)
      : await this.execute('SHOW SCHEMAS');
    return rows
      .map((r) => String(r.name || r.NAME))
      .filter((name) => name && name !== 'INFORMATION_SCHEMA');
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const rows = await this.execute(`SHOW TABLES IN SCHEMA ${quoteId(schema, 'double')}`);
    return rows
      .map((r) => ({
        name: String(r.name || r.NAME),
        schema,
        kind: String(r.kind || r.KIND || 'TABLE').toUpperCase() === 'VIEW' ? ('view' as const) : ('table' as const)
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const prefix = this.cfg.database ? `${quoteId(this.cfg.database, 'double')}.` : '';
    const rows = await this.execute(
      `SELECT COLUMN_NAME AS NAME, DATA_TYPE AS TYPE, IS_NULLABLE AS NULLABLE,
              COLUMN_DEFAULT AS DEF, ORDINAL_POSITION AS POS
       FROM ${prefix}INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = '${schema.replace(/'/g, "''")}' AND TABLE_NAME = '${table.replace(/'/g, "''")}'
       ORDER BY ORDINAL_POSITION`
    );
    const pkRows = await this.execute(
      `SELECT kcu.COLUMN_NAME AS NAME
       FROM ${prefix}INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
       JOIN ${prefix}INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
         ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
       WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
         AND tc.TABLE_SCHEMA = '${schema.replace(/'/g, "''")}' AND tc.TABLE_NAME = '${table.replace(/'/g, "''")}'`
    ).catch(() => []);
    const pkSet = new Set(pkRows.map((r) => String(r.NAME)));
    return rows.map((r) => ({
      name: String(r.NAME),
      dataType: String(r.TYPE),
      nullable: String(r.NULLABLE) === 'YES',
      primaryKey: pkSet.has(String(r.NAME)),
      defaultValue: r.DEF === null || r.DEF === undefined ? null : String(r.DEF)
    }));
  }

  async listIndexes(): Promise<IndexInfo[]> {
    return [];
  }

  async listForeignKeys(schema: string): Promise<ForeignKeyInfo[]> {
    const prefix = this.cfg.database ? `${quoteId(this.cfg.database, 'double')}.` : '';
    const rows = await this.execute(
      `SELECT tc.CONSTRAINT_NAME AS NAME, tc.TABLE_NAME AS FROM_TABLE, kcu.COLUMN_NAME AS FROM_COL,
              ccu.TABLE_NAME AS TO_TABLE, ccu.COLUMN_NAME AS TO_COL
       FROM ${prefix}INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
       JOIN ${prefix}INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
         ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND kcu.TABLE_SCHEMA = tc.TABLE_SCHEMA
       JOIN ${prefix}INFORMATION_SCHEMA.CONSTRAINT_COLUMN_USAGE ccu
         ON ccu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND ccu.TABLE_SCHEMA = tc.TABLE_SCHEMA
       WHERE tc.CONSTRAINT_TYPE = 'FOREIGN KEY' AND tc.TABLE_SCHEMA = '${schema.replace(/'/g, "''")}'`
    ).catch(() => []);
    return groupForeignKeys(
      rows.map((r) => ({
        name: String(r.NAME),
        fromTable: String(r.FROM_TABLE),
        fromColumn: String(r.FROM_COL),
        toTable: String(r.TO_TABLE),
        toColumn: String(r.TO_COL)
      }))
    );
  }

  async getDDL(schema: string, table: string): Promise<string> {
    const target = qualified(schema, table, 'double');
    try {
      const rows = await this.execute(`SELECT GET_DDL('TABLE', '${(schema + '.' + table).replace(/'/g, "''")}') AS DDL`);
      if (rows[0]?.DDL) return String(rows[0].DDL);
    } catch {
      // ignore and rebuild
    }
    const [columns, fks] = await Promise.all([this.listColumns(schema, table), this.listForeignKeys(schema)]);
    return buildDDL({ dialect: 'double', schema, table, columns, indexes: [], foreignKeys: fks }) || `-- ${target}`;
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
    const target = qualified(schema, table, 'double');
    const tableColumns = await this.listColumns(schema, table);
    const where = buildWhereClause({
      filters: options?.filters,
      columns: tableColumns,
      quote: (name) => quoteId(name, 'double'),
      placeholder: (index) => `__f${index}__`
    });
    let whereSql = where.sql;
    where.params.forEach((value, index) => {
      whereSql = whereSql.split(`__f${index + 1}__`).join(sqlLiteral(value));
    });
    const order = buildOrderClause(options?.sort, tableColumns, (name) => quoteId(name, 'double'));
    const rows = await this.execute(
      `SELECT * FROM ${target}${whereSql}${order} LIMIT ${limit} OFFSET ${offset}`
    );
    let total: number | undefined;
    try {
      const countRows = await this.execute(`SELECT COUNT(*) AS C FROM ${target}${whereSql}`);
      total = Number(countRows[0]?.C || 0);
    } catch {
      total = undefined;
    }
    const columns = rows.length ? Object.keys(rows[0]) : tableColumns.map((c) => c.name);
    return {
      columns,
      rows: rowsToCells(rows, columns),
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
        parts.push(`${quoteId(column.name, 'double')} IS NULL`);
      } else {
        parts.push(`${quoteId(column.name, 'double')} = ${sqlLiteral(value)}`);
      }
    }
    if (!parts.length) throw new Error('缺少用于定位行的主键字段');
    return parts.join(' AND ');
  }

  async updateCell(request: UpdateCellRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const column = findColumn(columns, request.column);
    await this.execute(
      `UPDATE ${qualified(request.schema, request.table, 'double')} SET ${quoteId(
        column.name,
        'double'
      )} = ${sqlLiteral(request.value)} WHERE ${this.keyLiteral(columns, request.key)}`
    );
    return { affectedRows: 1, message: '已提交更新' };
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
    await this.execute(
      `INSERT INTO ${qualified(request.schema, request.table, 'double')} (${entries
        .map((entry) => quoteId(entry.column.name, 'double'))
        .join(', ')}) VALUES (${entries.map((entry) => sqlLiteral(entry.value)).join(', ')})`
    );
    return { affectedRows: 1, message: '已新增 1 行' };
  }

  async insertRows(request: ImportRowsRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const { columns: names, tuples } = normalizeRows(columns, request.rows);
    if (!tuples.length) return { affectedRows: 0, message: '没有可导入的数据' };
    const target = qualified(request.schema, request.table, 'double');
    const columnSql = names.map((name) => quoteId(name, 'double')).join(', ');
    const perBatch = 100;
    let inserted = 0;
    for (let index = 0; index < tuples.length; index += perBatch) {
      const chunk = tuples.slice(index, index + perBatch);
      const valuesSql = chunk
        .map((tuple) => `(${tuple.map((value) => sqlLiteral(value)).join(', ')})`)
        .join(', ');
      await this.execute(`INSERT INTO ${target} (${columnSql}) VALUES ${valuesSql}`);
      inserted += chunk.length;
    }
    return { affectedRows: inserted, message: `已导入 ${inserted} 行` };
  }

  async deleteRow(request: DeleteRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    await this.execute(
      `DELETE FROM ${qualified(request.schema, request.table, 'double')} WHERE ${this.keyLiteral(
        columns,
        request.key
      )}`
    );
    return { affectedRows: 1, message: '已提交删除' };
  }

  async query(sqlText: string): Promise<QueryResult> {
    const started = Date.now();
    const rows = await this.execute(sqlText);
    if (rows.length) {
      const columns = Object.keys(rows[0]);
      return {
        columns,
        rows: rowsToCells(rows, columns),
        elapsedMs: Date.now() - started,
        message: `${rows.length} 行`
      };
    }
    return {
      columns: ['result'],
      rows: [['OK']],
      elapsedMs: Date.now() - started,
      message: '执行成功'
    };
  }
}
