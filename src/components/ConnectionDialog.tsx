import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Database, FolderOpen, Loader2, Save, X, XCircle } from 'lucide-react';
import type { ConnectionInput, DbType, SavedConnection, TestResult } from '../../shared/types';
import { DB_TYPES, dbMeta } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { className } from '../lib/format';

function initialForm(editing: SavedConnection | null): ConnectionInput {
  if (editing) return { ...editing };
  return {
    id: '',
    name: 'MySQL 连接',
    type: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    username: 'root',
    database: ''
  };
}

export default function ConnectionDialog() {
  const editing = useAppStore((s) => s.editingConnection);
  const setDialog = useAppStore((s) => s.setDialog);
  const refreshConnections = useAppStore((s) => s.refreshConnections);
  const connect = useAppStore((s) => s.connect);
  const notify = useAppStore((s) => s.notify);

  const [form, setForm] = useState<ConnectionInput>(() => initialForm(editing));
  const [password, setPassword] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const testResultRef = useRef<HTMLDivElement>(null);

  // 测试结果位于表单末尾，弹窗可滚动时自动滚到结果处，避免用户看不到反馈。
  useEffect(() => {
    if (testResult) testResultRef.current?.scrollIntoView({ block: 'nearest' });
  }, [testResult]);

  const meta = dbMeta(form.type);
  const isSqlite = form.type === 'sqlite';

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDialog(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setDialog]);

  const update = (patch: Partial<ConnectionInput>) => {
    setForm((current) => ({ ...current, ...patch }));
    setTestResult(null);
  };

  const updateType = (type: DbType) => {
    const typeMeta = DB_TYPES.find((item) => item.type === type)!;
    setForm((current) => ({
      ...current,
      type,
      port: typeMeta.defaultPort,
      username: type === 'sqlite' ? '' : current.username || (type === 'oracle' ? 'system' : ''),
      name: current.name || typeMeta.label
    }));
    setTestResult(null);
  };

  const setOption = (key: string, value: string) => {
    setForm((current) => ({ ...current, options: { ...(current.options || {}), [key]: value } }));
  };

  const pickFile = async () => {
    const file = await window.dbx.pickSqliteFile();
    if (file) update({ filePath: file, name: form.name || file.split(/[\\/]/).pop() || 'SQLite' });
  };

  const validate = (): string | null => {
    if (!form.name.trim()) return '请填写连接名称';
    if (isSqlite && !form.filePath) return '请选择 SQLite 数据库文件';
    if (!isSqlite && !form.host?.trim() && !form.options?.uri) return '请填写主机地址';
    return null;
  };

  const test = async () => {
    const problem = validate();
    if (problem) {
      setTestResult({ ok: false, message: problem });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const result = await window.dbx.testConnection({ ...form, password: password || undefined });
      setTestResult(result);
    } catch (error) {
      setTestResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    const problem = validate();
    if (problem) {
      notify('error', problem);
      return;
    }
    setSaving(true);
    try {
      const saved = await window.dbx.saveConnection({ ...form, password: password || undefined });
      await refreshConnections();
      setDialog(null);
      notify('success', editing ? '连接已更新' : '连接已创建');
      if (!editing) await connect(saved.id);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const showNetworkFields = !isSqlite;

  return (
    <div className="overlay" onMouseDown={() => setDialog(null)}>
      <div className="dialog connection-dialog" data-testid="connection-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <header className="dialog-head">
          <div>
            <h3>{editing ? '编辑连接' : '新建数据库连接'}</h3>
            <p>支持 9 种数据库，凭据使用系统级加密保存在本机</p>
          </div>
          <button className="icon-btn" onClick={() => setDialog(null)}>
            <X size={16} />
          </button>
        </header>

        <div className="dialog-body">
          <div className="field">
            <label>数据库类型</label>
            <div className="db-type-grid">
              {DB_TYPES.map((item) => (
                <button
                  key={item.type}
                  className={className('db-type', form.type === item.type && 'active')}
                  onClick={() => updateType(item.type)}
                >
                  <span className="db-type-dot" style={{ background: item.color }} />
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="form-grid">
            <div className="field span-2">
              <label>连接名称</label>
              <input
                value={form.name}
                placeholder={`例如：生产 ${meta.label}`}
                onChange={(event) => update({ name: event.target.value })}
                autoFocus
              />
            </div>
            <div className="field">
              <label>分组（可选）</label>
              <input
                value={form.group || ''}
                placeholder="例如：生产环境 / 数据分析"
                onChange={(event) => update({ group: event.target.value })}
              />
            </div>
            <div className="field">
              <label>标签（逗号分隔）</label>
              <input
                value={(form.tags || []).join(', ')}
                placeholder="例如：核心, 只读"
                onChange={(event) =>
                  update({
                    tags: event.target.value
                      .split(',')
                      .map((item) => item.trim())
                      .filter(Boolean)
                  })
                }
              />
            </div>

            {isSqlite ? (
              <div className="field span-2">
                <label>数据库文件</label>
                <div className="file-row">
                  <div className="file-display mono" title={form.filePath}>
                    {form.filePath || '尚未选择 .db / .sqlite 文件'}
                  </div>
                  <button className="btn" onClick={() => void pickFile()}>
                    <FolderOpen size={14} /> 浏览…
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="field">
                  <label>
                    {form.type === 'snowflake'
                      ? 'Account'
                      : form.type === 'mongodb' && form.options?.uri
                        ? '主机（URI 优先）'
                        : '主机'}
                  </label>
                  <input
                    value={form.host || ''}
                    placeholder={form.type === 'snowflake' ? 'xy12345.ap-southeast-1' : '127.0.0.1'}
                    onChange={(event) => update({ host: event.target.value })}
                  />
                </div>
                {form.type !== 'snowflake' && (
                  <div className="field">
                    <label>端口</label>
                    <input
                      type="number"
                      value={form.port || meta.defaultPort || ''}
                      onChange={(event) => update({ port: Number(event.target.value) })}
                    />
                  </div>
                )}
                <div className="field">
                  <label>
                    {form.type === 'oracle' ? '服务名 / SID' : form.type === 'snowflake' ? '数据库' : '数据库'}
                  </label>
                  <input
                    value={form.database || ''}
                    placeholder={form.type === 'postgres' ? 'postgres' : form.type === 'oracle' ? 'ORCL' : ''}
                    onChange={(event) => update({ database: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label>用户名</label>
                  <input
                    value={form.username || ''}
                    placeholder={form.type === 'oracle' ? 'system' : 'root'}
                    onChange={(event) => update({ username: event.target.value })}
                  />
                </div>
                <div className="field span-2">
                  <label>密码 {editing?.hasPassword ? '（留空表示不修改）' : ''}</label>
                  <input
                    type="password"
                    value={password}
                    placeholder={editing?.hasPassword ? '••••••••' : '输入密码'}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </div>
              </>
            )}

            {form.type === 'mongodb' && (
              <>
                <div className="field span-2">
                  <label>连接串（可选，填写后覆盖主机配置）</label>
                  <input
                    value={form.options?.uri || ''}
                    placeholder="mongodb://user:pass@host:27017/?authSource=admin"
                    onChange={(event) => setOption('uri', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label>认证库</label>
                  <input
                    value={form.options?.authSource || ''}
                    placeholder="admin"
                    onChange={(event) => setOption('authSource', event.target.value)}
                  />
                </div>
              </>
            )}

            {form.type === 'oracle' && (
              <div className="field span-2">
                <label>Connect String（可选）</label>
                <input
                  value={form.options?.connectString || ''}
                  placeholder="host:1521/ORCL 或 TNS 别名"
                  onChange={(event) => setOption('connectString', event.target.value)}
                />
              </div>
            )}

            {form.type === 'snowflake' && (
              <>
                <div className="field">
                  <label>虚拟仓库（Warehouse）</label>
                  <input
                    value={form.options?.warehouse || ''}
                    placeholder="COMPUTE_WH"
                    onChange={(event) => setOption('warehouse', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label>角色（Role）</label>
                  <input
                    value={form.options?.role || ''}
                    placeholder="SYSADMIN"
                    onChange={(event) => setOption('role', event.target.value)}
                  />
                </div>
              </>
            )}
          </div>

          {!isSqlite && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={Boolean(form.ssl)}
                onChange={(event) => update({ ssl: event.target.checked })}
              />
              使用 SSL / TLS 加密连接
            </label>
          )}

          <label className="check-row" data-testid="connection-readonly">
            <input
              type="checkbox"
              checked={Boolean(form.readOnly)}
              onChange={(event) => update({ readOnly: event.target.checked })}
            />
            只读模式（主进程禁止 UPDATE / DELETE / DROP 等写操作）
          </label>

          {!isSqlite && (
            <details className="ssh-section">
              <summary>SSH 隧道（可选，使用系统 ssh 客户端）</summary>
              <div className="form-grid">
                <div className="field">
                  <label>跳板机主机</label>
                  <input
                    value={form.options?.sshHost || ''}
                    placeholder="jump.example.com"
                    onChange={(event) => setOption('sshHost', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label>SSH 端口</label>
                  <input
                    type="number"
                    value={form.options?.sshPort || ''}
                    placeholder="22"
                    onChange={(event) => setOption('sshPort', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label>SSH 用户名</label>
                  <input
                    value={form.options?.sshUser || ''}
                    placeholder="deploy"
                    onChange={(event) => setOption('sshUser', event.target.value)}
                  />
                </div>
                <div className="field">
                  <label>私钥路径</label>
                  <input
                    value={form.options?.sshKeyPath || ''}
                    placeholder="C:\\Users\\you\\.ssh\\id_rsa"
                    onChange={(event) => setOption('sshKeyPath', event.target.value)}
                  />
                </div>
              </div>
              <p className="field-note">
                通过系统 ssh 客户端建立本地端口转发，仅支持密钥认证；若未安装 ssh 或认证失败，连接测试会给出明确错误。
              </p>
            </details>
          )}

          {testResult && (
            <div
              ref={testResultRef}
              className={className('test-result', testResult.ok ? 'ok' : 'bad')}
            >
              {testResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              <span>{testResult.message}</span>
            </div>
          )}
        </div>

        <footer className="dialog-foot">
          <button className="btn" onClick={() => void test()} disabled={testing || saving} data-testid="connection-test">
            {testing ? <Loader2 size={14} className="spin" /> : <Database size={14} />}
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="spacer" />
          <button className="btn" onClick={() => setDialog(null)} data-testid="connection-cancel">
            取消
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving || testing} data-testid="connection-save">
            {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            {editing ? '保存修改' : '保存并连接'}
          </button>
        </footer>
      </div>
    </div>
  );
}
