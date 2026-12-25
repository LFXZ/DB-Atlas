import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  AppSettings,
  AuditEntry,
  ConnectionConfig,
  ConnectionInput,
  QueryHistoryEntry,
  SavedConnection,
  Workspace
} from '../shared/types';

type StoredConnection = ConnectionConfig & { secret?: string; lastUsedAt?: number };

function dataDir(): string {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function filePath(name: string): string {
  return path.join(dataDir(), name);
}

function readJson<T>(name: string, fallback: T): T {
  try {
    const file = filePath(name);
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(name: string, data: unknown) {
  const file = filePath(name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function encryptSecret(value: string): string {
  if (!value) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'v1:' + safeStorage.encryptString(value).toString('base64');
    }
  } catch {
    // fall through
  }
  return 'b64:' + Buffer.from(value, 'utf8').toString('base64');
}

export function decryptSecret(value: string | undefined): string {
  if (!value) return '';
  if (value.startsWith('v1:')) {
    try {
      return safeStorage.decryptString(Buffer.from(value.slice(3), 'base64'));
    } catch {
      return '';
    }
  }
  if (value.startsWith('b64:')) {
    return Buffer.from(value.slice(4), 'base64').toString('utf8');
  }
  return value;
}

interface ConnectionsFile {
  connections: StoredConnection[];
}

function readConnections(): StoredConnection[] {
  return readJson<ConnectionsFile>('connections.json', { connections: [] }).connections || [];
}

function stripSecret(cfg: StoredConnection): SavedConnection {
  const { secret: _secret, ...rest } = cfg;
  return { ...rest, hasPassword: Boolean(cfg.secret) };
}

export function listConnections(): SavedConnection[] {
  return readConnections()
    .map(stripSecret)
    .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
}

export function getConnectionSecret(id: string): { config: ConnectionConfig; password: string } {
  const found = readConnections().find((c) => c.id === id);
  if (!found) throw new Error('连接配置不存在');
  return { config: found, password: decryptSecret(found.secret) };
}

export function saveConnection(input: ConnectionInput): SavedConnection {
  const connections = readConnections();
  const index = connections.findIndex((c) => c.id === input.id);
  const existing = index >= 0 ? connections[index] : undefined;
  const id = input.id || randomUUID();
  const { password, ...rest } = input;
  const next: StoredConnection = {
    ...(existing || {}),
    ...rest,
    id,
    lastUsedAt: existing?.lastUsedAt,
    secret: password ? encryptSecret(password) : existing?.secret
  };
  if (index >= 0) connections[index] = next;
  else connections.push(next);
  writeJson('connections.json', { connections });
  return stripSecret(next);
}

export function duplicateConnection(id: string): SavedConnection {
  const connections = readConnections();
  const found = connections.find((c) => c.id === id);
  if (!found) throw new Error('连接配置不存在');
  const copy: StoredConnection = {
    ...found,
    id: randomUUID(),
    name: `${found.name} 副本`,
    demo: false,
    lastUsedAt: Date.now()
  };
  connections.push(copy);
  writeJson('connections.json', { connections });
  return stripSecret(copy);
}

export function deleteConnection(id: string) {
  const connections = readConnections().filter((c) => c.id !== id);
  writeJson('connections.json', { connections });
}

export function touchConnection(id: string) {
  const connections = readConnections();
  const found = connections.find((c) => c.id === id);
  if (!found) return;
  found.lastUsedAt = Date.now();
  writeJson('connections.json', { connections });
}

export function ensureDemoConnection(config: ConnectionConfig): SavedConnection {
  const connections = readConnections();
  const demoEntries = connections.filter((c) => c.demo || c.id === config.id);
  if (demoEntries.length) {
    const keep = demoEntries[0];
    keep.demo = true;
    keep.filePath = config.filePath;
    keep.lastUsedAt = keep.lastUsedAt || Date.now();
    const rest = connections.filter((c) => !demoEntries.includes(c) || c === keep);
    writeJson('connections.json', { connections: rest });
    return stripSecret(keep);
  }
  const demoStore: StoredConnection = { ...config, lastUsedAt: Date.now() };
  connections.push(demoStore);
  writeJson('connections.json', { connections });
  return stripSecret(demoStore);
}

interface SettingsFile {
  ai?: {
    baseUrl?: string;
    model?: string;
    temperature?: number;
    secret?: string;
  };
  general?: {
    pageSize?: number;
    accent?: string;
    theme?: 'dark' | 'light';
    confirmWrites?: boolean;
    compact?: boolean;
    motion?: boolean;
    autoRestore?: boolean;
  };
}

const DEFAULT_SETTINGS: AppSettings = {
  ai: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    temperature: 0.2,
    hasApiKey: false
  },
  general: {
    pageSize: 100,
    accent: 'violet',
    theme: 'dark',
    confirmWrites: true,
    compact: false,
    motion: true,
    autoRestore: true
  }
};

export function getSettings(): AppSettings {
  const raw = readJson<SettingsFile>('settings.json', {});
  return {
    ai: {
      baseUrl: raw.ai?.baseUrl || DEFAULT_SETTINGS.ai.baseUrl,
      model: raw.ai?.model || DEFAULT_SETTINGS.ai.model,
      temperature: raw.ai?.temperature ?? DEFAULT_SETTINGS.ai.temperature,
      hasApiKey: Boolean(raw.ai?.secret)
    },
    general: {
      pageSize: raw.general?.pageSize || DEFAULT_SETTINGS.general.pageSize,
      accent: raw.general?.accent || DEFAULT_SETTINGS.general.accent,
      theme: raw.general?.theme === 'light' ? 'light' : 'dark',
      confirmWrites: raw.general?.confirmWrites ?? DEFAULT_SETTINGS.general.confirmWrites,
      compact: raw.general?.compact ?? DEFAULT_SETTINGS.general.compact,
      motion: raw.general?.motion ?? DEFAULT_SETTINGS.general.motion,
      autoRestore: raw.general?.autoRestore ?? DEFAULT_SETTINGS.general.autoRestore
    }
  };
}

export function saveSettings(input: AppSettings): AppSettings {
  const raw = readJson<SettingsFile>('settings.json', {});
  const apiKey = input.ai.apiKey;
  let secret = raw.ai?.secret;
  if (apiKey === '__CLEAR__') secret = undefined;
  else if (apiKey) secret = encryptSecret(apiKey);
  writeJson('settings.json', {
    ai: {
      baseUrl: input.ai.baseUrl,
      model: input.ai.model,
      temperature: input.ai.temperature,
      secret
    },
    general: input.general
  });
  return getSettings();
}

export function getAiSecret(): string {
  const raw = readJson<SettingsFile>('settings.json', {});
  return decryptSecret(raw.ai?.secret);
}

interface WorkspacesFile {
  workspaces: Workspace[];
}

export function listWorkspaces(): Workspace[] {
  return readJson<WorkspacesFile>('workspaces.json', { workspaces: [] }).workspaces || [];
}

export function saveWorkspace(workspace: Workspace): Workspace {
  const file = readJson<WorkspacesFile>('workspaces.json', { workspaces: [] });
  const list = file.workspaces || [];
  const saved: Workspace = { ...workspace, id: workspace.id || randomUUID(), savedAt: Date.now() };
  const index = list.findIndex((w) => w.id === saved.id);
  if (index >= 0) list[index] = saved;
  else list.unshift(saved);
  writeJson('workspaces.json', { workspaces: list.slice(0, 50) });
  return saved;
}

export function deleteWorkspace(id: string) {
  const file = readJson<WorkspacesFile>('workspaces.json', { workspaces: [] });
  writeJson('workspaces.json', { workspaces: (file.workspaces || []).filter((w) => w.id !== id) });
}

interface QueryHistoryFile {
  entries: QueryHistoryEntry[];
}

const QUERY_HISTORY_LIMIT = 300;
const QUERY_HISTORY_SQL_MAX = 4000;

function readQueryHistory(): QueryHistoryEntry[] {
  return readJson<QueryHistoryFile>('query-history.json', { entries: [] }).entries || [];
}

function capQueryHistory(entries: QueryHistoryEntry[]): QueryHistoryEntry[] {
  const sorted = [...entries].sort(
    (a, b) => Number(b.favorite) - Number(a.favorite) || b.executedAt - a.executedAt
  );
  const favorites = sorted.filter((entry) => entry.favorite);
  const rest = sorted
    .filter((entry) => !entry.favorite)
    .slice(0, Math.max(0, QUERY_HISTORY_LIMIT - favorites.length));
  return [...favorites, ...rest];
}

export function listQueryHistory(connectionId?: string): QueryHistoryEntry[] {
  const entries = readQueryHistory();
  const filtered = connectionId
    ? entries.filter((entry) => entry.connectionId === connectionId)
    : entries;
  return [...filtered].sort(
    (a, b) => Number(b.favorite) - Number(a.favorite) || b.executedAt - a.executedAt
  );
}

export function recordQueryHistory(
  input: Omit<QueryHistoryEntry, 'id' | 'favorite' | 'executedAt'> & { executedAt?: number }
): QueryHistoryEntry {
  const entries = readQueryHistory();
  const sql = input.sql.slice(0, QUERY_HISTORY_SQL_MAX);
  const existing = entries.find(
    (entry) => entry.sql === sql && entry.connectionId === input.connectionId
  );
  const record: QueryHistoryEntry = {
    ...input,
    sql,
    id: existing?.id || randomUUID(),
    executedAt: input.executedAt || Date.now(),
    favorite: existing?.favorite || false
  };
  const next = [record, ...entries.filter((entry) => entry !== existing)];
  writeJson('query-history.json', { entries: capQueryHistory(next) });
  return record;
}

export function toggleQueryHistoryFavorite(id: string): QueryHistoryEntry[] {
  const entries = readQueryHistory();
  const found = entries.find((entry) => entry.id === id);
  if (found) {
    found.favorite = !found.favorite;
    writeJson('query-history.json', { entries: capQueryHistory(entries) });
  }
  return listQueryHistory();
}

export function deleteQueryHistory(id: string): QueryHistoryEntry[] {
  const entries = readQueryHistory().filter((entry) => entry.id !== id);
  writeJson('query-history.json', { entries });
  return listQueryHistory();
}

export function clearQueryHistory(connectionId?: string): QueryHistoryEntry[] {
  const entries = readQueryHistory();
  const next = connectionId
    ? entries.filter((entry) => entry.connectionId !== connectionId)
    : [];
  writeJson('query-history.json', { entries: next });
  return listQueryHistory();
}

interface AuditFile {
  entries: AuditEntry[];
}

const AUDIT_LIMIT = 500;
const AUDIT_SQL_MAX = 1000;

export function listAudit(connectionId?: string): AuditEntry[] {
  const entries = readJson<AuditFile>('audit-log.json', { entries: [] }).entries || [];
  const filtered = connectionId ? entries.filter((entry) => entry.connectionId === connectionId) : entries;
  return [...filtered].sort((a, b) => b.at - a.at).slice(0, AUDIT_LIMIT);
}

export function recordAudit(
  input: Omit<AuditEntry, 'id' | 'at'> & { at?: number }
): AuditEntry {
  const entry: AuditEntry = {
    ...input,
    sql: input.sql ? input.sql.slice(0, AUDIT_SQL_MAX) : undefined,
    id: randomUUID(),
    at: input.at || Date.now()
  };
  try {
    const file = readJson<AuditFile>('audit-log.json', { entries: [] });
    const next = [entry, ...(file.entries || [])].slice(0, AUDIT_LIMIT);
    writeJson('audit-log.json', { entries: next });
  } catch {
    // 审计写入失败不应影响实际写操作
  }
  return entry;
}

export function clearAudit(): AuditEntry[] {
  writeJson('audit-log.json', { entries: [] });
  return [];
}

/** 导出连接（含解密后的密码），供渲染层加密后再下载。 */
export function exportConnectionsWithSecrets(): ConnectionInput[] {
  return readConnections().map((item) => {
    const { secret, ...rest } = item;
    return { ...rest, password: decryptSecret(secret) };
  });
}

/** 批量导入连接；每条独立保存，返回成功数量。 */
export function importConnectionBundle(list: ConnectionInput[]): number {
  let imported = 0;
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item.name !== 'string' || typeof item.type !== 'string') continue;
    try {
      saveConnection({ ...item, id: '', lastUsedAt: undefined });
      imported += 1;
    } catch {
      // 单条失败不影响其余导入
    }
  }
  return imported;
}
