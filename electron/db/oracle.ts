import oracledb from 'oracledb';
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

const SYSTEM_USERS = new Set([
  'SYS', 'SYSTEM', 'OUTLN', 'XDB', 'WMSYS', 'ORDSYS', 'ORDDATA', 'CTXSYS', 'ANONYMOUS',
  'MDSYS', 'DBSNMP', 'APPQOSSYS', 'GSMADMIN_INTERNAL', 'OJVMSYS', 'LBACSYS', 'DVSYS',
  'DVF', 'AUDSYS', 'ORDPLUGINS', 'SI_INFORMTN_SCHEMA', 'OLAPSYS', 'MDDATA', 'REMOTE_SCHEDULER_AGENT'
]);

export class OracleAdapter implements DbAdapter {
  readonly type: DbType = 'oracle';
  readonly kind = 'sql' as const;
  private conn: oracledb.Connection | null = null;

  constructor(private cfg: ConnectionConfig, private password: string) {}

  private db(): oracledb.Connection {
    if (!this.conn) throw new Error('数据库连接尚未建立');
    return this.conn;
  }

  async connect(): Promise<string> {
    const connectString =
      this.cfg.options?.connectString ||
      `${this.cfg.host || '127.0.0.1'}:${this.cfg.port || 1521}/${this.cfg.database || 'ORCL'}`;
    this.conn = await oracledb.getConnection({
      user: (this.cfg.username || '').toUpperCase(),
      password: this.password,
      connectString
    });
    try {
      const res = await this.conn.execute('SELECT banner AS v FROM v$version WHERE ROWNUM = 1');
      return String((res.rows as unknown[][])?.[0]?.[0] || 'Oracle');
    } catch {
      return 'Oracle Database';
    }
  }

  async close(): Promise<void> {
    if (this.conn) {
      await this.conn.close().catch(() => undefined);
      this.conn = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    const res = await this.db().execute('SELECT username AS name FROM all_users ORDER BY username');
    return (res.rows as unknown[][])
      .map((r) => String(r[0]))
      .filter((name) => !SYSTEM_USERS.has(name));
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const res = await this.db().execute(
      `SELECT object_name AS name, object_type AS type FROM all_objects
       WHERE owner = :owner AND object_type IN ('TABLE','VIEW') AND object_name NOT LIKE 'BIN$%'
       ORDER BY CASE object_type WHEN 'TABLE' THEN 0 ELSE 1 END, object_name`,
      { owner: schema }
    );
    return (res.rows as unknown[][]).map((r) => ({
      name: String(r[0]),
      schema,
      kind: String(r[1]) === 'VIEW' ? 'view' : 'table'
    }));
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const res = await this.db().execute(
      `SELECT c.column_name AS name,
              CASE WHEN c.data_type IN ('NUMBER','FLOAT') AND c.data_precision IS NOT NULL
                   THEN c.data_type || '(' || c.data_precision || ',' || NVL(c.data_scale,0) || ')'
                   WHEN c.data_type IN ('VARCHAR2','CHAR','NVARCHAR2','NCHAR','RAW')
                   THEN c.data_type || '(' || c.data_length || ')'
                   ELSE c.data_type END AS type,
              c.nullable AS nullable,
              c.data_default AS def,
              CASE WHEN pk.column_name IS NULL THEN 0 ELSE 1 END AS is_pk
       FROM all_tab_columns c
       LEFT JOIN (
         SELECT cc.owner, cc.table_name, cc.column_name
         FROM all_constraints con
         JOIN all_cons_columns cc ON cc.owner = con.owner AND cc.constraint_name = con.constraint_name
         WHERE con.constraint_type = 'P'
       ) pk ON pk.owner = c.owner AND pk.table_name = c.table_name AND pk.column_name = c.column_name
       WHERE c.owner = :owner AND c.table_name = :table_name
       ORDER BY c.column_id`,
      { owner: schema, table_name: table }
    );
    return (res.rows as unknown[][]).map((r) => ({
      name: String(r[0]),
      dataType: String(r[1]),
      nullable: String(r[2]) === 'Y',
      primaryKey: Number(r[4]) === 1,
      defaultValue: r[3] === null || r[3] === undefined ? null : String(r[3]).trim()
    }));
  }

  async listIndexes(schema: string, table: string): Promise<IndexInfo[]> {
    const res = await this.db().execute(
      `SELECT i.index_name AS name, i.uniqueness AS uniq, ic.column_name AS col,
              CASE WHEN cons.constraint_type = 'P' THEN 1 ELSE 0 END AS is_pk
       FROM all_indexes i
       JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name
       LEFT JOIN all_constraints cons
         ON cons.owner = i.owner AND cons.index_name = i.index_name
        AND cons.table_name = i.table_name AND cons.constraint_type = 'P'
       WHERE i.table_owner = :owner AND i.table_name = :table_name
       ORDER BY i.index_name, ic.column_position`,
      { owner: schema, table_name: table }
    );
    return groupIndexes(
      (res.rows as unknown[][]).map((r) => ({
        name: String(r[0]),
        column: String(r[2]),
        unique: String(r[1]) === 'UNIQUE',
        primary: Number(r[3]) === 1
      }))
    );
  }

  async listSchemaMeta(schema: string): Promise<SchemaMeta> {
    const [columnsRes, indexesRes] = await Promise.all([
      this.db().execute(
        `SELECT c.table_name AS tbl, c.column_name AS name,
                CASE WHEN c.data_type IN ('NUMBER','FLOAT') AND c.data_precision IS NOT NULL
                     THEN c.data_type || '(' || c.data_precision || ',' || NVL(c.data_scale,0) || ')'
                     WHEN c.data_type IN ('VARCHAR2','CHAR','NVARCHAR2','NCHAR','RAW')
                     THEN c.data_type || '(' || c.data_length || ')'
                     ELSE c.data_type END AS type,
                c.nullable AS nullable, c.data_default AS def,
                CASE WHEN pk.column_name IS NULL THEN 0 ELSE 1 END AS is_pk
         FROM all_tab_columns c
         LEFT JOIN (
           SELECT cc.owner, cc.table_name, cc.column_name
           FROM all_constraints con
           JOIN all_cons_columns cc ON cc.owner = con.owner AND cc.constraint_name = con.constraint_name
           WHERE con.constraint_type = 'P'
         ) pk ON pk.owner = c.owner AND pk.table_name = c.table_name AND pk.column_name = c.column_name
         WHERE c.owner = :owner
         ORDER BY c.table_name, c.column_id`,
        { owner: schema },
        { outFormat: oracledb.OUT_FORMAT_ARRAY }
      ),
      this.db().execute(
        `SELECT i.table_name AS tbl, i.index_name AS name, i.uniqueness AS uniq, ic.column_name AS col,
                CASE WHEN cons.constraint_type = 'P' THEN 1 ELSE 0 END AS is_pk
         FROM all_indexes i
         JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name
         LEFT JOIN all_constraints cons
           ON cons.owner = i.owner AND cons.index_name = i.index_name
          AND cons.table_name = i.table_name AND cons.constraint_type = 'P'
         WHERE i.table_owner = :owner
         ORDER BY i.table_name, i.index_name, ic.column_position`,
        { owner: schema },
        { outFormat: oracledb.OUT_FORMAT_ARRAY }
      )
    ]);
    const columnsByTable = new Map<string, ColumnInfo[]>();
    for (const [table, rows] of groupByTable(
      columnsRes.rows as unknown[][],
      (r) => String(r[0])
    )) {
      columnsByTable.set(
        table,
        rows.map((r) => ({
          name: String(r[1]),
          dataType: String(r[2]),
          nullable: String(r[3]) === 'Y',
          primaryKey: Number(r[5]) === 1,
          defaultValue: r[4] === null || r[4] === undefined ? null : String(r[4]).trim()
        }))
      );
    }
    const indexesByTable = new Map<string, IndexInfo[]>();
    for (const [table, rows] of groupByTable(
      indexesRes.rows as unknown[][],
      (r) => String(r[0])
    )) {
      indexesByTable.set(
        table,
        groupIndexes(
          rows.map((r) => ({
            name: String(r[1]),
            column: String(r[3]),
            unique: String(r[2]) === 'UNIQUE',
            primary: Number(r[4]) === 1
          }))
        )
      );
    }
    return { columnsByTable, indexesByTable };
  }

  async listForeignKeys(schema: string): Promise<ForeignKeyInfo[]> {
    const res = await this.db().execute(
      `SELECT con.constraint_name AS name, con.table_name AS from_table, cc.column_name AS from_col,
              pk.table_name AS to_table, pcc.column_name AS to_col
       FROM all_constraints con
       JOIN all_cons_columns cc ON cc.owner = con.owner AND cc.constraint_name = con.constraint_name
       JOIN all_constraints pk ON pk.owner = con.r_owner AND pk.constraint_name = con.r_constraint_name
       JOIN all_cons_columns pcc
         ON pcc.owner = pk.owner AND pcc.constraint_name = pk.constraint_name AND pcc.position = cc.position
       WHERE con.constraint_type = 'R' AND con.owner = :owner
       ORDER BY con.table_name, con.constraint_name, cc.position`,
      { owner: schema }
    );
    return groupForeignKeys(
      (res.rows as unknown[][]).map((r) => ({
        name: String(r[0]),
        fromTable: String(r[1]),
        fromColumn: String(r[2]),
        toTable: String(r[3]),
        toColumn: String(r[4])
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
    const limit = Math.max(1, Math.min(1000, Math.floor(pageSize)));
    const offset = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * limit);
    const target = qualified(schema, table, 'double');
    const quote = (name: string) => quoteId(name, 'double');
    const tableColumns = await this.listColumns(schema, table);
    const where = buildWhereClause({
      filters: options?.filters,
      columns: tableColumns,
      quote,
      placeholder: (index) => `:f${index}`
    });
    const order = buildOrderClause(options?.sort, tableColumns, quote);
    const binds: Record<string, unknown> = { off: offset, lim: limit };
    where.params.forEach((value, index) => {
      binds[`f${index + 1}`] = value;
    });
    const res = await this.db().execute(
      `SELECT * FROM ${target}${where.sql}${order} OFFSET :off ROWS FETCH NEXT :lim ROWS ONLY`,
      binds as never,
      { outFormat: oracledb.OUT_FORMAT_ARRAY, fetchArraySize: 200 }
    );
    let total: number | undefined;
    try {
      const countBinds: Record<string, unknown> = {};
      where.params.forEach((value, index) => {
        countBinds[`f${index + 1}`] = value;
      });
      const countRes = await this.db().execute(
        `SELECT COUNT(*) FROM ${target}${where.sql}`,
        countBinds as never
      );
      total = Number((countRes.rows as unknown[][])?.[0]?.[0] || 0);
    } catch {
      total = undefined;
    }
    const columns = (res.metaData || []).map((m) => m.name);
    return {
      columns,
      rows: rowsToCells(
        (res.rows as unknown[][]).map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))),
        columns
      ),
      total,
      page,
      pageSize: limit,
      elapsedMs: Date.now() - started
    };
  }

  private keyBinds(columns: ColumnInfo[], key: Record<string, CellValue>) {
    const parts: string[] = [];
    const binds: Record<string, unknown> = {};
    let index = 1;
    for (const [name, value] of Object.entries(key || {})) {
      const column = findColumn(columns, name);
      if (value === null || value === undefined) {
        parts.push(`${quoteId(column.name, 'double')} IS NULL`);
      } else {
        binds[`k${index}`] = coerceValue(value);
        parts.push(`${quoteId(column.name, 'double')} = :k${index}`);
        index += 1;
      }
    }
    if (!parts.length) throw new Error('缺少用于定位行的主键字段');
    return { sql: parts.join(' AND '), binds };
  }

  async updateCell(request: UpdateCellRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const column = findColumn(columns, request.column);
    const key = this.keyBinds(columns, request.key);
    const res = await this.db().execute(
      `UPDATE ${qualified(request.schema, request.table, 'double')} SET ${quoteId(
        column.name,
        'double'
      )} = :v WHERE ${key.sql}`,
      { ...key.binds, v: coerceValue(request.value) } as never,
      { autoCommit: true }
    );
    const affected = res.rowsAffected ?? 0;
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
    const binds: Record<string, unknown> = {};
    entries.forEach((entry, index) => {
      binds[`v${index + 1}`] = coerceValue(entry.value);
    });
    const res = await this.db().execute(
      `INSERT INTO ${qualified(request.schema, request.table, 'double')} (${entries
        .map((entry) => quoteId(entry.column.name, 'double'))
        .join(', ')}) VALUES (${entries.map((_entry, index) => `:v${index + 1}`).join(', ')})`,
      binds as never,
      { autoCommit: true }
    );
    return { affectedRows: res.rowsAffected ?? 1, message: '已新增 1 行' };
  }

  async insertRows(request: ImportRowsRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const { columns: names, tuples } = normalizeRows(columns, request.rows);
    if (!tuples.length) return { affectedRows: 0, message: '没有可导入的数据' };
    const target = qualified(request.schema, request.table, 'double');
    const columnSql = names.map((name) => quoteId(name, 'double')).join(', ');
    const placeholder = names.map((_name, index) => `:${index + 1}`).join(', ');
    const binds = tuples.map((tuple) =>
      tuple.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value))
    );
    const res = await this.db().executeMany(
      `INSERT INTO ${target} (${columnSql}) VALUES (${placeholder})`,
      binds as never,
      { autoCommit: true }
    );
    const inserted = res.rowsAffected ?? tuples.length;
    return { affectedRows: inserted, message: `已导入 ${inserted} 行` };
  }

  async deleteRow(request: DeleteRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns(request.schema, request.table);
    const key = this.keyBinds(columns, request.key);
    const res = await this.db().execute(
      `DELETE FROM ${qualified(request.schema, request.table, 'double')} WHERE ${key.sql}`,
      key.binds as never,
      { autoCommit: true }
    );
    const affected = res.rowsAffected ?? 0;
    return { affectedRows: affected, message: affected ? `已删除 ${affected} 行` : '没有行被删除' };
  }

  async query(sqlText: string): Promise<QueryResult> {
    const started = Date.now();
    const res = await this.db().execute(sqlText, [], {
      outFormat: oracledb.OUT_FORMAT_ARRAY,
      autoCommit: true,
      fetchArraySize: 500
    });
    const columns = (res.metaData || []).map((m) => m.name);
    if (columns.length) {
      const rows = (res.rows as unknown[][]) || [];
      return {
        columns,
        rows: rowsToCells(
          rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))),
          columns
        ),
        elapsedMs: Date.now() - started,
        message: `${rows.length} 行`
      };
    }
    return {
      columns: ['affectedRows'],
      rows: [[res.rowsAffected ?? 0]],
      affectedRows: res.rowsAffected ?? 0,
      elapsedMs: Date.now() - started,
      message: '执行成功'
    };
  }
}
