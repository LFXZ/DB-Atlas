import { dbMeta, type DbType } from '../../shared/types';

export function formatNumber(value?: number | null): string {
  if (value === undefined || value === null) return '—';
  if (value >= 100000000) return (value / 100000000).toFixed(1) + ' 亿';
  if (value >= 10000) return (value / 10000).toFixed(1) + ' 万';
  return value.toLocaleString('zh-CN');
}

/** 将字节数格式化为易读的大小；未知返回 —。 */
export function formatBytes(value?: number | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

export function className(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function dbColor(type: DbType): string {
  return dbMeta(type).color;
}

export function tableHue(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 360;
  return hash;
}

export function truncate(text: string, length: number): string {
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
}

export function timeAgo(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minute = 60000;
  const hour = 3600000;
  const day = 86400000;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < day * 30) return `${Math.floor(diff / day)} 天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN');
}

export function quoteIdentifier(name: string, type: DbType): string {
  if (type === 'mysql' || type === 'mariadb') return '`' + name.replace(/`/g, '``') + '`';
  if (type === 'sqlserver') return '[' + name.replace(/]/g, ']]') + ']';
  return '"' + name.replace(/"/g, '""') + '"';
}
