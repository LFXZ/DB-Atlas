import Redis from 'ioredis';
import type {
  CellValue,
  ColumnInfo,
  ConnectionConfig,
  DataSet,
  DbType,
  ForeignKeyInfo,
  IndexInfo,
  QueryResult,
  TableInfo
} from '../../shared/types';
import type { DbAdapter } from './types';
import { toCell } from './sqlUtils';

const NO_PREFIX = '(无前缀)';

export class RedisAdapter implements DbAdapter {
  readonly type: DbType = 'redis';
  readonly kind = 'redis' as const;
  private redis: Redis | null = null;
  private currentDb = 0;
  private keyCache = new Map<number, { keys: string[]; at: number }>();

  constructor(private cfg: ConnectionConfig, private password: string) {}

  private client(): Redis {
    if (!this.redis) throw new Error('数据库连接尚未建立');
    return this.redis;
  }

  async connect(): Promise<string> {
    this.redis = new Redis({
      host: this.cfg.host || '127.0.0.1',
      port: this.cfg.port || 6379,
      password: this.password || undefined,
      username: this.cfg.username || undefined,
      db: 0,
      lazyConnect: true,
      connectTimeout: 10000,
      maxRetriesPerRequest: 2,
      retryStrategy: () => null
    });
    await this.redis.connect();
    const info = await this.redis.info('server');
    const match = /redis_version:([^\r\n]+)/.exec(info);
    return `Redis ${match?.[1] || ''}`.trim();
  }

  async close(): Promise<void> {
    if (this.redis) {
      this.redis.disconnect();
      this.redis = null;
    }
  }

  private async selectDb(schema: string): Promise<void> {
    const index = Number(String(schema).replace(/[^0-9]/g, '') || 0);
    if (index !== this.currentDb) {
      await this.client().select(index);
      this.currentDb = index;
    }
  }

  private async scanKeys(limit = 3000): Promise<string[]> {
    const cached = this.keyCache.get(this.currentDb);
    if (cached && Date.now() - cached.at < 30000) return cached.keys;
    const keys = new Set<string>();
    let cursor = '0';
    do {
      const [next, batch] = await this.client().scan(cursor, 'COUNT', 500);
      cursor = next;
      for (const key of batch) {
        keys.add(key);
        if (keys.size >= limit) break;
      }
    } while (cursor !== '0' && keys.size < limit);
    const list = [...keys].sort();
    this.keyCache.set(this.currentDb, { keys: list, at: Date.now() });
    return list;
  }

  async listSchemas(): Promise<string[]> {
    let count = 16;
    try {
      const res = await this.client().config('GET', 'databases');
      count = Number((res as string[])?.[1] || 16);
    } catch {
      count = 16;
    }
    return Array.from({ length: Math.max(1, Math.min(count, 64)) }, (_, i) => `db${i}`);
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    await this.selectDb(schema);
    const keys = await this.scanKeys();
    const prefixes = new Map<string, number>();
    for (const key of keys) {
      const index = key.indexOf(':');
      const prefix = index > 0 ? key.slice(0, index) + ':*' : NO_PREFIX;
      prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1);
    }
    return [...prefixes.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, schema, kind: 'keygroup' as const, rowCount: count }));
  }

  async listColumns(): Promise<ColumnInfo[]> {
    return [
      { name: 'key', dataType: 'string', nullable: false, primaryKey: true },
      { name: 'type', dataType: 'string', nullable: false, primaryKey: false },
      { name: 'ttl', dataType: 'int', nullable: false, primaryKey: false }
    ];
  }

  async listIndexes(): Promise<IndexInfo[]> {
    return [];
  }

  async listForeignKeys(): Promise<ForeignKeyInfo[]> {
    return [];
  }

  async getDDL(_schema: string, table: string): Promise<string> {
    return `// Redis 键分组：${table}\n// 使用 SCAN 匹配键名，配合 TYPE / TTL 查看结构`;
  }

  private filterKeys(keys: string[], table: string): string[] {
    if (table === NO_PREFIX) return keys.filter((k) => !k.includes(':'));
    const prefix = table.replace(/\*$/, '');
    return keys.filter((k) => k.startsWith(prefix));
  }

  async preview(schema: string, table: string, page: number, pageSize: number): Promise<DataSet> {
    const started = Date.now();
    await this.selectDb(schema);
    const keys = this.filterKeys(await this.scanKeys(), table);
    const limit = Math.max(1, Math.min(500, Math.floor(pageSize)));
    const offset = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * limit);
    const slice = keys.slice(offset, offset + limit);
    const rows: CellValue[][] = [];
    if (slice.length) {
      const pipeline = this.client().pipeline();
      for (const key of slice) {
        pipeline.type(key);
        pipeline.ttl(key);
      }
      const res = await pipeline.exec();
      slice.forEach((key, i) => {
        const type = (res?.[i * 2]?.[1] as string) || 'unknown';
        const ttl = Number(res?.[i * 2 + 1]?.[1] ?? -1);
        rows.push([key, type, ttl]);
      });
    }
    return {
      columns: ['key', 'type', 'ttl'],
      rows,
      total: keys.length,
      page,
      pageSize: limit,
      elapsedMs: Date.now() - started
    };
  }

  async query(input: string): Promise<QueryResult> {
    const started = Date.now();
    const tokens = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
    if (!tokens.length) throw new Error('请输入 Redis 命令，例如：GET user:1');
    const [command, ...args] = tokens.map((t) => t.replace(/^["']|["']$/g, ''));
    if (command.toLowerCase() === 'select') {
      await this.client().select(Number(args[0] || 0));
      this.currentDb = Number(args[0] || 0);
      return { columns: ['result'], rows: [['OK']], elapsedMs: Date.now() - started, message: '已切换数据库' };
    }
    const result = (await this.client().call(command, ...args)) as unknown;
    const elapsedMs = Date.now() - started;
    if (result === null || result === undefined) {
      return { columns: ['result'], rows: [['(nil)']], elapsedMs, message: 'nil' };
    }
    if (Array.isArray(result)) {
      if (result.every((item) => Array.isArray(item) && item.length === 2)) {
        return {
          columns: ['field', 'value'],
          rows: (result as unknown[][]).map((item) => [toCell(item[0]), toCell(item[1])]),
          elapsedMs,
          message: `${result.length} 项`
        };
      }
      return {
        columns: ['value'],
        rows: result.map((item) => [toCell(item)]),
        elapsedMs,
        message: `${result.length} 项`
      };
    }
    if (typeof result === 'object') {
      return {
        columns: ['field', 'value'],
        rows: Object.entries(result as Record<string, unknown>).map(([k, v]) => [k, toCell(v)]),
        elapsedMs,
        message: 'OK'
      };
    }
    return { columns: ['result'], rows: [[toCell(result)]], elapsedMs, message: 'OK' };
  }
}
