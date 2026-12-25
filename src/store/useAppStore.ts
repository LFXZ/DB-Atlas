import { create } from 'zustand';
import type {
  AppSettings,
  ChatMessage,
  ColumnInfo,
  ColumnFilter,
  DictionaryColumnMapping,
  DictionaryImportProgress,
  DictionaryPreview,
  DictionaryStatus,
  ForeignKeyInfo,
  SavedConnection,
  SessionInfo,
  TableInfo,
  Workspace,
  WorkspaceTabState
} from '../../shared/types';
import { dbMeta } from '../../shared/types';
import { unlockAchievement } from '../lib/achievements';

export type TableMode = 'data' | 'structure' | 'relations' | 'indexes';

export interface Tab {
  id: string;
  kind: 'table' | 'er' | 'query' | 'health' | 'overview' | 'stats' | 'dictionary';
  title: string;
  schema?: string;
  table?: string;
  mode?: TableMode;
  /** 从外键等入口打开表时携带的列筛选 */
  filters?: ColumnFilter[];
  icon?: string;
}

interface ToastMsg {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

interface AppState {
  booted: boolean;
  connections: SavedConnection[];
  settings: AppSettings | null;
  session: SessionInfo | null;
  connecting: boolean;
  schemas: string[];
  activeSchema: string;
  tables: TableInfo[];
  tablesLoading: boolean;
  tablesTotal: number;
  tablesLoadingMore: boolean;
  /** 当前表清单对应的服务端搜索词（空表示未筛选） */
  tablesKeyword: string;
  columnsCache: Record<string, ColumnInfo[]>;
  schemaFks: ForeignKeyInfo[];
  expanded: Record<string, boolean>;
  tabs: Tab[];
  activeTabId: string;
  aiOpen: boolean;
  aiMessages: ChatMessage[];
  aiBusy: boolean;
  erPositions: Record<string, Record<string, { x: number; y: number }>>;
  dialog: 'connection' | 'settings' | 'workspace' | null;
  auditOpen: boolean;
  editingConnection: SavedConnection | null;
  workspaceList: Workspace[];
  toast: ToastMsg | null;
  pendingSql: string | null;
  pendingSqlRun: boolean;
  pendingExplainSql: string | null;
  commandOpen: boolean;
  compareOpen: boolean;
  aiSqlMode: boolean;
  dictionary: DictionaryStatus | null;
  dictDialogOpen: boolean;
  dictImporting: boolean;
  dictProgress: DictionaryImportProgress | null;

  init(): Promise<void>;
  refreshConnections(): Promise<void>;
  connect(connectionId: string): Promise<void>;
  disconnect(): Promise<void>;
  loadSchema(schema: string, refresh?: boolean): Promise<void>;
  loadMoreTables(): Promise<void>;
  searchTables(keyword: string): Promise<void>;
  ensureColumns(table: string): Promise<void>;
  toggleExpanded(key: string): void;
  openTable(schema: string, table: string, mode?: TableMode, filters?: ColumnFilter[]): void;
  openEr(schema?: string, table?: string): void;
  openQuery(): void;
  openHealth(schema?: string): void;
  openOverview(schema?: string): void;
  openStats(schema?: string): void;
  openDictionaryView(): void;
  closeTab(id: string): void;
  setActiveTab(id: string): void;
  setTabMode(id: string, mode: TableMode): void;
  toggleAi(open?: boolean): void;
  sendAi(prompt: string, context: string): Promise<void>;
  stopAi(): void;
  clearAi(): void;
  onAiEvent(event: { requestId: string; delta?: string; done?: boolean; error?: string }): void;
  setDialog(dialog: AppState['dialog']): void;
  setAuditOpen(open: boolean): void;
  setEditingConnection(connection: SavedConnection | null): void;
  notify(kind: ToastMsg['kind'], message: string): void;
  saveWorkspace(name: string, tabsOverride?: WorkspaceTabState[]): Promise<void>;
  restoreLastSession(): Promise<void>;
  loadWorkspaces(): Promise<void>;
  applyWorkspace(workspace: Workspace): Promise<void>;
  deleteWorkspace(id: string): Promise<void>;
  setErNodePosition(key: string, table: string, position: { x: number; y: number }): void;
  setSettings(settings: AppSettings): void;
  setPendingSql(sql: string | null, run?: boolean): void;
  setPendingExplain(sql: string | null): void;
  setCommandOpen(open: boolean): void;
  setCompareOpen(open: boolean): void;
  setAiSqlMode(open: boolean): void;
  openDictionary(): void;
  closeDictionary(): void;
  loadDictionaryStatus(): Promise<void>;
  previewDictionary(): Promise<DictionaryPreview | null>;
  importDictionary(path?: string, mapping?: DictionaryColumnMapping): Promise<void>;
  cancelDictionaryImport(): Promise<void>;
  clearDictionary(): Promise<void>;
}

let toastSeq = 0;
let streamBound = false;
/** 对象树每页加载的表数量，超大 Schema 下避免一次性通过 IPC 回传全部表。 */
const TABLE_PAGE_SIZE = 400;

function tabIdForTable(schema: string, table: string) {
  return `t:${schema}:${table}`;
}

function pickSchema(session: SessionInfo, schemas: string[]): string {
  if (!schemas.length) return '';
  if (session.type === 'postgres' && schemas.includes('public')) return 'public';
  if (session.type === 'sqlserver' && schemas.includes('dbo')) return 'dbo';
  if (session.type === 'redis') return schemas.includes('db0') ? 'db0' : schemas[0];
  if (session.database && schemas.includes(session.database)) return session.database;
  return schemas[0];
}

const LAST_SESSION_KEY = 'dbatlas:last-session';
let restoredOnce = false;

interface LastSession {
  connectionId: string;
  tabs: WorkspaceTabState[];
  activeIndex: number;
  schema?: string;
}

function readLastSession(): LastSession | null {
  try {
    const raw = localStorage.getItem(LAST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastSession;
    if (!parsed || typeof parsed.connectionId !== 'string' || !Array.isArray(parsed.tabs)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLastSession(
  state: Pick<AppState, 'session' | 'tabs' | 'activeTabId' | 'activeSchema'>
): void {
  if (!state.session) return;
  try {
    const persistable = state.tabs.filter((tab) => tab.kind !== 'overview');
    const tabs: WorkspaceTabState[] = persistable.map((tab) => ({
      kind: tab.kind as 'table' | 'query' | 'er' | 'health' | 'stats' | 'dictionary',
      title: tab.title,
      schema: tab.schema,
      table: tab.table,
      mode: tab.mode
    }));
    const activeIndex = Math.max(
      0,
      persistable.findIndex((tab) => tab.id === state.activeTabId)
    );
    localStorage.setItem(
      LAST_SESSION_KEY,
      JSON.stringify({
        connectionId: state.session.connectionId,
        tabs,
        activeIndex,
        schema: state.activeSchema
      })
    );
  } catch {
    // 自动恢复信息写入失败不影响正常使用
  }
}

export const useAppStore = create<AppState>((set, get) => {
  const bindStream = () => {
    if (streamBound) return;
    streamBound = true;
    window.dbx.onAiStream((event) => get().onAiEvent(event));
    window.dbx.onDictionaryProgress((progress) => set({ dictProgress: progress }));
  };

  const notify = (kind: ToastMsg['kind'], message: string) => {
    const id = ++toastSeq;
    set({ toast: { id, kind, message } });
    setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 4200);
  };

  return {
    booted: false,
    connections: [],
    settings: null,
    session: null,
    connecting: false,
    schemas: [],
    activeSchema: '',
    tables: [],
    tablesLoading: false,
    tablesTotal: 0,
    tablesLoadingMore: false,
    tablesKeyword: '',
    columnsCache: {},
    schemaFks: [],
    expanded: {},
    tabs: [],
    activeTabId: '',
    aiOpen: false,
    aiMessages: [],
    aiBusy: false,
    erPositions: {},
    dialog: null,
    auditOpen: false,
    editingConnection: null,
    workspaceList: [],
    toast: null,
    pendingSql: null,
    pendingSqlRun: false,
    pendingExplainSql: null,
    commandOpen: false,
    compareOpen: false,
    aiSqlMode: false,
    dictionary: null,
    dictDialogOpen: false,
    dictImporting: false,
    dictProgress: null,

    async init() {
      bindStream();
      try {
        const [connections, settings, workspaceList, dictionary] = await Promise.all([
          window.dbx.listConnections(),
          window.dbx.getSettings(),
          window.dbx.listWorkspaces(),
          window.dbx.dictionaryStatus().catch(() => null)
        ]);
        set({ connections, settings, workspaceList, dictionary, booted: true });
      } catch (error) {
        set({ booted: true });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async refreshConnections() {
      try {
        set({ connections: await window.dbx.listConnections() });
      } catch {
        // ignore
      }
    },

    async connect(connectionId) {
      if (get().connecting) return;
      set({ connecting: true });
      try {
        const previous = get().session;
        if (previous) await window.dbx.closeSession(previous.sessionId).catch(() => undefined);
        const session = await window.dbx.openSession(connectionId);
        const schemas = await window.dbx.listSchemas(session.sessionId);
        const activeSchema = pickSchema(session, schemas);
        set({
          session,
          schemas,
          activeSchema,
          tables: [],
          tablesLoading: false,
          tablesTotal: 0,
          tablesLoadingMore: false,
          tablesKeyword: '',
          columnsCache: {},
          schemaFks: [],
          tabs: [],
          activeTabId: '',
          connecting: false
        });
        await get().loadSchema(activeSchema);
        if (session.type === 'mongodb' || session.type === 'redis') {
          const first = get().tables.find((t) => t.kind !== 'view');
          if (first) get().openTable(activeSchema, first.name);
        } else {
          get().openEr(activeSchema);
        }
        await get().refreshConnections();
      } catch (error) {
        set({ connecting: false });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async disconnect() {
      const session = get().session;
      if (session) await window.dbx.closeSession(session.sessionId).catch(() => undefined);
      set({
        session: null,
        schemas: [],
        tables: [],
        tablesTotal: 0,
        tablesLoadingMore: false,
        tablesKeyword: '',
        activeSchema: '',
        columnsCache: {},
        schemaFks: [],
        tabs: [],
        activeTabId: '',
        expanded: {},
        aiMessages: [],
        pendingSql: null,
        pendingSqlRun: false
      });
    },

    async loadSchema(schema, refresh) {
      const session = get().session;
      if (!session || !schema) return;
      set({
        activeSchema: schema,
        tablesLoading: true,
        tables: [],
        tablesTotal: 0,
        tablesLoadingMore: false,
        tablesKeyword: '',
        schemaFks: []
      });
      try {
        const [page, fks] = await Promise.all([
          window.dbx.listTablesPage(session.sessionId, schema, {
            offset: 0,
            limit: TABLE_PAGE_SIZE,
            refresh: Boolean(refresh)
          }),
          window.dbx.listForeignKeys(session.sessionId, schema).catch(() => [])
        ]);
        if (get().activeSchema !== schema) return;
        set({ tables: page.tables, tablesTotal: page.total, schemaFks: fks, tablesLoading: false });
      } catch (error) {
        set({ tablesLoading: false });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async loadMoreTables() {
      const { session, activeSchema, tables, tablesTotal, tablesLoadingMore, tablesKeyword } = get();
      if (!session || !activeSchema || tablesLoadingMore) return;
      if (tables.length >= tablesTotal) return;
      set({ tablesLoadingMore: true });
      try {
        const page = await window.dbx.listTablesPage(session.sessionId, activeSchema, {
          offset: tables.length,
          limit: TABLE_PAGE_SIZE,
          keyword: tablesKeyword || undefined
        });
        if (get().activeSchema !== activeSchema) {
          set({ tablesLoadingMore: false });
          return;
        }
        const seen = new Set(tables.map((table) => table.name));
        const appended = [...tables];
        for (const table of page.tables) {
          if (!seen.has(table.name)) appended.push(table);
        }
        set({ tables: appended, tablesTotal: page.total, tablesLoadingMore: false });
      } catch (error) {
        set({ tablesLoadingMore: false });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async searchTables(keyword) {
      const { session, activeSchema } = get();
      const value = keyword.trim();
      if (!session || !activeSchema || !value) return;
      set({ tablesLoading: true });
      try {
        const page = await window.dbx.listTablesPage(session.sessionId, activeSchema, {
          offset: 0,
          limit: Math.max(TABLE_PAGE_SIZE, 600),
          keyword: value
        });
        if (get().activeSchema !== activeSchema) return;
        set({
          tables: page.tables,
          tablesTotal: page.total,
          tablesKeyword: value,
          tablesLoading: false
        });
      } catch (error) {
        set({ tablesLoading: false });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async ensureColumns(table) {
      const { session, activeSchema, columnsCache } = get();
      const key = `${activeSchema}.${table}`;
      if (!session || columnsCache[key]) return;
      try {
        const columns = await window.dbx.listColumns(session.sessionId, activeSchema, table);
        set((state) => ({ columnsCache: { ...state.columnsCache, [key]: columns } }));
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    toggleExpanded(key) {
      set((state) => ({ expanded: { ...state.expanded, [key]: !state.expanded[key] } }));
    },

    openTable(schema, table, mode = 'data', filters) {
      const id = tabIdForTable(schema, table);
      const { tabs } = get();
      const existing = tabs.find((t) => t.id === id);
      if (existing) {
        set({
          activeTabId: id,
          tabs: tabs.map((t) =>
            t.id === id ? { ...t, mode: mode || t.mode, filters: filters ?? t.filters } : t
          )
        });
        return;
      }
      set({
        tabs: [...tabs, { id, kind: 'table', title: table, schema, table, mode, filters }],
        activeTabId: id
      });
    },

    openEr(schema, table) {
      const { session, activeSchema, tabs } = get();
      if (!session) return;
      const targetSchema = schema || activeSchema;
      if (!targetSchema) return;
      const id = `er:${targetSchema}`;
      const existing = tabs.find((t) => t.id === id);
      if (existing) {
        set({
          activeTabId: id,
          tabs: table
            ? tabs.map((t) => (t.id === id ? { ...t, table } : t))
            : tabs
        });
        return;
      }
      set({
        tabs: [
          ...tabs,
          { id, kind: 'er', title: `${targetSchema} · ER 关系图`, schema: targetSchema, table }
        ],
        activeTabId: id
      });
    },

    openQuery() {
      const { tabs, session } = get();
      if (!session) {
        notify('info', '请先连接一个数据库');
        return;
      }
      const existing = tabs.find((t) => t.id === 'query');
      if (existing) {
        set({ activeTabId: 'query' });
        return;
      }
      set({
        tabs: [...tabs, { id: 'query', kind: 'query', title: 'SQL 工作台', schema: get().activeSchema }],
        activeTabId: 'query'
      });
    },

    openHealth(schema) {
      const { session, activeSchema, tabs } = get();
      if (!session) {
        notify('info', '请先连接一个数据库');
        return;
      }
      if (dbMeta(session.type).family !== 'relational') {
        notify('info', '健康概览目前支持关系型数据库');
        return;
      }
      const targetSchema = schema || activeSchema;
      if (!targetSchema) return;
      const id = `health:${targetSchema}`;
      const existing = tabs.find((t) => t.id === id);
      if (existing) {
        set({ activeTabId: id });
        return;
      }
      set({
        tabs: [
          ...tabs,
          { id, kind: 'health', title: `${targetSchema} · 健康概览`, schema: targetSchema }
        ],
        activeTabId: id
      });
    },

    openOverview(schema) {
      const { session, activeSchema, tabs } = get();
      if (!session) {
        notify('info', '请先连接一个数据库');
        return;
      }
      const targetSchema = schema || activeSchema;
      if (!targetSchema) return;
      const id = `overview:${targetSchema}`;
      const existing = tabs.find((t) => t.id === id);
      if (existing) {
        set({ activeTabId: id });
        return;
      }
      set({
        tabs: [
          ...tabs,
          { id, kind: 'overview', title: `${targetSchema} · 数据库概览`, schema: targetSchema }
        ],
        activeTabId: id
      });
    },

    openStats(schema) {
      const { session, activeSchema, tabs } = get();
      if (!session) {
        notify('info', '请先连接一个数据库');
        return;
      }
      const targetSchema = schema || activeSchema;
      if (!targetSchema) return;
      const id = `stats:${targetSchema}`;
      const existing = tabs.find((t) => t.id === id);
      if (existing) {
        set({ activeTabId: id });
        return;
      }
      set({
        tabs: [
          ...tabs,
          { id, kind: 'stats', title: `${targetSchema} · 数据库统计`, schema: targetSchema }
        ],
        activeTabId: id
      });
    },

    openDictionaryView() {
      const { tabs, activeSchema } = get();
      const existing = tabs.find((tab) => tab.id === 'dictionary');
      if (existing) {
        set({ activeTabId: 'dictionary' });
        return;
      }
      set({
        tabs: [
          ...tabs,
          { id: 'dictionary', kind: 'dictionary', title: '离线数据字典', schema: activeSchema }
        ],
        activeTabId: 'dictionary'
      });
    },

    closeTab(id) {
      const { tabs, activeTabId } = get();
      const remaining = tabs.filter((t) => t.id !== id);
      let nextActive = activeTabId;
      if (activeTabId === id) {
        const index = tabs.findIndex((t) => t.id === id);
        nextActive = remaining[Math.max(0, index - 1)]?.id || '';
      }
      set({ tabs: remaining, activeTabId: nextActive });
    },

    setActiveTab(id) {
      set({ activeTabId: id });
    },

    setTabMode(id, mode) {
      set((state) => ({
        tabs: state.tabs.map((t) => (t.id === id ? { ...t, mode } : t))
      }));
    },

    toggleAi(open) {
      set((state) => ({ aiOpen: open === undefined ? !state.aiOpen : open }));
    },

    async sendAi(prompt, context) {
      const text = prompt.trim();
      if (!text) return;
      const messages = get().aiMessages;
      const userMessage: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
        createdAt: Date.now()
      };
      const assistantId = `a-${Date.now()}`;
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        streaming: true
      };
      set({ aiMessages: [...messages, userMessage, assistantMessage], aiBusy: true, aiOpen: true });
      const history = [...messages, userMessage]
        .filter((m) => !m.error && m.content)
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content }));
      try {
        await window.dbx.aiChat({
          messages: history,
          context,
          requestId: assistantId
        });
      } catch (error) {
        get().onAiEvent({
          requestId: assistantId,
          error: error instanceof Error ? error.message : String(error),
          done: true
        });
      }
    },

    stopAi() {
      const streaming = get().aiMessages.find((m) => m.streaming);
      if (streaming) void window.dbx.aiCancel(streaming.id);
    },

    clearAi() {
      set({ aiMessages: [], aiBusy: false });
    },

    onAiEvent(event) {
      set((state) => ({
        aiMessages: state.aiMessages.map((m) => {
          if (m.id !== event.requestId) return m;
          if (event.error) {
            return {
              ...m,
              streaming: false,
              error: true,
              content: m.content ? `${m.content}\n\n> 错误：${event.error}` : `错误：${event.error}`
            };
          }
          if (event.delta) {
            return { ...m, content: m.content + event.delta };
          }
          if (event.done) return { ...m, streaming: false };
          return m;
        }),
        aiBusy: event.done ? false : state.aiBusy
      }));
    },

    setDialog(dialog) {
      set({ dialog });
    },

    setAuditOpen(open) {
      set({ auditOpen: open });
    },

    setEditingConnection(connection) {
      set({ editingConnection: connection });
    },

    notify,

    async saveWorkspace(name, tabsOverride) {
      const { session, tabs, activeTabId, erPositions } = get();
      if (!session) {
        notify('info', '请先连接数据库再保存工作区');
        return;
      }
      try {
        const persistableTabs = tabs.filter((t) => t.kind !== 'overview');
        const workspaceTabs: WorkspaceTabState[] =
          tabsOverride ||
          persistableTabs.map((t) => ({
            kind: t.kind as 'table' | 'query' | 'er' | 'health' | 'stats' | 'dictionary',
            title: t.title,
            schema: t.schema,
            table: t.table,
            mode: t.mode
          }));
        const workspace: Workspace = {
          id: '',
          name: name || `${session.name} · ${new Date().toLocaleDateString('zh-CN')}`,
          connectionId: session.connectionId,
          tabs: workspaceTabs,
          activeIndex: Math.max(
            0,
            tabsOverride
              ? 0
              : persistableTabs.findIndex((t) => t.id === activeTabId)
          ),
          erPositions,
          savedAt: Date.now()
        };
        await window.dbx.saveWorkspace(workspace);
        await get().loadWorkspaces();
        notify('success', '工作区已保存');
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async restoreLastSession() {
      if (restoredOnce) return;
      restoredOnce = true;
      const { settings, connections, session } = get();
      if (session) return;
      if (!(settings?.general.autoRestore ?? true)) return;
      const data = readLastSession();
      if (!data) return;
      if (!connections.some((connection) => connection.id === data.connectionId)) return;
      try {
        await get().applyWorkspace({
          id: 'last-session',
          name: '上次会话',
          connectionId: data.connectionId,
          tabs: data.tabs,
          activeIndex: data.activeIndex,
          erPositions: {},
          savedAt: Date.now()
        });
      } catch {
        // 自动恢复失败时静默，用户可手动连接
      }
    },

    async loadWorkspaces() {
      try {
        set({ workspaceList: await window.dbx.listWorkspaces() });
      } catch {
        // ignore
      }
    },

    async applyWorkspace(workspace) {
      try {
        const current = get().session;
        if (!current || current.connectionId !== workspace.connectionId) {
          await get().connect(workspace.connectionId);
        }
        const session = get().session;
        if (!session) return;
        const tabs: Tab[] = [];
        for (const item of workspace.tabs) {
          if (item.kind === 'table' && item.table) {
            tabs.push({
              id: tabIdForTable(item.schema || get().activeSchema, item.table),
              kind: 'table',
              title: item.title || item.table,
              schema: item.schema || get().activeSchema,
              table: item.table,
              mode: item.mode || 'data'
            });
          } else if (item.kind === 'er') {
            tabs.push({
              id: `er:${item.schema || get().activeSchema}`,
              kind: 'er',
              title: item.title,
              schema: item.schema || get().activeSchema,
              table: item.table
            });
          } else if (item.kind === 'query') {
            tabs.push({ id: 'query', kind: 'query', title: 'SQL 工作台', schema: get().activeSchema });
          } else if (item.kind === 'health') {
            const targetSchema = item.schema || get().activeSchema;
            tabs.push({
              id: `health:${targetSchema}`,
              kind: 'health',
              title: item.title || `${targetSchema} · 健康概览`,
              schema: targetSchema
            });
          } else if (item.kind === 'stats') {
            const targetSchema = item.schema || get().activeSchema;
            tabs.push({
              id: `stats:${targetSchema}`,
              kind: 'stats',
              title: item.title || `${targetSchema} · 数据库统计`,
              schema: targetSchema
            });
          } else if (item.kind === 'dictionary') {
            tabs.push({
              id: 'dictionary',
              kind: 'dictionary',
              title: item.title || '离线数据字典',
              schema: item.schema || get().activeSchema
            });
          }
        }
        set((state) => ({
          tabs,
          activeTabId: tabs[Math.min(workspace.activeIndex, tabs.length - 1)]?.id || '',
          erPositions: { ...state.erPositions, ...workspace.erPositions },
          dialog: null
        }));
        notify('success', `已载入工作区「${workspace.name}」`);
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async deleteWorkspace(id) {
      await window.dbx.deleteWorkspace(id);
      await get().loadWorkspaces();
    },

    setErNodePosition(key, table, position) {
      set((state) => ({
        erPositions: {
          ...state.erPositions,
          [key]: { ...(state.erPositions[key] || {}), [table]: position }
        }
      }));
    },

    setSettings(settings) {
      const accent = settings.general.accent || 'violet';
      document.documentElement.dataset.accent = accent;
      set({ settings });
    },

    setPendingSql(sql, run = false) {
      set({ pendingSql: sql, pendingSqlRun: run });
    },

    setPendingExplain(sql) {
      set({ pendingExplainSql: sql });
    },

    setCommandOpen(open) {
      set({ commandOpen: open });
    },

    setCompareOpen(open) {
      set({ compareOpen: open });
    },

    setAiSqlMode(open) {
      set({ aiSqlMode: open });
    },

    openDictionary() {
      set({ dictDialogOpen: true });
      void get().loadDictionaryStatus();
    },

    closeDictionary() {
      set({ dictDialogOpen: false });
    },

    async loadDictionaryStatus() {
      try {
        set({ dictionary: await window.dbx.dictionaryStatus() });
      } catch {
        // ignore
      }
    },

    async previewDictionary() {
      try {
        return await window.dbx.previewDictionary();
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
        return null;
      }
    },

    async importDictionary(path, mapping) {
      if (get().dictImporting) return;
      set({ dictImporting: true, dictProgress: { phase: 'reading', processed: 0, total: 0 } });
      try {
        const result = await window.dbx.importDictionary(path, mapping);
        if (!result) {
          set({ dictImporting: false, dictProgress: null });
          return;
        }
        if (result.cancelled) {
          set({ dictionary: result.status, dictImporting: false, dictProgress: null });
          notify('info', '已取消导入，原有数据字典保持不变');
          return;
        }
        set({
          dictionary: result.status,
          dictImporting: false,
          dictProgress: { phase: 'done', processed: result.status.tableCount, total: result.status.tableCount }
        });
        notify(
          'success',
          `数据字典导入完成：${result.status.tableCount.toLocaleString()} 张表 · ${result.status.columnCount.toLocaleString()} 个字段`
        );
        const achievement = unlockAchievement('dictionary');
        if (achievement) notify('success', `成就解锁：${achievement.title}`);
        set({ columnsCache: {}, schemaFks: [] });
        const { session, activeSchema } = get();
        if (session && activeSchema) await get().loadSchema(activeSchema);
      } catch (error) {
        set({ dictImporting: false });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async cancelDictionaryImport() {
      try {
        await window.dbx.cancelDictionaryImport();
      } catch {
        // 取消请求失败时继续等待导入完成
      }
    },

    async clearDictionary() {
      try {
        const status = await window.dbx.clearDictionary();
        set({ dictionary: status, dictProgress: null });
        notify('info', '离线数据字典已清除，界面恢复为数据库原始元数据');
        set({ columnsCache: {}, schemaFks: [] });
        const { session, activeSchema } = get();
        if (session && activeSchema) await get().loadSchema(activeSchema);
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    }
  };
});

useAppStore.subscribe((state, previous) => {
  if (
    state.session?.connectionId !== previous.session?.connectionId ||
    state.tabs !== previous.tabs ||
    state.activeTabId !== previous.activeTabId
  ) {
    writeLastSession(state);
  }
});
