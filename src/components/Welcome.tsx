import { useState } from 'react';
import {
  Database,
  GitFork,
  Sparkles,
  Table2,
  SquareTerminal,
  Network,
  ArrowRight,
  Loader2,
  ShieldCheck,
  Clock
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { DB_TYPES, dbMeta } from '../../shared/types';
import { timeAgo } from '../lib/format';

const FEATURES = [
  { icon: Database, title: '多数据库连接', desc: 'MySQL、PostgreSQL、SQL Server、Oracle、SQLite、MariaDB、MongoDB、Redis、Snowflake' },
  { icon: Table2, title: '对象结构树', desc: '库、模式、表、字段、索引逐层展开，一眼看清数据资产' },
  { icon: GitFork, title: 'ER 关系图', desc: '自动发现外键关系，拖动节点、自动布局、探索关联路径' },
  { icon: Network, title: '数据预览', desc: '分页浏览记录，查看字段详情、索引与关联数据' },
  { icon: Sparkles, title: 'AI 数据库助手', desc: '解释表结构、字段含义与关系，按真实 Schema 生成 SQL' },
  { icon: SquareTerminal, title: 'SQL 工作台', desc: '语法高亮、快捷执行、结果分页与查询历史' }
];

export default function Welcome({ compact = false }: { compact?: boolean }) {
  const connections = useAppStore((s) => s.connections);
  const connect = useAppStore((s) => s.connect);
  const refreshConnections = useAppStore((s) => s.refreshConnections);
  const setDialog = useAppStore((s) => s.setDialog);
  const setEditingConnection = useAppStore((s) => s.setEditingConnection);
  const openEr = useAppStore((s) => s.openEr);
  const openQuery = useAppStore((s) => s.openQuery);
  const notify = useAppStore((s) => s.notify);
  const [opening, setOpening] = useState(false);

  const openDemo = async () => {
    if (opening) return;
    setOpening(true);
    try {
      let demo = connections.find((c) => c.demo);
      if (!demo) {
        const result = await window.dbx.ensureDemo();
        await refreshConnections();
        demo = result.connection;
      }
      await connect(demo.id);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setOpening(false);
    }
  };

  if (compact) {
    return (
      <div className="welcome compact" data-testid="welcome-view">
        <div className="compact-inner">
          <div className="welcome-badge">
            <Sparkles size={13} /> 已连接，开始探索
          </div>
          <h2>选择一张表，或直接打开关系图</h2>
          <p>左侧对象树支持逐层展开；ER 图会自动读取外键并完成布局。</p>
          <div className="welcome-actions">
            <button className="btn primary" onClick={() => openEr()}>
              <GitFork size={15} /> 打开 ER 关系图
            </button>
            <button className="btn" onClick={openQuery}>
              <SquareTerminal size={15} /> 打开 SQL 工作台
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="welcome" data-testid="welcome-view">
      <div className="welcome-grid-bg" />
      <div className="welcome-inner">
        <div className="welcome-badge">
          <Sparkles size={13} /> AI-Native Database Explorer
        </div>
        <h1>
          看懂数据库，
          <span className="gradient-text">而不只是管理它</span>
        </h1>
        <p className="welcome-lead">
          连接数据库，自动还原结构、外键与业务关系。让复杂的 Schema 变成可以拖动、可以提问、可以探索的地图。
        </p>

        <div className="welcome-actions">
          <button className="btn primary large" data-testid="welcome-open-demo" onClick={() => void openDemo()} disabled={opening}>
            {opening ? <Loader2 size={16} className="spin" /> : <ArrowRight size={16} />}
            {opening ? '正在准备示例库…' : '打开示例电商库'}
          </button>
          <button
            className="btn large"
            onClick={() => {
              setEditingConnection(null);
              setDialog('connection');
            }}
          >
            <Database size={16} /> 连接我的数据库
          </button>
        </div>

        {connections.some((connection) => connection.lastUsedAt) && (
          <div className="welcome-recent" data-testid="welcome-recent">
            <div className="welcome-recent-label">
              <Clock size={12} /> 最近连接
            </div>
            <div className="welcome-recent-list">
              {connections
                .filter((connection) => connection.lastUsedAt)
                .slice(0, 4)
                .map((connection) => {
                  const meta = dbMeta(connection.type);
                  return (
                    <button
                      className="welcome-recent-item"
                      key={connection.id}
                      onClick={() => void connect(connection.id)}
                    >
                      <span
                        className="welcome-recent-dot"
                        style={{ background: connection.color || meta.color }}
                      />
                      <span className="welcome-recent-main">
                        <span className="welcome-recent-name">{connection.name}</span>
                        <span className="welcome-recent-meta">
                          {meta.label}
                          {connection.lastUsedAt ? ` · ${timeAgo(connection.lastUsedAt)}` : ''}
                        </span>
                      </span>
                      <ArrowRight size={12} className="welcome-recent-arrow" />
                    </button>
                  );
                })}
            </div>
          </div>
        )}

        <div className="welcome-note">
          <ShieldCheck size={13} /> 全部在本机运行，连接凭据使用系统级加密存储
        </div>

        <div className="feature-grid">
          {FEATURES.map((feature) => (
            <div className="feature-card" key={feature.title}>
              <div className="feature-icon">
                <feature.icon size={16} />
              </div>
              <div>
                <div className="feature-title">{feature.title}</div>
                <div className="feature-desc">{feature.desc}</div>
              </div>
            </div>
          ))}
        </div>

        <div className="db-strip">
          <span className="db-strip-label">支持</span>
          {DB_TYPES.map((db) => (
            <span className="db-chip" key={db.type}>
              <span className="db-chip-dot" style={{ background: db.color }} />
              {db.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
