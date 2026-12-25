import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  Database,
  Eye,
  GitFork,
  HeartPulse,
  Layers,
  LayoutDashboard,
  Plus,
  Save,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  SquareTerminal,
  Table2,
  X
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { dbMeta } from '../../shared/types';
import { className, timeAgo } from '../lib/format';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint: string;
  icon: ReactNode;
  run: () => void;
}

interface ActionDef {
  id: string;
  label: string;
  hint: string;
  icon: ReactNode;
  requiresSession: boolean;
  run: () => void;
}

export default function CommandPalette() {
  const session = useAppStore((s) => s.session);
  const connections = useAppStore((s) => s.connections);
  const tables = useAppStore((s) => s.tables);
  const schemas = useAppStore((s) => s.schemas);
  const loadSchema = useAppStore((s) => s.loadSchema);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const setCommandOpen = useAppStore((s) => s.setCommandOpen);
  const connect = useAppStore((s) => s.connect);
  const openTable = useAppStore((s) => s.openTable);
  const openEr = useAppStore((s) => s.openEr);
  const openQuery = useAppStore((s) => s.openQuery);
  const openHealth = useAppStore((s) => s.openHealth);
  const openOverview = useAppStore((s) => s.openOverview);
  const openStats = useAppStore((s) => s.openStats);
  const setAuditOpen = useAppStore((s) => s.setAuditOpen);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const setDialog = useAppStore((s) => s.setDialog);
  const setEditingConnection = useAppStore((s) => s.setEditingConnection);
  const openDictionary = useAppStore((s) => s.openDictionary);
  const openDictionaryView = useAppStore((s) => s.openDictionaryView);

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo<PaletteItem[]>(() => {
    const keyword = query.trim().toLowerCase();
    const match = (text: string) => !keyword || text.toLowerCase().includes(keyword);

    const tableItems: PaletteItem[] = [];
    for (const table of tables) {
      if (tableItems.length >= 8) break;
      if (keyword && !table.name.toLowerCase().includes(keyword)) continue;
      tableItems.push({
        id: `table:${table.name}`,
        group: '对象',
        label: table.name,
        hint: `${activeSchema || 'main'} · ${
          table.kind === 'view' ? '视图' : table.kind === 'collection' ? '集合' : table.kind === 'keygroup' ? '键分组' : '数据表'
        }`,
        icon: table.kind === 'view' ? <Eye size={14} /> : <Table2 size={14} />,
        run: () => openTable(activeSchema, table.name)
      });
    }

    const actions: ActionDef[] = [
      {
        id: 'er',
        label: '打开 ER 关系图',
        hint: '查看表结构与外键关系',
        icon: <GitFork size={14} />,
        requiresSession: true,
        run: () => openEr()
      },
      {
        id: 'sql',
        label: '打开 SQL 工作台',
        hint: '编写并执行查询',
        icon: <SquareTerminal size={14} />,
        requiresSession: true,
        run: () => openQuery()
      },
      {
        id: 'ai',
        label: '打开 AI 数据库助手',
        hint: '解释结构 / 生成 SQL',
        icon: <Sparkles size={14} />,
        requiresSession: true,
        run: () => toggleAi(true)
      },
      {
        id: 'overview',
        label: '打开数据库概览',
        hint: '表数量 / 总行数 / 外键与字典命中',
        icon: <LayoutDashboard size={14} />,
        requiresSession: true,
        run: () => openOverview()
      },
      {
        id: 'stats',
        label: '打开数据库统计信息',
        hint: '表行数 / 数据大小 / 索引大小',
        icon: <BarChart3 size={14} />,
        requiresSession: true,
        run: () => openStats()
      },
      {
        id: 'health',
        label: '打开 Schema 健康概览',
        hint: '空表 / 缺主键 / 无索引检查',
        icon: <HeartPulse size={14} />,
        requiresSession: true,
        run: () => openHealth()
      },
      {
        id: 'audit',
        label: '查看写操作审计日志',
        hint: '记录写操作、来源与执行结果',
        icon: <ScrollText size={14} />,
        requiresSession: false,
        run: () => setAuditOpen(true)
      },
      {
        id: 'workspace',
        label: '保存当前工作区',
        hint: '保存标签与 ER 布局',
        icon: <Save size={14} />,
        requiresSession: true,
        run: () => setDialog('workspace')
      },
      {
        id: 'dictionary',
        label: '导入离线数据字典',
        hint: '补齐中文名 / 字段说明 / 主键',
        icon: <BookOpen size={14} />,
        requiresSession: false,
        run: () => openDictionary()
      },
      {
        id: 'dictionary-view',
        label: '浏览离线数据字典',
        hint: '按表查看字段中文名、类型与枚举',
        icon: <BookOpen size={14} />,
        requiresSession: false,
        run: () => openDictionaryView()
      },
      {
        id: 'connect',
        label: '新建数据库连接',
        hint: 'MySQL / PostgreSQL / MongoDB…',
        icon: <Plus size={14} />,
        requiresSession: false,
        run: () => {
          setEditingConnection(null);
          setDialog('connection');
        }
      },
      {
        id: 'settings',
        label: '打开设置',
        hint: 'AI 模型与界面偏好',
        icon: <Settings size={14} />,
        requiresSession: false,
        run: () => setDialog('settings')
      }
    ];

    const schemaItems: PaletteItem[] = session
      ? schemas
          .filter((schema) => schema !== activeSchema && match(schema))
          .slice(0, 5)
          .map((schema) => ({
            id: `schema:${schema}`,
            group: 'Schema',
            label: schema,
            hint: '切换当前 Schema',
            icon: <Layers size={14} />,
            run: () => void loadSchema(schema)
          }))
      : [];

    const actionItems: PaletteItem[] = actions
      .filter((action) => (!action.requiresSession || Boolean(session)) && (match(action.label) || match(action.hint)))
      .map((action) => ({
        id: `action:${action.id}`,
        group: '操作',
        label: action.label,
        hint: action.hint,
        icon: action.icon,
        run: action.run
      }));

    const connectionItems: PaletteItem[] = connections
      .filter((connection) => connection.lastUsedAt)
      .slice(0, 4)
      .filter((connection) => match(connection.name) || match(dbMeta(connection.type).label))
      .map((connection) => {
        const meta = dbMeta(connection.type);
        return {
          id: `conn:${connection.id}`,
          group: '最近连接',
          label: connection.name,
          hint: `${meta.label}${connection.host ? ` · ${connection.host}` : ''}${
            connection.id === session?.connectionId ? ' · 当前连接' : ''
          }${connection.lastUsedAt ? ` · ${timeAgo(connection.lastUsedAt)}` : ''}`,
          icon: <Database size={14} />,
          run: () => void connect(connection.id)
        };
      });

    return [...connectionItems, ...schemaItems, ...tableItems, ...actionItems];
  }, [
    query,
    tables,
    schemas,
    connections,
    activeSchema,
    session,
    connect,
    loadSchema,
    openTable,
    openEr,
    openQuery,
    openHealth,
    openOverview,
    openStats,
    setAuditOpen,
    toggleAi,
    setDialog,
    setEditingConnection,
    openDictionary
  ]);

  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    setCommandOpen(false);
    item.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((current) => Math.min(items.length - 1, current + 1));
      const next = listRef.current?.querySelector(`[data-testid="command-item-${Math.min(items.length - 1, active + 1)}"]`);
      next?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
      const next = listRef.current?.querySelector(`[data-testid="command-item-${Math.max(0, active - 1)}"]`);
      next?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runItem(items[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setCommandOpen(false);
    }
  };

  return (
    <div className="palette-overlay" onMouseDown={() => setCommandOpen(false)}>
      <div className="palette" data-testid="command-palette" onMouseDown={(event) => event.stopPropagation()}>
        <div className="palette-search">
          <Search size={16} className="palette-search-icon" />
          <input
            ref={inputRef}
            data-testid="command-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="搜索表名，或输入操作…"
            spellCheck={false}
          />
          <span className="palette-esc">ESC</span>
          <button className="icon-btn tiny" data-testid="command-close" onClick={() => setCommandOpen(false)}>
            <X size={14} />
          </button>
        </div>

        <div className="palette-conn">
          {session ? `${dbMeta(session.type).label} · ${session.name}` : '未连接数据库'}
          {session && <span className="palette-conn-schema">{activeSchema || 'main'}</span>}
        </div>

        <div className="palette-list" ref={listRef}>
          {items.length === 0 && <div className="palette-empty">没有匹配的表或操作</div>}
          {items.map((item, index) => (
            <div key={item.id}>
              {(index === 0 || items[index - 1].group !== item.group) && (
                <div className="palette-group">{item.group}</div>
              )}
              <button
                className={className('palette-item', active === index && 'active')}
                data-testid={`command-item-${index}`}
                onMouseEnter={() => setActive(index)}
                onClick={() => runItem(item)}
              >
                <span className="palette-item-icon">{item.icon}</span>
                <span className="palette-item-main">
                  <span className="palette-item-label">{item.label}</span>
                  <span className="palette-item-hint">{item.hint}</span>
                </span>
                {active === index && <span className="palette-enter">↵</span>}
              </button>
            </div>
          ))}
        </div>

        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span className="palette-foot-right">
            <kbd>Ctrl</kbd> + <kbd>K</kbd> 随时唤起
          </span>
        </div>
      </div>
    </div>
  );
}
