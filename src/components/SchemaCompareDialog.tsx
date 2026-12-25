import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  Download,
  GitCompare,
  Loader2,
  X
} from 'lucide-react';
import type { SchemaCompareResult } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { className } from '../lib/format';
import { unlockAchievement } from '../lib/achievements';

const CHANGE_LABEL: Record<string, string> = {
  added: '仅左侧有',
  removed: '仅右侧有',
  changed: '结构不同',
  same: '一致'
};

export default function SchemaCompareDialog() {
  const session = useAppStore((s) => s.session);
  const schemas = useAppStore((s) => s.schemas);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const setCompareOpen = useAppStore((s) => s.setCompareOpen);
  const notify = useAppStore((s) => s.notify);

  const second = schemas.find((schema) => schema !== activeSchema) || activeSchema;
  const [left, setLeft] = useState(activeSchema || '');
  const [right, setRight] = useState(second);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SchemaCompareResult | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !loading) setCompareOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loading, setCompareOpen]);

  const run = async () => {
    if (!session) return;
    if (!left || !right) {
      notify('info', '请选择两个 Schema');
      return;
    }
    if (left === right) {
      notify('info', '请选择不同的 Schema');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const compared = await window.dbx.schemaCompare(session.sessionId, left, right);
      setResult(compared);
      const achievement = unlockAchievement('schema-compare');
      if (achievement) notify('success', `成就解锁：${achievement.title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  const tables = useMemo(() => {
    if (!result) return [];
    const keyword = search.trim().toLowerCase();
    if (!keyword) return result.tables;
    return result.tables.filter((table) => table.name.toLowerCase().includes(keyword));
  }, [result, search]);

  const copySql = () => {
    if (!result) return;
    void navigator.clipboard.writeText(result.migrationSql.join('\n'));
    notify('success', '迁移 SQL 已复制');
  };

  const downloadSql = () => {
    if (!result) return;
    const blob = new Blob([result.migrationSql.join('\n')], {
      type: 'text/plain;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${result.left}-to-${result.right}-migration.sql`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="overlay" onMouseDown={() => !loading && setCompareOpen(false)}>
      <div
        className="dialog schema-compare-dialog"
        data-testid="schema-compare-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-head">
          <div>
            <h3>Schema 对比</h3>
            <p>对比同一连接下的两个 Schema，列出表、字段与索引差异，并生成以左侧为基准的迁移 SQL 参考。</p>
          </div>
          <button className="icon-btn" onClick={() => setCompareOpen(false)} disabled={loading}>
            <X size={16} />
          </button>
        </header>

        <div className="dialog-body">
          <div className="compare-controls">
            <select value={left} onChange={(event) => setLeft(event.target.value)}>
              {schemas.map((schema) => (
                <option key={schema} value={schema}>
                  {schema}
                </option>
              ))}
            </select>
            <button
              className="icon-btn"
              title="交换左右"
              onClick={() => {
                setLeft(right);
                setRight(left);
                setResult(null);
              }}
            >
              <ArrowLeftRight size={14} />
            </button>
            <select value={right} onChange={(event) => setRight(event.target.value)}>
              {schemas.map((schema) => (
                <option key={schema} value={schema}>
                  {schema}
                </option>
              ))}
            </select>
            <button className="btn primary small" onClick={() => void run()} disabled={loading}>
              {loading ? <Loader2 size={13} className="spin" /> : <GitCompare size={13} />}
              {loading ? '对比中' : '开始对比'}
            </button>
          </div>

          {schemas.length < 2 && (
            <div className="dict-warning">
              当前连接只有一个 Schema，无法进行对比。请连接包含多个 Schema 的数据库。
            </div>
          )}

          {error && <div className="inline-error">{error}</div>}

          {result && (
            <>
              <div className="compare-summary">
                <span className="meta-chip">共 {result.summary.total} 张表</span>
                <span className="meta-chip">{result.summary.changed} 张有差异</span>
                <span className="meta-chip">{result.summary.added} 张仅左侧有</span>
                <span className="meta-chip">{result.summary.removed} 张仅右侧有</span>
                <span className="meta-chip">{result.summary.same} 张一致</span>
                {result.truncated && <span className="meta-chip">仅对比前 300 张</span>}
              </div>

              <div className="compare-body">
                <div className="compare-tables">
                  <div className="compare-search">
                    <input
                      placeholder="筛选表名…"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      spellCheck={false}
                    />
                  </div>
                  <div className="compare-list">
                    {tables.map((table) => (
                      <div className="compare-row" key={table.name}>
                        <div className="compare-row-head">
                          <span className="mono">{table.name}</span>
                          <span className={className('badge', `compare-${table.change}`)}>
                            {CHANGE_LABEL[table.change]}
                          </span>
                          {table.change === 'same' && <CheckCircle2 size={12} className="compare-ok" />}
                        </div>
                        {table.columns.slice(0, 8).map((column) => (
                          <div className="compare-col" key={column.name}>
                            <span className="mono">{column.name}</span>
                            <span className={className('compare-col-change', column.change)}>
                              {CHANGE_LABEL[column.change]}
                            </span>
                            <span className="muted">
                              {column.leftType || '—'} {column.rightType ? `→ ${column.rightType}` : ''}
                            </span>
                          </div>
                        ))}
                        {table.columns.length > 8 && (
                          <div className="compare-more">还有 {table.columns.length - 8} 处字段差异…</div>
                        )}
                        {table.indexDiff.slice(0, 4).map((line) => (
                          <div className="compare-col" key={line}>
                            <span className="muted">索引 {line}</span>
                          </div>
                        ))}
                        {!table.columns.length && !table.indexDiff.length && (
                          <div className="compare-more">结构一致</div>
                        )}
                      </div>
                    ))}
                    {tables.length === 0 && <div className="compare-more">没有匹配的表</div>}
                  </div>
                </div>

                <div className="compare-sql">
                  <div className="compare-sql-head">
                    <span>迁移 SQL 参考</span>
                    <button className="link-btn" onClick={copySql}>
                      <Copy size={12} /> 复制
                    </button>
                    <button className="link-btn" onClick={downloadSql}>
                      <Download size={12} /> 下载
                    </button>
                  </div>
                  <pre className="code-block compare-sql-body">
                    {result.migrationSql.join('\n') || '-- 两个 Schema 结构一致，无需迁移'}
                  </pre>
                </div>
              </div>
            </>
          )}

          {!result && !loading && !error && schemas.length >= 2 && (
            <div className="empty-state">
              <GitCompare size={22} />
              <p>选择左右两个 Schema 后开始对比</p>
            </div>
          )}
        </div>

        <footer className="dialog-foot">
          <div className="spacer" />
          <button className="btn ghost" onClick={() => setCompareOpen(false)}>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
