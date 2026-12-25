import type { ColumnInfo } from '../../shared/types';

export interface TableReportInput {
  schema?: string;
  table: string;
  comment?: string;
  columns: ColumnInfo[];
}

function escapeCell(value: string | undefined | null): string {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

function escapeHtml(value: string | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 生成当前表的 Markdown 数据字典报告。 */
export function tableReportMarkdown(input: TableReportInput): string {
  const title = input.schema ? `${input.schema}.${input.table}` : input.table;
  const lines: string[] = [];
  lines.push(`# 数据字典：${title}`);
  lines.push('');
  lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN')}`);
  lines.push(`- 字段数量：${input.columns.length}`);
  if (input.comment) lines.push(`- 表说明：${input.comment}`);
  lines.push('');
  lines.push('| 字段 | 中文名 | 类型 | 可空 | 主键 | 默认值 | 取值/枚举 | 标签 | 说明 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const column of input.columns) {
    lines.push(
      `| ${escapeCell(column.name)} | ${escapeCell(column.displayName)} | ${escapeCell(column.dataType)} | ${
        column.nullable ? '是' : '否'
      } | ${column.primaryKey ? '是' : ''} | ${escapeCell(column.defaultValue)} | ${escapeCell(
        column.enumValues
      )} | ${escapeCell(column.tag)} | ${escapeCell(column.comment)} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

/** 生成自包含的 HTML 数据字典报告。 */
export function tableReportHtml(input: TableReportInput): string {
  const title = input.schema ? `${input.schema}.${input.table}` : input.table;
  const rows = input.columns
    .map(
      (column) => `<tr>
  <td class="mono">${escapeHtml(column.name)}</td>
  <td>${escapeHtml(column.displayName)}</td>
  <td class="mono">${escapeHtml(column.dataType)}</td>
  <td>${column.nullable ? '是' : '否'}</td>
  <td>${column.primaryKey ? '是' : ''}</td>
  <td class="mono">${escapeHtml(column.defaultValue)}</td>
  <td>${escapeHtml(column.enumValues)}</td>
  <td>${escapeHtml(column.tag)}</td>
  <td>${escapeHtml(column.comment)}</td>
</tr>`
    )
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>数据字典 - ${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; margin: 32px; color: #1d2433; background: #f7f9fc; }
  h1 { font-size: 24px; margin: 0 0 8px; }
  .meta { color: #667085; font-size: 13px; margin-bottom: 24px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 10px; overflow: hidden; box-shadow: 0 1px 3px rgba(16,24,40,.08); }
  th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid #eaecf0; font-size: 13px; vertical-align: top; }
  th { background: #f2f4f7; font-weight: 600; position: sticky; top: 0; }
  tr:hover td { background: #f9fafb; }
  .mono { font-family: "Cascadia Code", Consolas, monospace; }
</style>
</head>
<body>
<h1>数据字典：${escapeHtml(title)}</h1>
<div class="meta">生成时间：${new Date().toLocaleString('zh-CN')} · 字段数量：${input.columns.length}${
    input.comment ? ` · ${escapeHtml(input.comment)}` : ''
  }</div>
<table>
<thead><tr><th>字段</th><th>中文名</th><th>类型</th><th>可空</th><th>主键</th><th>默认值</th><th>取值/枚举</th><th>标签</th><th>说明</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>`;
}
