import type {
  CellValue,
  ColumnFilter,
  ColumnInfo,
  ForeignKeyInfo,
  IndexInfo,
  SortSpec
} from '../../shared/types';

export type QuoteStyle = 'backtick' | 'double' | 'bracket';

export function quoteId(name: string, style: QuoteStyle): string {
  if (style === 'backtick') return '`' + name.replace(/`/g, '``') + '`';
  if (style === 'bracket') return '[' + name.replace(/]/g, ']]') + ']';
  return '"' + name.replace(/"/g, '""') + '"';
}

export function qualified(schema: string | undefined, table: string, style: QuoteStyle): string {
  return schema ? `${quoteId(schema, style)}.${quoteId(table, style)}` : quoteId(table, style);
}

const MAX_TEXT = 20000;

export function toCell(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean' || typeof value === 'string') {
    return typeof value === 'string' && value.length > MAX_TEXT
      ? value.slice(0, MAX_TEXT) + '…'
      : value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex').slice(0, 64)}`;
  if (Array.isArray(value)) return JSON.stringify(value).slice(0, MAX_TEXT);
  try {
    return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).slice(0, MAX_TEXT);
  } catch {
    return String(value);
  }
}

export function rowsToCells(rows: Record<string, unknown>[], columns: string[]): CellValue[][] {
  return rows.map((row) => columns.map((col) => toCell(row?.[col])));
}

export function groupIndexes(
  rows: { name: string; column: string; unique: number | boolean; primary: number | boolean }[]
): IndexInfo[] {
  const map = new Map<string, IndexInfo>();
  for (const row of rows) {
    let item = map.get(row.name);
    if (!item) {
      item = { name: row.name, columns: [], unique: Boolean(row.unique), primary: Boolean(row.primary) };
      map.set(row.name, item);
    }
    if (row.column) item.columns.push(row.column);
  }
  return [...map.values()].sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
}

export function groupForeignKeys(
  rows: { name: string; fromTable: string; fromColumn: string; toTable: string; toColumn: string }[]
): ForeignKeyInfo[] {
  const map = new Map<string, ForeignKeyInfo>();
  for (const row of rows) {
    const key = `${row.fromTable}.${row.name}`;
    let item = map.get(key);
    if (!item) {
      item = {
        name: row.name,
        fromTable: row.fromTable,
        fromColumns: [],
        toTable: row.toTable,
        toColumns: []
      };
      map.set(key, item);
    }
    item.fromColumns.push(row.fromColumn);
    item.toColumns.push(row.toColumn);
  }
  return [...map.values()];
}

export function buildDDL(input: {
  dialect: QuoteStyle;
  schema?: string;
  table: string;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  kind?: 'table' | 'view' | 'collection';
}): string {
  const q = (name: string) => quoteId(name, input.dialect);
  if (input.kind === 'view') {
    return `-- View ${input.schema ? input.schema + '.' : ''}${input.table}\n-- 具体定义请在数据库中查看视图源码`;
  }
  const pkColumns = input.columns.filter((c) => c.primaryKey).map((c) => c.name);
  const lines: string[] = [];
  for (const col of input.columns) {
    let line = '  ' + q(col.name) + ' ' + (col.dataType || 'TEXT');
    if (!col.nullable) line += ' NOT NULL';
    if (col.defaultValue !== undefined && col.defaultValue !== null && String(col.defaultValue) !== '') {
      line += ' DEFAULT ' + String(col.defaultValue);
    }
    lines.push(line);
  }
  if (pkColumns.length) {
    lines.push('  PRIMARY KEY (' + pkColumns.map(q).join(', ') + ')');
  }
  for (const fk of input.foreignKeys) {
    if (fk.fromTable !== input.table) continue;
    lines.push(
      '  CONSTRAINT ' +
        q(fk.name) +
        ' FOREIGN KEY (' +
        fk.fromColumns.map(q).join(', ') +
        ') REFERENCES ' +
        (input.schema ? q(input.schema) + '.' : '') +
        q(fk.toTable) +
        ' (' +
        fk.toColumns.map(q).join(', ') +
        ')'
    );
  }
  let ddl = `CREATE TABLE ${input.schema ? q(input.schema) + '.' : ''}${q(input.table)} (\n${lines.join(',\n')}\n);`;
  if (input.indexes.length) {
    ddl += '\n';
    for (const idx of input.indexes) {
      if (idx.primary) continue;
      ddl += `\nCREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${q(idx.name)} ON ${
        input.schema ? q(input.schema) + '.' : ''
      }${q(input.table)} (${idx.columns.map(q).join(', ')});`;
    }
  }
  return ddl;
}

/** 按表名分组批量元数据；键统一转小写，便于大小写不敏感查找。 */
export function groupByTable<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item).toLowerCase();
    const list = map.get(name);
    if (list) list.push(item);
    else map.set(name, [item]);
  }
  return map;
}

/** 在已知字段清单中按大小写不敏感查找，避免把用户输入直接拼进 SQL 标识符。 */
export function findColumn(columns: ColumnInfo[], name: string): ColumnInfo {
  const lower = String(name || '').toLowerCase();
  const found = columns.find((column) => column.name.toLowerCase() === lower);
  if (!found) throw new Error(`字段不存在：${name}`);
  return found;
}

/** 表单输入的字符串尽量还原为数字，便于数据库按数值比较。 */
export function coerceValue(value: CellValue): CellValue {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed !== '' && trimmed.length <= 32 && /^-?\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) return num;
    }
  }
  return value;
}

/**
 * 导入时按所有行的字段并集生成列清单与二维值，字段名大小写不敏感，
 * 未知字段忽略，缺失字段补 NULL，便于各适配器一次性批量插入。
 */
export function normalizeRows(
  columns: ColumnInfo[],
  rows: Record<string, CellValue>[]
): { columns: string[]; tuples: CellValue[][] } {
  const picked = new Map<string, ColumnInfo>();
  for (const row of rows) {
    for (const key of Object.keys(row || {})) {
      try {
        const column = findColumn(columns, key);
        const lower = column.name.toLowerCase();
        if (!picked.has(lower)) picked.set(lower, column);
      } catch {
        // 忽略未知字段
      }
    }
  }
  const defs = [...picked.values()];
  if (!defs.length) throw new Error('没有可导入的字段');
  const tuples = rows.map((row) => {
    const byName = new Map<string, CellValue>();
    for (const [key, value] of Object.entries(row || {})) {
      byName.set(key.toLowerCase(), value);
    }
    return defs.map((column) => {
      const value = byName.get(column.name.toLowerCase());
      if (value === undefined || value === null || value === '') return null;
      return coerceValue(value);
    });
  });
  return { columns: defs.map((column) => column.name), tuples };
}

export function sqlLiteral(value: CellValue, boolAsInt = false): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') {
    return boolAsInt ? (value ? '1' : '0') : value ? 'TRUE' : 'FALSE';
  }
  return "'" + String(value).replace(/'/g, "''") + "'";
}

export interface WhereBuildOptions {
  filters?: ColumnFilter[];
  columns: ColumnInfo[];
  quote: (name: string) => string;
  placeholder: (index: number) => string;
  startIndex?: number;
}

/** 根据白名单字段构建 WHERE，未知字段会被忽略，值全部参数化。 */
export function buildWhereClause(options: WhereBuildOptions): { sql: string; params: CellValue[] } {
  const parts: string[] = [];
  const params: CellValue[] = [];
  let cursor = options.startIndex ?? 1;
  for (const filter of options.filters || []) {
    if (!filter || !filter.column) continue;
    let column: ColumnInfo;
    try {
      column = findColumn(options.columns, filter.column);
    } catch {
      continue;
    }
    const col = options.quote(column.name);
    let condition = '';
    switch (filter.op) {
      case 'is-null':
        condition = `${col} IS NULL`;
        break;
      case 'not-null':
        condition = `${col} IS NOT NULL`;
        break;
      case 'contains': {
        const value = filter.value === null || filter.value === undefined ? '' : String(filter.value);
        condition = `${col} LIKE ${options.placeholder(cursor++)}`;
        params.push(`%${value}%`);
        break;
      }
      default: {
        const symbol =
          filter.op === 'eq'
            ? '='
            : filter.op === 'ne'
              ? '<>'
              : filter.op === 'gt'
                ? '>'
                : filter.op === 'gte'
                  ? '>='
                  : filter.op === 'lt'
                    ? '<'
                    : '<=';
        condition = `${col} ${symbol} ${options.placeholder(cursor++)}`;
        params.push(coerceValue(filter.value ?? null));
        break;
      }
    }
    if (!condition) continue;
    parts.push(parts.length ? `${filter.connector === 'or' ? 'OR' : 'AND'} ${condition}` : condition);
  }
  return { sql: parts.length ? ` WHERE ${parts.join(' ')}` : '', params };
}

export function buildOrderClause(
  sort: SortSpec | null | undefined,
  columns: ColumnInfo[],
  quote: (name: string) => string
): string {
  if (!sort || !sort.column) return '';
  try {
    const column = findColumn(columns, sort.column);
    return ` ORDER BY ${quote(column.name)} ${sort.dir === 'desc' ? 'DESC' : 'ASC'}`;
  } catch {
    return '';
  }
}

export interface KeyClauseOptions {
  key: Record<string, CellValue>;
  columns: ColumnInfo[];
  quote: (name: string) => string;
  placeholder: (index: number) => string;
  startIndex?: number;
}

/** 用主键（或唯一字段）构建定位条件；空主键直接拒绝，防止全表更新/删除。 */
export function buildKeyClause(options: KeyClauseOptions): {
  sql: string;
  params: CellValue[];
  nextIndex: number;
} {
  const parts: string[] = [];
  const params: CellValue[] = [];
  let cursor = options.startIndex ?? 1;
  for (const [name, value] of Object.entries(options.key || {})) {
    const column = findColumn(options.columns, name);
    if (value === null || value === undefined) {
      parts.push(`${options.quote(column.name)} IS NULL`);
    } else {
      parts.push(`${options.quote(column.name)} = ${options.placeholder(cursor++)}`);
      params.push(coerceValue(value));
    }
  }
  if (!parts.length) throw new Error('缺少用于定位行的主键字段');
  return { sql: parts.join(' AND '), params, nextIndex: cursor };
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const result: R[] = new Array(items.length);
  let cursor = 0;
  const workers = new Array(Math.min(limit, items.length || 1)).fill(0).map(async () => {
    while (cursor < items.length) {
      const index = cursor++;
      result[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return result;
}
