import {
  BarChart3,
  BookOpen,
  GitFork,
  HeartPulse,
  Save,
  Search,
  Settings,
  Sparkles,
  SquareTerminal,
  Table2,
  X
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { className } from '../lib/format';

export default function TabsBar() {
  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const session = useAppStore((s) => s.session);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const closeTab = useAppStore((s) => s.closeTab);
  const openEr = useAppStore((s) => s.openEr);
  const openQuery = useAppStore((s) => s.openQuery);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const aiOpen = useAppStore((s) => s.aiOpen);
  const setDialog = useAppStore((s) => s.setDialog);
  const setCommandOpen = useAppStore((s) => s.setCommandOpen);

  return (
    <div className="tabsbar">
      <div className="tabs">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={className('tab', tab.id === activeTabId && 'active')}
            onClick={() => setActiveTab(tab.id)}
            onAuxClick={(event) => {
              if (event.button === 1) closeTab(tab.id);
            }}
          >
            {tab.kind === 'table' ? (
              <Table2 size={13} className="tab-icon" />
            ) : tab.kind === 'er' ? (
              <GitFork size={13} className="tab-icon" />
            ) : tab.kind === 'health' ? (
              <HeartPulse size={13} className="tab-icon" />
            ) : tab.kind === 'stats' ? (
              <BarChart3 size={13} className="tab-icon" />
            ) : tab.kind === 'dictionary' ? (
              <BookOpen size={13} className="tab-icon" />
            ) : (
              <SquareTerminal size={13} className="tab-icon" />
            )}
            <span className="tab-title">{tab.title}</span>
            <button
              className="tab-close"
              title="关闭标签"
              onClick={(event) => {
                event.stopPropagation();
                closeTab(tab.id);
              }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        {tabs.length === 0 && <div className="tabs-empty">未打开任何视图</div>}
      </div>

      <div className="tabs-actions">
        <button
          className="icon-btn"
          title="快速跳转（Ctrl+K）"
          data-testid="open-command"
          onClick={() => setCommandOpen(true)}
        >
          <Search size={15} />
        </button>
        <button
          className="icon-btn"
          title="打开 ER 关系图"
          data-testid="open-er"
          disabled={!session}
          onClick={() => openEr()}
        >
          <GitFork size={15} />
        </button>
        <button
          className="icon-btn"
          title="打开 SQL 工作台"
          data-testid="open-query"
          disabled={!session}
          onClick={openQuery}
        >
          <SquareTerminal size={15} />
        </button>
        <button
          className="icon-btn"
          title="保存当前工作区"
          data-testid="save-workspace"
          disabled={!session}
          onClick={() => setDialog('workspace')}
        >
          <Save size={15} />
        </button>
        <button
          className={className('icon-btn', aiOpen && 'active')}
          title="AI 数据库助手"
          data-testid="toggle-ai"
          disabled={!session}
          onClick={() => toggleAi()}
        >
          <Sparkles size={15} />
        </button>
        <span className="tabs-divider" />
        <button className="icon-btn" title="设置" data-testid="open-settings" onClick={() => setDialog('settings')}>
          <Settings size={15} />
        </button>
      </div>
    </div>
  );
}
