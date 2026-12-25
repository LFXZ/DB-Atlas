import { useEffect, useMemo, useState } from 'react';
import { Loader2, Trash2, X } from 'lucide-react';
import type { AuditEntry } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { className } from '../lib/format';

const ACTION_LABEL: Record<AuditEntry['action'], string> = {
  query: 'SQL 写操作',
  update: '更新单元格',
  insert: '新增行',
  delete: '删除行',
  import: '批量导入'
};

export default function AuditDialog() {
  const open = useAppStore((s) => s.auditOpen);
  const setAuditOpen = useAppStore((s) => s.setAuditOpen);
  const session = useAppStore((s) => s.session);
  const connections = useAppStore((s) => s.connections);
  const notify = useAppStore((s) => s.notify);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [scope, setScope] = useState('all');

  const load = async (connectionId?: string) => {
    setLoading(true);
    try {
      setEntries(await window.dbx.listAudit(connectionId));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setScope(session?.connectionId || 'all');
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const filtered = useMemo(
    () => (scope === 'all' ? entries : entries.filter((entry) => entry.connectionId === scope)),
    [entries, scope]
  );

  if (!open) return null;

  const clearAll = async () => {
    if (!window.confirm('确定清空所有写操作审计记录吗？')) return;
    try {
      await window.dbx.clearAudit();
      setEntries([]);
      notify('success', '审计日志已清空');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="overlay" onMouseDown={() => setAuditOpen(false)}>
      <div className="dialog audit-dialog" data-testid="audit-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <header className="dialog-head">
          <div>
            <h3>写操作审计日志</h3>
            <p>记录查询中的写语句、单元格更新、行增删与批量导入，最多保留最近 500 条。</p>
          </div>
          <button className="icon-btn" onClick={() => setAuditOpen(false)} title="关闭">
            <X size={16} />
          </button>
        </header>
        <div className="dialog-body">
          <div className="audit-toolbar">
            <select value={scope} onChange={(event) => setScope(event.target.value)}>
              <option value="all">全部连接</option>
              {connections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.name}
                </option>
              ))}
            </select>
            <span className="muted">共 {filtered.length} 条</span>
            <div className="spacer" />
            <button className="link-btn" onClick={() => void load(scope === 'all' ? undefined : scope)}>
              刷新
            </button>
            <button className="link-btn danger" onClick={() => void clearAll()}>
              <Trash2 size={12} /> 清空
            </button>
          </div>
          {loading ? (
            <div className="mini-loading">
              <Loader2 size={14} className="spin" /> 读取审计日志…
            </div>
          ) : filtered.length === 0 ? (
            <div className="side-empty">还没有记录。执行一次写操作后会自动记录在这里。</div>
          ) : (
            <div className="audit-list">
              {filtered.map((entry) => (
                <div className={className('audit-item', entry.error && 'failed')} key={entry.id}>
                  <div className="audit-head">
                    <span className={className('badge audit-action', entry.action)}>
                      {ACTION_LABEL[entry.action]}
                    </span>
                    <span className="muted">{new Date(entry.at).toLocaleString('zh-CN')}</span>
                    <span className="muted">{entry.connectionName || '未知连接'}</span>
                    {entry.target && <span className="mono subtle">{entry.target}</span>}
                    {entry.affectedRows !== undefined && (
                      <span className="badge success">影响 {entry.affectedRows} 行</span>
                    )}
                    {entry.error && <span className="badge danger">失败</span>}
                  </div>
                  {entry.sql && <pre className="audit-sql">{entry.sql}</pre>}
                  {entry.error && <div className="audit-error">{entry.error}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
        <footer className="dialog-foot">
          <div className="spacer" />
          <button className="btn" onClick={() => setAuditOpen(false)}>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
