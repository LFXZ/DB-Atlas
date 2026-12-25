import { Client } from 'pg';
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

export class PostgresAdapter implements DbAdapter {
  readonly type: DbType = 'postgres';
  readonly kind = 'sql' as const;
  private client: Client | null = null;
  private backendPid?: number;

  constructor(private cfg: ConnectionConfig, private password: string) {}

  private db(): Client {
    if (!this.client) throw new Error('数据库连接尚未建立');
    return this.client;
  }

  async connect(): Promise<string> {
    this.client = new Client({
      host: this.cfg.host || '127.0.0.1',
      port: this.cfg.port || 5432,
      user: this.cfg.username || 'postgres',
      password: this.password,
      database: this.cfg.database || 'postgres',
      ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 12000,
      statement_timeout: 120000
    });
    await this.client.connect();
    const res = await this.client.query('SHOW server_version');
    const pidRes = await this.client.query('SELECT pg_backend_pid() AS pid');
    this.backendPid = Number(pidRes.rows[0]?.pid) || undefined;
    return `PostgreSQL ${res.rows[0]?.server_version || ''}`.trim();
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.end().catch(() => undefined);
      this.client = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    const res = await this.db().query(
      `SELECT nspname FROM pg_namespace
       WHERE nspname NOT IN ('pg_catalog','information_schema') AND nspname NOT LIKE 'pg_%'
       ORDER BY nspname`
    );
    return res.rows.map((r) => String(r.nspname));
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const res = await this.db().query(
      `SELECT c.relname AS name,
              CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'view' ELSE 'table' END AS kind
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m')
       ORDER BY (c.relkind IN ('v','m')), c.relname`,
      [schema]
    );
    return res.rows.map((r) => ({ name: String(r.name), schema, kind: r.kind as 'table' | 'view' }));
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const res = await this.db().query(
      `SELECT c.column_name AS name,
              c.data_type AS type,
              c.character_maximum_length AS len,
              c.is_nullable AS nullable,
              c.column_default AS def,
              (pk.column_name IS NOT NULL) AS is_pk
       FROM information_schema.columns c
       LEFT JOIN (
         SELECT kcu.table_schema, kcu.table_name, kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_name = tc.constraint_name
          AND kcu.table_schema = tc.table_schema
          AND kcu.table_name = tc.table_name
         WHERE tc.constraint_type = 'PRIMARY KEY'
       ) pk ON pk.table_schema = c.table_schema AND pk.table_name = c.table_name AND pk.column_name = c.column_name
       WHERE c.table_schema = $1 AND c.table_name = $2
       ORDER BY c.ordinal_position`,
      [schema, table]
    );
    return res.rows.map((r) => ({
      name: String(r.name),
      dataType: r.len ? `${r.type}(${r.len})` : String(r.type),
      nullable: String(r.nullable) === 'YES',
      primaryKey: Boolean(r.is_pk),
      defaultValue: r.def === null || r.def === undefined ? null : String(r.def)
    }));
  }

  async listIndexes(schema: string, table: string): Promise<IndexInfo[]> {
    const res = await this.db().query(
      `SELECT i.relname AS name, ix.indisunique AS unique, ix.indisprimary AS primary, a.attname AS column
       FROM pg_class t
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_index ix ON t.oid = ix.indrelid
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
       WHERE t.relname = $2 AND ns.nspname = $1
       ORDER BY i.relname, k.ord`,
      [schema, table]
    );
    return groupIndexes(
      res.rows.map((r) => ({
        name: String(r.name),
        column: String(r.column),
        unique: Boolean(r.unique),
        primary: Boolean(r.primary)
      }))
    );
  }

  async listSchemaMeta(schema: string): Promise<SchemaMeta> {
    const [columnsRes, indexesRes] = await Promise.all([
      this.db().query(
        `SELECT c.table_name AS tbl, c.column_name AS name, c.data_type AS type,
                c.character_maximum_length AS len, c.is_nullable AS nullable,
                c.column_default AS def, (pk.column_name IS NOT NULL) AS is_pk
         FROM information_schema.columns c
         LEFT JOIN (
           SELECT kcu.table_schema, kcu.table_name, kcu.column_name
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON kcu.constraint_name = tc.constraint_name
            AND kcu.table_schema = tc.table_schema
            AND kcu.table_name = tc.table_name
           WHERE tc.constraint_type = 'PRIMARY KEY'
         ) pk ON pk.table_schema = c.table_schema AND pk.table_name = c.table_name AND pk.column_name = c.column_name
         WHERE c.table_schema = $1
         ORDER BY c.table_name, c.ordinal_position`,
        [schema]
      ),
      this.db().query(
        `SELECT t.relname AS tbl, i.relname AS name, ix.indisunique AS unique,
                ix.indisprimary AS primary, a.attname AS column
         FROM pg_class t
         JOIN pg_namespace ns ON ns.oid = t.relnamespace
         JOIN pg_index ix ON t.oid = ix.indrelid
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
         WHERE ns.nspname = $1
         ORDER BY t.relname, i.relname, k.ord`,
        [schema]
      )
    ]);
    const columnsByTable = new Map<string, ColumnInfo[]>();
    for (const [table, rows] of groupByTable(columnsRes.rows, (r) => String(r.tbl))) {
      columnsByTable.set(
        table,
        rows.map((r) => ({
          name: String(r.name),
          dataType: r.len ? `${r.type}(${r.len})` : String(r.type),
          nullable: String(r.nullable) === 'YES',
          primaryKey: Boolean(r.is_pk),
          defaultValue: r.def === null || r.def === undefined ? null : String(r.def)
        }))
      );
    }
    const indexesByTable = new Map<string, IndexInfo[]>();
    for (const [table, rows] of groupByTable(indexesRes.rows, (r) => String(r.tbl))) {
      indexesByTable.set(
        table,
        groupIndexes(
          rows.map((r) => ({
            name: String(r.name),
            column: String(r.column),
            unique: Boolean(r.unique),
            primary: Boolean(r.primary)
          }))
        )
      );
    }
    return { columnsByTable, indexesByTable };
  }

  async listForeignKeys(schema: string): Promise<ForeignKeyInfo[]> {
    const res = await this.db().query(
      `SELECT con.conname AS name, t.relname AS "fromTable", a.attname AS "fromColumn",
              rt.relname AS "toTable", ra.attname AS "toColumn"
       FROM pg_constraint con
       JOIN pg_class t ON t.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_class rt ON rt.oid = con.confrelid
       JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, fattnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
       JOIN pg_attribute ra ON ra.attrelid = rt.oid AND ra.attnum = k.fattnum
       WHERE con.contype = 'f' AND n.nspname = $1
       ORDER BY con.conname, k.ord`,
      [schema]
    );
    return groupForeignKeys(
      res.rows.map((r) => ({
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
    return buildDDL({ dialect: 'double', schema, table, columns, indexes, foreignKeys: fks });
  }

  async preview(
    schema: string,
    table: string,
    page: number,
    pageSize: number,
    options?: PreviewOptions
  ): Promise<DataSet> {
    const started = Date.now();
    const target = qualified(schema, table, 'double');
    const limit = Math.max(1, Math.min(1000, Math.floor(pageSize)));
    const offset = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * limit);
    const quote = (name: string) => quoteId(name, 'double');
    const tableColumns = await this.listColumns(schema, table);
    const where = buildWhereClause({
      filters: options?.filters,
      columns: tableColumns,
      quote,
      placeholder: (index) => `$${index}`
    });
    const order = buildOrderClause(options?.sort, tableColumns, quote);
    const params = [...where.params, limit, offset];
    const res = await this.db().query(
      `SELECT * FROM ${target}${where.sql}${order} LIMIT $${where.params.length + 1} OFFSET $${
        where.params.length + 2
      }`,
      params
    );
    let total: number | undefined;
    try {
      const countRes = await this.db().query(
        `SELECT COUNT(*)::bigint AS c FROM ${target}${where.sql}`,
        where.params
      );
      total = Number(countRes.rows[0]?.c || 0);
    } catch {
      total = undefined;
    }
    const columns = (res.fields || []).map((f) => f.name);
    return {
      columns,
      rows: rowsToCells(res.rows, columns),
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
      quote: (name) => quoteId(name, 'double'),
      placeholder: (index) => `$${index}`,
      startIndex: 2
    });
    const res = await this.db().query(
      `UPDATE ${qualified(request.schema, request.table, 'double')} SET ${quoteId(
        column.name,
        'double'
      )} = $1 WHERE ${key.sql}`,
      [coerceValue(request.value), ...key.params]
    );
    return {
      affectedRows: res.rowCount || 0,
      message: res.rowCount ? `已更新 ${res.rowCount} 行` : '没有行被更新'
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
    const target = qualified(request.schema, request.table, 'double');
    const sql = entries.length
      ? `INSERT INTO ${target} (${entries
          .map((entry) => quoteId(entry.column.name, 'double'))
          .join(', ')}) VALUES (${entries.map((_entry, index) => `$${index + 1}`).join(', ')})`
      : `INSERT INTO ${target} DEFAULT VALUES`;
    const res = await this.db().query(
      sql,
      entries.map((entry) => coerceValue(entry.value))
    );
    return { affectedRows: res.rowCount || 1, message: '已新增 1 行' };
  }

  async insertRows(request: ImportRowsRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const { columns: names, tuples } = normalizeRows(columns, request.rows);
    if (!tuples.length) return { affectedRows: 0, message: '没有可导入的数据' };
    const target = qualified(request.schema, request.table, 'double');
    const columnSql = names.map((name) => quoteId(name, 'double')).join(', ');
    const perBatch = Math.max(1, Math.floor(50000 / names.length));
    let inserted = 0;
    for (let index = 0; index < tuples.length; index += perBatch) {
      const chunk = tuples.slice(index, index + perBatch);
      const params: unknown[] = [];
      let cursor = 1;
      const valuesSql = chunk
        .map((tuple) => {
          const placeholder = `(${names.map(() => `$${cursor++}`).join(', ')})`;
          params.push(...tuple);
          return placeholder;
        })
        .join(', ');
      const res = await this.db().query(
        `INSERT INTO ${target} (${columnSql}) VALUES ${valuesSql}`,
        params
      );
      inserted += res.rowCount || chunk.length;
    }
    return { affectedRows: inserted, message: `已导入 ${inserted} 行` };
  }

  async cancelQuery(): Promise<boolean> {
    const pid = this.backendPid;
    if (!pid) return false;
    const client = new Client({
      host: this.cfg.host || '127.0.0.1',
      port: this.cfg.port || 5432,
      user: this.cfg.username || 'postgres',
      password: this.password,
      database: this.cfg.database || 'postgres',
      ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 5000
    });
    try {
      await client.connect();
      const res = await client.query('SELECT pg_cancel_backend($1) AS ok', [pid]);
      return Boolean(res.rows?.[0]?.ok);
    } catch {
      return false;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async deleteRow(request: DeleteRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const key = buildKeyClause({
      key: request.key,
      columns,
      quote: (name) => quoteId(name, 'double'),
      placeholder: (index) => `$${index}`
    });
    const res = await this.db().query(
      `DELETE FROM ${qualified(request.schema, request.table, 'double')} WHERE ${key.sql}`,
      key.params
    );
    return {
      affectedRows: res.rowCount || 0,
      message: res.rowCount ? `已删除 ${res.rowCount} 行` : '没有行被删除'
    };
  }

  async query(sql: string): Promise<QueryResult> {
    const started = Date.now();
    const res = await this.db().query(sql);
    const columns = (res.fields || []).map((f) => f.name);
    if (columns.length) {
      return {
        columns,
        rows: rowsToCells(res.rows, columns),
        elapsedMs: Date.now() - started,
        message: `${res.rows.length} 行`
      };
    }
    return {
      columns: ['affectedRows'],
      rows: [[res.rowCount ?? 0]],
      affectedRows: res.rowCount ?? 0,
      elapsedMs: Date.now() - started,
      message: res.command || '执行成功'
    };
  }
}
