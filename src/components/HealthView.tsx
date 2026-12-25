import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Eye,
  GitFork,
  HeartPulse,
  KeyRound,
  Loader2,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldCheck,
  Table2,
  X
} from 'lucide-react';
import type { HealthIssueKind, SchemaHealth, TableHealth } from '../../shared/types';
import { useAppStore, type Tab } from '../store/useAppStore';
import { className, formatNumber, tableHue } from '../lib/format';
import { downloadCsv } from '../lib/csv';

type Filter = 'all' | 'issues' | HealthIssueKind;

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'issues', label: '仅看问题' },
  { key: 'empty', label: '空表' },
  { key: 'no-primary-key', label: '缺主键' },
  { key: 'no-index', label: '无索引' },
  { key: 'duplicate-index', label: '重复索引' },
  { key: 'orphan-foreign-key', label: '孤儿外键' },
  { key: 'long-text', label: '超长文本' },
  { key: 'no-comment', label: '注释不全' }
];

const ISSUE_LABEL: Record<HealthIssueKind, string> = {
  empty: '空表',
  'no-primary-key': '缺主键',
  'no-index': '无索引',
  'duplicate-index': '重复索引',
  'orphan-foreign-key': '孤儿外键',
  'long-text': '超长文本',
  'no-comment': '注释不全'
};

function countFor(summary: SchemaHealth['summary'] | undefined, key: Filter): number {
  if (!summary) return 0;
  if (key === 'all') return summary.total;
  if (key === 'issues') return Math.max(0, summary.total - summary.healthy);
  if (key === 'empty') return summary.empty;
  if (key === 'no-primary-key') return summary.noPrimaryKey;
  if (key === 'no-index') return summary.noIndex;
  if (key === 'duplicate-index') return summary.duplicateIndex ?? 0;
  if (key === 'orphan-foreign-key') return summary.orphanForeignKey ?? 0;
  if (key === 'long-text') return summary.longText ?? 0;
  return summary.noComment ?? 0;
}

function downloadHealthReport(health: SchemaHealth) {
  const columns = ['表名', '类型', '行数', '字段数', '索引数', '外键数', '问题'];
  const rows = health.tables.map((entry) => [
    entry.table.name,
    entry.table.kind === 'view' ? '视图' : '数据表',
    entry.rowCount === undefined ? null : entry.rowCount,
    entry.columnCount,
    entry.indexCount,
    entry.foreignKeyCount,
    entry.issues.map((issue) => ISSUE_LABEL[issue]).join('、') || '通过'
  ]);
  downloadCsv(`${health.schema}-health-report`, columns, rows as (string | number | null)[][]);
}

function downloadHealthHtml(health: SchemaHealth) {
  const summary = health.summary;
  const rows = health.tables
    .map(
      (entry) => `<tr>
        <td>${entry.table.name}</td>
        <td>${entry.table.kind === 'view' ? '视图' : '数据表'}</td>
        <td>${entry.rowCount === undefined ? '—' : formatNumber(entry.rowCount)}</td>
        <td>${entry.columnCount}</td>
        <td>${entry.indexCount}</td>
        <td>${entry.foreignKeyCount}</td>
        <td>${entry.issues.map((issue) => ISSUE_LABEL[issue]).join('、') || '<span class="ok">通过</span>'}</td>
      </tr>`
    )
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" />
  <title>${health.schema} · Schema 健康报告</title>
  <style>
    body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#0b0e14;color:#e6ebf5;margin:0;padding:32px}
    h1{font-size:22px;margin:0 0 8px} p{color:#95a0b5;margin:0 0 20px}
    .stats{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:20px}
    .stat{border:1px solid #232b3b;border-radius:10px;padding:10px 14px;background:#111623;min-width:110px}
    .stat b{display:block;font-size:20px} .stat span{color:#8d98ad;font-size:12px}
    table{width:100%;border-collapse:collapse;font-size:13px}
    th,td{border-bottom:1px solid #202838;padding:8px 10px;text-align:left}
    th{color:#9aa6bc;font-weight:600;background:#0f141f}
    .ok{color:#6fbf8f} tr:hover td{background:#0f141f}
    footer{color:#66718a;font-size:12px;margin-top:20px}
  </style></head><body>
  <h1>${health.schema} · Schema 健康报告</h1>
  <p>共 ${summary.total} 张表，${summary.healthy} 张检查通过${health.full ? ' · 全量扫描结果' : ''}</p>
  <div class="stats">
    <div class="stat"><b>${summary.empty}</b><span>空表</span></div>
    <div class="stat"><b>${summary.noPrimaryKey}</b><span>缺主键</span></div>
    <div class="stat"><b>${summary.noIndex}</b><span>无索引</span></div>
    <div class="stat"><b>${summary.duplicateIndex ?? 0}</b><span>重复索引</span></div>
    <div class="stat"><b>${summary.orphanForeignKey ?? 0}</b><span>孤儿外键</span></div>
    <div class="stat"><b>${summary.longText ?? 0}</b><span>超长文本</span></div>
    <div class="stat"><b>${summary.noComment ?? 0}</b><span>注释不全</span></div>
  </div>
  <table><thead><tr><th>表名</th><th>类型</th><th>行数</th><th>字段数</th><th>索引数</th><th>外键数</th><th>问题</th></tr></thead>
  <tbody>${rows}</tbody></table>
  <footer>由 DB Atlas 生成 · ${new Date().toLocaleString('zh-CN', { hour12: false })}</footer>
  </body></html>`;
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${health.schema}-health-report.html`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function issueCount(entry: TableHealth): number {
  return entry.issues.length;
}

export default function HealthView({ tab }: { tab: Tab }) {
  const session = useAppStore((s) => s.session);
  const openTable = useAppStore((s) => s.openTable);
  const openEr = useAppStore((s) => s.openEr);
  const dictionary = useAppStore((s) => s.dictionary);

  const schema = tab.schema || '';

  const [health, setHealth] = useState<SchemaHealth | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [refreshToken, setRefreshToken] = useState(0);
  const [search, setSearch] = useState('');
  const [scan, setScan] = useState<{
    scanId: string;
    processed: number;
    total: number;
    phase: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const scanRef = useRef<string | null>(null);

  useEffect(() => {
    return window.dbx.onHealthProgress((progress) => {
      if (progress.scanId !== scanRef.current) return;
      setScan((prev) =>
        prev
          ? {
              ...prev,
              processed: progress.processed,
              total: progress.total || prev.total,
              phase: progress.phase
            }
          : prev
      );
    });
  }, []);

  useEffect(
    () => () => {
      if (scanRef.current) void window.dbx.cancelHealthScan(scanRef.current);
    },
    []
  );

  useEffect(() => {
    if (!session || !schema) return;
    if (scanRef.current) {
      void window.dbx.cancelHealthScan(scanRef.current);
      scanRef.current = null;
      setScan(null);
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotice(null);
    window.dbx
      .schemaHealth(session.sessionId, schema)
      .then((result) => {
        if (!cancelled) setHealth(result);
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
  }, [session, schema, refreshToken, dictionary?.importedAt]);

  const startFullScan = async () => {
    if (!session || !schema || scanRef.current) return;
    const scanId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `hs-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    scanRef.current = scanId;
    setNotice(null);
    setError(null);
    setScan({ scanId, processed: 0, total: health?.totalTables || 0, phase: 'preparing' });
    try {
      const result = await window.dbx.scanSchemaHealth(session.sessionId, schema, scanId);
      if (scanRef.current !== scanId) return;
      scanRef.current = null;
      setScan(null);
      if (result.cancelled) {
        if (result.tables.length) setHealth(result);
        setNotice(
          `已取消全量扫描，展示已完成的部分结果（${result.summary.total.toLocaleString('zh-CN')} 张表）。`
        );
        return;
      }
      setHealth(result);
    } catch (error) {
      if (scanRef.current === scanId) {
        scanRef.current = null;
        setScan(null);
      }
      setError(error instanceof Error ? error.message : String(error));
    }
  };

  const cancelScan = () => {
    if (!scan) return;
    void window.dbx.cancelHealthScan(scan.scanId);
    setNotice('正在取消扫描，已完成的结果会保留…');
  };

  const scanPercent =
    scan && scan.total > 0 ? Math.min(100, Math.round((scan.processed / scan.total) * 100)) : 4;

  const summary = health?.summary;
  const score = summary && summary.total ? Math.round((summary.healthy / summary.total) * 100) : 100;

  const rows = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const list = (health?.tables || []).filter(
      (entry) =>
        !keyword ||
        entry.table.name.toLowerCase().includes(keyword) ||
        (entry.table.displayName || '').toLowerCase().includes(keyword) ||
        (entry.table.comment || '').toLowerCase().includes(keyword)
    );
    const filtered = !health
      ? list
      : filter === 'all'
        ? list
        : filter === 'issues'
          ? list.filter((entry) => entry.issues.length > 0)
          : list.filter((entry) => entry.issues.includes(filter));
    return [...filtered].sort((a, b) => issueCount(b) - issueCount(a) || a.table.name.localeCompare(b.table.name));
  }, [health, filter, search]);

  return (
    <div className="view health-view" data-testid="health-view">
      <header className="view-header">
        <div className="view-title">
          <span className="view-avatar health-avatar">
            <HeartPulse size={18} />
          </span>
          <div className="view-heading">
            <h2>Schema 健康概览</h2>
            <div className="view-meta">
              <span className="meta-chip">{schema}</span>
              <span className="meta-chip">
                {summary?.total ?? 0}
                {health?.truncated ? ` / ${(health.totalTables || 0).toLocaleString('zh-CN')}` : ''} 张表
              </span>
              <span className="meta-chip">{summary?.noPrimaryKey ?? 0} 张缺主键</span>
              <span className="meta-chip">{summary?.noIndex ?? 0} 张无索引</span>
              {health?.full && <span className="meta-chip dict-chip">全量结果</span>}
              {(summary?.dictionary ?? 0) > 0 && (
                <span className="meta-chip dict-chip">{summary?.dictionary} 张命中字典</span>
              )}
            </div>
          </div>
        </div>
        <div className="view-actions">
          <div className="health-search">
            <Search size={13} />
            <input
              data-testid="health-search"
              placeholder="筛选表名 / 中文名…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              spellCheck={false}
            />
          </div>
          <button className="btn ghost small" onClick={() => void openEr(schema)} title="在 ER 图中查看">
            <GitFork size={13} /> ER 图
          </button>
          <button
            className="btn ghost small"
            data-testid="health-export-csv"
            disabled={!health}
            onClick={() => health && downloadHealthReport(health)}
            title="导出当前健康结果 CSV"
          >
            <Download size={13} /> CSV
          </button>
          <button
            className="btn ghost small"
            data-testid="health-export-html"
            disabled={!health}
            onClick={() => health && downloadHealthHtml(health)}
            title="导出可分享的 HTML 健康报告"
          >
            <Download size={13} /> HTML 报告
          </button>
          <button className="btn ghost small" onClick={() => setRefreshToken((v) => v + 1)} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'spin' : undefined} /> 重新检查
          </button>
        </div>
      </header>

      <div className="mode-pills">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            className={className('mode-pill', filter === item.key && 'active')}
            data-testid={`health-filter-${item.key}`}
            onClick={() => setFilter(item.key)}
          >
            {item.label}
            <span className="pill-count">{summary ? countFor(summary, item.key) : '-'}</span>
          </button>
        ))}
      </div>

      <div className="health-body">
        {error && <div className="inline-error">{error}</div>}

        {health?.truncated && !scan && (
          <div className="health-notice" data-testid="health-truncated">
            <AlertTriangle size={14} />
            <span>
              当前仅对前 {health.tables.length} 张表做抽样检查（共{' '}
              {(health.totalTables || 0).toLocaleString('zh-CN')} 张）。搜索与筛选作用于已检查的表，
              可执行全量扫描获取完整统计。
            </span>
            <button
              className="btn ghost small health-scan-btn"
              data-testid="health-full-scan"
              onClick={() => void startFullScan()}
            >
              <ScanSearch size={13} /> 全量扫描
            </button>
          </div>
        )}

        {scan && (
          <div className="health-scan" data-testid="health-scan-progress">
            <div className="health-scan-head">
              <span className="health-scan-label">
                <Loader2 size={13} className="spin" />
                {scan.phase === 'preparing'
                  ? '正在准备全量扫描…'
                  : '正在扫描空表、主键与索引…'}
              </span>
              <span className="mono health-scan-count">
                {scan.processed.toLocaleString('zh-CN')} /{' '}
                {scan.total ? scan.total.toLocaleString('zh-CN') : '—'}
              </span>
              <button className="btn ghost small" onClick={cancelScan}>
                <X size={13} /> 取消扫描
              </button>
            </div>
            <div className="dict-progress-track">
              <span style={{ width: `${scanPercent}%` }} />
            </div>
          </div>
        )}

        {notice && (
          <div className="health-notice" data-testid="health-scan-notice">
            <AlertTriangle size={14} />
            <span>{notice}</span>
          </div>
        )}

        {health && (health.omitted ?? 0) > 0 && (
          <div className="health-notice" data-testid="health-omitted">
            <AlertTriangle size={14} />
            <span>
              结果较大，仅列出 {health.tables.length.toLocaleString('zh-CN')}{' '}
              张有问题的表，另有 {(health.omitted || 0).toLocaleString('zh-CN')}{' '}
              张未在列表中展示；上方统计为全量结果。
            </span>
          </div>
        )}

        {loading && !health && (
          <div className="health-loading">
            <Loader2 size={18} className="spin" /> 正在检查空表、主键与索引…
          </div>
        )}

        {health && (
          <>
            <div className="health-overview">
              <div className="health-score">
                <div className="health-score-value">
                  {score}
                  <span>%</span>
                </div>
                <div className="health-score-label">Schema 健康度</div>
                <div className="health-bar">
                  <span style={{ width: `${score}%` }} />
                </div>
                <div className="health-score-hint">
                  {summary?.healthy ?? 0} / {summary?.total ?? 0} 张表没有发现明显问题
                </div>
              </div>
              <div className="health-stats">
                <button
                  className={className('health-stat', filter === 'empty' && 'active')}
                  onClick={() => setFilter(filter === 'empty' ? 'all' : 'empty')}
                >
                  <span className="health-stat-icon warn">
                    <Table2 size={15} />
                  </span>
                  <span className="health-stat-main">
                    <b>{summary?.empty ?? 0}</b>
                    <span>空表</span>
                  </span>
                </button>
                <button
                  className={className('health-stat', filter === 'no-primary-key' && 'active')}
                  onClick={() => setFilter(filter === 'no-primary-key' ? 'all' : 'no-primary-key')}
                >
                  <span className="health-stat-icon danger">
                    <KeyRound size={15} />
                  </span>
                  <span className="health-stat-main">
                    <b>{summary?.noPrimaryKey ?? 0}</b>
                    <span>缺少主键</span>
                  </span>
                </button>
                <button
                  className={className('health-stat', filter === 'no-index' && 'active')}
                  onClick={() => setFilter(filter === 'no-index' ? 'all' : 'no-index')}
                >
                  <span className="health-stat-icon warn">
                    <AlertTriangle size={15} />
                  </span>
                  <span className="health-stat-main">
                    <b>{summary?.noIndex ?? 0}</b>
                    <span>没有二级索引</span>
                  </span>
                </button>
                <button
                  className={className('health-stat', filter === 'issues' && 'active')}
                  onClick={() => setFilter(filter === 'issues' ? 'all' : 'issues')}
                >
                  <span className="health-stat-icon ok">
                    <ShieldCheck size={15} />
                  </span>
                  <span className="health-stat-main">
                    <b>{summary?.healthy ?? 0}</b>
                    <span>检查通过</span>
                  </span>
                </button>
              </div>
            </div>

            {rows.length === 0 ? (
              <div className="empty-state">
                <ShieldCheck size={22} />
                <p>当前筛选下没有表，Schema 状态良好。</p>
              </div>
            ) : (
              <div className="health-list">
                {rows.map((entry) => {
                  const hue = tableHue(entry.table.name);
                  const isView = entry.table.kind === 'view';
                  return (
                    <div
                      className="health-row"
                      key={entry.table.name}
                      data-testid={`health-table-${entry.table.name}`}
                    >
                      <button className="health-name" onClick={() => openTable(schema, entry.table.name)}>
                        <span className="health-name-icon" style={{ color: `hsl(${hue} 70% 68%)` }}>
                          {isView ? <Eye size={14} /> : <Table2 size={14} />}
                        </span>
                        <span className="health-name-text">
                          <span className="health-name-label">{entry.table.name}</span>
                          <span className="health-name-sub">{isView ? '视图' : '数据表'}</span>
                        </span>
                      </button>
                      <div className="health-scale">
                        <span className="mono">
                          {entry.rowCount === undefined ? '—' : formatNumber(entry.rowCount)} 行
                        </span>
                        <span className="muted">{entry.columnCount} 字段</span>
                      </div>
                      <div className="health-scale">
                        <span className="mono">{entry.indexCount} 索引</span>
                        <span className="muted">{entry.foreignKeyCount} 外键</span>
                      </div>
                      <div className="health-issues">
                        {entry.issues.length === 0 ? (
                          <span className="health-ok">
                            <ShieldCheck size={12} /> 通过
                          </span>
                        ) : (
                          entry.issues.map((issue) => (
                            <span className={className('health-tag', issue)} key={issue}>
                              {ISSUE_LABEL[issue]}
                            </span>
                          ))
                        )}
                      </div>
                      <div className="health-actions">
                        <button
                          className="link-btn"
                          onClick={() => openTable(schema, entry.table.name, 'structure')}
                        >
                          结构
                        </button>
                        <button
                          className="link-btn"
                          onClick={() => openTable(schema, entry.table.name, 'indexes')}
                        >
                          索引
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
