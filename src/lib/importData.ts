import type { CellValue } from '../../shared/types';

export interface ParsedTable {
  columns: string[];
  rows: Record<string, string>[];
}

/** 推断单个 CSV 文本值的类型；空值统一转为 null。 */
export function inferValue(raw: string | undefined): CellValue {
  if (raw === undefined) return null;
  const text = raw.trim();
  if (text === '') return null;
  if (/^null$/i.test(text)) return null;
  if (/^true$/i.test(text)) return true;
  if (/^false$/i.test(text)) return false;
  if (/^-?\d+(\.\d+)?$/.test(text) && !/^-?0\d/.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return num;
  }
  return raw;
}

/** 根据样本值推断整列的类型，仅用于界面提示。 */
export function inferColumnType(values: string[]): string {
  const sample = values.filter((value) => value !== undefined && value.trim() !== '').slice(0, 50);
  if (!sample.length) return '空';
  if (sample.every((value) => /^-?\d+(\.\d+)?$/.test(value.trim()))) {
    return sample.some((value) => value.includes('.')) ? '小数' : '整数';
  }
  if (sample.every((value) => /^(true|false)$/i.test(value.trim()))) return '布尔';
  return '文本';
}

/** 去除下划线/空格并转小写，便于源列与目标列自动匹配。 */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '');
}

export function autoMapColumns(
  source: string[],
  target: string[]
): Record<string, string> {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  for (const column of source) {
    const normalized = normalizeName(column);
    let match = target.find((name) => normalizeName(name) === normalized);
    if (!match) {
      match = target.find(
        (name) => normalizeName(name).includes(normalized) || normalized.includes(normalizeName(name))
      );
    }
    if (match && !used.has(match)) {
      mapping[column] = match;
      used.add(match);
    } else {
      mapping[column] = '';
    }
  }
  return mapping;
}

/** 解析 CSV：支持引号包裹、双引号转义、字段内换行，自动识别逗号/分号/制表符分隔。 */
export function parseCsv(text: string): ParsedTable {
  const content = text.replace(/^\uFEFF/, '');
  const firstLine = content.split(/\r?\n/, 1)[0] || '';
  const counts: Record<string, number> = {
    ',': (firstLine.match(/,/g) || []).length,
    ';': (firstLine.match(/;/g) || []).length,
    '\t': (firstLine.match(/\t/g) || []).length
  };
  const delimiter = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || ',';

  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (quoted) {
      if (char === '"') {
        if (content[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && content[index + 1] === '\n') index += 1;
      record.push(field);
      field = '';
      if (record.some((cell) => cell.trim() !== '')) records.push(record);
      record = [];
    } else {
      field += char;
    }
  }
  record.push(field);
  if (record.some((cell) => cell.trim() !== '')) records.push(record);

  if (!records.length) return { columns: [], rows: [] };
  const headers = records[0].map((header, index) => {
    const name = header.trim();
    return name || `列${index + 1}`;
  });
  const rows = records.slice(1).map((cells) => {
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? '';
    });
    return row;
  });
  return { columns: headers, rows };
}

/** 解析 JSON：支持对象数组、单个对象，以及 data/rows/items 包裹的数组。 */
export function parseJson(text: string): ParsedTable {
  const trimmed = text.trim();
  if (!trimmed) return { columns: [], rows: [] };
  const parsed = JSON.parse(trimmed) as unknown;
  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    const wrapped = ['data', 'rows', 'items', 'records'].find((key) => Array.isArray(record[key]));
    list = wrapped ? (record[wrapped] as unknown[]) : [parsed];
  }
  if (!list.length) return { columns: [], rows: [] };

  const columns: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    for (const key of Object.keys(item as Record<string, unknown>)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  const rows = list.map((item) => {
    const source = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const row: Record<string, string> = {};
    for (const column of columns) {
      const value = source[column];
      row[column] =
        value === undefined || value === null
          ? ''
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);
    }
    return row;
  });
  return { columns, rows };
}

export function parseFileContent(fileName: string, text: string): ParsedTable {
  return /\.json$/i.test(fileName) ? parseJson(text) : parseCsv(text);
}
