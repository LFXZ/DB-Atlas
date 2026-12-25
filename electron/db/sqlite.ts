import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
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
  buildKeyClause,
  buildOrderClause,
  buildWhereClause,
  coerceValue,
  findColumn,
  groupForeignKeys,
  groupIndexes,
  normalizeRows,
  quoteId,
  rowsToCells,
  toCell
} from './sqlUtils';

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const distDir = path.dirname(require.resolve('sql.js'));
    sqlJsPromise = initSqlJs({ locateFile: (file: string) => path.join(distDir, file) });
  }
  return sqlJsPromise;
}

export class SqliteAdapter implements DbAdapter {
  readonly type: DbType = 'sqlite';
  readonly kind = 'sql' as const;
  private db: Database | null = null;
  private filePath = '';
  /** 仅在发生写操作时回写文件，避免只读打开也改动数据库 */
  private dirty = false;

  constructor(private cfg: ConnectionConfig) {
    this.filePath = cfg.filePath || '';
  }

  private database(): Database {
    if (!this.db) throw new Error('数据库连接尚未建立');
    return this.db;
  }

  private all(sql: string, params: unknown[] = []): Record<string, unknown>[] {
    const stmt = this.database().prepare(sql);
    try {
      if (params.length) stmt.bind(params as never[]);
      const rows: Record<string, unknown>[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as Record<string, unknown>);
      return rows;
    } finally {
      stmt.free();
    }
  }

  private persist() {
    if (!this.filePath || !this.dirty) return;
    const data = Buffer.from(this.database().export());
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    try {
      // 先写临时文件再原子替换，避免写入中断损坏用户数据库
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, this.filePath);
      this.dirty = false;
    } catch (error) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // 忽略临时文件清理失败
      }
      throw error;
    }
  }

  async connect(): Promise<string> {
    if (!this.filePath) throw new Error('请先选择 SQLite 数据库文件');
    if (!fs.existsSync(this.filePath)) throw new Error(`文件不存在：${this.filePath}`);
    const SQL = await loadSqlJs();
    const buffer = fs.readFileSync(this.filePath);
    this.db = new SQL.Database(new Uint8Array(buffer));
    const rows = this.db.exec('SELECT sqlite_version() AS v');
    return `SQLite ${rows[0]?.values?.[0]?.[0] || ''}`.trim();
  }

  async close(): Promise<void> {
    if (this.db) {
      this.persist();
      this.db.close();
      this.db = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    return ['main'];
  }

  async listTables(_schema: string): Promise<TableInfo[]> {
    return this.all(
      `SELECT name, type FROM sqlite_master
       WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, name`
    ).map((r) => ({
      name: String(r.name),
      schema: 'main',
      kind: String(r.type) === 'view' ? 'view' : 'table'
    }));
  }

  async listColumns(_schema: string, table: string): Promise<ColumnInfo[]> {
    return this.all(`PRAGMA table_info(${quoteId(table, 'double')})`).map((r) => ({
      name: String(r.name),
      dataType: String(r.type || 'ANY'),
      nullable: Number(r.notnull) === 0 && Number(r.pk) === 0,
      primaryKey: Number(r.pk) > 0,
      defaultValue: r.dflt_value === null || r.dflt_value === undefined ? null : String(r.dflt_value)
    }));
  }

  async listIndexes(_schema: string, table: string): Promise<IndexInfo[]> {
    const list = this.all(`PRAGMA index_list(${quoteId(table, 'double')})`);
    const result: IndexInfo[] = [];
    for (const idx of list) {
      const name = String(idx.name);
      const columns = this.all(`PRAGMA index_info(${quoteId(name, 'double')})`)
        .sort((a, b) => Number(a.seqno) - Number(b.seqno))
        .map((c) => String(c.name));
      result.push({
        name,
        columns,
        unique: Number(idx.unique) === 1,
        primary: String(idx.origin) === 'pk'
      });
    }
    return result.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
  }

  async listForeignKeys(_schema: string): Promise<ForeignKeyInfo[]> {
    const tables = this.all(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    );
    const rows: { name: string; fromTable: string; fromColumn: string; toTable: string; toColumn: string }[] = [];
    for (const t of tables) {
      const table = String(t.name);
      const fks = this.all(`PRAGMA foreign_key_list(${quoteId(table, 'double')})`).sort(
        (a, b) => Number(a.id) - Number(b.id) || Number(a.seq) - Number(b.seq)
      );
      for (const fk of fks) {
        rows.push({
          name: `fk_${table}_${fk.id}`,
          fromTable: table,
          fromColumn: String(fk.from),
          toTable: String(fk.table),
          toColumn: String(fk.to)
        });
      }
    }
    return groupForeignKeys(rows);
  }

  async getDDL(_schema: string, table: string): Promise<string> {
    const rows = this.all(`SELECT sql FROM sqlite_master WHERE name = ?`, [table]);
    const sql = rows[0]?.sql;
    if (sql) return String(sql) + ';';
    const [columns, indexes, fks] = await Promise.all([
      this.listColumns('main', table),
      this.listIndexes('main', table),
      this.listForeignKeys('main')
    ]);
    return buildDDL({ dialect: 'double', schema: undefined, table, columns, indexes, foreignKeys: fks });
  }

  async preview(
    _schema: string,
    table: string,
    page: number,
    pageSize: number,
    options?: PreviewOptions
  ): Promise<DataSet> {
    const started = Date.now();
    const limit = Math.max(1, Math.min(1000, Math.floor(pageSize)));
    const offset = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * limit);
    const target = quoteId(table, 'double');
    const tableColumns = await this.listColumns('main', table);
    const quote = (name: string) => quoteId(name, 'double');
    const where = buildWhereClause({
      filters: options?.filters,
      columns: tableColumns,
      quote,
      placeholder: () => '?'
    });
    const order = buildOrderClause(options?.sort, tableColumns, quote);
    const computed = this.all(
      `SELECT * FROM ${target}${where.sql}${order} LIMIT ? OFFSET ?`,
      [...where.params, limit, offset]
    );
    let total: number | undefined;
    try {
      total = Number(
        this.all(`SELECT COUNT(*) AS c FROM ${target}${where.sql}`, where.params)[0]?.c || 0
      );
    } catch {
      total = undefined;
    }
    const columns = computed.length
      ? Object.keys(computed[0])
      : tableColumns.map((c) => c.name);
    return {
      columns,
      rows: rowsToCells(computed, columns),
      total,
      page,
      pageSize: limit,
      elapsedMs: Date.now() - started
    };
  }

  private exec(sqlText: string, params: unknown[] = []) {
    const stmt = this.database().prepare(sqlText);
    try {
      if (params.length) stmt.bind(params as never[]);
      stmt.step();
    } finally {
      stmt.free();
    }
  }

  async updateCell(request: UpdateCellRequest): Promise<MutationResult> {
    const columns = await this.listColumns('main', request.table);
    const column = findColumn(columns, request.column);
    const key = buildKeyClause({
      key: request.key,
      columns,
      quote: (name) => quoteId(name, 'double'),
      placeholder: () => '?'
    });
    this.exec(
      `UPDATE ${quoteId(request.table, 'double')} SET ${quoteId(column.name, 'double')} = ? WHERE ${key.sql}`,
      [coerceValue(request.value), ...key.params]
    );
    const affected = this.database().getRowsModified();
    if (affected) {
      this.dirty = true;
      this.persist();
    }
    return {
      affectedRows: affected,
      message: affected ? `已更新 ${affected} 行` : '没有行被更新'
    };
  }

  async insertRow(request: InsertRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns('main', request.table);
    const entries: { column: ColumnInfo; value: CellValue }[] = [];
    for (const [name, value] of Object.entries(request.values || {})) {
      if (value === undefined) continue;
      try {
        entries.push({ column: findColumn(columns, name), value });
      } catch {
        // 忽略未知字段
      }
    }
    const target = quoteId(request.table, 'double');
    const sql = entries.length
      ? `INSERT INTO ${target} (${entries.map((e) => quoteId(e.column.name, 'double')).join(', ')}) VALUES (${entries
          .map(() => '?')
          .join(', ')})`
      : `INSERT INTO ${target} DEFAULT VALUES`;
    this.exec(sql, entries.map((entry) => coerceValue(entry.value)));
    this.dirty = true;
    this.persist();
    return { affectedRows: 1, message: '已新增 1 行' };
  }

  async insertRows(request: ImportRowsRequest): Promise<MutationResult> {
    const columns = await this.listColumns('main', request.table);
    const { columns: names, tuples } = normalizeRows(columns, request.rows);
    if (!tuples.length) return { affectedRows: 0, message: '没有可导入的数据' };
    const target = quoteId(request.table, 'double');
    const columnSql = names.map((name) => quoteId(name, 'double')).join(', ');
    const rowPlaceholder = `(${names.map(() => '?').join(', ')})`;
    const perBatch = Math.max(1, Math.floor(900 / names.length));
    let inserted = 0;
    for (let index = 0; index < tuples.length; index += perBatch) {
      const chunk = tuples.slice(index, index + perBatch);
      // sql.js 不支持直接绑定布尔值，统一转成 0 / 1。
      const params = chunk.flat().map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value));
      this.exec(
        `INSERT INTO ${target} (${columnSql}) VALUES ${chunk.map(() => rowPlaceholder).join(', ')}`,
        params
      );
      inserted += chunk.length;
    }
    this.dirty = true;
    this.persist();
    return { affectedRows: inserted, message: `已导入 ${inserted} 行` };
  }

  async deleteRow(request: DeleteRowRequest): Promise<MutationResult> {
    const columns = await this.listColumns('main', request.table);
    const key = buildKeyClause({
      key: request.key,
      columns,
      quote: (name) => quoteId(name, 'double'),
      placeholder: () => '?'
    });
    this.exec(`DELETE FROM ${quoteId(request.table, 'double')} WHERE ${key.sql}`, key.params);
    const affected = this.database().getRowsModified();
    if (affected) {
      this.dirty = true;
      this.persist();
    }
    return {
      affectedRows: affected,
      message: affected ? `已删除 ${affected} 行` : '没有行被删除'
    };
  }

  async query(sqlText: string): Promise<QueryResult> {
    const started = Date.now();
    const results = this.database().exec(sqlText);
    const isWrite = /^\s*(insert|update|delete|create|drop|alter|replace|vacuum|attach|detach|pragma)\b/i.test(sqlText);
    if (isWrite) {
      this.dirty = true;
      this.persist();
    }
    if (results.length) {
      const last = results[results.length - 1];
      const columns = last.columns;
      const rows: CellValue[][] = last.values.map((row) => row.map((cell) => toCell(cell)));
      return {
        columns,
        rows,
        elapsedMs: Date.now() - started,
        message: `${rows.length} 行`
      };
    }
    const changed = this.database().getRowsModified();
    return {
      columns: ['affectedRows'],
      rows: [[changed]],
      affectedRows: changed,
      elapsedMs: Date.now() - started,
      message: '执行成功'
    };
  }
}
