import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { Compartment } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  sql,
  MySQL,
  PostgreSQL,
  MSSQL,
  PLSQL,
  SQLite,
  StandardSQL,
  type SQLDialect,
  type SQLNamespace
} from '@codemirror/lang-sql';
import {
  Activity,
  AlertTriangle,
  AlignLeft,
  BarChart3,
  Bookmark,
  Bot,
  Clock,
  Eraser,
  History,
  LayoutTemplate,
  Loader2,
  Play,
  Save,
  Search,
  Sparkles,
  Square,
  SquareTerminal,
  Star,
  Table2,
  Trash2,
  X
} from 'lucide-react';
import type { DbType, QueryHistoryEntry, QueryResult } from '../../shared/types';
import { dbMeta } from '../../shared/types';
import { useAppStore, type Tab } from '../store/useAppStore';
import { useLightTheme } from '../lib/useLightTheme';
import { className, quoteIdentifier } from '../lib/format';
import DataGrid from './DataGrid';
import ResultChart from './ResultChart';
import { buildSqlTemplates } from '../lib/sqlTemplates';
import {
  deleteSnippet,
  listSnippets,
  saveSnippet,
  type SqlSnippet
} from '../lib/snippets';
import { unlockAchievement } from '../lib/achievements';

/** 把常见数据库报错翻译成更容易理解的处理建议。 */
function queryErrorHint(message: string): string | null {
  const text = message.toLowerCase();
  if (/no such table|doesn't exist|does not exist|invalid object name|unknown table/.test(text)) {
    return '表名可能不存在或 Schema 不正确，可在左侧对象树确认后重试。';
  }
  if (/no such column|unknown column|invalid column name|column .* does not exist/.test(text)) {
    return '字段名可能拼写有误，或需要补上表别名，例如 orders.id。';
  }
  if (/syntax error|near .* syntax|unexpected token|parse error/.test(text)) {
    return 'SQL 语法可能不完整，可以点「格式化」检查括号与引号，或让 AI 助手帮你改写。';
  }
  if (/timeout|timed out|canceling statement|cancelled/.test(text)) {
    return '查询超时，可在右上角放宽超时时间，或先加筛选条件缩小范围。';
  }
  if (/permission|denied|read-only|readonly|not authorized/.test(text)) {
    return '当前账号或连接为只读，写操作已被阻止；可检查连接权限或在设置中确认只读模式。';
  }
  if (/connection|connect|network|econnrefused|closed/.test(text)) {
    return '连接可能已断开，可回到连接列表重新连接后再执行。';
  }
  return null;
}

/** 按分号拆分多条语句，忽略引号、注释中的分号。 */
function splitStatements(text: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (lineComment) {
      current += char;
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      current += char;
      if (char === '*' && next === '/') {
        current += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) {
        if (next === quote) {
          current += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === '-' && next === '-') {
      lineComment = true;
      current += char;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      current += char;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      current += char;
      continue;
    }
    if (char === ';') {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = '';
      continue;
    }
    current += char;
  }
  const last = current.trim();
  if (last) statements.push(last);
  return statements.length ? statements : [text.trim()];
}

function isWriteStatement(statement: string): boolean {
  return /^\s*(insert|update|delete|drop|alter|truncate|create|replace|merge|grant|revoke)\b/i.test(
    statement
  );
}

function dialectFor(type?: string): SQLDialect {  switch (type) {
    case 'mysql':
    case 'mariadb':
      return MySQL;
    case 'postgres':
      return PostgreSQL;
    case 'sqlserver':
      return MSSQL;
    case 'oracle':
      return PLSQL;
    case 'sqlite':
      return SQLite;
    default:
      return StandardSQL;
  }
}

/** 识别高风险写语句，用于二次确认时给出更明确的警告。 */
function classifyWriteRisk(statement: string): string | null {
  const text = statement.trim();
  if (/^(drop|truncate)\b/i.test(text)) return 'DROP / TRUNCATE 会不可逆地删除数据或表结构';
  if (/^delete\b/i.test(text) && !/\bwhere\b/i.test(text)) return 'DELETE 未带 WHERE，会删除整张表的数据';
  if (/^update\b/i.test(text) && !/\bwhere\b/i.test(text)) return 'UPDATE 未带 WHERE，会修改整张表的数据';
  if (/^(alter|grant|revoke)\b/i.test(text)) return '会修改数据库结构或访问权限';
  return null;
}

function SqlEditor({
  value,
  onChange,
  onRun,
  dialect,
  schema,
  light
}: {
  value: string;
  onChange: (value: string) => void;
  onRun: (selection?: string) => void;
  dialect: SQLDialect;
  schema: SQLNamespace;
  light: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const schemaCompartment = useRef(new Compartment());
  const themeCompartment = useRef(new Compartment());
  const callbacks = useRef({ onChange, onRun });
  callbacks.current = { onChange, onRun };

  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      doc: value,
      parent: host.current,
      extensions: [
        basicSetup,
        schemaCompartment.current.of(sql({ dialect, schema })),
        themeCompartment.current.of(light ? [] : oneDark),
        EditorView.theme({
          '&': { backgroundColor: 'transparent', fontSize: '13px' },
          '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: '#4b5568' },
          '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.03)' },
          '.cm-activeLineGutter': { backgroundColor: 'transparent' },
          '.cm-content': { caretColor: '#c7d2fe' },
          '.cm-scroller': { fontFamily: 'var(--font-mono)' }
        }),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: (target) => {
              const { from, to } = target.state.selection.main;
              callbacks.current.onRun(from !== to ? target.state.sliceDoc(from, to) : undefined);
              return true;
            }
          }
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
        })
      ]
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialect]);

  useEffect(() => {
    const view = viewRef.current;
    if (view && value !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  // 对象树展开字段或切换 Schema 后，动态刷新补全用的 schema 信息。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: schemaCompartment.current.reconfigure(sql({ dialect, schema }))
    });
  }, [dialect, schema]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(light ? [] : oneDark)
    });
  }, [light]);

  return <div className="sql-editor" ref={host} />;
}

/** 轻量 SQL 格式化：主要关键字换行并压缩空白，便于阅读。 */
function formatSql(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(
      /\b(left|right|inner|outer|cross)?\s*(join|from|where|group by|order by|having|limit|offset|union|values|set|returning|on)\b/gi,
      (match) => `\n${match.trim().toUpperCase()}`
    )
    .replace(/^\n/, '')
    .replace(/\s*,\s*/g, ', ')
    .trim();
}

function defaultSql(type: string | undefined, table: string | undefined, schema: string, mongoCollection?: string): string {
  if (type === 'mongodb') {
    return JSON.stringify(
      { collection: mongoCollection || 'your_collection', filter: {}, sort: { _id: -1 }, limit: 50 },
      null,
      2
    );
  }
  if (type === 'redis') return 'KEYS *';
  if (!table) return 'SELECT 1;';
  return `SELECT *\nFROM ${quoteIdentifier(table, (type || 'sqlite') as DbType)}\nLIMIT 50;`;
}

/** 按方言生成执行计划语句；不支持可视化执行计划的数据库返回 null。 */
function explainSql(type: string | undefined, sqlText: string): string | null {
  const statement = sqlText.trim().replace(/;+\s*$/, '');
  if (!statement) return null;
  switch (type) {
    case 'mysql':
    case 'mariadb':
    case 'postgres':
    case 'snowflake':
      return `EXPLAIN ${statement}`;
    case 'sqlite':
      return `EXPLAIN QUERY PLAN ${statement}`;
    default:
      return null;
  }
}

/** 执行计划可视化：单列按缩进渲染，SQLite 的 detail 结果按 parent 还原层级，其余回退表格。 */
function ExplainView({ result }: { result: QueryResult }) {
  const [expanded, setExpanded] = useState(false);
  const rows = result.rows;
  const singleColumn = result.columns.length === 1;
  const detailIndex = result.columns.findIndex((column) => column.toLowerCase() === 'detail');
  const idIndex = result.columns.findIndex((column) => column.toLowerCase() === 'id');
  const parentIndex = result.columns.findIndex((column) => column.toLowerCase() === 'parent');

  let lines: { text: string; depth: number }[] | null = null;
  if (singleColumn) {
    lines = rows.map((row) => {
      const text = row[0] === null ? '' : String(row[0]);
      const leading = text.length - text.trimStart().length;
      return { text: text.trim(), depth: Math.min(12, Math.floor(leading / 2)) };
    });
  } else if (detailIndex >= 0 && idIndex >= 0 && parentIndex >= 0) {
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      byId.set(String(row[idIndex]), { id: row[idIndex], parent: row[parentIndex], detail: row[detailIndex] });
    }
    const depthOf = (row: { id: unknown; parent: unknown }): number => {
      let depth = 0;
      let parent = String(row.parent ?? '');
      const seen = new Set<string>();
      while (parent && parent !== '0' && byId.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        depth += 1;
        parent = String(byId.get(parent)?.parent ?? '');
      }
      return Math.min(12, depth);
    };
    lines = rows.map((row) => ({
      text: row[detailIndex] === null ? '' : String(row[detailIndex]),
      depth: depthOf({ id: row[idIndex], parent: row[parentIndex] })
    }));
  }

  if (!lines) {
    return <DataGrid columns={result.columns} rows={rows} rowNumbers exportName="explain-result" />;
  }
  const visible = expanded ? lines : lines.slice(0, 300);
  return (
    <div className="explain-view" data-testid="explain-view">
      <div className="explain-head">
        执行计划 · {lines.length} 行 · {result.elapsedMs ?? 0} ms
        {lines.length > 300 && (
          <button className="btn ghost small" onClick={() => setExpanded((value) => !value)}>
            {expanded ? '收起' : '展开全部'}
          </button>
        )}
      </div>
      <div className="explain-lines">
        {visible.map((line, index) => {
          const warn = /Seq Scan|Table Scan|SCAN TABLE|ALL\b|全表扫描/i.test(line.text);
          return (
            <div
              key={index}
              className={className('explain-line', warn && 'warn')}
              style={{ paddingLeft: `${12 + line.depth * 16}px` }}
            >
              {line.text || '\u00a0'}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ResultSetEntry {
  sql: string;
  result?: QueryResult;
  error?: string;
}

export default function QueryView({ tab }: { tab: Tab }) {
  const session = useAppStore((s) => s.session);
  const settings = useAppStore((s) => s.settings);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const tables = useAppStore((s) => s.tables);
  const columnsCache = useAppStore((s) => s.columnsCache);
  const ensureColumns = useAppStore((s) => s.ensureColumns);
  const light = useLightTheme();
  const notify = useAppStore((s) => s.notify);
  const pendingSql = useAppStore((s) => s.pendingSql);
  const pendingSqlRun = useAppStore((s) => s.pendingSqlRun);
  const setPendingSql = useAppStore((s) => s.setPendingSql);
  const pendingExplainSql = useAppStore((s) => s.pendingExplainSql);
  const setPendingExplain = useAppStore((s) => s.setPendingExplain);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const setAiSqlMode = useAppStore((s) => s.setAiSqlMode);
  const sendAi = useAppStore((s) => s.sendAi);

  const type = session?.type;
  const firstTable = tables.find((t) => t.kind !== 'view' && t.kind !== 'keygroup')?.name || tables[0]?.name;
  const initialSql = useMemo(
    () => defaultSql(type, firstTable, activeSchema, tables[0]?.name),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const sqlSchema = useMemo<SQLNamespace>(() => {
    const namespace: Record<string, string[]> = {};
    for (const table of tables) {
      const cached = columnsCache[`${activeSchema}.${table.name}`];
      namespace[table.name] = cached ? cached.map((column) => column.name) : [];
    }
    return namespace;
  }, [tables, columnsCache, activeSchema]);

  const [text, setText] = useState(tab.kind === 'query' ? initialSql : '');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [planMode, setPlanMode] = useState(false);
  const [resultView, setResultView] = useState<'table' | 'chart'>('table');
  const [timeoutMs, setTimeoutMs] = useState(60000);
  const [confirming, setConfirming] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<QueryHistoryEntry[]>([]);
  const [historyFilter, setHistoryFilter] = useState('');
  const [historyFavOnly, setHistoryFavOnly] = useState(false);
  const [historyConnOnly, setHistoryConnOnly] = useState(false);
  const [historyFailedOnly, setHistoryFailedOnly] = useState(false);
  const [historySlow, setHistorySlow] = useState<'all' | '500' | '2000'>('all');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [snippetOpen, setSnippetOpen] = useState(false);
  const [templateTable, setTemplateTable] = useState('');
  const [templateColumn, setTemplateColumn] = useState('');
  const [snippets, setSnippets] = useState<SqlSnippet[]>(() => listSnippets());
  const [snippetName, setSnippetName] = useState('');
  const [resultSets, setResultSets] = useState<ResultSetEntry[] | null>(null);
  const [activeSetIndex, setActiveSetIndex] = useState(0);
  const consumedSql = useRef<string | null>(null);
  const consumedExplain = useRef<string | null>(null);

  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await window.dbx.listQueryHistory());
    } catch {
      // 历史记录读取失败时保持当前列表
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    if (historyOpen) void refreshHistory();
  }, [historyOpen, refreshHistory]);

  useEffect(() => {
    if (!resultSets) return;
    const entry = resultSets[Math.min(activeSetIndex, resultSets.length - 1)];
    setResult(entry?.result ?? null);
    setError(entry?.error ?? null);
    setPlanMode(false);
  }, [resultSets, activeSetIndex]);

  useEffect(() => {
    if (!templateOpen) return;
    const candidate =
      templateTable || tab.table || firstTable || '';
    if (candidate && candidate !== templateTable) {
      setTemplateTable(candidate);
      setTemplateColumn('');
      void ensureColumns(candidate);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateOpen]);

  const filteredHistory = useMemo(() => {
    const keyword = historyFilter.trim().toLowerCase();
    let scoped = historyConnOnly && session
      ? history.filter((item) => item.connectionId === session.connectionId)
      : history;
    if (historyFailedOnly) scoped = scoped.filter((item) => Boolean(item.error));
    if (historySlow !== 'all') {
      const threshold = Number(historySlow);
      scoped = scoped.filter((item) => (item.elapsedMs ?? 0) >= threshold);
    }
    if (historyFavOnly) scoped = scoped.filter((item) => item.favorite);
    if (!keyword) return scoped;
    return scoped.filter(
      (item) =>
        item.sql.toLowerCase().includes(keyword) ||
        (item.connectionName || '').toLowerCase().includes(keyword)
    );
  }, [history, historyFilter, historyFavOnly, historyConnOnly, historyFailedOnly, historySlow, session]);

  const toggleFavorite = async (entry: QueryHistoryEntry) => {
    try {
      setHistory(await window.dbx.toggleQueryHistoryFavorite(entry.id));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const removeHistory = async (id: string) => {
    try {
      setHistory(await window.dbx.deleteQueryHistory(id));
    } catch {
      // ignore
    }
  };

  const clearHistory = async () => {
    try {
      setHistory(await window.dbx.clearQueryHistory());
    } catch {
      // ignore
    }
  };

  const trackQueryAchievement = useCallback(() => {
    try {
      const key = 'dbatlas:query-count';
      const count = Number(localStorage.getItem(key) || 0) + 1;
      localStorage.setItem(key, String(count));
      if (count === 1) {
        const achievement = unlockAchievement('first-query');
        if (achievement) notify('success', `成就解锁：${achievement.title}`);
      }
      if (count >= 20) {
        const achievement = unlockAchievement('query-20');
        if (achievement) notify('success', `成就解锁：${achievement.title}`);
      }
    } catch {
      // 本地统计失败不影响查询
    }
  }, [notify]);

  const run = useCallback(
    async (confirmed = false, override?: string, mode: 'query' | 'explain' = 'query') => {
      if (!session || running) return;
      let statement = (override ?? text).trim();
      if (!statement) {
        notify('info', '请输入要执行的语句');
        return;
      }
      if (mode === 'explain') {
        if (!/^(select|with)\b/i.test(statement)) {
          notify('info', '执行计划仅支持 SELECT / WITH 查询');
          return;
        }
        const planned = explainSql(type, statement);
        if (!planned) {
          notify(
            'info',
            '当前数据库暂不支持执行计划可视化（已支持 MySQL / MariaDB / PostgreSQL / Snowflake / SQLite）'
          );
          return;
        }
        statement = planned;
      } else {
        const statements = splitStatements(statement);
        const writeStatement = statements.some(isWriteStatement);
        if (session.readOnly && writeStatement) {
          notify('error', '当前连接为只读模式，已阻止写操作');
          return;
        }
        if (!confirmed && settings?.general.confirmWrites && writeStatement) {
          setConfirming(true);
          return;
        }
      }
      setConfirming(false);
      setRunning(true);
      setCancelling(false);
      setError(null);
      const statements =
        mode === 'query' ? splitStatements(statement).slice(0, 20) : [statement];
      const multi = mode === 'query' && statements.length > 1;
      if (multi) {
        setResultSets([]);
        setActiveSetIndex(0);
        setResult(null);
        setPlanMode(false);
        const collected: ResultSetEntry[] = [];
        try {
          for (const item of statements) {
            try {
              const res = await window.dbx.query(session.sessionId, item, {
                timeoutMs: timeoutMs > 0 ? timeoutMs : undefined
              });
              collected.push({ sql: item, result: res });
            } catch (err) {
              collected.push({
                sql: item,
                error: err instanceof Error ? err.message : String(err)
              });
            }
          }
          setResultSets(collected);
          const firstOk = collected.findIndex((entry) => entry.result);
          setActiveSetIndex(firstOk >= 0 ? firstOk : 0);
          if (firstOk >= 0) trackQueryAchievement();
          else setError('所有语句均执行失败');
        } finally {
          setRunning(false);
          setCancelling(false);
          void refreshHistory();
        }
        return;
      }
      setResultSets(null);
      try {
        const res = await window.dbx.query(session.sessionId, statement, {
          timeoutMs: timeoutMs > 0 ? timeoutMs : undefined
        });
        setResult(res);
        setPlanMode(mode === 'explain');
        trackQueryAchievement();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        setResult(null);
        setPlanMode(false);
      } finally {
        setRunning(false);
        setCancelling(false);
        void refreshHistory();
      }
    },
    [
      session,
      running,
      text,
      type,
      timeoutMs,
      notify,
      settings?.general.confirmWrites,
      refreshHistory,
      trackQueryAchievement
    ]
  );

  const stop = useCallback(async () => {
    if (!session || !running) return;
    setCancelling(true);
    try {
      const supported = await window.dbx.cancelQuery(session.sessionId);
      notify(
        'info',
        supported ? '已请求取消查询' : '当前数据库不支持取消，已停止等待（查询可能仍在后台执行）'
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setCancelling(false);
    }
  }, [session, running, notify]);

  useEffect(() => {
    if (!pendingSql) {
      consumedSql.current = null;
      return;
    }
    if (consumedSql.current === pendingSql) return;
    consumedSql.current = pendingSql;
    const statement = pendingSql;
    const shouldRun = pendingSqlRun;
    setPendingSql(null);
    setText(statement);
    if (shouldRun) void run(false, statement);
  }, [pendingSql, pendingSqlRun, setPendingSql, run]);

  useEffect(() => {
    if (!pendingExplainSql) {
      consumedExplain.current = null;
      return;
    }
    if (consumedExplain.current === pendingExplainSql) return;
    consumedExplain.current = pendingExplainSql;
    const statement = pendingExplainSql;
    setPendingExplain(null);
    setText(statement);
    void run(false, statement, 'explain');
  }, [pendingExplainSql, setPendingExplain, run]);

  const meta = type ? dbMeta(type) : null;
  const templateColumns = templateTable
    ? columnsCache[`${activeSchema}.${templateTable}`] || []
    : [];
  const templates = templateTable
    ? buildSqlTemplates({
        type,
        schema: activeSchema,
        table: templateTable,
        columns: templateColumns,
        column: templateColumn || undefined
      })
    : [];

  const saveCurrentSnippet = () => {
    if (!text.trim()) {
      notify('info', '请先输入 SQL');
      return;
    }
    if (!snippetName.trim()) {
      notify('info', '请填写片段名称');
      return;
    }
    const snippet = saveSnippet(snippetName, text);
    setSnippets(listSnippets());
    setSnippetName('');
    notify('success', `已保存片段「${snippet.name}」`);
  };

  const fixWithAi = () => {
    if (!error) return;
    const context = `数据库类型：${meta?.label || type}\nSchema：${activeSchema || 'default'}\n失败 SQL：\n${text}`;
    void sendAi(
      `下面的 SQL 执行报错了，请帮我分析原因并给出修正后的完整 SQL，同时说明改动点。\n\n错误信息：\n${error}`,
      context
    );
    toggleAi(true);
    setAiSqlMode(true);
  };

  const interpretResult = () => {
    if (!result) return;
    const sample = result.rows.slice(0, 20).map((row) => {
      const record: Record<string, unknown> = {};
      result.columns.forEach((column, index) => {
        record[column] = row[index] ?? null;
      });
      return record;
    });
    const context = JSON.stringify(sample, null, 2).slice(0, 4000);
    void sendAi(
      `请用业务语言解读这段查询结果，概括关键指标、分布特征和可能的异常点。\n\n字段：${result.columns.join(', ')}\n返回行数：${result.rows.length}`,
      context
    );
    toggleAi(true);
  };

  return (
    <div className="view query-view" data-testid="query-view">
      <header className="view-header">
        <div className="view-title">
          <span className="view-avatar query-avatar">
            <SquareTerminal size={18} />
          </span>
          <div className="view-heading">
            <h2>SQL 工作台</h2>
            <div className="view-meta">
              <span className="meta-chip">{meta?.label || 'SQL'}</span>
              <span className="meta-chip">{activeSchema || 'default'}</span>
              {type === 'mongodb' && <span className="meta-chip">JSON 查询</span>}
              {type === 'redis' && <span className="meta-chip">命令行</span>}
            </div>
          </div>
        </div>
        <div className="view-actions">
          <button
            className="btn ghost small"
            data-testid="query-ai-sql"
            onClick={() => {
              setAiSqlMode(true);
              toggleAi(true);
            }}
            title="用自然语言生成 SQL 并执行"
          >
            <Sparkles size={13} /> AI 写 SQL
          </button>
          <button
            className={className('btn ghost small', templateOpen && 'active')}
            data-testid="query-templates"
            onClick={() => {
              const next = !templateOpen;
              setTemplateOpen(next);
              setSnippetOpen(false);
              setHistoryOpen(false);
              if (next) {
                const candidate = tab.table || firstTable || '';
                setTemplateTable(candidate);
                setTemplateColumn('');
                if (candidate) void ensureColumns(candidate);
              }
            }}
            title="按当前表生成常用 SQL 模板"
          >
            <LayoutTemplate size={13} /> 模板
          </button>
          <button
            className={className('btn ghost small', snippetOpen && 'active')}
            data-testid="query-snippets"
            onClick={() => {
              setSnippetOpen((value) => !value);
              setTemplateOpen(false);
              setHistoryOpen(false);
              setSnippets(listSnippets());
            }}
            title="收藏和复用常用 SQL 片段"
          >
            <Bookmark size={13} /> 片段
          </button>
          <button
            className={className('btn ghost small', historyOpen && 'active')}
            onClick={() => {
              setHistoryOpen((value) => !value);
              setTemplateOpen(false);
              setSnippetOpen(false);
            }}
          >
            <History size={13} /> 历史
          </button>
          <button className="btn ghost small" onClick={() => setText(formatSql(text))} title="格式化 SQL">
            <AlignLeft size={13} /> 格式化
          </button>
          <button className="btn ghost small" onClick={() => setText('')}>
            <Eraser size={13} /> 清空
          </button>
          {explainSql(type, 'SELECT 1') && (
            <button
              className="btn ghost small"
              onClick={() => void run(false, undefined, 'explain')}
              disabled={running}
              title="执行 EXPLAIN / EXPLAIN QUERY PLAN"
              data-testid="query-explain"
            >
              <Activity size={13} /> 执行计划
            </button>
          )}
          <label className="query-timeout" title="查询超时时间">
            超时
            <select
              value={timeoutMs}
              onChange={(event) => setTimeoutMs(Number(event.target.value))}
              disabled={running}
            >
              <option value={0}>不限制</option>
              <option value={30000}>30 秒</option>
              <option value={60000}>60 秒</option>
              <option value={300000}>5 分钟</option>
            </select>
          </label>
          {running ? (
            <button
              className="btn small"
              onClick={() => void stop()}
              disabled={cancelling}
              data-testid="query-stop"
            >
              {cancelling ? <Loader2 size={13} className="spin" /> : <Square size={13} />}
              {cancelling ? '取消中' : '停止'}
            </button>
          ) : (
            <button
              className="btn primary small"
              onClick={() => void run()}
              data-testid="query-run"
            >
              <Play size={13} />
              执行
            </button>
          )}
        </div>
      </header>

      <div className="query-layout">
        <div className="query-main">
          <div className="editor-wrap">
            <SqlEditor
              value={text}
              onChange={setText}
              onRun={(selection) => void run(false, selection)}
              dialect={dialectFor(type)}
              schema={sqlSchema}
              light={light}
            />
            <div className="editor-hint">
              <span>Ctrl / Cmd + Enter 执行（选中时仅执行选中）</span>
              <span>表名 / 已加载字段自动补全</span>
              {type === 'mongodb' && <span>JSON 格式：collection / filter / sort / limit</span>}
              {type === 'redis' && <span>示例：GET user:1 / HGETALL order:2 / KEYS user:*</span>}
            </div>
          </div>

          <div className="result-header">
            <div className="result-title">
              {error ? '执行错误' : planMode ? '执行计划' : '执行结果'}
              {result && !error && (
                <span className="result-stats">
                  {result.rows.length} 行 · {result.elapsedMs ?? 0} ms
                  {result.message && result.message !== `${result.rows.length} 行` ? ` · ${result.message}` : ''}
                </span>
              )}
            </div>
            <div className="result-header-actions">
              {running && <span className="result-running"><Loader2 size={12} className="spin" /> 正在执行</span>}
              {result && !error && !planMode && (
                <>
                  <button
                    className="btn ghost small"
                    data-testid="query-ai-explain"
                    title="让 AI 用业务语言解读当前结果"
                    onClick={interpretResult}
                  >
                    <Bot size={12} /> AI 解读
                  </button>
                  <div className="result-view-toggle">
                    <button
                      className={className('view-toggle-btn', resultView === 'table' && 'active')}
                      title="表格视图"
                      data-testid="query-view-table"
                      onClick={() => setResultView('table')}
                    >
                      <Table2 size={12} /> 表格
                    </button>
                    <button
                      className={className('view-toggle-btn', resultView === 'chart' && 'active')}
                      title="图表视图：快速查看数值分布"
                      data-testid="query-view-chart"
                      onClick={() => setResultView('chart')}
                    >
                      <BarChart3 size={12} /> 图表
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {resultSets && resultSets.length > 1 && (
            <div className="result-tabs" data-testid="result-tabs">
              {resultSets.map((entry, index) => (
                <button
                  key={`${index}-${entry.sql.slice(0, 12)}`}
                  className={className('result-tab', activeSetIndex === index && 'active', entry.error && 'failed')}
                  title={entry.sql}
                  onClick={() => setActiveSetIndex(index)}
                >
                  结果 {index + 1}
                  <span className="result-tab-meta">
                    {entry.error ? '失败' : `${entry.result?.rows.length ?? 0} 行`}
                  </span>
                </button>
              ))}
            </div>
          )}

          {confirming && (
            <div className={className('write-confirm', classifyWriteRisk(text) && 'danger')}>
              <AlertTriangle size={14} />
              <span>
                {classifyWriteRisk(text)
                  ? `${classifyWriteRisk(text)}，确认执行？`
                  : '该语句可能修改数据库内容，确认执行？'}
              </span>
              <div className="write-confirm-actions">
                <button className="btn small primary" onClick={() => void run(true)}>
                  确认执行
                </button>
                <button className="btn small" onClick={() => setConfirming(false)}>
                  取消
                </button>
              </div>
            </div>
          )}

          <div className="result-body">
            {error ? (
              <div className="query-error">
                <div className="query-error-title">执行失败</div>
                <pre>{error}</pre>
                {queryErrorHint(error) && (
                  <div className="query-error-hint">{queryErrorHint(error)}</div>
                )}
                <div className="query-error-actions">
                  <button
                    className="btn primary small"
                    data-testid="query-ai-fix"
                    onClick={fixWithAi}
                  >
                    <Bot size={13} /> AI 修复
                  </button>
                  <span className="muted">会把失败 SQL 与错误信息发送给 AI，给出修正建议</span>
                </div>
              </div>
            ) : result ? (
              planMode ? (
                <ExplainView result={result} />
              ) : resultView === 'chart' ? (
                <ResultChart columns={result.columns} rows={result.rows} />
              ) : (
                <DataGrid
                  columns={result.columns}
                  rows={result.rows}
                  rowNumbers
                  exportName="query-result"
                  selectionEnabled
                />
              )
            ) : (
              <div className="query-placeholder">
                <Clock size={22} />
                <p>输入 SQL 后按 Ctrl + Enter 执行</p>
                <span>结果会显示在这里，可导出 CSV / JSON</span>
              </div>
            )}
          </div>
        </div>

        {historyOpen && (
          <aside className="history-panel">
            <div className="history-head">
              <span>查询历史 · {filteredHistory.length}</span>
              <div className="history-head-actions">
                <button
                  className={className('icon-btn tiny history-star', historyFavOnly && 'only')}
                  title={historyFavOnly ? '显示全部历史' : '只看收藏的查询'}
                  onClick={() => setHistoryFavOnly((value) => !value)}
                >
                  <Star size={12} fill={historyFavOnly ? 'currentColor' : 'none'} />
                </button>
                <button
                  className="icon-btn tiny"
                  title="清空全部历史"
                  onClick={() => void clearHistory()}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            <div className="history-search">
              <Search size={11} />
              <input
                value={historyFilter}
                placeholder="搜索 SQL 或连接名…"
                onChange={(event) => setHistoryFilter(event.target.value)}
                spellCheck={false}
              />
            </div>
            <div className="history-filters">
              <button
                className={className('filter-chip', historyConnOnly && 'active')}
                onClick={() => setHistoryConnOnly((value) => !value)}
                title="只看当前连接的查询"
              >
                当前连接
              </button>
              <button
                className={className('filter-chip', historyFailedOnly && 'active')}
                onClick={() => setHistoryFailedOnly((value) => !value)}
                title="只看执行失败的查询"
              >
                只看失败
              </button>
              <select
                value={historySlow}
                onChange={(event) => setHistorySlow(event.target.value as 'all' | '500' | '2000')}
                title="按耗时筛选"
              >
                <option value="all">耗时不限</option>
                <option value="500">&gt; 500ms</option>
                <option value="2000">&gt; 2s</option>
              </select>
            </div>
            <div className="history-list">
              {filteredHistory.length === 0 && (
                <div className="side-empty">{history.length ? '没有匹配的历史记录' : '还没有执行记录'}</div>
              )}
              {filteredHistory.map((item) => (
                <div
                  key={item.id}
                  className={className('history-item', item.error && 'failed', item.favorite && 'favorite')}
                >
                  <button
                    className="history-open"
                    onClick={() => setText(item.sql)}
                    title={item.sql}
                  >
                    <span className="history-sql mono">{item.sql.replace(/\s+/g, ' ').slice(0, 90)}</span>
                    <span className="history-meta">
                      {new Date(item.executedAt).toLocaleString('zh-CN', {
                        hour12: false,
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                      {item.elapsedMs !== undefined ? ` · ${item.elapsedMs}ms` : ''}
                      {item.rowCount !== undefined ? ` · ${item.rowCount} 行` : ''}
                      {item.error ? ' · 失败' : ''}
                      {item.connectionName ? ` · ${item.connectionName}` : ''}
                    </span>
                  </button>
                  <div className="history-actions">
                    <button
                      className="icon-btn tiny"
                      title="填入并执行该查询"
                      onClick={() => {
                        setText(item.sql);
                        void run(false, item.sql);
                      }}
                    >
                      <Play size={11} />
                    </button>
                    <button
                      className="icon-btn tiny history-star"
                      title={item.favorite ? '取消收藏' : '收藏该查询'}
                      onClick={() => void toggleFavorite(item)}
                    >
                      <Star size={11} fill={item.favorite ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      className="icon-btn tiny"
                      title="删除该记录"
                      onClick={() => void removeHistory(item.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </aside>
        )}

        {templateOpen && (
          <aside className="history-panel template-panel" data-testid="template-panel">
            <div className="history-head">
              <span>SQL 模板</span>
              <button className="icon-btn tiny" title="关闭" onClick={() => setTemplateOpen(false)}>
                <X size={12} />
              </button>
            </div>
            <div className="template-controls">
              <label>
                表
                <select
                  value={templateTable}
                  onChange={(event) => {
                    const value = event.target.value;
                    setTemplateTable(value);
                    setTemplateColumn('');
                    if (value) void ensureColumns(value);
                  }}
                >
                  <option value="">选择表…</option>
                  {tables.slice(0, 300).map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                字段
                <select value={templateColumn} onChange={(event) => setTemplateColumn(event.target.value)}>
                  <option value="">首列</option>
                  {templateColumns.map((column) => (
                    <option key={column.name} value={column.name}>
                      {column.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="template-list">
              {!templateTable && <div className="side-empty">当前 Schema 没有可用的表</div>}
              {templates.map((template) => (
                <button
                  key={template.key}
                  className="template-item"
                  onClick={() => {
                    setText(template.sql);
                    notify('success', `已填入模板：${template.label}`);
                  }}
                  title={template.sql}
                >
                  <span className="template-label">{template.label}</span>
                  {template.hint && <span className="template-hint">{template.hint}</span>}
                  <code>{template.sql.replace(/\s+/g, ' ').slice(0, 80)}</code>
                </button>
              ))}
            </div>
          </aside>
        )}

        {snippetOpen && (
          <aside className="history-panel snippet-panel" data-testid="snippet-panel">
            <div className="history-head">
              <span>SQL 片段 · {snippets.length}</span>
              <button className="icon-btn tiny" title="关闭" onClick={() => setSnippetOpen(false)}>
                <X size={12} />
              </button>
            </div>
            <div className="snippet-save">
              <input
                value={snippetName}
                placeholder="给当前 SQL 起个名字…"
                onChange={(event) => setSnippetName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') saveCurrentSnippet();
                }}
                spellCheck={false}
              />
              <button
                className="btn primary small"
                disabled={!snippetName.trim() || !text.trim()}
                onClick={saveCurrentSnippet}
              >
                <Save size={12} /> 保存
              </button>
            </div>
            <div className="snippet-list">
              {!snippets.length && <div className="side-empty">还没有保存的片段</div>}
              {snippets.map((snippet) => (
                <div className="snippet-item" key={snippet.id}>
                  <button
                    className="snippet-open"
                    onClick={() => setText(snippet.sql)}
                    title={snippet.sql}
                  >
                    <span className="snippet-name">{snippet.name}</span>
                    <code>{snippet.sql.replace(/\s+/g, ' ').slice(0, 90)}</code>
                  </button>
                  <button
                    className="icon-btn tiny"
                    title="删除片段"
                    onClick={() => setSnippets(deleteSnippet(snippet.id))}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
