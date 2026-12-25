import { useEffect } from 'react';
import { useAppStore } from './store/useAppStore';
import Sidebar from './components/Sidebar';
import TabsBar from './components/TabsBar';
import ObjectTree from './components/ObjectTree';
import Welcome from './components/Welcome';
import TableView from './components/TableView';
import ERView from './components/ERView';
import QueryView from './components/QueryView';
import HealthView from './components/HealthView';
import OverviewView from './components/OverviewView';
import StatsView from './components/StatsView';
import DictionaryView from './components/DictionaryView';
import AIPanel from './components/AIPanel';
import StatusBar from './components/StatusBar';
import ConnectionDialog from './components/ConnectionDialog';
import SettingsDialog from './components/SettingsDialog';
import WorkspaceDialog from './components/WorkspaceDialog';
import DictionaryDialog from './components/DictionaryDialog';
import SchemaCompareDialog from './components/SchemaCompareDialog';
import AuditDialog from './components/AuditDialog';
import CommandPalette from './components/CommandPalette';
import Toast from './components/Toast';

export default function App() {
  const init = useAppStore((s) => s.init);
  const session = useAppStore((s) => s.session);
  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const aiOpen = useAppStore((s) => s.aiOpen);
  const dialog = useAppStore((s) => s.dialog);
  const settings = useAppStore((s) => s.settings);
  const commandOpen = useAppStore((s) => s.commandOpen);
  const setCommandOpen = useAppStore((s) => s.setCommandOpen);
  const dictDialogOpen = useAppStore((s) => s.dictDialogOpen);
  const compareOpen = useAppStore((s) => s.compareOpen);
  const booted = useAppStore((s) => s.booted);
  const restoreLastSession = useAppStore((s) => s.restoreLastSession);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (booted) void restoreLastSession();
  }, [booted, restoreLastSession]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(!useAppStore.getState().commandOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setCommandOpen]);

  useEffect(() => {
    document.documentElement.dataset.accent = settings?.general.accent || 'violet';
    document.documentElement.dataset.theme = settings?.general.theme || 'dark';
    document.documentElement.dataset.compact = String(settings?.general.compact ?? false);
    document.documentElement.dataset.motion = String(settings?.general.motion ?? true);
  }, [
    settings?.general.accent,
    settings?.general.theme,
    settings?.general.compact,
    settings?.general.motion
  ]);

  const activeTab = tabs.find((t) => t.id === activeTabId) || null;

  return (
    <div className="app-shell">
      <Sidebar />
      <div className="main-area">
        <TabsBar />
        <div className="content-row">
          {session && <ObjectTree />}
          <main className="workspace">
            {activeTab ? (
              activeTab.kind === 'table' ? (
                <TableView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'er' ? (
                <ERView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'health' ? (
                <HealthView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'overview' ? (
                <OverviewView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'stats' ? (
                <StatsView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'dictionary' ? (
                <DictionaryView key={activeTab.id} />
              ) : (
                <QueryView key={activeTab.id} tab={activeTab} />
              )
            ) : (
              <Welcome compact={Boolean(session)} />
            )}
          </main>
          {aiOpen && session && <AIPanel />}
        </div>
        <StatusBar />
      </div>
      {dialog === 'connection' && <ConnectionDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'workspace' && <WorkspaceDialog />}
      {dictDialogOpen && <DictionaryDialog />}
      {compareOpen && <SchemaCompareDialog />}
      <AuditDialog />
      {commandOpen && <CommandPalette />}
      <Toast />
    </div>
  );
}
