import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Database,
  Eye,
  HardDrive,
  ListOrdered,
  Loader2,
  RefreshCw,
  Search,
  Table2
} from 'lucide-react';
import type { DatabaseStats, TableStat } from '../../shared/types';
import { useAppStore, type Tab } from '../store/useAppStore';
import { formatBytes, formatNumber, quoteIdentifier } from '../lib/format';

type SortKey = 'rows' | 'dataBytes' | 'indexBytes' | 'totalBytes';

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'totalBytes', label: '合计大小' },
  { key: 'rows', label: '行数' },
  { key: 'dataBytes', label: '数据大小' },
  { key: 'indexBytes', label: '索引大小' }
];

function formatWhen(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default function StatsView({ tab }: { tab: Tab }) {
  const session = useAppStore((s) => s.session);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const openTable = useAppStore((s) => s.openTable);
  const openQuery = useAppStore((s) => s.openQuery);
  const setPendingExplain = useAppStore((s) => s.setPendingExplain);

  const schema = tab.schema || activeSchema;
  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('totalBytes');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  useEffect(() => {
    if (!session || !schema) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.dbx
      .databaseStats(session.sessionId, schema)
      .then((result) => {
        if (!cancelled) setStats(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session, schema, refreshToken]);

  const rows = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const list = (stats?.tables || []).filter(
      (item) =>
        !keyword ||
        item.table.toLowerCase().includes(keyword) ||
        (item.comment || '').toLowerCase().includes(keyword)
    );
    const valueOf = (item: TableStat) => item[sortKey] ?? -1;
    return [...list].sort((a, b) =>
      sortDir === 'asc' ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a)
    );
  }, [stats, search, sortKey, sortDir]);

  const explain = (table: string) => {
    if (!session) return;
    const quote = (name: string) => quoteIdentifier(name, session.type);
    setPendingExplain(`SELECT *\nFROM ${quote(schema)}.${quote(table)}`);
    openQuery();
  };

  const totals = stats?.totals;

  return (
    <div className="view stats-view" data-testid="stats-view">
      <header className="view-header">
        <div className="view-title">
          <span className="view-avatar stats-avatar">
            <BarChart3 size={18} />
          </span>
          <div className="view-heading">
            <h2>数据库统计信息</h2>
            <div className="view-meta">
              <span className="meta-chip">{schema}</span>
              <span className="meta-chip">{session?.name || '当前连接'}</span>
              <span className="meta-chip">
                {stats ? `${formatNumber(totals?.tables ?? stats.tables.length)} 张表` : '统计中…'}
              </span>
              {stats && (
                <span className="meta-chip">
                  生成于 {new Date(stats.generatedAt).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="view-actions">
          <div className="health-search">
            <Search size={13} />
            <input
              data-testid="stats-search"
              placeholder="筛选表名 / 注释…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              spellCheck={false}
            />
          </div>
          <label className="stats-sort">
            排序
            <select
              value={sortKey}
              onChange={(event) => setSortKey(event.target.value as SortKey)}
              aria-label="统计排序字段"
            >
              {SORTS.map((item) => (
                <option value={item.key} key={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn ghost small"
            onClick={() => setSortDir((value) => (value === 'desc' ? 'asc' : 'desc'))}
            title="切换升序 / 降序"
          >
            {sortDir === 'desc' ? '降序' : '升序'}
          </button>
          <button
            className="btn ghost small"
            data-testid="stats-refresh"
            onClick={() => setRefreshToken((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} /> 刷新
          </button>
        </div>
      </header>

      <div className="view-body stats-body">
        {error && <div className="inline-error">{error}</div>}

        {stats?.note && (
          <div className="health-notice" data-testid="stats-note">
            <AlertTriangle size={14} />
            <span>{stats.note}</span>
          </div>
        )}

        {loading && !stats && (
          <div className="health-loading">
            <Loader2 size={18} className="spin" /> 正在读取表统计信息…
          </div>
        )}

        {stats && (
          <>
            <div className="overview-grid stats-summary">
              <div className="overview-card">
                <div className="overview-card-head">
                  <Database size={15} /> 数据库大小
                </div>
                <div className="overview-value">{formatBytes(totals?.totalBytes)}</div>
                <div className="overview-sub">数据与索引合计；SQLite 为文件大小</div>
              </div>
              <div className="overview-card">
                <div className="overview-card-head">
                  <HardDrive size={15} /> 数据大小
                </div>
                <div className="overview-value">{formatBytes(totals?.dataBytes)}</div>
                <div className="overview-sub">仅表 / 集合数据占用</div>
              </div>
              <div className="overview-card">
                <div className="overview-card-head">
                  <Activity size={15} /> 索引大小
                </div>
                <div className="overview-value">{formatBytes(totals?.indexBytes)}</div>
                <div className="overview-sub">二级索引与主键索引占用</div>
              </div>
              <div className="overview-card">
                <div className="overview-card-head">
                  <ListOrdered size={15} /> 表数量
                </div>
                <div className="overview-value">{formatNumber(totals?.tables)}</div>
                <div className="overview-sub">
                  约 {formatNumber(totals?.rows)} 行
                  {stats.tables.some((item) => item.estimated) ? ' · 行数为估算值' : ''}
                </div>
              </div>
            </div>

            {stats.unsupported ? (
              <div className="empty-state">
                <BarChart3 size={22} />
                <p>{stats.note || '当前数据库类型暂不提供统计信息。'}</p>
              </div>
            ) : rows.length === 0 ? (
              <div className="empty-state">
                <Table2 size={22} />
                <p>{search ? '没有匹配的表，换个关键词试试。' : '当前 Schema 没有可统计的表。'}</p>
              </div>
            ) : (
              <div className="stats-table-wrap">
                <table className="stats-table">
                  <thead>
                    <tr>
                      <th>表名</th>
                      <th>类型</th>
                      <th className="num">行数</th>
                      <th className="num">数据大小</th>
                      <th className="num">索引大小</th>
                      <th className="num">合计</th>
                      <th>引擎</th>
                      <th>排序规则</th>
                      <th>更新时间</th>
                      <th>分析时间</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((item) => (
                      <tr key={`${item.schema}.${item.table}`}>
                        <td>
                          <button
                            className="stats-table-name"
                            onClick={() => openTable(item.schema || schema, item.table)}
                            title={item.comment || item.table}
                          >
                            {item.kind === 'view' ? <Eye size={13} /> : <Table2 size={13} />}
                            <span>{item.table}</span>
                          </button>
                          {item.comment && <span className="stats-comment">{item.comment}</span>}
                        </td>
                        <td>{item.kind === 'view' ? '视图' : '数据表'}</td>
                        <td className="num">
                          {formatNumber(item.rows)}
                          {item.rows !== null && item.estimated ? <span className="stats-est">估算</span> : null}
                        </td>
                        <td className="num">{formatBytes(item.dataBytes)}</td>
                        <td className="num">{formatBytes(item.indexBytes)}</td>
                        <td className="num">{formatBytes(item.totalBytes)}</td>
                        <td>{item.engine || '—'}</td>
                        <td>{item.collation || '—'}</td>
                        <td className="stats-time">{formatWhen(item.updatedAt)}</td>
                        <td className="stats-time">{formatWhen(item.analyzedAt)}</td>
                        <td>
                          <button
                            className="link-btn"
                            onClick={() => explain(item.table)}
                            title="在 SQL 工作台查看该表的执行计划"
                          >
                            <Activity size={12} /> 执行计划
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
