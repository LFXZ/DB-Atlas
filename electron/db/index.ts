import type { ConnectionConfig, DbType } from '../../shared/types';
import type { DbAdapter } from './types';
import { MySqlAdapter } from './mysql';
import { PostgresAdapter } from './postgres';
import { SqlServerAdapter } from './sqlserver';
import { OracleAdapter } from './oracle';
import { SqliteAdapter } from './sqlite';
import { MongoAdapter } from './mongo';
import { RedisAdapter } from './redis';
import { SnowflakeAdapter } from './snowflake';

export function createAdapter(cfg: ConnectionConfig, password: string): DbAdapter {
  const type: DbType = cfg.type;
  switch (type) {
    case 'mysql':
    case 'mariadb':
      return new MySqlAdapter(cfg, password);
    case 'postgres':
      return new PostgresAdapter(cfg, password);
    case 'sqlserver':
      return new SqlServerAdapter(cfg, password);
    case 'oracle':
      return new OracleAdapter(cfg, password);
    case 'sqlite':
      return new SqliteAdapter(cfg);
    case 'mongodb':
      return new MongoAdapter(cfg, password);
    case 'redis':
      return new RedisAdapter(cfg, password);
    case 'snowflake':
      return new SnowflakeAdapter(cfg, password);
    default:
      throw new Error(`暂不支持的数据库类型：${type}`);
  }
}
