import { useMemo, useRef, useState } from 'react';
import {
  Database,
  GitFork,
  HeartPulse,
  KeyRound,
  ListOrdered,
  Loader2,
  SquareTerminal,
  Table2
} from 'lucide-react';
import { useAppStore, type Tab } from '../store/useAppStore';
import { formatNumber } from '../lib/format';

export default function OverviewView({ tab }: { tab: Tab }) {
  const session = useAppStore((s) => s.session);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const tables = useAppStore((s) => s.tables);
  const tablesTotal = useAppStore((s) => s.tablesTotal);
  const schemaFks = useAppStore((s) => s.schemaFks);
  const openEr = useAppStore((s) => s.openEr);
  const openHealth = useAppStore((s) => s.openHealth);
  const openQuery = useAppStore((s) => s.openQuery);
  const notify = useAppStore((s) => s.notify);

  const schema = tab.schema || activeSchema;
  const [probed, setProbed] = useState<Record<string, number>>({});
  const [probing, setProbing] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const cancelRef = useRef(false);

  const rowOf = (name: string): number | undefined => {
    const table = tables.find((item) => item.name === name);
    if (table?.rowCount !== undefined) return table.rowCount;
    return probed[name];
  };

  const stats = useMemo(() => {
    let known = 0;
    let coverage = 0;
    let totalRows = 0;
    for (const table of tables) {
      const rows = table.rowCount ?? probed[table.name];
      if (rows === undefined) continue;
      known += 1;
      totalRows += rows;
    }
    coverage = tables.length ? Math.round((known / tables.length) * 100) : 0;
    const dictHits = tables.filter((table) => table.dictionary).length;
    const dictRate = tables.length ? Math.round((dictHits / tables.length) * 100) : 0;
    const top = (
      [...tables]
        .map((table) => ({
          name: table.name,
          displayName: table.displayName,
          rows: table.rowCount ?? probed[table.name]
        }))
        .filter((item) => item.rows !== undefined)
        .sort((a, b) => (b.rows ?? 0) - (a.rows ?? 0))
        .slice(0, 5) as { name: string; displayName?: string; rows: number }[]
    );
    return { known, coverage, totalRows, dictHits, dictRate, top };
  }, [tables, probed]);

  const maxTop = stats.top[0]?.rows || 0;

  const probeRows = async () => {
    if (!session || !tables.length) return;
    if (probing) {
      cancelRef.current = true;
      return;
    }
    const list = tables.slice(0, 100);
    cancelRef.current = false;
    setProbing(true);
    setProgress({ done: 0, total: list.length });
    const next = { ...probed };
    let cursor = 0;
    let done = 0;
    // 逐表串行在大库上很慢，改为 4 路并发探测。
    const worker = async () => {
      while (!cancelRef.current) {
        const index = cursor;
        cursor += 1;
        if (index >= list.length) return;
        const table = list[index];
        if (next[table.name] === undefined && table.rowCount === undefined) {
          try {
            const data = await window.dbx.preview(session.sessionId, schema, table.name, 1, 1);
            if (typeof data.total === 'number') next[table.name] = data.total;
          } catch {
            // 单表统计失败时跳过
          }
        }
        done += 1;
        setProbed({ ...next });
        setProgress({ done, total: list.length });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, list.length) }, () => worker())
    );
    setProbing(false);
    if (cancelRef.current) notify('info', '已停止补全行数统计');
  };

  return (
    <div className="view overview-view" data-testid="overview-view">
      <header className="view-header">
        <div className="view-title">
          <span className="view-avatar">
            <Database size={18} />
          </span>
          <div className="view-heading">
            <h2>数据库概览</h2>
            <div className="view-meta">
              <span className="meta-chip">{schema}</span>
              <span className="meta-chip">{session?.name || '当前连接'}</span>
              <span className="meta-chip">
                已加载 {tables.length} / {formatNumber(tablesTotal || tables.length)} 张表
              </span>
            </div>
          </div>
        </div>
        <div className="view-actions">
          <button className="btn ghost small" onClick={() => openEr(schema)}>
            <GitFork size={13} /> ER 图
          </button>
          <button className="btn ghost small" onClick={() => openHealth(schema)}>
            <HeartPulse size={13} /> 健康概览
          </button>
          <button className="btn ghost small" onClick={openQuery}>
            <SquareTerminal size={13} /> SQL 工作台
          </button>
        </div>
      </header>

      <div className="view-body overview-body">
        <div className="overview-grid">
          <div className="overview-card">
            <div className="overview-card-head">
              <Table2 size={15} /> 表数量
            </div>
            <div className="overview-value">{formatNumber(tablesTotal || tables.length)}</div>
            <div className="overview-sub">当前 Schema 中的表与视图</div>
          </div>
          <div className="overview-card">
            <div className="overview-card-head">
              <ListOrdered size={15} /> 总行数
            </div>
            <div className="overview-value">
              {stats.known ? formatNumber(stats.totalRows) : '—'}
            </div>
            <div className="overview-sub">
              覆盖 {stats.known} / {tables.length} 张表
              {probing && ` · 已处理 ${progress.done}/${progress.total}`}
            </div>
          </div>
          <div className="overview-card">
            <div className="overview-card-head">
              <KeyRound size={15} /> 外键关系
            </div>
            <div className="overview-value">{formatNumber(schemaFks.length)}</div>
            <div className="overview-sub">含数据库外键与字典推断关系</div>
          </div>
          <div className="overview-card">
            <div className="overview-card-head">
              <Database size={15} /> 字典命中率
            </div>
            <div className="overview-value">{stats.dictRate}%</div>
            <div className="overview-sub">
              {stats.dictHits} / {tables.length} 张表命中离线字典
            </div>
          </div>
        </div>

        <div className="panel-card overview-top">
          <div className="panel-card-head">
            <span>最大表 Top 5</span>
            <div className="panel-card-actions">
              <button className="link-btn" onClick={() => void probeRows()} disabled={!tables.length}>
                {probing ? <Loader2 size={12} className="spin" /> : null}
                {probing ? '停止统计' : '补全行数统计'}
              </button>
            </div>
          </div>
          {stats.top.length ? (
            <div className="overview-top-list">
              {stats.top.map((item) => (
                <div className="overview-top-row" key={item.name}>
                  <span className="overview-top-name" title={item.displayName || item.name}>
                    {item.name}
                  </span>
                  <span className="overview-top-track">
                    <span
                      className="overview-top-bar"
                      style={{ width: `${maxTop ? Math.max(3, (item.rows / maxTop) * 100) : 0}%` }}
                    />
                  </span>
                  <span className="mono overview-top-value">{formatNumber(item.rows)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="side-empty">
              当前数据库未返回行数统计，可点击「补全行数统计」并发探测（最多 100 张）。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
