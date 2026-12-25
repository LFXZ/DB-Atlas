import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Database,
  X,
  Send,
  Square,
  Trash2,
  Settings,
  Sparkles,
  Table2,
  Code2,
  Loader2,
  AlertTriangle,
  Play
} from 'lucide-react';
import { dbMeta, type AiQueryResult, type TableInfo } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { className, formatNumber } from '../lib/format';

const TABLE_PROMPTS = [
  '解释这张表的业务含义与字段设计',
  '每个字段分别是什么意思？有哪些注意事项？',
  '这张表和哪些表有关联？JOIN 路径是什么？',
  '基于这张表生成 3 个常用查询 SQL'
];

const SCHEMA_PROMPTS = [
  '帮我梳理这个数据库的整体结构',
  '这些表之间的核心业务关系是什么？',
  '找出可能存在的数据质量问题',
  '生成一个跨表分析的 SQL 示例'
];

const SQL_PROMPTS = [
  '统计每个分类下的商品数量',
  '查询最近 30 天销售额最高的 10 个客户',
  '找出下单次数超过 3 次的用户',
  '计算每个供应商供货商品的平均价格'
];

function extractSql(content: string): string | null {
  const match = /```sql\s*([\s\S]*?)```/i.exec(content);
  return match ? match[1].trim() : null;
}

const MAX_CONTEXT_TABLES = 40;
const FALLBACK_CONTEXT_TABLES = 100;

function promptTokens(prompt: string): string[] {
  const tokens = new Set<string>();
  const lower = prompt.toLowerCase();
  for (const word of lower.split(/[^a-z0-9_]+/)) {
    if (word.length >= 2) tokens.add(word);
  }
  for (const run of lower.match(/[\u4e00-\u9fa5]+/g) || []) {
    if (run.length === 1) continue;
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }
  return [...tokens].slice(0, 48);
}

/**
 * 几十万张表时不可能把全部表塞进提示词。按问题关键词给表名 / 中文名 / 备注打分，
 * 只保留当前表与最相关的若干张，回答依然能引用真实结构。
 */
function selectContextTables(
  tables: TableInfo[],
  prompt: string,
  currentTable?: string
): { selected: TableInfo[]; tokens: string[] } {
  const tokens = promptTokens(prompt);
  const selected = new Map<string, TableInfo>();
  const current = currentTable ? tables.find((table) => table.name === currentTable) : undefined;
  if (current) selected.set(current.name, current);

  if (tokens.length) {
    const ranked: { table: TableInfo; score: number }[] = [];
    for (const table of tables) {
      if (table.name === currentTable) continue;
      const haystack = `${table.name} ${table.displayName || ''} ${table.comment || ''}`.toLowerCase();
      let score = 0;
      for (const token of tokens) {
        if (haystack.includes(token)) score += token.length;
      }
      if (score > 0) ranked.push({ table, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    for (const item of ranked.slice(0, MAX_CONTEXT_TABLES)) {
      selected.set(item.table.name, item.table);
    }
  }

  if (selected.size <= (current ? 1 : 0)) {
    for (const table of tables) {
      if (selected.size >= FALLBACK_CONTEXT_TABLES) break;
      selected.set(table.name, table);
    }
  }
  return { selected: [...selected.values()], tokens };
}

export default function AIPanel() {
  const session = useAppStore((s) => s.session);
  const settings = useAppStore((s) => s.settings);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const tables = useAppStore((s) => s.tables);
  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const schemaFks = useAppStore((s) => s.schemaFks);
  const messages = useAppStore((s) => s.aiMessages);
  const aiBusy = useAppStore((s) => s.aiBusy);
  const sendAi = useAppStore((s) => s.sendAi);
  const stopAi = useAppStore((s) => s.stopAi);
  const clearAi = useAppStore((s) => s.clearAi);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const setDialog = useAppStore((s) => s.setDialog);
  const setPendingSql = useAppStore((s) => s.setPendingSql);
  const openQuery = useAppStore((s) => s.openQuery);
  const aiSqlMode = useAppStore((s) => s.aiSqlMode);
  const setAiSqlMode = useAppStore((s) => s.setAiSqlMode);
  const notify = useAppStore((s) => s.notify);

  const [draft, setDraft] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [aiRuns, setAiRuns] = useState<
    Record<string, { running: boolean; error?: string; result?: AiQueryResult; sql?: string }>
  >({});
  const [confirmRun, setConfirmRun] = useState<{ messageId: string; sql: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeTab = tabs.find((t) => t.id === activeTabId);
  const table = activeTab?.kind === 'table' ? activeTab.table : undefined;

  const scrollToBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages.length, messages[messages.length - 1]?.content]);

  const buildContext = async (sqlOnly = false, prompt = ''): Promise<string> => {
    if (!session) return '';
    const meta = dbMeta(session.type);
    const parts: string[] = [];
    if (sqlOnly) {
      parts.push(
        '当前处于「自然语言转 SQL」模式：请根据用户需求生成可在当前数据库直接执行的 SQL，只输出一个 ```sql 代码块，不要附加解释或多余文字。'
      );
    }
    parts.push(`连接：${session.name}`);
    parts.push(`数据库类型：${meta.label}（${session.serverVersion}）`);
    parts.push(`当前模式/库：${activeSchema}`);
    const { selected, tokens } = selectContextTables(tables, prompt, table);
    parts.push(
      `对象列表（共 ${tables.length} 个，按问题筛出 ${selected.length} 个${
        tokens.length ? '' : '（未识别关键词，列出优先项）'
      }）：${selected
        .map(
          (t) =>
            t.name +
            (t.displayName ? `（${t.displayName}）` : '') +
            (t.kind === 'view' ? '（视图）' : t.kind === 'collection' ? '（集合）' : '')
        )
        .join('、')}${
        selected.length < tables.length ? ` …其余 ${tables.length - selected.length} 个未展开` : ''
      }`
    );
    if (table) {
      parts.push(`当前查看的表：${activeSchema}.${table}`);
      try {
        const [columns, ddl] = await Promise.all([
          window.dbx.listColumns(session.sessionId, activeSchema, table),
          window.dbx.getDDL(session.sessionId, activeSchema, table).catch(() => '')
        ]);
        parts.push(
          '字段：\n' +
            columns
              .map(
                (c) =>
                  `- ${c.name} ${c.dataType}${c.nullable ? ' NULL' : ' NOT NULL'}${c.primaryKey ? ' PK' : ''}${
                    c.comment ? ' // ' + c.comment : ''
                  }`
              )
              .join('\n')
        );
        if (ddl) parts.push('DDL：\n```sql\n' + ddl.slice(0, 6000) + '\n```');
        const samples = await window.dbx
          .preview(session.sessionId, activeSchema, table, 1, 3)
          .catch(() => null);
        if (samples && samples.rows.length) {
          const clip = (value: unknown) => {
            const text = value === null ? 'NULL' : String(value);
            return text.length > 120 ? text.slice(0, 117) + '…' : text;
          };
          parts.push(
            '样例行（最多 3 行）：\n' +
              samples.columns.join(' | ') +
              '\n' +
              samples.rows.map((row) => row.map(clip).join(' | ')).join('\n')
          );
        }
      } catch {
        // ignore context failures
      }
      const related = schemaFks.filter((fk) => fk.fromTable === table || fk.toTable === table);
      if (related.length) {
        parts.push(
          '外键关系：\n' +
            related
              .map(
                (fk) =>
                  `- ${fk.fromTable}(${fk.fromColumns.join(',')}) → ${fk.toTable}(${fk.toColumns.join(',')})`
              )
              .join('\n')
        );
      }
    }
    const others = schemaFks.filter((fk) => fk.fromTable !== table && fk.toTable !== table).slice(0, 30);
    if (others.length) {
      parts.push(
        '其他外键：\n' +
          others
            .map((fk) => `- ${fk.fromTable}(${fk.fromColumns.join(',')}) → ${fk.toTable}(${fk.toColumns.join(',')})`)
            .join('\n')
      );
    }
    return parts.join('\n').slice(0, 15000);
  };

  const send = async (prompt?: string) => {
    const content = (prompt || draft).trim();
    if (!content || aiBusy || preparing) return;
    setDraft('');
    setPreparing(true);
    try {
      const context = await buildContext(aiSqlMode, content);
      await sendAi(content, context);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setPreparing(false);
    }
  };

  const insertSql = (sql: string) => {
    setPendingSql(sql);
    openQuery();
    notify('success', 'SQL 已插入工作台');
  };

  const executeSql = (sql: string) => {
    setPendingSql(sql, true);
    openQuery();
    notify('success', '正在 SQL 工作台执行');
  };

  const canAiRun = Boolean(
    session &&
      ['mysql', 'mariadb', 'postgres', 'sqlserver', 'oracle', 'sqlite', 'snowflake'].includes(
        session.type
      )
  );

  const requestRun = (messageId: string, sql: string) => {
    if (!session || aiBusy || preparing || aiRuns[messageId]?.running) return;
    setConfirmRun({ messageId, sql });
  };

  const runReadonly = async () => {
    if (!confirmRun || !session) return;
    const { messageId, sql } = confirmRun;
    setConfirmRun(null);
    setAiRuns((prev) => ({ ...prev, [messageId]: { running: true, sql } }));
    try {
      const result = await window.dbx.aiQuery(session.sessionId, {
        sql,
        maxRows: 50,
        timeoutMs: 20000
      });
      setAiRuns((prev) => ({ ...prev, [messageId]: { running: false, result, sql } }));
      const clip = (value: unknown) => {
        const text = value === null ? 'NULL' : String(value);
        return text.length > 120 ? text.slice(0, 117) + '…' : text;
      };
      const tableText =
        result.columns.join(' | ') +
        '\n' +
        result.rows.map((row) => row.map(clip).join(' | ')).join('\n');
      const visible = `已只读执行 AI 生成的查询（${result.rowCount} 行${
        result.truncated ? `，仅展示前 ${result.rows.length} 行` : ''
      }，${result.elapsedMs}ms），请解读结果。`;
      const context =
        (await buildContext(false, visible)) +
        `\n\n## AI 只读查询结果\nSQL：\n\`\`\`sql\n${sql}\n\`\`\`\n列：${result.columns.join(
          ', '
        )}\n前 ${result.rows.length} 行：\n${tableText}`;
      await sendAi(visible, context);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAiRuns((prev) => ({ ...prev, [messageId]: { running: false, error: message, sql } }));
      notify('error', message);
    }
  };

  const prompts = aiSqlMode ? SQL_PROMPTS : table ? TABLE_PROMPTS : SCHEMA_PROMPTS;
  const busy = aiBusy || preparing;

  return (
    <aside className="ai-panel" data-testid="ai-panel">
      <header className="ai-head">
        <div className="ai-title">
          <span className="ai-orb">
            <Sparkles size={14} />
          </span>
          <span>AI 数据库助手</span>
        </div>
        <div className="ai-head-actions">
          <button className="icon-btn tiny" title="清空对话" onClick={clearAi}>
            <Trash2 size={13} />
          </button>
          <button className="icon-btn tiny" title="AI 设置" onClick={() => setDialog('settings')}>
            <Settings size={13} />
          </button>
          <button className="icon-btn tiny" title="关闭" onClick={() => toggleAi(false)}>
            <X size={14} />
          </button>
        </div>
      </header>

      <div className="ai-context">
        {table ? <Table2 size={12} /> : <Database size={12} />}
        <span>{table ? `${activeSchema}.${table}` : `${activeSchema} · ${tables.length} 个对象`}</span>
        <span className={className('ai-context-tag', aiSqlMode && 'sql')}>
          {aiSqlMode ? 'SQL 模式 · 一键执行' : '已读取 Schema'}
        </span>
      </div>

      {!settings?.ai.hasApiKey && (
        <div className="ai-warning">
          <AlertTriangle size={14} />
          <div>
            <b>尚未配置 AI API Key</b>
            <span>填写兼容 OpenAI 协议的接口地址、模型和 Key 即可使用。</span>
          </div>
          <button className="btn small" onClick={() => setDialog('settings')}>
            去配置
          </button>
        </div>
      )}

      <div className="ai-messages" ref={listRef}>
        {messages.length === 0 && (
          <div className="ai-empty">
            <div className="ai-empty-icon">
              <Sparkles size={22} />
            </div>
            <h3>让数据库自己开口解释</h3>
            <p>我会基于当前连接的真实表结构和外键关系回答，不会凭空编造字段。</p>
            <div className="ai-prompts">
              {prompts.map((prompt) => (
                <button key={prompt} className="ai-prompt" onClick={() => void send(prompt)} disabled={busy}>
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => {
          if (message.role === 'user') {
            return (
              <div className="ai-msg user" key={message.id}>
                <div className="ai-bubble">{message.content}</div>
              </div>
            );
          }
          const sql = extractSql(message.content);
          const run = aiRuns[message.id];
          return (
            <div className={`ai-msg assistant${message.error ? ' error' : ''}`} key={message.id}>
              <div className="ai-role">
                <Sparkles size={11} /> DB Atlas
              </div>
              <div className="md">
                {message.content ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
                ) : (
                  <span className="thinking">
                    <Loader2 size={13} className="spin" /> 正在分析结构…
                  </span>
                )}
                {message.streaming && message.content && <span className="cursor-blink" />}
              </div>
              {sql && !message.streaming && (
                <div className="ai-sql-actions">
                  <button className="ai-sql-btn" onClick={() => insertSql(sql)}>
                    <Code2 size={12} /> 插入工作台
                  </button>
                  <button className="ai-sql-btn primary" onClick={() => executeSql(sql)}>
                    <Play size={12} /> 一键执行
                  </button>
                  {canAiRun && (
                    <button
                      className="ai-sql-btn"
                      onClick={() => requestRun(message.id, sql)}
                      disabled={busy || run?.running}
                      title="确认后只读执行，并把结果回填给 AI 继续解读"
                    >
                      {run?.running ? (
                        <Loader2 size={12} className="spin" />
                      ) : (
                        <Play size={12} />
                      )}
                      只读执行并解释
                    </button>
                  )}
                </div>
              )}
              {run && !run.running && (run.result || run.error) && (
                <div className="ai-run-result">
                  {run.error ? (
                    <div className="ai-run-error">
                      <AlertTriangle size={12} /> {run.error}
                    </div>
                  ) : run.result ? (
                    <>
                      <div className="ai-run-meta">
                        只读结果 · {run.result.rowCount} 行 · {run.result.elapsedMs}ms
                        {run.result.truncated ? ` · 仅展示前 ${run.result.rows.length} 行` : ''}
                      </div>
                      <div className="ai-run-table">
                        <table>
                          <thead>
                            <tr>
                              {run.result.columns.map((column) => (
                                <th key={column}>{column}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {run.result.rows.map((row, rowIndex) => (
                              <tr key={rowIndex}>
                                {row.map((cell, cellIndex) => (
                                  <td key={cellIndex}>
                                    {cell === null ? (
                                      <span className="null">NULL</span>
                                    ) : (
                                      String(cell)
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {confirmRun && (
        <div className="ai-run-confirm">
          <div className="ai-run-confirm-head">
            <AlertTriangle size={13} />
            将只读执行以下 SQL（最多 50 行 / 20 秒），不会执行任何写操作
          </div>
          <pre>{confirmRun.sql}</pre>
          <div className="ai-run-confirm-actions">
            <button className="btn primary small" onClick={() => void runReadonly()}>
              确认执行
            </button>
            <button className="btn small" onClick={() => setConfirmRun(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      <div className="ai-input">
        <textarea
          value={draft}
          rows={2}
          placeholder={
            aiSqlMode
              ? '描述你想查询的数据，例如：统计每个分类的商品数量…'
              : table
                ? `询问关于 ${table} 的问题…`
                : '询问这个数据库的结构、关系或生成 SQL…'
          }
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          spellCheck={false}
        />
        <div className="ai-input-row">
          <button
            className={className('ai-sql-toggle', aiSqlMode && 'active')}
            data-testid="ai-sql-mode"
            title="开启后 AI 只返回可执行的 SQL，可一键执行"
            onClick={() => setAiSqlMode(!aiSqlMode)}
          >
            SQL 模式
          </button>
          <span className="ai-model">{settings?.ai.model || '未配置模型'}</span>
          {aiBusy ? (
            <button className="btn small" onClick={stopAi}>
              <Square size={12} /> 停止
            </button>
          ) : (
            <button className="btn primary small" onClick={() => void send()} disabled={!draft.trim() || preparing}>
              {preparing ? <Loader2 size={12} className="spin" /> : <Send size={12} />} 发送
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
