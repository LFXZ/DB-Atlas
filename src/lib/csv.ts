import type { CellValue } from '../../shared/types';

function escapeCell(value: CellValue): string {
  if (value === null || value === undefined) return '""';
  const text = String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(columns: string[], rows: CellValue[][]): string {
  const lines = [columns.map(escapeCell).join(','), ...rows.map((row) => row.map(escapeCell).join(','))];
  return '\ufeff' + lines.join('\n');
}

export function downloadCsv(filename: string, columns: string[], rows: CellValue[][]) {
  const blob = new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function uniqueKeys(columns: string[]): string[] {
  const used = new Map<string, number>();
  return columns.map((column) => {
    const base = column || 'column';
    const count = used.get(base) || 0;
    used.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });
}

export function toJson(columns: string[], rows: CellValue[][]): string {
  const keys = uniqueKeys(columns);
  return JSON.stringify(
    rows.map((row) => {
      const record: Record<string, CellValue> = {};
      keys.forEach((key, index) => {
        record[key] = row[index] ?? null;
      });
      return record;
    }),
    null,
    2
  );
}

export function downloadJson(filename: string, columns: string[], rows: CellValue[][]) {
  const blob = new Blob([toJson(columns, rows)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.endsWith('.json') ? filename : `${filename}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** 下载任意文本内容（如 SQL 脚本、Markdown）。 */
export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(anchor.href);
}
