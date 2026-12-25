import { MongoClient } from 'mongodb';
import type { Document } from 'mongodb';
import type {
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
import { groupIndexes, rowsToCells, toCell } from './sqlUtils';

function inferType(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'date';
  if (typeof value === 'object') return value.constructor?.name === 'ObjectId' ? 'objectId' : 'object';
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'double';
  return typeof value;
}

export class MongoAdapter implements DbAdapter {
  readonly type: DbType = 'mongodb';
  readonly kind = 'mongo' as const;
  private client: MongoClient | null = null;
  private defaultDb = '';

  constructor(private cfg: ConnectionConfig, private password: string) {
    this.defaultDb = cfg.database || 'admin';
  }

  private db(name?: string) {
    if (!this.client) throw new Error('数据库连接尚未建立');
    return this.client.db(name || this.defaultDb);
  }

  async connect(): Promise<string> {
    let uri = this.cfg.options?.uri || '';
    if (!uri) {
      const auth =
        this.cfg.username
          ? `${encodeURIComponent(this.cfg.username)}:${encodeURIComponent(this.password)}@`
          : '';
      const authSource = this.cfg.options?.authSource ? `?authSource=${this.cfg.options.authSource}` : '';
      uri = `mongodb://${auth}${this.cfg.host || '127.0.0.1'}:${this.cfg.port || 27017}/${authSource}`;
    }
    this.client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000 });
    await this.client.connect();
    const info = await this.client.db('admin').admin().serverInfo();
    return `MongoDB ${info.version}`;
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => undefined);
      this.client = null;
    }
  }

  async listSchemas(): Promise<string[]> {
    if (!this.client) throw new Error('数据库连接尚未建立');
    const res = await this.client.db('admin').admin().listDatabases();
    return res.databases
      .map((d) => d.name)
      .filter((name) => !['admin', 'local', 'config'].includes(name))
      .sort();
  }

  async listTables(schema: string): Promise<TableInfo[]> {
    const collections = await this.db(schema).listCollections({}, { nameOnly: true }).toArray();
    return collections
      .map((c) => ({ name: c.name, schema, kind: 'collection' as const }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listColumns(schema: string, table: string): Promise<ColumnInfo[]> {
    const samples = await this.db(schema)
      .collection(table)
      .aggregate([{ $sample: { size: 100 } }])
      .toArray();
    const map = new Map<string, { types: Set<string>; nullable: boolean }>();
    for (const doc of samples) {
      for (const [key, value] of Object.entries(doc)) {
        const entry = map.get(key) || { types: new Set<string>(), nullable: false };
        entry.types.add(inferType(value));
        if (value === null) entry.nullable = true;
        map.set(key, entry);
      }
      for (const key of map.keys()) {
        if (!(key in doc)) map.get(key)!.nullable = true;
      }
    }
    if (!map.has('_id')) map.set('_id', { types: new Set(['objectId']), nullable: false });
    return [...map.entries()].map(([name, info]) => ({
      name,
      dataType: [...info.types].join(' | ') || 'mixed',
      nullable: info.nullable || name !== '_id',
      primaryKey: name === '_id'
    }));
  }

  async listIndexes(schema: string, table: string): Promise<IndexInfo[]> {
    const indexes = await this.db(schema).collection(table).indexes();
    return groupIndexes(
      indexes.flatMap((idx) =>
        Object.keys(idx.key).map((col) => ({
          name: idx.name || 'index',
          column: col,
          unique: Boolean(idx.unique),
          primary: idx.name === '_id_'
        }))
      )
    );
  }

  async listForeignKeys(): Promise<ForeignKeyInfo[]> {
    return [];
  }

  async getDDL(schema: string, table: string): Promise<string> {
    const samples = await this.db(schema).collection(table).find({}).limit(2).toArray();
    const columns = await this.listColumns(schema, table);
    return [
      `// MongoDB collection: ${schema}.${table}`,
      `// 字段（基于 ${samples.length ? '抽样' : '无'} 文档推断）`,
      '{',
      ...columns.map((c) => `  "${c.name}": ${c.dataType},`),
      '}',
      '',
      '// 样本文档',
      ...samples.map((doc) => JSON.stringify(doc, null, 2))
    ].join('\n');
  }

  async preview(schema: string, table: string, page: number, pageSize: number): Promise<DataSet> {
    const started = Date.now();
    const limit = Math.max(1, Math.min(200, Math.floor(pageSize)));
    const skip = Math.max(0, (Math.max(1, Math.floor(page)) - 1) * limit);
    const col = this.db(schema).collection(table);
    const [docs, total] = await Promise.all([
      col.find({}).skip(skip).limit(limit).toArray(),
      col.estimatedDocumentCount().catch(() => undefined)
    ]);
    const columns = [...new Set(docs.flatMap((d) => Object.keys(d)))];
    if (!columns.length) columns.push('_id');
    return {
      columns,
      rows: rowsToCells(docs as Record<string, unknown>[], columns),
      total,
      page,
      pageSize: limit,
      elapsedMs: Date.now() - started
    };
  }

  async query(input: string): Promise<QueryResult> {
    const started = Date.now();
    let spec: {
      collection?: string;
      database?: string;
      filter?: Document;
      sort?: Document;
      projection?: Document;
      limit?: number;
    };
    try {
      spec = JSON.parse(input);
    } catch {
      throw new Error('MongoDB 查询需使用 JSON，例如：{"collection":"orders","filter":{"status":"paid"},"limit":50}');
    }
    if (!spec.collection) throw new Error('请在 JSON 中指定 collection 字段');
    const limit = Math.max(1, Math.min(1000, Number(spec.limit) || 50));
    const col = this.db(spec.database).collection(spec.collection);
    const docs = await col
      .find(spec.filter || {}, { projection: spec.projection })
      .sort(spec.sort || {})
      .limit(limit)
      .toArray();
    const total = await col.countDocuments(spec.filter || {});
    const rows = docs.map((doc) => [toCell(doc)]);
    return {
      columns: ['document'],
      rows,
      total,
      elapsedMs: Date.now() - started,
      message: `${docs.length} 条文档 / 共 ${total} 条`
    };
  }
}
