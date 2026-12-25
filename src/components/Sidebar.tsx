import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  Database,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  Clock,
  Pencil,
  Boxes,
  Loader2,
  HeartPulse,
  BarChart3,
  BookOpen,
  HelpCircle,
  Copy,
  Download,
  Upload,
  Lock,
  KeyRound,
  ChevronDown,
  ChevronRight,
  Search,
  X
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { dbMeta, type ConnectionInput, type DbType, type SavedConnection, type Workspace } from '../../shared/types';
import { className, timeAgo } from '../lib/format';
import { downloadText } from '../lib/csv';
import { decryptBundle, encryptBundle, isSecureBundle } from '../lib/secureBundle';

const IMPORTABLE_TYPES = new Set<DbType>([
  'mysql',
  'mariadb',
  'postgres',
  'sqlserver',
  'oracle',
  'sqlite',
  'mongodb',
  'redis',
  'snowflake'
]);

export default function Sidebar() {
  const connections = useAppStore((s) => s.connections);
  const session = useAppStore((s) => s.session);
  const connecting = useAppStore((s) => s.connecting);
  const connect = useAppStore((s) => s.connect);
  const setDialog = useAppStore((s) => s.setDialog);
  const setEditingConnection = useAppStore((s) => s.setEditingConnection);
  const workspaceList = useAppStore((s) => s.workspaceList);
  const loadWorkspaces = useAppStore((s) => s.loadWorkspaces);
  const applyWorkspace = useAppStore((s) => s.applyWorkspace);
  const deleteWorkspace = useAppStore((s) => s.deleteWorkspace);
  const openQuery = useAppStore((s) => s.openQuery);
  const openHealth = useAppStore((s) => s.openHealth);
  const openOverview = useAppStore((s) => s.openOverview);
  const openStats = useAppStore((s) => s.openStats);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const aiOpen = useAppStore((s) => s.aiOpen);
  const dictionary = useAppStore((s) => s.dictionary);
  const openDictionary = useAppStore((s) => s.openDictionary);
  const openDictionaryView = useAppStore((s) => s.openDictionaryView);
  const refreshConnections = useAppStore((s) => s.refreshConnections);
  const notify = useAppStore((s) => s.notify);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [version, setVersion] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [connQuery, setConnQuery] = useState('');
  const [securePrompt, setSecurePrompt] = useState<{
    mode: 'export' | 'import';
    password: string;
    error?: string;
    busy?: boolean;
  } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const secureInputRef = useRef<HTMLInputElement>(null);
  const workspaceInputRef = useRef<HTMLInputElement>(null);
  const securePasswordRef = useRef('');

  const groups = useMemo(() => {
    const keyword = connQuery.trim().toLowerCase();
    const map = new Map<string, SavedConnection[]>();
    for (const connection of connections) {
      if (keyword) {
        const meta = dbMeta(connection.type);
        const haystack = [
          connection.name,
          connection.host,
          connection.database,
          connection.group,
          meta.label,
          ...(connection.tags || [])
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) continue;
      }
      const name = connection.group?.trim() || '未分组';
      const list = map.get(name);
      if (list) list.push(connection);
      else map.set(name, [connection]);
    }
    return [...map.entries()].sort((a, b) => {
      if (a[0] === '未分组') return 1;
      if (b[0] === '未分组') return -1;
      return a[0].localeCompare(b[0], 'zh-CN');
    });
  }, [connections, connQuery]);

  const toggleGroup = (name: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  useEffect(() => {
    void window.dbx.appInfo().then((info) => setVersion(info.version)).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!connecting) setPendingId(null);
  }, [connecting]);

  const openNew = () => {
    setEditingConnection(null);
    setDialog('connection');
  };

  const editConnection = (event: MouseEvent, id: string) => {
    event.stopPropagation();
    const target = connections.find((c) => c.id === id) || null;
    setEditingConnection(target);
    setDialog('connection');
  };

  const duplicateConnection = async (event: MouseEvent, id: string) => {
    event.stopPropagation();
    try {
      const copy = await window.dbx.duplicateConnection(id);
      await refreshConnections();
      notify('success', `已复制连接「${copy.name}」`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const exportConnections = () => {
    if (!connections.length) {
      notify('info', '还没有可导出的连接');
      return;
    }
    const payload = connections.map((conn) => ({
      name: conn.name,
      type: conn.type,
      host: conn.host,
      port: conn.port,
      database: conn.database,
      username: conn.username,
      filePath: conn.filePath,
      ssl: conn.ssl,
      readOnly: conn.readOnly,
      options: conn.options,
      color: conn.color
    }));
    downloadText(
      'db-atlas-connections.json',
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
    notify('success', `已导出 ${payload.length} 个连接配置（不含密码）`);
  };

  const importConnections = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray((parsed as { connections?: unknown }).connections)
          ? (parsed as { connections: unknown[] }).connections
          : null;
      if (!list) throw new Error('文件格式不正确，应为连接配置数组');
      let imported = 0;
      for (const raw of list) {
        const item = raw as Record<string, unknown>;
        if (!item || typeof item.name !== 'string' || typeof item.type !== 'string') continue;
        if (!IMPORTABLE_TYPES.has(item.type as DbType)) continue;
        await window.dbx.saveConnection({
          id: '',
          name: item.name,
          type: item.type as DbType,
          host: typeof item.host === 'string' ? item.host : undefined,
          port: typeof item.port === 'number' ? item.port : undefined,
          database: typeof item.database === 'string' ? item.database : undefined,
          username: typeof item.username === 'string' ? item.username : undefined,
          filePath: typeof item.filePath === 'string' ? item.filePath : undefined,
          ssl: typeof item.ssl === 'boolean' ? item.ssl : undefined,
          readOnly: typeof item.readOnly === 'boolean' ? item.readOnly : undefined,
          options:
            item.options && typeof item.options === 'object'
              ? (item.options as Record<string, string>)
              : undefined,
          color: typeof item.color === 'string' ? item.color : undefined,
          group: typeof item.group === 'string' ? item.group : undefined,
          tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === 'string') : undefined
        });
        imported += 1;
      }
      await refreshConnections();
      notify(
        imported ? 'success' : 'info',
        imported ? `已导入 ${imported} 个连接，请在连接编辑中补全密码` : '没有可导入的连接'
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const exportWorkspaces = () => {
    if (!workspaceList.length) {
      notify('info', '还没有可导出的工作区');
      return;
    }
    downloadText(
      'db-atlas-workspaces.json',
      JSON.stringify(workspaceList, null, 2),
      'application/json;charset=utf-8'
    );
    notify('success', `已导出 ${workspaceList.length} 个工作区`);
  };

  const importWorkspaces = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      let imported = 0;
      for (const raw of list) {
        const workspace = raw as Partial<Workspace>;
        if (!workspace || !workspace.connectionId || !Array.isArray(workspace.tabs)) continue;
        await window.dbx.saveWorkspace({
          id: '',
          name: workspace.name || '导入的工作区',
          connectionId: workspace.connectionId,
          tabs: workspace.tabs,
          activeIndex: workspace.activeIndex || 0,
          erPositions: workspace.erPositions || {},
          savedAt: Date.now()
        });
        imported += 1;
      }
      await loadWorkspaces();
      notify(
        imported ? 'success' : 'info',
        imported ? `已导入 ${imported} 个工作区` : '文件中没有可导入的工作区'
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const confirmSecurePrompt = async () => {
    if (!securePrompt) return;
    const password = securePrompt.password;
    if (password.length < 6) {
      setSecurePrompt({ ...securePrompt, error: '密码至少需要 6 位' });
      return;
    }
    if (securePrompt.mode === 'export') {
      setSecurePrompt({ ...securePrompt, busy: true, error: undefined });
      try {
        const list = await window.dbx.exportConnectionsSecure();
        if (!list.length) {
          notify('info', '没有可导出的连接');
          setSecurePrompt(null);
          return;
        }
        const payload = await encryptBundle(list, password);
        downloadText(
          'db-atlas-connections.secure.dbatlas',
          payload,
          'application/json;charset=utf-8'
        );
        notify('success', `已加密导出 ${list.length} 个连接（含密码）`);
        setSecurePrompt(null);
      } catch (err) {
        setSecurePrompt({
          ...securePrompt,
          busy: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
      return;
    }
    securePasswordRef.current = password;
    setSecurePrompt(null);
    secureInputRef.current?.click();
  };

  const importSecureConnections = async (file: File) => {
    try {
      const text = await file.text();
      if (!isSecureBundle(text)) throw new Error('不是 DB Atlas 加密连接包');
      const data = await decryptBundle(text, securePasswordRef.current);
      const list = Array.isArray(data) ? data : [];
      if (!list.length) throw new Error('连接包中没有连接');
      const imported = await window.dbx.importConnections(list as ConnectionInput[]);
      await refreshConnections();
      notify('success', `已导入 ${imported} 个加密连接`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      securePasswordRef.current = '';
    }
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <Database size={19} strokeWidth={2.2} />
        </div>
        <div className="brand-text">
          <div className="brand-name">DB Atlas</div>
          <div className="brand-sub">看懂数据库 · AI 探索台</div>
        </div>
      </div>

      <div className="sidebar-scroll">
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void importConnections(file);
            event.target.value = '';
          }}
        />
        <input
          ref={secureInputRef}
          type="file"
          accept=".dbatlas,.secure,application/json"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void importSecureConnections(file);
            event.target.value = '';
          }}
        />
        <input
          ref={workspaceInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void importWorkspaces(file);
            event.target.value = '';
          }}
        />
        <div className="section-head">
          <span>连接</span>
          <div className="section-actions">
            <button
              className="icon-btn tiny"
              title="导入连接配置（JSON，不含密码）"
              onClick={() => importInputRef.current?.click()}
            >
              <Upload size={14} />
            </button>
            <button className="icon-btn tiny" title="导出连接配置（JSON，不含密码）" onClick={exportConnections}>
              <Download size={14} />
            </button>
            <button
              className="icon-btn tiny"
              title="加密导出连接（含密码，需设置口令）"
              onClick={() => setSecurePrompt({ mode: 'export', password: '' })}
            >
              <Lock size={13} />
            </button>
            <button
              className="icon-btn tiny"
              title="导入加密连接包"
              onClick={() => setSecurePrompt({ mode: 'import', password: '' })}
            >
              <KeyRound size={13} />
            </button>
            <button className="icon-btn tiny" title="新建连接" data-testid="sidebar-new-connection" onClick={openNew}>
              <Plus size={15} />
            </button>
          </div>
        </div>

        {connections.length > 0 && (
          <div className="tree-search">
            <Search size={13} />
            <input
              data-testid="connection-search"
              value={connQuery}
              onChange={(event) => setConnQuery(event.target.value)}
              placeholder="搜索连接、主机或标签…"
              spellCheck={false}
            />
            {connQuery && (
              <button className="icon-btn tiny" title="清除搜索" onClick={() => setConnQuery('')}>
                <X size={12} />
              </button>
            )}
          </div>
        )}

        <div className="connection-list">
          {connections.length === 0 && <div className="side-empty">还没有连接，先添加一个数据库</div>}
          {connections.length > 0 && groups.length === 0 && (
            <div className="side-empty">没有匹配的连接</div>
          )}
          {groups.map(([groupName, items]) => {
            const collapsed = !connQuery.trim() && collapsedGroups.has(groupName);
            return (
              <div className="conn-group" key={groupName}>
                <button className="conn-group-head" onClick={() => toggleGroup(groupName)}>
                  {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  <span className="conn-group-name">{groupName}</span>
                  <span className="conn-group-count">{items.length}</span>
                </button>
                {!collapsed &&
                  items.map((conn) => {
                    const meta = dbMeta(conn.type);
                    const active = session?.connectionId === conn.id;
                    const loading = connecting && pendingId === conn.id;
                    const index = connections.indexOf(conn);
                    return (
                      <div
                        key={conn.id}
                        role="button"
                        tabIndex={0}
                        className={className('connection-item', active && 'active')}
                        data-testid={`connection-${conn.id}`}
                        onClick={() => {
                          setPendingId(conn.id);
                          void connect(conn.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            setPendingId(conn.id);
                            void connect(conn.id);
                          }
                        }}
                      >
                        <span className="conn-dot" style={{ background: conn.color || meta.color }} />
                        <span className="conn-main">
                          <span className="conn-name">{conn.name}</span>
                          <span className="conn-meta">
                            {meta.label}
                            {conn.host ? ` · ${conn.host}` : ''}
                            {conn.demo ? ' · 内置示例' : ''}
                          </span>
                          {conn.tags && conn.tags.length > 0 && (
                            <span className="conn-tags">
                              {conn.tags.map((tag) => (
                                <span className="conn-tag" key={tag}>
                                  {tag}
                                </span>
                              ))}
                            </span>
                          )}
                          {conn.lastUsedAt && index < 3 && (
                            <span className="conn-recent">最近 · {timeAgo(conn.lastUsedAt)}</span>
                          )}
                        </span>
                        {loading ? (
                          <Loader2 size={14} className="spin" />
                        ) : (
                          <>
                            <button
                              className="icon-btn tiny edit"
                              title="复制连接"
                              onClick={(e) => void duplicateConnection(e, conn.id)}
                            >
                              <Copy size={12} />
                            </button>
                            <button className="icon-btn tiny edit" title="编辑连接" onClick={(e) => editConnection(e, conn.id)}>
                              <Pencil size={12} />
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>

        <button className="sidebar-action" onClick={openNew}>
          <Plus size={15} />
          新建数据库连接
        </button>

        <div className="section-head spaced">
          <span>工作区</span>
          <div className="section-actions">
            <button
              className="icon-btn tiny"
              title="导出工作区 JSON"
              onClick={exportWorkspaces}
              disabled={!workspaceList.length}
            >
              <Download size={14} />
            </button>
            <button
              className="icon-btn tiny"
              title="导入工作区 JSON"
              onClick={() => workspaceInputRef.current?.click()}
            >
              <Upload size={14} />
            </button>
            <button
              className="icon-btn tiny"
              title="保存当前工作区"
              onClick={() => setDialog('workspace')}
              disabled={!session}
            >
              <Boxes size={15} />
            </button>
          </div>
        </div>
        <div className="workspace-list">
          {workspaceList.length === 0 && <div className="side-empty">保存的探索布局会出现在这里</div>}
          {workspaceList.map((ws) => (
            <div
              key={ws.id}
              role="button"
              tabIndex={0}
              className="workspace-item"
              onClick={() => void applyWorkspace(ws)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void applyWorkspace(ws);
              }}
            >
              <Clock size={13} className="muted" />
              <span className="ws-main">
                <span className="ws-name">{ws.name}</span>
                <span className="ws-meta">
                  {ws.tabs.length} 个标签 · {timeAgo(ws.savedAt)}
                </span>
              </span>
              <button
                className="icon-btn tiny"
                title="删除工作区"
                onClick={(event) => {
                  event.stopPropagation();
                  void deleteWorkspace(ws.id);
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>

        <div className="section-head spaced">
          <span>快捷入口</span>
        </div>
        <button className="sidebar-action" onClick={openQuery} disabled={!session}>
          <span className="mono-glyph">&gt;_</span>
          SQL 工作台
        </button>
        <button
          className="sidebar-action"
          data-testid="open-overview"
          onClick={() => openOverview()}
          disabled={!session}
        >
          <Database size={15} />
          数据库概览
        </button>
        <button
          className="sidebar-action"
          data-testid="open-stats"
          onClick={() => openStats()}
          disabled={!session}
        >
          <BarChart3 size={15} />
          数据库统计
        </button>
        <button
          className="sidebar-action"
          data-testid="open-health"
          onClick={() => openHealth()}
          disabled={!session}
        >
          <HeartPulse size={15} />
          Schema 健康概览
        </button>
        <button className={className('sidebar-action', aiOpen && 'glow')} onClick={() => toggleAi()}>
          <Sparkles size={15} />
          AI 数据库助手
        </button>
        <button
          className="sidebar-action"
          data-testid="open-dictionary"
          onClick={() => (dictionary?.imported ? openDictionaryView() : openDictionary())}
          title={dictionary?.imported ? '浏览离线数据字典' : '导入离线数据字典'}
        >
          <BookOpen size={15} />
          离线数据字典
          {dictionary?.imported && (
            <span className="dict-badge">{dictionary.tableCount.toLocaleString('zh-CN')}</span>
          )}
        </button>
      </div>

      <div className="sidebar-foot">
        <button className="foot-btn" data-testid="open-shortcuts" onClick={() => setHelpOpen(true)}>
          <HelpCircle size={15} />
          快捷键
        </button>
        <button className="foot-btn" onClick={() => setDialog('settings')}>
          <Settings size={15} />
          设置
        </button>
        <span className="version">v{version || '1.0.0'}</span>
      </div>

      {securePrompt && (
        <div className="overlay" onMouseDown={() => !securePrompt.busy && setSecurePrompt(null)}>
          <div className="dialog secure-dialog" onMouseDown={(event) => event.stopPropagation()}>
            <header className="dialog-head">
              <div>
                <h3>{securePrompt.mode === 'export' ? '加密导出连接' : '导入加密连接包'}</h3>
                <p>
                  {securePrompt.mode === 'export'
                    ? '导出的文件包含连接密码，请使用至少 6 位口令加密后妥善保管。'
                    : '输入导出时设置的口令，解密后会导入连接及其密码。'}
                </p>
              </div>
              <button
                className="icon-btn"
                onClick={() => setSecurePrompt(null)}
                disabled={securePrompt.busy}
              >
                <X size={16} />
              </button>
            </header>
            <div className="dialog-body">
              <div className="field">
                <label>口令</label>
                <input
                  type="password"
                  autoFocus
                  value={securePrompt.password}
                  placeholder="至少 6 位"
                  onChange={(event) =>
                    setSecurePrompt({ ...securePrompt, password: event.target.value, error: undefined })
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void confirmSecurePrompt();
                  }}
                />
              </div>
              {securePrompt.error && <div className="test-result bad">{securePrompt.error}</div>}
            </div>
            <footer className="dialog-foot">
              <div className="spacer" />
              <button className="btn" onClick={() => setSecurePrompt(null)} disabled={securePrompt.busy}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={() => void confirmSecurePrompt()}
                disabled={securePrompt.busy}
              >
                {securePrompt.busy ? <Loader2 size={14} className="spin" /> : null}
                {securePrompt.mode === 'export' ? '加密导出' : '选择文件并导入'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {helpOpen && (
        <div className="overlay" onMouseDown={() => setHelpOpen(false)}>
          <div
            className="dialog shortcuts-dialog"
            data-testid="shortcuts-dialog"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog-head">
              <div>
                <h3>快捷键与操作提示</h3>
                <p>常用操作一览，更多能力也可以通过命令面板（Ctrl / Cmd + K）打开。</p>
              </div>
              <button className="icon-btn" onClick={() => setHelpOpen(false)}>
                <X size={16} />
              </button>
            </header>
            <div className="dialog-body">
              <div className="shortcut-list">
                {[
                  ['Ctrl / Cmd + K', '打开命令面板，搜索表、字段与常用操作'],
                  ['Ctrl / Cmd + Enter', 'SQL 工作台执行语句；有选中文本时仅执行选中部分'],
                  ['双击单元格', '在线编辑字段值，回车提交，Esc 取消'],
                  ['点击外键单元格', '跳转到关联表，并自动按外键值筛选'],
                  ['点击表头', '服务端排序，再次点击切换升序 / 降序'],
                  ['筛选行输入框', '对当前列执行服务端包含筛选'],
                  ['Esc', '关闭弹窗、单元格详情或导入向导'],
                  ['单元格详情', '可复制内容，或生成该行的 INSERT / UPDATE 语句'],
                  ['单元格 / 表头右键', '复制值、按值筛选、隐藏列、排序，或导出选中行 SQL'],
                  ['对象树星标', '置顶常用表，按连接记忆，重新打开仍然生效']
                ].map(([key, description]) => (
                  <div className="shortcut-row" key={key}>
                    <kbd>{key}</kbd>
                    <span>{description}</span>
                  </div>
                ))}
              </div>
            </div>
            <footer className="dialog-foot">
              <div className="spacer" />
              <button className="btn primary" onClick={() => setHelpOpen(false)}>
                知道了
              </button>
            </footer>
          </div>
        </div>
      )}
    </aside>
  );
}
