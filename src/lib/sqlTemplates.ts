import type { ColumnInfo, DbType } from '../../shared/types';
import { quoteIdentifier } from './format';

export interface SqlTemplate {
  key: string;
  label: string;
  hint?: string;
  sql: string;
}

export interface TemplateOptions {
  type?: string;
  schema?: string;
  table?: string;
  columns: ColumnInfo[];
  column?: string;
}

function quoteTable(type: string | undefined, schema: string | undefined, table: string): string {
  const dbType = (type || 'sqlite') as DbType;
  const name = quoteIdentifier(table, dbType);
  if (!schema) return name;
  return `${quoteIdentifier(schema, dbType)}.${name}`;
}

function isDateColumn(column: ColumnInfo): boolean {
  const type = (column.dataType || '').toLowerCase();
  return /date|time|timestamp/.test(type);
}

/** 按当前数据库方言生成常用 SQL 模板，供工作台一键填入。 */
export function buildSqlTemplates(options: TemplateOptions): SqlTemplate[] {
  const { type, schema, table, columns } = options;
  if (!table) return [];
  const target = quoteTable(type, schema, table);
  const dbType = (type || 'sqlite') as DbType;
  const column = options.column && columns.some((item) => item.name === options.column)
    ? options.column
    : columns[0]?.name;
  const col = column ? quoteIdentifier(column, dbType) : 'id';
  const limit =
    type === 'sqlserver'
      ? ''
      : type === 'oracle'
        ? ' FETCH FIRST 100 ROWS ONLY'
        : ' LIMIT 100';
  const preview =
    type === 'sqlserver'
      ? `SELECT TOP 100 *\nFROM ${target};`
      : `SELECT *\nFROM ${target}${limit};`;
  const dateColumn = columns.find(isDateColumn);
  const orderColumn = dateColumn ? quoteIdentifier(dateColumn.name, dbType) : col;
  const templates: SqlTemplate[] = [
    { key: 'preview', label: '前 100 行', hint: '快速查看样例数据', sql: preview },
    {
      key: 'count',
      label: '总数统计',
      sql: `SELECT COUNT(*) AS total\nFROM ${target};`
    },
    {
      key: 'duplicates',
      label: `重复值（${column || '首列'}）`,
      hint: '找出出现次数大于 1 的值',
      sql: `SELECT ${col}, COUNT(*) AS cnt\nFROM ${target}\nGROUP BY ${col}\nHAVING COUNT(*) > 1\nORDER BY cnt DESC;`
    },
    {
      key: 'nulls',
      label: `空值检查（${column || '首列'}）`,
      sql: `SELECT\n  SUM(CASE WHEN ${col} IS NULL THEN 1 ELSE 0 END) AS null_count,\n  COUNT(*) AS total\nFROM ${target};`
    },
    {
      key: 'latest',
      label: '时间倒序',
      hint: dateColumn ? `按 ${dateColumn.name} 倒序` : '未找到时间字段，使用首列',
      sql: `SELECT *\nFROM ${target}\nORDER BY ${orderColumn} DESC\n${
        type === 'sqlserver' ? '' : 'LIMIT 100'
      };`.replace(/\n\s*LIMIT 100/, type === 'sqlserver' ? '' : '\nLIMIT 100')
    },
    {
      key: 'distribution',
      label: `字段分布（${column || '首列'}）`,
      sql: `SELECT ${col}, COUNT(*) AS cnt\nFROM ${target}\nGROUP BY ${col}\nORDER BY cnt DESC\n${
        type === 'sqlserver' ? '' : 'LIMIT 50'
      };`.replace(/\n\s*LIMIT 50/, type === 'sqlserver' ? '' : '\nLIMIT 50')
    }
  ];
  if (type === 'sqlserver') {
    templates[4].sql = `SELECT TOP 100 *\nFROM ${target}\nORDER BY ${orderColumn} DESC;`;
    templates[5].sql = `SELECT TOP 50 ${col}, COUNT(*) AS cnt\nFROM ${target}\nGROUP BY ${col}\nORDER BY cnt DESC;`;
  }
  if (type === 'oracle') {
    templates[4].sql = `SELECT *\nFROM ${target}\nORDER BY ${orderColumn} DESC\nFETCH FIRST 100 ROWS ONLY;`;
    templates[5].sql = `SELECT ${col}, COUNT(*) AS cnt\nFROM ${target}\nGROUP BY ${col}\nORDER BY cnt DESC\nFETCH FIRST 50 ROWS ONLY;`;
  }
  return templates;
}
