export interface SchemaSnapshot {
  ddl: string;
  savedAt: number;
}

function keyOf(connectionId: string, schema: string, table: string): string {
  return `dbatlas:snapshot:${connectionId || 'local'}:${schema}.${table}`;
}

export function loadSnapshot(
  connectionId: string,
  schema: string,
  table: string
): SchemaSnapshot | null {
  try {
    const raw = localStorage.getItem(keyOf(connectionId, schema, table));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SchemaSnapshot>;
    if (typeof parsed.ddl !== 'string') return null;
    return { ddl: parsed.ddl, savedAt: parsed.savedAt || Date.now() };
  } catch {
    return null;
  }
}

export function saveSnapshot(
  connectionId: string,
  schema: string,
  table: string,
  ddl: string
): SchemaSnapshot {
  const snapshot = { ddl, savedAt: Date.now() };
  try {
    localStorage.setItem(keyOf(connectionId, schema, table), JSON.stringify(snapshot));
  } catch {
    // 忽略存储异常
  }
  return snapshot;
}

export function clearSnapshot(connectionId: string, schema: string, table: string): void {
  try {
    localStorage.removeItem(keyOf(connectionId, schema, table));
  } catch {
    // 忽略存储异常
  }
}
