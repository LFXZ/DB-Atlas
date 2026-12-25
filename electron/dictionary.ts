import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import StreamZip from 'node-stream-zip';
import type {
  ColumnInfo,
  DictionaryColumnMapping,
  DictionaryImportProgress,
  DictionaryImportResult,
  DictionaryPreview,
  DictionaryStatus,
  DictionaryTableDetail,
  DictionaryTablePage,
  ForeignKeyInfo,
  TableInfo
} from '../shared/types';

const DICTIONARY_FILE = 'dictionary.db';

interface DictionaryTableMeta {
  table: string;
  module?: string;
  displayName?: string;
  comment?: string;
  columnCount: number;
}

export interface DictionaryColumn {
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

export interface DictionaryColumnHit {
  table: string;
  column: string;
  displayName?: string;
  dataType?: string;
  comment?: string;
}

interface IndexEntry {
  file: string;
  table: string;
  displayName?: string;
  moduleCode?: string;
  moduleName?: string;
}

interface ParsedColumn {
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

interface ParsedModel {
  displayName?: string;
  columns: ParsedColumn[];
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;
let db: Database | null = null;
let importing = false;
let cancelRequested = false;
let status: DictionaryStatus = emptyStatus();
let tableMap = new Map<string, DictionaryTableMeta>();
let columnCache = new Map<string, DictionaryColumn[]>();

function emptyStatus(): DictionaryStatus {
  return { imported: false, tableCount: 0, columnCount: 0, moduleCount: 0, warnings: 0 };
}

function dictionaryPath(): string {
  return path.join(app.getPath('userData'), DICTIONARY_FILE);
}

function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const distDir = path.dirname(require.resolve('sql.js'));
    sqlJsPromise = initSqlJs({ locateFile: (file: string) => path.join(distDir, file) });
  }
  return sqlJsPromise;
}

function all(target: Database, sql: string, params: unknown[] = []): Record<string, unknown>[] {
  const stmt = target.prepare(sql);
  try {
    if (params.length) stmt.bind(params as never[]);
    const rows: Record<string, unknown>[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as Record<string, unknown>);
    return rows;
  } finally {
    stmt.free();
  }
}

function normalize(name: string): string {
  return String(name || '').trim().toLowerCase();
}

function baseName(name: string): string {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1) : name;
}

export function isDictionaryReady(): boolean {
  return Boolean(db && status.imported);
}

export function getDictionaryStatus(): DictionaryStatus {
  return { ...status };
}

/** 请求取消正在进行的字典导入，保留当前已生效的字典。 */
export function requestCancelDictionaryImport(): boolean {
  if (!importing) return false;
  cancelRequested = true;
  return true;
}

export async function initDictionary(): Promise<DictionaryStatus> {
  try {
    const file = dictionaryPath();
    if (!fs.existsSync(file)) {
      status = emptyStatus();
      return getDictionaryStatus();
    }
    const SQL = await loadSqlJs();
    db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
    loadMeta();
  } catch (error) {
    console.error('[dictionary] 载入失败', error);
    db = null;
    status = emptyStatus();
    tableMap = new Map();
    columnCache = new Map();
  }
  return getDictionaryStatus();
}

function loadMeta() {
  if (!db) return;
  const meta = new Map<string, string>();
  for (const row of all(db, 'SELECT key, value FROM dict_meta')) {
    meta.set(String(row.key), String(row.value ?? ''));
  }
  tableMap = new Map();
  columnCache = new Map();
  for (const row of all(
    db,
    'SELECT table_name, module_name, display_name, comment, column_count FROM dict_tables'
  )) {
    const table = String(row.table_name);
    tableMap.set(normalize(table), {
      table,
      module: row.module_name ? String(row.module_name) : undefined,
      displayName: row.display_name ? String(row.display_name) : undefined,
      comment: row.comment ? String(row.comment) : undefined,
      columnCount: Number(row.column_count || 0)
    });
  }
  const file = dictionaryPath();
  status = {
    imported: true,
    fileName: meta.get('fileName') || path.basename(file),
    sourcePath: meta.get('sourcePath') || undefined,
    title: meta.get('title') || undefined,
    importedAt: Number(meta.get('importedAt') || 0) || undefined,
    tableCount: Number(meta.get('tableCount') || tableMap.size),
    columnCount: Number(meta.get('columnCount') || 0),
    moduleCount: Number(meta.get('moduleCount') || 0),
    warnings: Number(meta.get('warnings') || 0),
    sizeBytes: fs.existsSync(file) ? fs.statSync(file).size : undefined
  };
}

/** 字典中收录的全部表名，用于和当前数据库做差异对比。 */
export function listDictionaryTables(): string[] {
  return [...tableMap.values()].map((meta) => meta.table);
}

/** 分页浏览字典中的表，支持按表名 / 中文名 / 模块 / 说明搜索。 */
export function browseDictionaryTables(
  options: { keyword?: string; offset?: number; limit?: number } = {}
): DictionaryTablePage {
  const keyword = normalize(options.keyword || '');
  const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 100)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const matched = [...tableMap.values()]
    .filter((meta) => {
      if (!keyword) return true;
      return [meta.table, meta.displayName, meta.module, meta.comment].some(
        (value) => value && normalize(String(value)).includes(keyword)
      );
    })
    .sort(
      (a, b) =>
        String(a.module || '').localeCompare(String(b.module || ''), 'zh-CN') ||
        a.table.localeCompare(b.table, 'zh-CN')
    );
  return {
    tables: matched.slice(offset, offset + limit).map((meta) => ({
      table: meta.table,
      displayName: meta.displayName,
      module: meta.module,
      comment: meta.comment,
      columnCount: meta.columnCount
    })),
    total: matched.length,
    offset,
    limit,
    hasMore: offset + limit < matched.length
  };
}

/** 读取单张字典表的元信息与全部字段。 */
export function getDictionaryTableDetail(tableName: string): DictionaryTableDetail | null {
  const meta = lookupDictionaryTable(tableName);
  if (!meta) return null;
  return {
    table: meta.table,
    displayName: meta.displayName,
    module: meta.module,
    comment: meta.comment,
    columns: getDictionaryColumns(meta.table)
  };
}

export function lookupDictionaryTable(name: string): DictionaryTableMeta | undefined {
  if (!tableMap.size) return undefined;
  const direct = tableMap.get(normalize(name));
  if (direct) return direct;
  const short = baseName(name);
  if (short !== name) return tableMap.get(normalize(short));
  return undefined;
}

export function getDictionaryColumns(tableName: string): DictionaryColumn[] {
  if (!db) return [];
  const key = normalize(tableName);
  const cached = columnCache.get(key);
  if (cached) return cached;
  let rows = all(
    db,
    `SELECT column_name, display_name, data_type, required, default_value, enum_values, tag, is_pk, ref_table
     FROM dict_columns WHERE table_name = ? COLLATE NOCASE ORDER BY ordinal`,
    [tableName]
  );
  if (!rows.length) {
    const short = baseName(tableName);
    if (short !== tableName) {
      rows = all(
        db,
        `SELECT column_name, display_name, data_type, required, default_value, enum_values, tag, is_pk, ref_table
         FROM dict_columns WHERE table_name = ? COLLATE NOCASE ORDER BY ordinal`,
        [short]
      );
    }
  }
  const columns: DictionaryColumn[] = rows.map((row) => ({
    name: String(row.column_name),
    displayName: row.display_name ? String(row.display_name) : undefined,
    dataType: row.data_type ? String(row.data_type) : undefined,
    required: Number(row.required) === 1,
    defaultValue: row.default_value ? String(row.default_value) : undefined,
    enumValues: row.enum_values ? String(row.enum_values) : undefined,
    tag: row.tag ? String(row.tag) : undefined,
    isPk: Number(row.is_pk) === 1,
    referenceTable: row.ref_table ? String(row.ref_table) : undefined
  }));
  if (columnCache.size > 800) columnCache.clear();
  columnCache.set(key, columns);
  return columns;
}

/**
 * 跨全量字典检索字段（表名 / 字段名 / 中文名 / 标签），用于侧栏字段搜索，
 * 不受 Schema 大小时只索引前 80 张表的影响。
 */
export function searchDictionaryColumns(keyword: string, limit = 200): DictionaryColumnHit[] {
  if (!db) return [];
  const kw = String(keyword || '').trim();
  if (kw.length < 2) return [];
  const like = `%${kw}%`;
  const rows = all(
    db,
    `SELECT table_name, column_name, display_name, data_type, tag
     FROM dict_columns
     WHERE column_name LIKE ? COLLATE NOCASE
        OR display_name LIKE ? COLLATE NOCASE
        OR tag LIKE ? COLLATE NOCASE
     LIMIT ${Math.max(1, Math.min(1000, Math.floor(limit)))}`,
    [like, like, like]
  );
  return rows.map((row) => {
    const displayName = row.display_name ? String(row.display_name) : undefined;
    const tag = row.tag ? String(row.tag) : undefined;
    return {
      table: String(row.table_name),
      column: String(row.column_name),
      displayName,
      dataType: row.data_type ? String(row.data_type) : undefined,
      comment: displayName || tag
    };
  });
}

export function overlayTableInfo(table: TableInfo): TableInfo {
  const info = lookupDictionaryTable(table.name);
  if (!info) return table;
  const extraComment =
    info.comment && info.comment !== info.displayName ? info.comment : undefined;
  return {
    ...table,
    displayName: info.displayName || table.displayName,
    comment: table.comment || extraComment,
    dictionary: true
  };
}

export function overlayColumns(tableName: string, columns: ColumnInfo[]): ColumnInfo[] {
  const dictionary = getDictionaryColumns(tableName);
  if (!dictionary.length) return columns;
  const map = new Map(dictionary.map((column) => [normalize(column.name), column]));
  const hasPrimaryKey = columns.some((column) => column.primaryKey);
  return columns.map((column) => {
    const info = map.get(normalize(column.name));
    if (!info) return column;
    const fromDictionary = !column.primaryKey && !hasPrimaryKey && info.isPk;
    return {
      ...column,
      primaryKey: column.primaryKey || fromDictionary,
      pkFromDictionary: fromDictionary || undefined,
      nullable: column.primaryKey || fromDictionary ? false : column.nullable,
      displayName:
        info.displayName && info.displayName !== column.name ? info.displayName : column.displayName,
      comment: column.comment || info.displayName || info.tag,
      required: info.required || undefined,
      enumValues: info.enumValues,
      tag: info.tag,
      referenceTable: info.referenceTable,
      dictionary: true
    };
  });
}

function pkColumns(columns: ColumnInfo[]): string[] {
  const primary = columns.filter((column) => column.primaryKey).map((column) => column.name);
  if (primary.length) return primary;
  const id = columns.find((column) => normalize(column.name) === 'id');
  return id ? [id.name] : [];
}

function candidateNames(base: string): string[] {
  const value = normalize(base);
  if (!value) return [];
  return [
    ...new Set([
      value,
      `${value}s`,
      `${value}es`,
      value.replace(/s$/, ''),
      value.replace(/ies$/, 'y'),
      value.replace(/y$/, 'ies')
    ])
  ].filter(Boolean);
}

const SELF_REFERENCE_BASES = new Set(['parent', 'manager', 'owner', 'leader', 'superior']);

function inferForColumn(
  table: string,
  column: ColumnInfo,
  entries: Map<string, { table: string; columns: ColumnInfo[] }>
): ForeignKeyInfo | null {
  const name = normalize(column.name);
  if (column.primaryKey && !column.pkFromDictionary && !column.referenceTable) return null;

  if (column.referenceTable) {
    const target = entries.get(normalize(column.referenceTable));
    if (target && target.table !== table) {
      const targetPk = pkColumns(target.columns);
      if (targetPk.length) {
        return {
          name: `sug_${table}_${column.name}_${target.table}`.replace(/[^\w]/g, '_'),
          fromTable: table,
          fromColumns: [column.name],
          toTable: target.table,
          toColumns: targetPk,
          source: 'dictionary',
          confidence: 0.9,
          reason: `字典引用模型 ${target.table}`
        };
      }
    }
  }

  if (!name.endsWith('_id')) return null;
  const base = name.slice(0, -3);
  if (!base) return null;

  let target = SELF_REFERENCE_BASES.has(base) ? entries.get(normalize(table)) : undefined;
  if (!target) {
    for (const candidate of candidateNames(base)) {
      target = entries.get(candidate);
      if (target) break;
    }
  }
  if (!target || target.table === table) return null;

  const targetPk = pkColumns(target.columns);
  if (!targetPk.length) return null;
  return {
    name: `sug_${table}_${column.name}_${target.table}`.replace(/[^\w]/g, '_'),
    fromTable: table,
    fromColumns: [column.name],
    toTable: target.table,
    toColumns: targetPk,
    source: 'inferred',
    confidence: 0.55,
    reason: `字段名 ${column.name} 推断引用 ${target.table}`
  };
}

/** 基于字典引用与字段命名推断外键（仅作为建议，不写入数据库）。 */
export function inferForeignKeys(
  input: { table: string; columns: ColumnInfo[] }[]
): ForeignKeyInfo[] {
  const entries = new Map<string, { table: string; columns: ColumnInfo[] }>();
  for (const entry of input) entries.set(normalize(entry.table), entry);
  const seen = new Set<string>();
  const result: ForeignKeyInfo[] = [];
  for (const entry of input) {
    for (const column of entry.columns) {
      const suggestion = inferForColumn(entry.table, column, entries);
      if (!suggestion) continue;
      const key = `${suggestion.fromTable}|${suggestion.fromColumns.join(',')}|${suggestion.toTable}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(suggestion);
      if (result.length >= 240) return result;
    }
  }
  return result;
}

/** 针对单张表推断关联，供“关联”视图使用。 */
export function suggestRelationsForTable(
  table: string,
  columns: ColumnInfo[],
  knownTables: Set<string>
): ForeignKeyInfo[] {
  const result: ForeignKeyInfo[] = [];
  const seen = new Set<string>();
  const push = (suggestion: ForeignKeyInfo | null) => {
    if (!suggestion) return;
    const key = `${suggestion.fromTable}|${suggestion.fromColumns.join(',')}|${suggestion.toTable}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(suggestion);
  };

  const targetPk = (name: string): string[] => {
    const dictColumns = getDictionaryColumns(name);
    const primary = dictColumns.filter((column) => column.isPk).map((column) => column.name);
    if (primary.length) return primary;
    const id = dictColumns.find((column) => normalize(column.name) === 'id');
    return id ? [id.name] : [];
  };

  for (const column of columns) {
    if (column.primaryKey && !column.pkFromDictionary && !column.referenceTable) continue;
    if (column.referenceTable) {
      const ref = column.referenceTable;
      if (knownTables.has(normalize(ref)) && normalize(ref) !== normalize(table)) {
        const pk = targetPk(ref);
        if (pk.length) {
          push({
            name: `sug_${table}_${column.name}_${ref}`.replace(/[^\w]/g, '_'),
            fromTable: table,
            fromColumns: [column.name],
            toTable: ref,
            toColumns: pk,
            source: 'dictionary',
            confidence: 0.9,
            reason: `字典引用模型 ${ref}`
          });
        }
      }
    }
    const name = normalize(column.name);
    if (!name.endsWith('_id')) continue;
    const base = name.slice(0, -3);
    if (!base) continue;
    const candidates = SELF_REFERENCE_BASES.has(base) ? [table, base] : candidateNames(base);
    for (const candidate of candidates) {
      if (normalize(candidate) === normalize(table)) continue;
      if (!knownTables.has(normalize(candidate))) continue;
      const pk = targetPk(candidate);
      if (!pk.length) continue;
      push({
        name: `sug_${table}_${column.name}_${candidate}`.replace(/[^\w]/g, '_'),
        fromTable: table,
        fromColumns: [column.name],
        toTable: candidate,
        toColumns: pk,
        source: 'inferred',
        confidence: 0.55,
        reason: `字段名 ${column.name} 推断引用 ${candidate}`
      });
      break;
    }
  }
  return result.slice(0, 20);
}

export async function clearDictionary(): Promise<DictionaryStatus> {
  if (importing) throw new Error('字典正在导入，暂时无法清除');
  db?.close();
  db = null;
  tableMap = new Map();
  columnCache = new Map();
  status = emptyStatus();
  const file = dictionaryPath();
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (error) {
    console.error('[dictionary] 删除失败', error);
  }
  return getDictionaryStatus();
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, code: string) => {
    if (code.startsWith('#')) {
      const hex = code[1] === 'x' || code[1] === 'X';
      const value = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(value)) return whole;
      try {
        return String.fromCodePoint(value);
      } catch {
        return whole;
      }
    }
    return ENTITY_MAP[code.toLowerCase()] ?? whole;
  });
}

function cleanCell(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIndex(html: string): {
  entries: IndexEntry[];
  modules: number;
  warnings: number;
  title?: string;
} {
  const entries: IndexEntry[] = [];
  const modules = new Set<string>();
  let warnings = 0;
  const detailsRe = /<details\b[^>]*>([\s\S]*?)<\/details>/gi;
  let detail: RegExpExecArray | null;
  while ((detail = detailsRe.exec(html))) {
    const block = detail[1];
    const summaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(block);
    const summary = summaryMatch ? cleanCell(summaryMatch[1]) : '';
    const moduleMatch = /^(\S+)\s*(.*)$/.exec(summary);
    const moduleCode = moduleMatch?.[1] || '';
    const moduleName = moduleMatch?.[2] || '';
    if (moduleCode) modules.add(moduleCode);
    const anchorRe = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let anchor: RegExpExecArray | null;
    while ((anchor = anchorRe.exec(block))) {
      const href = decodeEntities(anchor[1]);
      if (!href || href.startsWith('#') || !/\.html?($|#)/i.test(href)) continue;
      const text = cleanCell(anchor[2]);
      const textMatch = /^(\S+)\s*(.*)$/.exec(text);
      const table = (textMatch?.[1] || path.basename(href).replace(/\.html?$/i, '')).trim();
      if (!table) {
        warnings += 1;
        continue;
      }
      const displayName = textMatch?.[2]?.trim();
      entries.push({
        file: href,
        table,
        displayName: displayName && displayName !== table ? displayName : undefined,
        moduleCode: moduleCode || undefined,
        moduleName: moduleName || undefined
      });
    }
  }
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(html);
  return {
    entries,
    modules: modules.size,
    warnings,
    title: titleMatch ? cleanCell(titleMatch[1]) : undefined
  };
}

function headerIndex(headers: string[], keywords: string[], fallback: number): number {
  for (let index = 0; index < headers.length; index += 1) {
    if (keywords.some((keyword) => headers[index].includes(keyword))) return index;
  }
  return fallback;
}

function parseReference(raw: string, knownTables: Set<string>): string | undefined {
  const value = raw.trim();
  if (!value || /[\u4e00-\u9fa5]/.test(value)) return undefined;
  const match = /^([A-Za-z_][\w.$#]*)\s*(?:\([^)]*\))?$/.exec(value);
  if (!match) return undefined;
  const table = baseName(match[1]);
  return knownTables.has(normalize(table)) ? table : undefined;
}

function parseModel(html: string, knownTables: Set<string>, table: string): ParsedModel {
  const thead = /<thead\b[^>]*>([\s\S]*?)<\/thead>/i.exec(html);
  const headers = thead
    ? [...thead[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((match) => cleanCell(match[1]))
    : [];

  const codeIndex = headers.length
    ? headerIndex(headers, ['字段编码', '字段名', '列名', '字段'], 3)
    : 3;
  const nameIndex = headers.length ? headerIndex(headers, ['属性名称', '中文名', '名称', '说明'], 2) : 2;
  const typeIndex = headers.length ? headerIndex(headers, ['字段类型', '数据类型', '类型'], 4) : 4;
  const requiredIndex = headers.length ? headerIndex(headers, ['是否必输', '必填', '非空'], 5) : 5;
  const referenceIndex = headers.length ? headerIndex(headers, ['引用模型', '引用表', '外键'], 6) : 6;
  const defaultIndex = headers.length ? headerIndex(headers, ['默认值'], 7) : 7;
  const enumIndex = headers.length ? headerIndex(headers, ['取值范围', '枚举'], 8) : 8;
  const tagIndex = headers.length ? headerIndex(headers, ['标签'], 9) : 9;

  const columns: ParsedColumn[] = [];
  const rowRe = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let row: RegExpExecArray | null;
  while ((row = rowRe.exec(html))) {
    const attrs = row[1];
    const body = row[2];
    if (/<th\b/i.test(body)) continue;
    const cells = [...body.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => cleanCell(match[1]));
    if (cells.length < 4) continue;
    const name = (cells[codeIndex] || cells[3] || cells[1] || cells[0] || '').trim();
    if (!name) continue;
    const displayName = (cells[nameIndex] || '').trim();
    const requiredRaw = (cells[requiredIndex] || '').trim();
    columns.push({
      name,
      displayName: displayName && displayName !== name ? displayName : undefined,
      dataType: (cells[typeIndex] || '').trim() || undefined,
      required: Boolean(requiredRaw) && !/^(否|n|no|false|0|×)$/i.test(requiredRaw),
      defaultValue: (cells[defaultIndex] || '').trim() || undefined,
      enumValues: (cells[enumIndex] || '').trim().slice(0, 1000) || undefined,
      tag: (cells[tagIndex] || '').trim() || undefined,
      isPk: /\bkey\b/i.test(attrs),
      referenceTable: parseReference(cells[referenceIndex] || '', knownTables)
    });
  }

  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const heading = h1 ? cleanCell(h1[1]) : '';
  return {
    displayName: heading && heading !== table ? heading : undefined,
    columns
  };
}

interface ZipLike {
  entries(): Promise<Record<string, { name: string }>>;
  entryData(entry: string): Promise<Buffer>;
}

function zipKey(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

async function readEntry(zip: ZipLike, name: string): Promise<string> {
  const data = await zip.entryData(name);
  return Buffer.from(data).toString('utf8');
}

function createDictionarySchema(next: Database) {
  next.run(`
    CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE dict_tables (
      table_name TEXT PRIMARY KEY,
      module_code TEXT,
      module_name TEXT,
      display_name TEXT,
      comment TEXT,
      column_count INTEGER
    );
    CREATE TABLE dict_columns (
      table_name TEXT NOT NULL,
      column_name TEXT NOT NULL,
      display_name TEXT,
      data_type TEXT,
      required INTEGER,
      default_value TEXT,
      enum_values TEXT,
      tag TEXT,
      is_pk INTEGER,
      ref_table TEXT,
      ordinal INTEGER,
      PRIMARY KEY (table_name, column_name)
    );
  `);
}

interface DictionaryMetaInput {
  title?: string;
  modules: number;
  tableCount: number;
  columnCount: number;
  warnings: number;
}

/** 统一收尾：建索引、写元信息、落盘并切换内存字典，ZIP 与表格两种导入共用。 */
function persistDictionary(
  next: Database,
  sourcePath: string,
  meta: DictionaryMetaInput,
  started: number,
  total: number,
  emit: (progress: DictionaryImportProgress) => void
): DictionaryImportResult {
  if (cancelRequested) {
    next.close();
    return {
      status: getDictionaryStatus(),
      elapsedMs: Date.now() - started,
      warnings: meta.warnings,
      cancelled: true
    };
  }
  next.run('CREATE INDEX idx_dict_columns_table ON dict_columns(table_name COLLATE NOCASE)');
  emit({ phase: 'writing', processed: total, total, message: '正在写入字典索引…' });
  const metaRows: [string, string][] = [
    ['title', meta.title || ''],
    ['fileName', path.basename(sourcePath)],
    ['sourcePath', sourcePath],
    ['importedAt', String(Date.now())],
    ['tableCount', String(meta.tableCount)],
    ['columnCount', String(meta.columnCount)],
    ['moduleCount', String(meta.modules)],
    ['warnings', String(meta.warnings)]
  ];
  for (const [key, value] of metaRows) {
    next.run('INSERT OR REPLACE INTO dict_meta (key, value) VALUES (?, ?)', [key, value]);
  }
  if (cancelRequested) {
    next.close();
    return {
      status: getDictionaryStatus(),
      elapsedMs: Date.now() - started,
      warnings: meta.warnings,
      cancelled: true
    };
  }
  const data = next.export();
  const file = dictionaryPath();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, Buffer.from(data));
  if (fs.existsSync(file)) fs.unlinkSync(file);
  fs.renameSync(tmp, file);

  db?.close();
  db = next;
  loadMeta();

  emit({ phase: 'done', processed: total, total, message: '数据字典导入完成' });
  return {
    status: getDictionaryStatus(),
    elapsedMs: Date.now() - started,
    warnings: meta.warnings
  };
}

/* ---------- 表格类字典（XLSX / CSV / JSON） ---------- */

interface ParsedTable {
  table: string;
  displayName?: string;
  module?: string;
  comment?: string;
  columns: ParsedColumn[];
}

type ColumnRole =
  | 'table'
  | 'tableDisplay'
  | 'tableComment'
  | 'module'
  | 'column'
  | 'columnDisplay'
  | 'dataType'
  | 'required'
  | 'defaultValue'
  | 'enumValues'
  | 'tag'
  | 'isPk'
  | 'refTable';

const HEADER_RULES: { role: ColumnRole; keywords: string[] }[] = [
  { role: 'tableDisplay', keywords: ['表中文名', '表名称中文', '表描述', '表说明', 'tablecomment', 'tabledescription'] },
  { role: 'table', keywords: ['表名', '表名称', '模型名', '模型编码', 'tablename', 'table name', 'table', 'model'] },
  { role: 'tableComment', keywords: ['表备注', '表注释'] },
  { role: 'module', keywords: ['所属模块', '模块编码', '模块', 'module'] },
  { role: 'dataType', keywords: ['字段类型', '数据类型', '类型', 'datatype', 'data type', 'type'] },
  { role: 'required', keywords: ['是否必输', '是否必填', '必填', '非空', 'required', 'notnull', 'nullable'] },
  { role: 'defaultValue', keywords: ['默认值', '缺省值', 'default'] },
  { role: 'enumValues', keywords: ['取值范围', '枚举值', '枚举', 'enum', 'values'] },
  { role: 'tag', keywords: ['标签', 'tag'] },
  { role: 'isPk', keywords: ['是否主键', '主键', 'primarykey', 'primary key', 'pk'] },
  { role: 'refTable', keywords: ['引用模型', '引用表', '关联表', '外键', 'referencetable', 'ref table', 'foreignkey', 'foreign key'] },
  { role: 'columnDisplay', keywords: ['字段中文名', '字段名称', '字段说明', '字段描述', '列中文名', 'columncomment', 'fieldlabel', 'columnnamecn', 'comment', 'description', 'label'] },
  { role: 'column', keywords: ['字段名', '字段编码', '字段', '列名', '列', 'columnname', 'column name', 'column', 'fieldname', 'field name', 'field', 'code', 'name'] }
];

function normalizeHeader(value: string): string {
  return String(value || '')
    .replace(/[\s_\-/\\（）()：【】\[\]]/g, '')
    .toLowerCase();
}

function roleOf(header: string): ColumnRole | null {
  const value = normalizeHeader(header);
  if (!value) return null;
  for (const rule of HEADER_RULES) {
    if (rule.keywords.some((keyword) => value === normalizeHeader(keyword) || value.includes(normalizeHeader(keyword)))) {
      return rule.role;
    }
  }
  return null;
}

function mapHeader(cells: string[]): Partial<Record<ColumnRole, number>> {
  const mapping: Partial<Record<ColumnRole, number>> = {};
  cells.forEach((cell, index) => {
    const role = roleOf(cell);
    if (role && mapping[role] === undefined) mapping[role] = index;
  });
  return mapping;
}

function genericSheetName(name: string): boolean {
  return /^(sheet|工作表|sheet\d+|sheet\s*\d+)$/i.test(String(name || '').trim());
}

function yesValue(raw: string): boolean {
  const value = String(raw || '').trim().toLowerCase();
  if (!value) return false;
  return !/^(否|n|no|false|0|×|非必填|选填|可选|非主键)$/i.test(value);
}

function pkValue(raw: string): boolean {
  const value = String(raw || '').trim().toLowerCase();
  if (!value) return false;
  return /^(是|y|yes|true|1|√|✓|pk|主键)$/i.test(value) || value.includes('主键');
}

function cleanReference(raw: string): string | undefined {
  const value = String(raw || '').trim();
  if (!value || /[\u4e00-\u9fa5]/.test(value)) return undefined;
  const match = /^([A-Za-z_][\w.$#]*)/.exec(value);
  if (!match) return undefined;
  return baseName(match[1]) || undefined;
}

const COLUMN_ROLES: ColumnRole[] = [
  'table',
  'tableDisplay',
  'tableComment',
  'module',
  'column',
  'columnDisplay',
  'dataType',
  'required',
  'defaultValue',
  'enumValues',
  'tag',
  'isPk',
  'refTable'
];

/** 过滤 -1 / 未选择的下标，避免把“不映射”当成第 0 列。 */
function cleanMapping(
  input: Partial<Record<ColumnRole, number>>
): Partial<Record<ColumnRole, number>> {
  const result: Partial<Record<ColumnRole, number>> = {};
  for (const role of COLUMN_ROLES) {
    const index = input[role];
    if (typeof index === 'number' && index >= 0) result[role] = index;
  }
  return result;
}

/** 把二维表格（首行为表头）解析为表/字段结构；可传入用户手动映射覆盖自动识别。 */
function rowsToTables(
  rows: string[][],
  fallbackTable: string,
  override?: DictionaryColumnMapping
): { tables: ParsedTable[]; warnings: number } {
  let warnings = 0;
  let headerRow = -1;
  let mapping: Partial<Record<ColumnRole, number>> = {};
  if (override) {
    const cleaned = cleanMapping(override);
    if (cleaned.column === undefined) throw new Error('请在导入向导中指定“字段名”列');
    headerRow = Math.max(0, Math.min(rows.length - 1, override.headerRow ?? 0));
    mapping = cleaned;
  } else {
    for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
      const candidate = mapHeader(rows[index]);
      if (candidate.column !== undefined && Object.keys(candidate).length >= 2) {
        headerRow = index;
        mapping = candidate;
        break;
      }
    }
  }

  const generic = genericSheetName(fallbackTable);
  const tableMap = new Map<string, ParsedTable>();
  const ensureTable = (name: string): ParsedTable => {
    const key = normalize(name);
    const existing = tableMap.get(key);
    if (existing) return existing;
    const created: ParsedTable = { table: name, columns: [] };
    tableMap.set(key, created);
    return created;
  };

  if (headerRow >= 0) {
    let currentTable = generic ? '' : fallbackTable;
    let currentDisplay: string | undefined;
    for (let index = headerRow + 1; index < rows.length; index += 1) {
      const cells = rows[index];
      const tableCell = mapping.table === undefined ? '' : (cells[mapping.table] || '').trim();
      if (tableCell) {
        currentTable = tableCell;
        currentDisplay = mapping.tableDisplay !== undefined ? (cells[mapping.tableDisplay] || '').trim() || undefined : undefined;
      }
      if (!currentTable) {
        warnings += 1;
        continue;
      }
      const columnName = (cells[mapping.column as number] || '').trim();
      if (!columnName) {
        warnings += 1;
        continue;
      }
      const tableEntry = ensureTable(currentTable);
      if (!tableEntry.displayName && currentDisplay) tableEntry.displayName = currentDisplay;
      if (!tableEntry.module && mapping.module !== undefined) {
        tableEntry.module = (cells[mapping.module] || '').trim() || undefined;
      }
      if (!tableEntry.comment && mapping.tableComment !== undefined) {
        tableEntry.comment = (cells[mapping.tableComment] || '').trim() || undefined;
      }
      if (tableEntry.columns.some((column) => normalize(column.name) === normalize(columnName))) {
        warnings += 1;
        continue;
      }
      const displayName = mapping.columnDisplay !== undefined ? (cells[mapping.columnDisplay] || '').trim() : '';
      tableEntry.columns.push({
        name: columnName,
        displayName: displayName && displayName !== columnName ? displayName : undefined,
        dataType: mapping.dataType !== undefined ? (cells[mapping.dataType] || '').trim() || undefined : undefined,
        required: mapping.required !== undefined ? yesValue(cells[mapping.required] || '') : false,
        defaultValue:
          mapping.defaultValue !== undefined ? (cells[mapping.defaultValue] || '').trim() || undefined : undefined,
        enumValues:
          mapping.enumValues !== undefined
            ? (cells[mapping.enumValues] || '').trim().slice(0, 1000) || undefined
            : undefined,
        tag: mapping.tag !== undefined ? (cells[mapping.tag] || '').trim() || undefined : undefined,
        isPk: mapping.isPk !== undefined ? pkValue(cells[mapping.isPk] || '') : false,
        referenceTable: mapping.refTable !== undefined ? cleanReference(cells[mapping.refTable] || '') : undefined
      });
    }
  } else {
    // 没有可识别表头时，按“字段名 / 中文名 / 类型”位置回退，表名取自工作表或文件名。
    if (generic) return { tables: [], warnings: rows.length };
    const tableEntry = ensureTable(fallbackTable);
    for (const cells of rows) {
      const columnName = (cells[0] || '').trim();
      if (!columnName) {
        warnings += 1;
        continue;
      }
      if (tableEntry.columns.some((column) => normalize(column.name) === normalize(columnName))) {
        warnings += 1;
        continue;
      }
      const displayName = (cells[1] || '').trim();
      tableEntry.columns.push({
        name: columnName,
        displayName: displayName && displayName !== columnName ? displayName : undefined,
        dataType: (cells[2] || '').trim() || undefined,
        required: yesValue(cells[3] || ''),
        defaultValue: (cells[4] || '').trim() || undefined,
        enumValues: (cells[5] || '').trim().slice(0, 1000) || undefined,
        tag: (cells[6] || '').trim() || undefined,
        isPk: pkValue(cells[7] || ''),
        referenceTable: cleanReference(cells[8] || '')
      });
    }
  }

  return { tables: [...tableMap.values()], warnings };
}

function detectDelimiter(text: string): string {
  const newline = text.indexOf('\n');
  const line = newline >= 0 ? text.slice(0, newline) : text.slice(0, 4096);
  const counts: [string, number][] = [',', '\t', ';'].map((delimiter) => [
    delimiter,
    line.split(delimiter).length - 1
  ]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

function parseCsv(text: string): string[][] {
  const content = text.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(content);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (quoted) {
      if (char === '"') {
        if (content[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) => item.some((value) => value.trim()));
}

function columnIndexFromRef(ref: string): number {
  const match = /^([A-Z]+)\d+$/i.exec(ref.trim());
  if (!match) return -1;
  let index = 0;
  for (const char of match[1].toUpperCase()) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

function parseSharedStrings(xml: string): string[] {
  const result: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let match: RegExpExecArray | null;
  while ((match = siRe.exec(xml))) {
    result.push(
      [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
        .map((text) => decodeEntities(text[1]))
        .join('')
    );
  }
  return result;
}

function parseSheetXml(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(xml))) {
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowMatch[1]))) {
      const attrs = cellMatch[1] || cellMatch[3] || '';
      const body = cellMatch[2] || '';
      const refMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const column = refMatch ? columnIndexFromRef(refMatch[1]) : cells.length;
      const type = /\bt="([^"]+)"/i.exec(attrs)?.[1];
      let value = '';
      if (type === 's') {
        const raw = /<v>([\s\S]*?)<\/v>/i.exec(body)?.[1];
        const sharedIndex = raw === undefined ? NaN : Number(raw);
        value = Number.isFinite(sharedIndex) ? shared[sharedIndex] ?? '' : '';
      } else if (type === 'inlineStr') {
        value = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
          .map((text) => decodeEntities(text[1]))
          .join('');
      } else {
        const raw = /<v>([\s\S]*?)<\/v>/i.exec(body)?.[1];
        value = raw === undefined ? '' : decodeEntities(raw);
      }
      if (column >= 0) cells[column] = value.trim();
    }
    if (cells.some((value) => (value || '').trim())) {
      rows.push(Array.from(cells, (value) => value || ''));
    }
  }
  return rows;
}

function parseWorkbookSheets(xml: string): { name: string; rid: string }[] {
  const sheets: { name: string; rid: string }[] = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = sheetRe.exec(xml))) {
    const name = /\bname="([^"]*)"/i.exec(match[1])?.[1];
    const rid = /\br:id="([^"]*)"/i.exec(match[1])?.[1];
    if (name && rid) sheets.push({ name: decodeEntities(name), rid });
  }
  return sheets;
}

function parseWorkbookRels(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  const relRe = /<Relationship\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = relRe.exec(xml))) {
    const id = /\bId="([^"]*)"/i.exec(match[1])?.[1];
    const target = /\bTarget="([^"]*)"/i.exec(match[1])?.[1];
    if (id && target) rels.set(id, target);
  }
  return rels;
}

function resolveXlsxPath(target: string): string {
  const value = target.replace(/\\/g, '/');
  if (value.startsWith('/')) return value.slice(1);
  if (value.startsWith('xl/')) return value;
  const stack: string[] = [];
  for (const part of `xl/${value}`.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

/** 读取 XLSX（本质是 ZIP + XML），避免为字典导入额外引入解析依赖。 */
async function readXlsxWorkbook(
  filePath: string,
  emit: (progress: DictionaryImportProgress) => void
): Promise<{ title?: string; sheets: { name: string; rows: string[][] }[] }> {
  const zip = new StreamZip.async({
    file: filePath,
    skipEntryNameValidation: true
  }) as unknown as ZipLike & AsyncDisposableLike;
  try {
    const entries = await zip.entries();
    const names = new Map<string, string>();
    for (const name of Object.keys(entries)) names.set(zipKey(name), name);
    const read = async (key: string): Promise<string> => {
      const actual = names.get(zipKey(key));
      if (!actual) return '';
      const data = await zip.entryData(actual);
      return Buffer.from(data).toString('utf8');
    };
    const [workbookXml, relsXml, sharedXml, coreXml] = await Promise.all([
      read('xl/workbook.xml'),
      read('xl/_rels/workbook.xml.rels'),
      read('xl/sharedStrings.xml'),
      read('docProps/core.xml')
    ]);
    if (!workbookXml) throw new Error('无法解析 Excel 工作簿：缺少 xl/workbook.xml');
    const shared = sharedXml ? parseSharedStrings(sharedXml) : [];
    const rels = parseWorkbookRels(relsXml);
    const sheets: { name: string; rows: string[][] }[] = [];
    for (const sheet of parseWorkbookSheets(workbookXml)) {
      const target = rels.get(sheet.rid);
      if (!target) continue;
      const xml = await read(resolveXlsxPath(target));
      if (!xml) continue;
      const rows = parseSheetXml(xml, shared);
      if (rows.length) sheets.push({ name: sheet.name, rows });
      emit({
        phase: 'reading',
        processed: sheets.length,
        total: 0,
        message: `已读取工作表 ${sheet.name}`
      });
    }
    const titleMatch = /<dc:title>([\s\S]*?)<\/dc:title>/i.exec(coreXml);
    return {
      title: titleMatch ? decodeEntities(titleMatch[1]).trim() || undefined : undefined,
      sheets
    };
  } finally {
    try {
      await zip.close();
    } catch {
      // ignore
    }
  }
}

function pickField(record: Record<string, unknown>, keys: string[]): string | undefined {
  const map = new Map<string, unknown>();
  for (const [key, value] of Object.entries(record)) map.set(normalizeHeader(key), value);
  for (const key of keys) {
    const value = map.get(normalizeHeader(key));
    if (value === undefined || value === null || typeof value === 'object') continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return undefined;
}

function normalizeJsonColumn(raw: Record<string, unknown>): ParsedColumn | null {
  const name = pickField(raw, ['column', 'columnName', 'field', 'fieldName', 'name', '字段名', '字段编码', '列名', '字段']);
  if (!name) return null;
  const requiredRaw = pickField(raw, ['required', '必填', '是否必填', '是否必输', '非空']);
  const pkRaw = pickField(raw, ['isPk', 'pk', 'primaryKey', '主键', '是否主键']);
  const displayName = pickField(raw, ['displayName', 'comment', 'description', 'label', '字段中文名', '中文名', '名称', '字段说明']);
  return {
    name,
    displayName: displayName && displayName !== name ? displayName : undefined,
    dataType: pickField(raw, ['dataType', 'type', '字段类型', '数据类型', '类型']),
    required: requiredRaw ? yesValue(requiredRaw) : false,
    defaultValue: pickField(raw, ['defaultValue', 'default', '默认值']),
    enumValues: pickField(raw, ['enumValues', 'enum', 'values', '取值范围', '枚举']),
    tag: pickField(raw, ['tag', 'label', '标签']),
    isPk: pkRaw ? pkValue(pkRaw) : false,
    referenceTable: cleanReference(pickField(raw, ['refTable', 'reference', '外键', '引用表', '引用模型']) || '')
  };
}

function normalizeJsonTable(raw: Record<string, unknown>, fallback?: string): ParsedTable | null {
  const table =
    pickField(raw, ['table', 'tableName', 'model', 'modelName', 'name', '表名', '模型名', '模型编码']) || fallback;
  if (!table) return null;
  const columns: ParsedColumn[] = [];
  const rawColumns = raw.columns ?? raw.fields ?? raw.字段列表 ?? raw.字段;
  if (Array.isArray(rawColumns)) {
    for (const item of rawColumns) {
      if (!item || typeof item !== 'object') continue;
      const column = normalizeJsonColumn(item as Record<string, unknown>);
      if (column) columns.push(column);
    }
  } else if (rawColumns && typeof rawColumns === 'object') {
    for (const [key, value] of Object.entries(rawColumns as Record<string, unknown>)) {
      if (typeof value === 'string') {
        columns.push({ name: key, displayName: value.trim() || undefined, required: false, isPk: false });
      } else if (value && typeof value === 'object') {
        const column = normalizeJsonColumn({ column: key, ...(value as Record<string, unknown>) });
        if (column) columns.push(column);
      }
    }
  }
  return {
    table,
    displayName: pickField(raw, ['displayName', 'comment', 'description', '表中文名', '表名称', '中文名', '说明']),
    module: pickField(raw, ['module', 'moduleName', '模块', '所属模块']),
    comment: pickField(raw, ['tableComment', '表备注', '表注释']),
    columns
  };
}

function rowsFromObjects(items: Record<string, unknown>[]): string[][] {
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    for (const key of Object.keys(item)) {
      if (seen.has(key)) continue;
      seen.add(key);
      headers.push(key);
    }
  }
  const rows: string[][] = [headers];
  for (const item of items) {
    rows.push(
      headers.map((header) => {
        const value = item[header];
        if (value === undefined || value === null) return '';
        return typeof value === 'object' ? JSON.stringify(value) : String(value);
      })
    );
  }
  return rows;
}

function tablesFromJson(
  data: unknown,
  fallbackTable: string
): { tables: ParsedTable[]; warnings: number } {
  if (Array.isArray(data)) {
    const objects = data.filter(
      (item) => item && typeof item === 'object' && !Array.isArray(item)
    ) as Record<string, unknown>[];
    const hasNested = objects.some((item) =>
      Array.isArray(item.columns ?? item.fields ?? item.字段列表 ?? item.字段)
    );
    if (hasNested) {
      const tables: ParsedTable[] = [];
      let warnings = 0;
      for (const item of objects) {
        const table = normalizeJsonTable(item);
        if (table) tables.push(table);
        else warnings += 1;
      }
      return { tables, warnings };
    }
    return rowsToTables(rowsFromObjects(objects), fallbackTable);
  }
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const list = Array.isArray(record.tables)
      ? record.tables
      : Array.isArray(record.models)
        ? record.models
        : Array.isArray(record.模型)
          ? record.模型
          : null;
    if (list) {
      const tables: ParsedTable[] = [];
      let warnings = 0;
      for (const item of list) {
        if (!item || typeof item !== 'object') {
          warnings += 1;
          continue;
        }
        const table = normalizeJsonTable(item as Record<string, unknown>);
        if (table) tables.push(table);
        else warnings += 1;
      }
      return { tables, warnings };
    }
    const entries = Object.entries(record).filter(
      ([, value]) => value && typeof value === 'object'
    );
    if (entries.length) {
      const tables: ParsedTable[] = [];
      let warnings = 0;
      for (const [name, value] of entries) {
        if (Array.isArray(value)) {
          const columns: ParsedColumn[] = [];
          for (const item of value) {
            if (!item || typeof item !== 'object') continue;
            const column = normalizeJsonColumn(item as Record<string, unknown>);
            if (column) columns.push(column);
          }
          tables.push({ table: name, columns });
        } else {
          const table = normalizeJsonTable(value as Record<string, unknown>, name);
          if (table) tables.push(table);
          else warnings += 1;
        }
      }
      if (tables.length) return { tables, warnings };
    }
  }
  throw new Error('无法识别的 JSON 结构：请提供表数组（含 columns）或字段行数组');
}

async function importTabularDictionary(
  filePath: string,
  onProgress?: (progress: DictionaryImportProgress) => void,
  mapping?: DictionaryColumnMapping
): Promise<DictionaryImportResult> {
  const started = Date.now();
  const emit = (progress: DictionaryImportProgress) => {
    try {
      onProgress?.(progress);
    } catch {
      // ignore progress listener failures
    }
  };
  emit({ phase: 'reading', processed: 0, total: 0, message: '正在解析字典文件…' });

  const ext = path.extname(filePath).toLowerCase();
  const fallback = path.basename(filePath, ext);
  const SQL = await loadSqlJs();
  const next = new SQL.Database();
  try {
    createDictionarySchema(next);
    let parsed: { tables: ParsedTable[]; warnings: number };
    let title: string | undefined;
    if (ext === '.csv') {
      parsed = rowsToTables(parseCsv(fs.readFileSync(filePath, 'utf8')), fallback, mapping);
    } else if (ext === '.json') {
      let data: unknown;
      try {
        data = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
      } catch (error) {
        throw new Error(`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`);
      }
      parsed = tablesFromJson(data, fallback);
    } else {
      const workbook = await readXlsxWorkbook(filePath, emit);
      title = workbook.title;
      const tables: ParsedTable[] = [];
      let warnings = 0;
      for (const sheet of workbook.sheets) {
        const result = rowsToTables(sheet.rows, sheet.name, mapping);
        tables.push(...result.tables);
        warnings += result.warnings;
      }
      parsed = { tables, warnings };
    }

    // 合并同名表（多个工作表或 JSON 片段可能指向同一张表）。
    const merged = new Map<string, ParsedTable>();
    let warnings = parsed.warnings;
    for (const table of parsed.tables) {
      const key = normalize(table.table);
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...table, columns: [...table.columns] });
        continue;
      }
      existing.displayName = existing.displayName || table.displayName;
      existing.module = existing.module || table.module;
      existing.comment = existing.comment || table.comment;
      const columnNames = new Set(existing.columns.map((column) => normalize(column.name)));
      for (const column of table.columns) {
        if (columnNames.has(normalize(column.name))) {
          warnings += 1;
          continue;
        }
        columnNames.add(normalize(column.name));
        existing.columns.push(column);
      }
    }
    const tables = [...merged.values()];
    if (!tables.length) throw new Error('没有解析到任何表或字段，请检查文件内容与表头');

    const total = tables.length;
    emit({
      phase: 'index',
      processed: 0,
      total,
      message: `发现 ${total.toLocaleString()} 张表，开始写入…`
    });

    const insertTable = next.prepare(
      `INSERT OR REPLACE INTO dict_tables
        (table_name, module_code, module_name, display_name, comment, column_count)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertColumn = next.prepare(
      `INSERT OR REPLACE INTO dict_columns
        (table_name, column_name, display_name, data_type, required, default_value, enum_values, tag, is_pk, ref_table, ordinal)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const modules = new Set<string>();
    let columnCount = 0;
    let processed = 0;
    next.run('BEGIN');
    for (const table of tables) {
      if (cancelRequested) break;
      if (table.module) modules.add(table.module);
      insertTable.run([
        table.table,
        null,
        table.module || null,
        table.displayName || null,
        table.comment || null,
        table.columns.length
      ] as never[]);
      table.columns.forEach((column, index) => {
        columnCount += 1;
        insertColumn.run([
          table.table,
          column.name,
          column.displayName || null,
          column.dataType || null,
          column.required ? 1 : 0,
          column.defaultValue || null,
          column.enumValues || null,
          column.tag || null,
          column.isPk ? 1 : 0,
          column.referenceTable || null,
          index
        ] as never[]);
      });
      processed += 1;
      if (processed % 200 === 0 || processed === total) {
        emit({ phase: 'models', processed, total, message: table.table });
      }
    }
    next.run('COMMIT');
    insertTable.free();
    insertColumn.free();

    if (cancelRequested) {
      next.close();
      return {
        status: getDictionaryStatus(),
        elapsedMs: Date.now() - started,
        warnings,
        cancelled: true
      };
    }

    return persistDictionary(
      next,
      filePath,
      {
        title,
        modules: modules.size,
        tableCount: tables.length,
        columnCount,
        warnings
      },
      started,
      total,
      emit
    );
  } catch (error) {
    if (db === next) db = null;
    next.close();
    throw error;
  }
}


/** 预览表格类字典的前几行，供导入向导做表头识别与手动列映射。 */
export async function previewTabularDictionary(filePath: string): Promise<DictionaryPreview> {
  if (!filePath || !fs.existsSync(filePath)) throw new Error(`字典文件不存在：${filePath}`);
  const ext = path.extname(filePath).toLowerCase();
  const fileName = path.basename(filePath);
  const base: DictionaryPreview = {
    supported: false,
    path: filePath,
    fileName,
    headerRow: 0,
    sampleRows: [],
    rowCount: 0,
    suggested: {}
  };
  if (!['.csv', '.xlsx'].includes(ext)) {
    return { ...base, message: 'ZIP / JSON 字典无需列映射，选择后将直接导入' };
  }
  let rows: string[][] = [];
  let sheet: string | undefined;
  if (ext === '.csv') {
    rows = parseCsv(fs.readFileSync(filePath, 'utf8'));
  } else {
    const workbook = await readXlsxWorkbook(filePath, () => undefined);
    const candidate = workbook.sheets.find((item) => item.rows.length) || workbook.sheets[0];
    rows = candidate?.rows || [];
    sheet = candidate?.name;
  }
  if (!rows.length) throw new Error('文件内容为空，无法预览');
  let headerRow = 0;
  let detected: Partial<Record<ColumnRole, number>> = {};
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const candidate = mapHeader(rows[index]);
    if (candidate.column !== undefined && Object.keys(candidate).length >= 2) {
      headerRow = index;
      detected = candidate;
      break;
    }
  }
  if (detected.column === undefined) {
    // 没有可识别表头时给出保守默认，用户可在向导中调整
    detected = { column: 0 };
    if (rows[0].length > 1) detected.columnDisplay = 1;
    if (rows[0].length > 2) detected.dataType = 2;
    if (rows[0].length > 3) detected.required = 3;
  }
  return {
    ...base,
    supported: true,
    sheet,
    headerRow,
    sampleRows: rows.slice(0, 12),
    rowCount: Math.max(0, rows.length - headerRow - 1),
    suggested: { headerRow, ...detected }
  };
}

export async function importDictionary(
  filePath: string,
  onProgress?: (progress: DictionaryImportProgress) => void,
  mapping?: DictionaryColumnMapping
): Promise<DictionaryImportResult> {
  if (importing) throw new Error('数据字典正在导入，请稍候');
  if (!filePath || !fs.existsSync(filePath)) throw new Error(`字典文件不存在：${filePath}`);
  const ext = path.extname(filePath).toLowerCase();
  if (!['.zip', '.xlsx', '.csv', '.json'].includes(ext)) {
    throw new Error(`不支持的数据字典格式：${ext || '未知'}，请使用 ZIP / XLSX / CSV / JSON`);
  }
  importing = true;
  cancelRequested = false;
  try {
    return ext === '.zip'
      ? await importHtmlDictionary(filePath, onProgress)
      : await importTabularDictionary(filePath, onProgress, mapping);
  } finally {
    importing = false;
    cancelRequested = false;
  }
}

async function importHtmlDictionary(
  zipPath: string,
  onProgress?: (progress: DictionaryImportProgress) => void
): Promise<DictionaryImportResult> {
  const started = Date.now();
  let warnings = 0;

  const emit = (progress: DictionaryImportProgress) => {
    try {
      onProgress?.(progress);
    } catch {
      // ignore progress listener failures
    }
  };

  emit({ phase: 'reading', processed: 0, total: 0, message: '正在读取压缩包…' });

  const SQL = await loadSqlJs();
  const next = new SQL.Database();
  const zip = new StreamZip.async({
    file: zipPath,
    skipEntryNameValidation: true
  }) as unknown as ZipLike & AsyncDisposableLike;
  let lastEmit = 0;

  try {
    createDictionarySchema(next);

    const zipEntries = await zip.entries();
    const actualNames = new Map<string, string>();
    for (const name of Object.keys(zipEntries)) actualNames.set(zipKey(name), name);

    const indexName =
      actualNames.get('index.html') ||
      actualNames.get('index.htm') ||
      Object.keys(zipEntries).find((name) => /(^|\/)index\.html?$/i.test(name) && !/models\//i.test(name));

    let index: { entries: IndexEntry[]; modules: number; warnings: number; title?: string };
    if (indexName) {
      const html = await readEntry(zip, indexName);
      index = parseIndex(html);
      warnings += index.warnings;
    } else {
      index = { entries: [], modules: 0, warnings: 0 };
      for (const name of Object.keys(zipEntries)) {
        if (!/\.html?$/i.test(name) || /(^|\/)index\.html?$/i.test(name)) continue;
        const table = path.basename(name).replace(/\.html?$/i, '');
        index.entries.push({ file: name, table });
      }
      warnings += 1;
    }

    const total = index.entries.length;
    emit({
      phase: 'index',
      processed: 0,
      total,
      message: `发现 ${total.toLocaleString()} 个模型，开始解析…`
    });

    const knownTables = new Set(index.entries.map((entry) => normalize(entry.table)));

    const insertTable = next.prepare(
      `INSERT OR REPLACE INTO dict_tables
        (table_name, module_code, module_name, display_name, comment, column_count)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insertColumn = next.prepare(
      `INSERT OR REPLACE INTO dict_columns
        (table_name, column_name, display_name, data_type, required, default_value, enum_values, tag, is_pk, ref_table, ordinal)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let totalColumns = 0;
    let processed = 0;
    let seenTables = new Set<string>();
    const queue: { entry: IndexEntry; model?: ParsedModel }[] = [];

    const flush = (final = false) => {
      if (!queue.length) return;
      if (!final) next.run('BEGIN');
      for (const item of queue) {
        const { entry, model } = item;
        const tableName = entry.table;
        const displayName = model?.displayName || entry.displayName;
        insertTable.run([
          tableName,
          entry.moduleCode || null,
          entry.moduleName || null,
          displayName || null,
          null,
          model ? model.columns.length : 0
        ] as never[]);
        if (model) {
          model.columns.forEach((column, index) => {
            totalColumns += 1;
            insertColumn.run([
              tableName,
              column.name,
              column.displayName || null,
              column.dataType || null,
              column.required ? 1 : 0,
              column.defaultValue || null,
              column.enumValues || null,
              column.tag || null,
              column.isPk ? 1 : 0,
              column.referenceTable || null,
              index
            ] as never[]);
          });
        }
      }
      if (!final) next.run('COMMIT');
      queue.length = 0;
    };

    const takeEntry = async (entry: IndexEntry) => {
      const resolved =
        actualNames.get(zipKey(entry.file)) ||
        actualNames.get(zipKey(path.posix.join('models', path.basename(entry.file)))) ||
        actualNames.get(zipKey(path.basename(entry.file)));
      if (!resolved) {
        warnings += 1;
        queue.push({ entry });
        return;
      }
      if (seenTables.has(normalize(entry.table))) {
        warnings += 1;
        return;
      }
      seenTables.add(normalize(entry.table));
      try {
        const html = await readEntry(zip, resolved);
        queue.push({ entry, model: parseModel(html, knownTables, entry.table) });
      } catch {
        warnings += 1;
        queue.push({ entry });
      }
    };

    const concurrency = 8;
    let cursor = 0;
    const worker = async () => {
      while (cursor < index.entries.length) {
        if (cancelRequested) break;
        const entry = index.entries[cursor];
        cursor += 1;
        await takeEntry(entry);
        processed += 1;
        if (processed % 24 === 0 || processed === total) {
          flush();
          const now = Date.now();
          if (now - lastEmit > 160 || processed === total) {
            lastEmit = now;
            emit({
              phase: 'models',
              processed,
              total,
              message: entry.table
            });
          }
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, () => worker()));
    if (cancelRequested) {
      insertTable.free();
      insertColumn.free();
      next.close();
      return {
        status: getDictionaryStatus(),
        elapsedMs: Date.now() - started,
        warnings,
        cancelled: true
      };
    }
    flush(true);
    insertTable.free();
    insertColumn.free();

    return persistDictionary(
      next,
      zipPath,
      {
        title: index.title,
        modules: index.modules,
        tableCount: seenTables.size,
        columnCount: totalColumns,
        warnings
      },
      started,
      total,
      emit
    );
  } catch (error) {
    if (db === next) db = null;
    next.close();
    throw error;
  } finally {
    try {
      await zip.close();
    } catch {
      // ignore
    }
  }
}

interface AsyncDisposableLike {
  close(): Promise<void>;
}
