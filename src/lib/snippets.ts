export interface SqlSnippet {
  id: string;
  name: string;
  sql: string;
  createdAt: number;
}

const STORAGE_KEY = 'dbatlas:sql-snippets';

function read(): SqlSnippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SqlSnippet[];
    return Array.isArray(parsed) ? parsed.filter((item) => item && item.id && item.sql) : [];
  } catch {
    return [];
  }
}

function write(list: SqlSnippet[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 100)));
  } catch {
    // 忽略存储配额异常
  }
}

export function listSnippets(): SqlSnippet[] {
  return read().sort((a, b) => b.createdAt - a.createdAt);
}

export function saveSnippet(name: string, sql: string): SqlSnippet {
  const snippet: SqlSnippet = {
    id: `snip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim() || '未命名片段',
    sql,
    createdAt: Date.now()
  };
  write([snippet, ...read()]);
  return snippet;
}

export function deleteSnippet(id: string): SqlSnippet[] {
  const next = read().filter((item) => item.id !== id);
  write(next);
  return next.sort((a, b) => b.createdAt - a.createdAt);
}
