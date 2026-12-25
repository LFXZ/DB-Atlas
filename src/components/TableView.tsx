import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowRight,
  BookOpen,
  Copy,
  Database,
  FileDown,
  FileText,
  GitFork,
  History,
  KeyRound,
  Link2,
  ListFilter,
  RefreshCw,
  Sparkles,
  Table2,
  Loader2,
  Download,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import type {
  CellValue,
  ColumnFilter,
  ColumnInfo,
  DataSet,
  DbType,
  ForeignKeyInfo,
  IndexInfo,
  SortSpec,
  TableExportProgress
} from '../../shared/types';
import { dbMeta } from '../../shared/types';
import { useAppStore, type Tab, type TableMode } from '../store/useAppStore';
import { className, formatNumber, quoteIdentifier, tableHue } from '../lib/format';
import { downloadCsv, downloadText } from '../lib/csv';
import DataGrid from './DataGrid';
import ImportDialog from './ImportDialog';
import FilterBuilderDialog from './FilterBuilderDialog';
import { clearSnapshot, loadSnapshot, saveSnapshot, type SchemaSnapshot } from '../lib/snapshots';
import { diffLines, diffSummary } from '../lib/diff';
import { convertDdl, DDL_TARGETS, type DdlTarget } from '../lib/ddlConvert';
import { tableReportHtml, tableReportMarkdown } from '../lib/report';
import { unlockAchievement } from '../lib/achievements';

const MODES: { key: TableMode; label: string }[] = [
  { key: 'data', label: '数据' },
  { key: 'structure', label: '结构' },
  { key: 'relations', label: '关联' },
  { key: 'indexes', label: '索引' }
];

export default function TableView({ tab }: { tab: Tab }) {
  const session = useAppStore((s) => s.session);
  const settings = useAppStore((s) => s.settings);
  const setTabMode = useAppStore((s) => s.setTabMode);
  const openEr = useAppStore((s) => s.openEr);
  const openTable = useAppStore((s) => s.openTable);
  const openQuery = useAppStore((s) => s.openQuery);
  const setPendingExplain = useAppStore((s) => s.setPendingExplain);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const schemaFks = useAppStore((s) => s.schemaFks);
  const dictionary = useAppStore((s) => s.dictionary);
  const notify = useAppStore((s) => s.notify);

  const mode = tab.mode || 'data';
  const schema = tab.schema || '';
  const table = tab.table || '';
  const tableInfo = useAppStore((s) => s.tables.find((item) => item.name === table));

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(settings?.general.pageSize || 100);
  const [data, setData] = useState<DataSet | null>(null);
  const [columns, setColumns] = useState<ColumnInfo[]>([]);
  const [indexes, setIndexes] = useState<IndexInfo[]>([]);
  const [ddl, setDdl] = useState('');
  const [suggestions, setSuggestions] = useState<ForeignKeyInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [sort, setSort] = useState<SortSpec | null>(null);
  const [filters, setFilters] = useState<ColumnFilter[]>(tab.filters || []);
  const [debouncedFilters, setDebouncedFilters] = useState<ColumnFilter[]>(tab.filters || []);
  const [dataColumns, setDataColumns] = useState<ColumnInfo[]>([]);
  const [insertOpen, setInsertOpen] = useState(false);
  const [insertValues, setInsertValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<TableExportProgress | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [filterBuilderOpen, setFilterBuilderOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<SchemaSnapshot | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [ddlTarget, setDdlTarget] = useState<DdlTarget>('postgres');
  const [autoRefresh, setAutoRefresh] = useState(0);
  const [undo, setUndo] = useState<{
    schema: string;
    table: string;
    rows: Record<string, CellValue>[];
  } | null>(null);
  const filtersKey = JSON.stringify(tab.filters || []);

  useEffect(() => {
    if (settings?.general.pageSize) setPageSize(settings.general.pageSize);
  }, [settings?.general.pageSize]);

  useEffect(() => {
    setPage(1);
    setSort(null);
    setFilters(tab.filters || []);
    setDebouncedFilters(tab.filters || []);
    setInsertOpen(false);
    setUndo(null);
  }, [table, schema]);

  // 同一张表通过外键再次打开时，沿用新的筛选条件。
  useEffect(() => {
    const next = JSON.parse(filtersKey) as ColumnFilter[];
    setFilters(next);
    setDebouncedFilters(next);
  }, [filtersKey]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedFilters(filters), 260);
    return () => clearTimeout(timer);
  }, [filters]);

  useEffect(() => {
    if (!session || mode !== 'data') return;
    let cancelled = false;
    window.dbx
      .listColumns(session.sessionId, schema, table)
      .then((cols) => {
        if (!cancelled) setDataColumns(cols);
      })
      .catch(() => {
        if (!cancelled) setDataColumns([]);
      });
    return () => {
      cancelled = true;
    };
  }, [session, schema, table, mode, refreshToken, dictionary?.importedAt]);

  useEffect(() => {
    return window.dbx.onExportProgress((progress) => setExportProgress(progress));
  }, []);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setError(null);
    if (mode === 'data') {
      setLoading(true);
      window.dbx
        .preview(session.sessionId, schema, table, page, pageSize, {
          sort,
          filters: debouncedFilters
        })
        .then((result) => {
          if (!cancelled) setData(result);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else if (mode === 'structure') {
      setLoading(true);
      Promise.all([
        window.dbx.listColumns(session.sessionId, schema, table),
        window.dbx.getDDL(session.sessionId, schema, table).catch(() => '')
      ])
        .then(([cols, ddlText]) => {
          if (cancelled) return;
          setColumns(cols);
          setDdl(ddlText);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else if (mode === 'indexes') {
      setLoading(true);
      window.dbx
        .listIndexes(session.sessionId, schema, table)
        .then((list) => {
          if (!cancelled) setIndexes(list);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [
    session,
    schema,
    table,
    mode,
    page,
    pageSize,
    refreshToken,
    dictionary?.importedAt,
    sort,
    debouncedFilters
  ]);

  const reload = () => setRefreshToken((v) => v + 1);

  useEffect(() => {
    if (mode !== 'data' || !session || !autoRefresh) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      setRefreshToken((value) => value + 1);
    }, autoRefresh * 1000);
    return () => clearInterval(timer);
  }, [mode, session, autoRefresh]);

  useEffect(() => {
    if (mode !== 'relations' || !session) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    window.dbx
      .relationSuggestions(session.sessionId, schema, table)
      .then((list) => {
        if (!cancelled) setSuggestions(list);
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, session, schema, table, refreshToken, dictionary?.importedAt]);

  const copy = useCallback(
    (text: string) => {
      void navigator.clipboard.writeText(text);
      notify('success', '已复制到剪贴板');
    },
    [notify]
  );

  const exportColumnsCsv = () => {
    if (!columns.length) {
      notify('info', '还没有可导出的字段');
      return;
    }
    const header = ['字段', '类型', '可空', '键', '默认值', '说明', '必填', '枚举', '标签'];
    const rows = columns.map((col) => [
      col.name,
      col.dataType,
      col.required ? '必填' : col.nullable ? '是' : '否',
      col.primaryKey ? (col.pkFromDictionary ? 'PK(字典)' : 'PK') : '',
      col.defaultValue ?? '',
      col.displayName || col.comment || '',
      col.required ? '是' : '',
      col.enumValues || '',
      col.tag || ''
    ]);
    downloadCsv(`${table}-columns`, header, rows);
    notify('success', `已导出 ${rows.length} 个字段`);
  };

  const pkColumns = useMemo(
    () => dataColumns.filter((column) => column.primaryKey).map((column) => column.name),
    [dataColumns]
  );
  const writableColumns = useMemo(
    () => dataColumns.filter((column) => !/auto_increment|identity/i.test(column.extra || '')),
    [dataColumns]
  );
  const rowKey = useCallback(
    (rowIndex: number) => {
      if (!data) return null;
      const row = data.rows[rowIndex];
      if (!row) return null;
      const key: Record<string, CellValue> = {};
      for (const pk of pkColumns) {
        const index = data.columns.findIndex((column) => column.toLowerCase() === pk.toLowerCase());
        if (index < 0) return null;
        key[pk] = row[index];
      }
      return key;
    },
    [data, pkColumns]
  );
  const canEdit = Boolean(
    session &&
      data &&
      !session.readOnly &&
      tableInfo?.kind !== 'view' &&
      pkColumns.length > 0 &&
      dbMeta(session.type).family === 'relational'
  );
  const editDisabledReason = session?.readOnly
    ? '当前连接为只读模式，已禁用写操作'
    : tableInfo?.kind === 'view'
      ? '视图不支持直接编辑'
      : !session || dbMeta(session.type).family !== 'relational'
        ? '当前数据库类型不支持在线编辑'
        : pkColumns.length === 0
          ? '该表没有主键，无法安全定位行'
          : undefined;

  const fkMap = useMemo(() => {
    const map = new Map<string, { table: string; column: string }>();
    for (const fk of schemaFks) {
      if (fk.fromTable !== table || fk.fromColumns.length !== 1 || fk.toColumns.length !== 1) continue;
      map.set(fk.fromColumns[0].toLowerCase(), { table: fk.toTable, column: fk.toColumns[0] });
    }
    return map;
  }, [schemaFks, table]);

  useEffect(() => {
    setSnapshot(loadSnapshot(session?.connectionId || 'local', schema, table));
    setDiffOpen(false);
  }, [session?.connectionId, schema, table]);

  const convertedDdl = useMemo(
    () => (ddl ? convertDdl(ddl, ddlTarget) : ''),
    [ddl, ddlTarget]
  );

  const snapshotDiff = useMemo(
    () => (snapshot ? diffLines(snapshot.ddl, ddl) : []),
    [snapshot, ddl]
  );
  const snapshotSummary = useMemo(() => diffSummary(snapshotDiff), [snapshotDiff]);

  const indexSuggestions = useMemo(() => {
    const suggestions: {
      kind: 'duplicate' | 'missing';
      title: string;
      detail: string;
      sql?: string;
    }[] = [];
    const quote = (name: string) => quoteIdentifier(name, (session?.type || 'sqlite') as DbType);
    const seen = new Map<string, string>();
    for (const index of indexes) {
      if (index.primary) continue;
      const signature = index.columns.map((column) => column.toLowerCase()).join(',');
      if (!signature) continue;
      const existing = seen.get(signature);
      if (existing) {
        suggestions.push({
          kind: 'duplicate',
          title: `重复索引：${index.name}`,
          detail: `与 ${existing} 的列组合相同，可考虑删除其中一个以减少写入开销。`
        });
      } else {
        seen.set(signature, index.name);
      }
    }
    for (const fk of schemaFks) {
      if (fk.fromTable !== table) continue;
      const columns = fk.fromColumns;
      if (!columns.length) continue;
      const signature = columns.map((column) => column.toLowerCase());
      const covered = indexes.some((index) =>
        signature.every((column, position) => (index.columns[position] || '').toLowerCase() === column)
      );
      if (covered) continue;
      const name = `${table}_${columns.join('_')}_idx`;
      suggestions.push({
        kind: 'missing',
        title: `外键缺索引：${fk.name}`,
        detail: `字段 ${columns.join(', ')} 上没有可用索引，关联查询与删除检查可能变慢。`,
        sql: `CREATE INDEX ${quote(name)} ON ${quote(table)} (${columns.map(quote).join(', ')});`
      });
    }
    return suggestions;
  }, [indexes, schemaFks, table, session?.type]);

  const saveCurrentSnapshot = () => {
    if (!ddl) {
      notify('info', '当前表没有可保存的建表语句');
      return;
    }
    setSnapshot(saveSnapshot(session?.connectionId || 'local', schema, table, ddl));
    notify('success', '结构快照已保存，可修改结构后回来对比');
    const achievement = unlockAchievement('snapshot-keeper');
    if (achievement) notify('success', `成就解锁：${achievement.title}`);
  };

  const clearCurrentSnapshot = () => {
    clearSnapshot(session?.connectionId || 'local', schema, table);
    setSnapshot(null);
    setDiffOpen(false);
    notify('info', '已清除该表的结构快照');
  };

  const exportDictionary = (format: 'md' | 'html') => {
    if (!columns.length) {
      notify('info', '当前表没有可导出的字段');
      return;
    }
    const input = { schema, table, comment: tableInfo?.comment, columns };
    const content = format === 'md' ? tableReportMarkdown(input) : tableReportHtml(input);
    downloadText(
      `${table}-dictionary.${format}`,
      content,
      format === 'md' ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8'
    );
    notify('success', `已导出数据字典（${format.toUpperCase()}）`);
  };

  const fkLinks = useMemo(
    () =>
      [...fkMap.entries()].map(([column, link]) => ({
        column,
        table: link.table,
        toColumn: link.column
      })),
    [fkMap]
  );

  const handleCellClick = (rowIndex: number, column: string, value: CellValue): boolean => {
    const link = fkMap.get(column.toLowerCase());
    if (!link || value === null || value === undefined) return false;
    openTable(schema, link.table, 'data', [{ column: link.column, op: 'eq', value }]);
    notify('info', `已跳转 ${link.table} 并筛选 ${link.column} = ${value}`);
    return true;
  };

  const handleEditCell = async (rowIndex: number, column: string, value: CellValue) => {
    if (!session) return;
    const key = rowKey(rowIndex);
    if (!key) {
      notify('error', '无法定位该行，请刷新后重试');
      return;
    }
    if (settings?.general.confirmWrites) {
      const text = value === null ? 'NULL' : String(value);
      if (!window.confirm(`确认将 ${column} 更新为「${text}」吗？`)) return;
    }
    try {
      const result = await window.dbx.updateCell(session.sessionId, {
        schema,
        table,
        column,
        value,
        key
      });
      notify('success', result.message);
      reload();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteRow = async (rowIndex: number) => {
    if (!session) return;
    const key = rowKey(rowIndex);
    if (!key) {
      notify('error', '无法定位该行，请刷新后重试');
      return;
    }
    try {
      const result = await window.dbx.deleteRow(session.sessionId, { schema, table, key });
      notify('success', result.message);
      reload();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteRows = async (rowIndices: number[]) => {
    if (!session || !data || !rowIndices.length) return;
    const removed: Record<string, CellValue>[] = [];
    let failed = 0;
    for (const rowIndex of rowIndices) {
      const key = rowKey(rowIndex);
      const row = data.rows[rowIndex];
      if (!key || !row) {
        failed += 1;
        continue;
      }
      try {
        await window.dbx.deleteRow(session.sessionId, { schema, table, key });
        const record: Record<string, CellValue> = {};
        data.columns.forEach((column, index) => {
          record[column] = row[index] ?? null;
        });
        removed.push(record);
      } catch {
        failed += 1;
      }
    }
    if (removed.length) setUndo({ schema, table, rows: removed });
    if (failed) {
      notify('error', `已删除 ${removed.length} 行，${failed} 行删除失败`);
    } else {
      notify('success', `已删除 ${removed.length} 行，可使用“撤销删除”恢复`);
    }
    reload();
  };

  const handleCloneRows = async (rows: Record<string, CellValue>[]) => {
    if (!session || !rows.length) return;
    const allowed = new Set(writableColumns.map((column) => column.name.toLowerCase()));
    let inserted = 0;
    let failed = 0;
    for (const row of rows) {
      const values: Record<string, CellValue> = {};
      for (const [column, value] of Object.entries(row)) {
        if (allowed.has(column.toLowerCase())) values[column] = value;
      }
      try {
        await window.dbx.insertRow(session.sessionId, { schema, table, values });
        inserted += 1;
      } catch {
        failed += 1;
      }
    }
    if (failed) notify('error', `已克隆 ${inserted} 行，${failed} 行写入失败（可能主键冲突）`);
    else notify('success', `已克隆 ${inserted} 行`);
    reload();
  };

  const handleUpdateRows = async (rowIndices: number[], column: string, value: CellValue) => {
    if (!session || !rowIndices.length) return;
    if (pkColumns.some((pk) => pk.toLowerCase() === column.toLowerCase())) {
      notify('error', '主键列不支持批量修改');
      return;
    }
    const text = value === null ? 'NULL' : String(value);
    if (
      settings?.general.confirmWrites &&
      !window.confirm(`确认将 ${rowIndices.length} 行的 ${column} 更新为「${text}」吗？`)
    ) {
      return;
    }
    let updated = 0;
    let failed = 0;
    for (const rowIndex of rowIndices) {
      const key = rowKey(rowIndex);
      if (!key) {
        failed += 1;
        continue;
      }
      try {
        await window.dbx.updateCell(session.sessionId, { schema, table, column, value, key });
        updated += 1;
      } catch {
        failed += 1;
      }
    }
    if (failed) notify('error', `已更新 ${updated} 行，${failed} 行更新失败`);
    else notify('success', `已更新 ${updated} 行的 ${column}`);
    reload();
  };

  const undoDelete = async () => {
    if (!session || !undo) return;
    let restored = 0;
    let failed = 0;
    for (const row of undo.rows) {
      try {
        await window.dbx.insertRow(session.sessionId, {
          schema: undo.schema,
          table: undo.table,
          values: row
        });
        restored += 1;
      } catch {
        failed += 1;
      }
    }
    setUndo(null);
    if (failed) notify('error', `已恢复 ${restored} 行，${failed} 行恢复失败（可能主键冲突）`);
    else notify('success', `已恢复 ${restored} 行`);
    reload();
  };

  const submitInsert = async () => {
    if (!session) return;
    const values: Record<string, CellValue> = {};
    for (const column of writableColumns) {
      const raw = insertValues[column.name];
      if (raw === undefined || raw === '') continue;
      values[column.name] = raw;
    }
    if (!Object.keys(values).length) {
      notify('info', '请至少填写一个字段');
      return;
    }
    setSaving(true);
    try {
      const result = await window.dbx.insertRow(session.sessionId, { schema, table, values });
      notify('success', result.message);
      setInsertOpen(false);
      setInsertValues({});
      reload();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const exportAll = async () => {
    if (!session || exporting) return;
    setExporting(true);
    setExportProgress(null);
    try {
      const result = await window.dbx.exportTable(session.sessionId, schema, table, 'csv', {
        sort,
        filters: debouncedFilters
      });
      if (result) {
        notify(
          'success',
          `已导出 ${result.rows.toLocaleString()} 行到 ${result.path}`
        );
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  };

  const relations = useMemo(() => {
    const keyOf = (fk: ForeignKeyInfo) =>
      `${fk.fromTable}|${[...fk.fromColumns].sort().join(',')}|${fk.toTable}`;
    const known = new Set(schemaFks.map(keyOf));
    return [...schemaFks, ...suggestions.filter((item) => !known.has(keyOf(item)))];
  }, [schemaFks, suggestions]);
  const outgoing = relations.filter((fk) => fk.fromTable === table);
  const incoming = relations.filter((fk) => fk.toTable === table && fk.fromTable !== table);
  const suggestionCount = relations.filter((fk) => fk.source === 'inferred' || fk.source === 'dictionary').length;
  const hue = tableHue(table);
  const quoteStyle: 'backtick' | 'bracket' | 'double' =
    session?.type === 'mysql' || session?.type === 'mariadb'
      ? 'backtick'
      : session?.type === 'sqlserver'
        ? 'bracket'
        : 'double';
  const displayName =
    tableInfo?.displayName && tableInfo.displayName !== table ? tableInfo.displayName : undefined;

  return (
    <div className="view table-view" data-testid="table-view">
      <header className="view-header">
        <div className="view-title">
          <span
            className="view-avatar"
            style={{
              background: `linear-gradient(135deg, hsl(${hue} 70% 55% / .28), hsl(${hue} 70% 55% / .08))`,
              color: `hsl(${hue} 80% 72%)`
            }}
          >
            <Table2 size={18} />
          </span>
          <div className="view-heading">
            <h2>{displayName || table}</h2>
            <div className="view-meta">
              {displayName && <span className="meta-chip mono">{table}</span>}
              <span className="meta-chip">
                <Database size={11} /> {schema || 'main'}
              </span>
              <span className="meta-chip">
                {data?.total !== undefined ? `${formatNumber(data.total)} 行` : '数据表'}
              </span>
              {session?.readOnly && <span className="meta-chip readonly-chip">只读连接</span>}
              {tableInfo?.dictionary && (
                <span className="meta-chip dict-chip">
                  <BookOpen size={11} /> 字典
                </span>
              )}
            </div>
            {tableInfo?.comment && tableInfo.comment !== table && (
              <div className="table-comment">{tableInfo.comment}</div>
            )}
          </div>
        </div>
        <div className="view-actions">
          {mode === 'data' && (
            <>
              <button
                className={className('btn ghost small', filters.length > 0 && 'active')}
                data-testid="table-advanced-filter"
                onClick={() => setFilterBuilderOpen(true)}
                disabled={!dataColumns.length}
                title="组合多个 AND / OR 条件，支持区间与空值判断"
              >
                <ListFilter size={13} /> 高级筛选{filters.length ? ` (${filters.length})` : ''}
              </button>
              <select
                className="auto-refresh"
                value={autoRefresh}
                onChange={(event) => setAutoRefresh(Number(event.target.value))}
                title="按固定间隔自动刷新当前页数据"
              >
                <option value={0}>自动刷新：关闭</option>
                <option value={5}>每 5 秒</option>
                <option value={10}>每 10 秒</option>
                <option value={30}>每 30 秒</option>
              </select>
            </>
          )}
          <button className="btn ghost small" onClick={reload} title="刷新">
            <RefreshCw size={13} /> 刷新
          </button>
          <button className="btn ghost small" onClick={() => openEr(schema, table)} title="在 ER 图中聚焦该表">
            <GitFork size={13} /> ER 图
          </button>
          <button
            className="btn ghost small"
            data-testid="table-explain"
            onClick={() => {
              const quote = (name: string) => quoteIdentifier(name, (session?.type || 'sqlite') as DbType);
              setPendingExplain(`SELECT *\nFROM ${quote(schema)}.${quote(table)}`);
              openQuery();
            }}
            title="在 SQL 工作台查看该表的执行计划"
          >
            <Activity size={13} /> 执行计划
          </button>
          <button className="btn ghost small" onClick={() => toggleAi(true)} title="向 AI 提问">
            <Sparkles size={13} /> 问 AI
          </button>
          <button
            className="btn ghost small"
            data-testid="table-import"
            onClick={() => setImportOpen(true)}
            disabled={tableInfo?.kind === 'view'}
            title="从 CSV / JSON 导入数据"
          >
            <Upload size={13} /> 导入
          </button>
          <button
            className="btn ghost small"
            data-testid="table-export-all"
            onClick={() => void exportAll()}
            disabled={exporting}
            title="按当前筛选与排序，分页流式导出整张表为 CSV"
          >
            {exporting ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
            {exporting
              ? `导出中${exportProgress?.rows ? ` ${exportProgress.rows.toLocaleString()}` : ''}`
              : '导出全部'}
          </button>
        </div>
      </header>

      <div className="mode-pills">
        {MODES.map((item) => (
          <button
            key={item.key}
            data-testid={`mode-${item.key}`}
            className={className('mode-pill', mode === item.key && 'active')}
            onClick={() => setTabMode(tab.id, item.key)}
          >
            {item.label}
            {item.key === 'relations' && outgoing.length + incoming.length > 0 && (
              <span className="pill-count">{outgoing.length + incoming.length}</span>
            )}
          </button>
        ))}
        <div className="mode-spacer" />
        <button className="link-btn" onClick={() => copy(`${schema}.${table}`)}>
          <Copy size={12} /> 复制表名
        </button>
      </div>

      <div className="view-body">
        {mode === 'data' && (
          <>
            <DataGrid
              columns={data?.columns || []}
              rows={data?.rows || []}
              loading={loading}
              error={error}
              page={page}
              pageSize={pageSize}
              total={data?.total}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              emptyText="这张表还没有数据"
              exportName={`${table}-page-${page}`}
              tableName={table}
              sort={sort}
              onSortChange={(next) => {
                setSort(next);
                setPage(1);
              }}
              columnFilters={filters}
              onColumnFiltersChange={(next) => {
                setFilters(next);
                setPage(1);
              }}
              keyColumns={pkColumns}
              editDisabledReason={editDisabledReason}
              onEditCell={canEdit ? handleEditCell : undefined}
              onDeleteRow={canEdit ? handleDeleteRow : undefined}
              onInsertRow={
                canEdit
                  ? () => {
                      setInsertValues({});
                      setInsertOpen(true);
                    }
                  : undefined
              }
              onCellClick={handleCellClick}
              foreignKeys={fkLinks}
              onForeignKeyNavigate={(targetTable, toColumn, value) => {
                if (value === null || value === undefined) return;
                openTable(schema, targetTable, 'data', [{ column: toColumn, op: 'eq', value }]);
                notify('info', `已跳转 ${targetTable} 并筛选 ${toColumn} = ${value}`);
              }}
              selectionEnabled={Boolean(data)}
              onDeleteRows={canEdit ? handleDeleteRows : undefined}
              onCloneRows={canEdit ? handleCloneRows : undefined}
              onUpdateRows={canEdit ? handleUpdateRows : undefined}
              quoteStyle={quoteStyle}
              stateKey={`${session?.connectionId || 'local'}:${schema}.${table}`}
            />
            {undo && undo.table === table && undo.schema === schema && (
              <div className="undo-bar" data-testid="undo-bar">
                <span>已删除 {undo.rows.length} 行</span>
                <button className="link-btn" onClick={() => void undoDelete()}>
                  撤销删除
                </button>
                <button className="link-btn" onClick={() => setUndo(null)}>
                  忽略
                </button>
              </div>
            )}
            {(filters.length > 0 || sort) && (
              <div className="table-filter-bar">
                <span>
                  已应用 {filters.length} 个列筛选
                  {sort ? ` · 按 ${sort.column} ${sort.dir === 'asc' ? '升序' : '降序'}` : ''}
                </span>
                <button
                  className="link-btn"
                  onClick={() => {
                    setFilters([]);
                    setSort(null);
                    setPage(1);
                  }}
                >
                  清除筛选与排序
                </button>
              </div>
            )}
            {data?.elapsedMs !== undefined && (
              <div className="query-hint">
                查询耗时 {data.elapsedMs} ms{data.total === undefined ? ' · 行数统计不可用' : ''}
              </div>
            )}
          </>
        )}

        {mode === 'structure' && (
          <div className="structure-pane">
            {error && <div className="inline-error">{error}</div>}
            <div className="panel-card">
              <div className="panel-card-head">
                <span>字段定义</span>
                <div className="panel-card-actions">
                  <span className="muted">
                    {columns.length} 个字段
                    {columns.some((column) => column.dictionary)
                      ? ` · ${columns.filter((column) => column.dictionary).length} 个命中字典`
                      : ''}
                  </span>
                  <button
                    className="link-btn"
                    title="导出字段清单为 CSV（含说明与字典信息）"
                    onClick={exportColumnsCsv}
                  >
                    <Download size={12} /> 导出字段
                  </button>
                </div>
              </div>
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>字段</th>
                    <th>类型</th>
                    <th>可空</th>
                    <th>键</th>
                    <th>默认值</th>
                  </tr>
                </thead>
                <tbody>
                  {columns.map((col) => (
                    <tr key={col.name}>
                      <td className="mono col-name-cell">
                        <span className="col-name-line" title={[col.name, col.comment].filter(Boolean).join(' · ')}>
                          {col.primaryKey && <KeyRound size={11} className="col-pk" />} {col.name}
                          {col.dictionary && <span className="badge dict">字典</span>}
                        </span>
                        {(col.displayName || col.comment) && (
                          <span className="col-comment">
                            {col.displayName || col.comment}
                            {col.tag ? ` · ${col.tag}` : ''}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="type-chip">{col.dataType}</span>
                        {col.enumValues && (
                          <span className="col-enum" title={col.enumValues}>
                            {col.enumValues}
                          </span>
                        )}
                      </td>
                      <td>
                        {col.required ? (
                          <span className="badge dict">必填</span>
                        ) : col.nullable ? (
                          <span className="muted">是</span>
                        ) : (
                          '否'
                        )}
                      </td>
                      <td>
                        {col.primaryKey ? (
                          <span className="badge primary" title={col.pkFromDictionary ? '主键由离线字典补全' : undefined}>
                            PK{col.pkFromDictionary ? '·字典' : ''}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="mono subtle">{col.defaultValue ?? '—'}</td>
                    </tr>
                  ))}
                  {loading && (
                    <tr>
                      <td colSpan={5} className="mini-loading">
                        <Loader2 size={14} className="spin" /> 读取字段…
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="panel-card">
              <div className="panel-card-head">
                <span>建表语句</span>
                <div className="panel-card-actions">
                  <button className="link-btn" title="保存当前 DDL 作为快照" onClick={saveCurrentSnapshot}>
                    <History size={12} /> 保存快照
                  </button>
                  <button
                    className="link-btn"
                    title={snapshot ? '对比快照与当前 DDL' : '还没有保存过快照'}
                    disabled={!snapshot}
                    onClick={() => setDiffOpen((value) => !value)}
                  >
                    <ListFilter size={12} /> 对比快照{snapshot ? `（${new Date(snapshot.savedAt).toLocaleDateString()}）` : ''}
                  </button>
                  {snapshot && (
                    <button className="link-btn" title="清除结构快照" onClick={clearCurrentSnapshot}>
                      <Trash2 size={12} /> 清除
                    </button>
                  )}
                  <button
                    className="link-btn"
                    title="导出数据字典 Markdown"
                    onClick={() => exportDictionary('md')}
                  >
                    <FileText size={12} /> 导出 MD
                  </button>
                  <button
                    className="link-btn"
                    title="导出数据字典 HTML"
                    onClick={() => exportDictionary('html')}
                  >
                    <FileDown size={12} /> 导出 HTML
                  </button>
                  <button
                    className="link-btn"
                    title="导出为 .sql 文件"
                    onClick={() => {
                      if (!ddl) {
                        notify('info', '当前表没有可导出的建表语句');
                        return;
                      }
                      downloadText(`${table}.ddl.sql`, ddl + '\n', 'application/sql;charset=utf-8');
                      notify('success', '已导出建表语句');
                    }}
                  >
                    <Download size={12} /> 导出 DDL
                  </button>
                  <button className="link-btn" onClick={() => copy(ddl)}>
                    <Copy size={12} /> 复制 DDL
                  </button>
                </div>
              </div>
              <pre className="code-block">{ddl || '—'}</pre>
              {ddl && (
                <div className="ddl-convert">
                  <label>
                    方言转换
                    <select
                      value={ddlTarget}
                      onChange={(event) => setDdlTarget(event.target.value as DdlTarget)}
                    >
                      {DDL_TARGETS.map((target) => (
                        <option key={target.value} value={target.value}>
                          {target.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="link-btn" onClick={() => copy(convertedDdl)}>
                    <Copy size={12} /> 复制转换结果
                  </button>
                  <button
                    className="link-btn"
                    onClick={() =>
                      downloadText(
                        `${table}-${ddlTarget}.sql`,
                        convertedDdl + '\n',
                        'application/sql;charset=utf-8'
                      )
                    }
                  >
                    <Download size={12} /> 下载
                  </button>
                </div>
              )}
              {ddl && <pre className="code-block converted-ddl">{convertedDdl}</pre>}
            </div>

            {diffOpen && snapshot && (
              <div className="panel-card snapshot-diff-card">
                <div className="panel-card-head">
                  <span>快照对比</span>
                  <span className="muted">
                    {new Date(snapshot.savedAt).toLocaleString('zh-CN')} → 当前 · +{snapshotSummary.added} / -
                    {snapshotSummary.removed}
                  </span>
                </div>
                <div className="snapshot-diff">
                  {snapshotDiff.slice(0, 500).map((line, index) => (
                    <div key={index} className={`diff-line ${line.type}`}>
                      <span className="diff-sign">
                        {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                      </span>
                      <code>{line.text || '\u00a0'}</code>
                    </div>
                  ))}
                  {snapshotDiff.length > 500 && (
                    <div className="muted">差异过长，仅显示前 500 行</div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {mode === 'relations' && (
          <div className="relations-pane">
            <RelationSection
              title="出站关系（本表引用其他表）"
              icon={<ArrowRight size={14} />}
              items={outgoing}
              direction="out"
              onOpen={(fk) => openTable(schema, fk.toTable)}
            />
            <RelationSection
              title="入站关系（其他表引用本表）"
              icon={<Link2 size={14} />}
              items={incoming}
              direction="in"
              onOpen={(fk) => openTable(schema, fk.fromTable)}
            />
            {suggestionCount > 0 && (
              <div className="relation-hint">
                标有「字典 / 推断」的关系来自离线数据字典与字段命名，仅用于辅助理解，不会写入数据库。
              </div>
            )}
          </div>
        )}

        {mode === 'indexes' && (
          <div className="index-pane">
            {error && <div className="inline-error">{error}</div>}
            {indexSuggestions.length > 0 ? (
              <div className="panel-card index-suggestions">
                <div className="panel-card-head">
                  <span>索引建议</span>
                  <span className="muted">{indexSuggestions.length} 条</span>
                </div>
                <div className="index-suggestion-list">
                  {indexSuggestions.map((suggestion, index) => (
                    <div className={`index-suggestion ${suggestion.kind}`} key={`${suggestion.title}-${index}`}>
                      <div className="index-suggestion-main">
                        <strong>{suggestion.title}</strong>
                        <p>{suggestion.detail}</p>
                        {suggestion.sql && <code>{suggestion.sql}</code>}
                      </div>
                      {suggestion.sql && (
                        <button className="link-btn" onClick={() => copy(suggestion.sql as string)}>
                          <Copy size={11} /> 复制 SQL
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              !loading &&
              indexes.length > 0 && (
                <div className="index-ok">索引检查通过：未发现重复索引或外键缺索引。</div>
              )
            )}
            {!loading && indexes.length === 0 && !error && (
              <div className="empty-state">
                <KeyRound size={22} />
                <p>该表没有显式索引（部分数据库如 Snowflake 依赖微分区，不使用传统索引）</p>
              </div>
            )}
            {indexes.map((idx) => (
              <div className="index-card" key={idx.name}>
                <div className="index-head">
                  <span className="mono">{idx.name}</span>
                  {idx.primary && <span className="badge primary">主键</span>}
                  {idx.unique && !idx.primary && <span className="badge unique">唯一</span>}
                </div>
                <div className="index-cols">
                  {idx.columns.map((col) => (
                    <span className="index-col" key={col}>
                      {col}
                    </span>
                  ))}
                </div>
              </div>
            ))}
            {loading && (
              <div className="mini-loading">
                <Loader2 size={14} className="spin" /> 读取索引…
              </div>
            )}
          </div>
        )}
      </div>

      {filterBuilderOpen && (
        <FilterBuilderDialog
          columns={dataColumns.length ? dataColumns : columns}
          filters={filters}
          onClose={() => setFilterBuilderOpen(false)}
          onApply={(next) => {
            setFilters(next);
            setPage(1);
            setFilterBuilderOpen(false);
            notify('success', next.length ? `已应用 ${next.length} 个筛选条件` : '已清除筛选条件');
          }}
        />
      )}

      {insertOpen && (
        <div className="overlay" onMouseDown={() => !saving && setInsertOpen(false)}>
          <div
            className="dialog insert-row-dialog"
            data-testid="insert-row-dialog"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog-head">
              <div>
                <h3>新增一行 · {table}</h3>
                <p>留空的字段将使用数据库默认值或 NULL；提交后会直接写入数据库。</p>
              </div>
              <button className="icon-btn" onClick={() => setInsertOpen(false)} disabled={saving}>
                <X size={16} />
              </button>
            </header>
            <div className="dialog-body insert-row-body">
              {writableColumns.map((column) => (
                <label className="insert-field" key={column.name}>
                  <span className="insert-label">
                    <span className="mono">{column.name}</span>
                    <span className="insert-type">{column.dataType}</span>
                    {column.primaryKey && <span className="badge primary">PK</span>}
                  </span>
                  <input
                    value={insertValues[column.name] ?? ''}
                    placeholder={column.nullable ? '留空为 NULL / 默认值' : '必填'}
                    onChange={(event) =>
                      setInsertValues((current) => ({ ...current, [column.name]: event.target.value }))
                    }
                    spellCheck={false}
                  />
                </label>
              ))}
              {writableColumns.length === 0 && (
                <div className="empty-state">没有可写入的字段</div>
              )}
            </div>
            <footer className="dialog-foot">
              <div className="spacer" />
              <button className="btn ghost" onClick={() => setInsertOpen(false)} disabled={saving}>
                取消
              </button>
              <button className="btn primary" onClick={() => void submitInsert()} disabled={saving}>
                {saving ? <Loader2 size={14} className="spin" /> : null}
                {saving ? '提交中' : '确认新增'}
              </button>
            </footer>
          </div>
        </div>
      )}
      {importOpen && (
        <ImportDialog
          schema={schema}
          table={table}
          onClose={() => setImportOpen(false)}
          onDone={reload}
        />
      )}
    </div>
  );
}

function RelationSection({
  title,
  icon,
  items,
  direction,
  onOpen
}: {
  title: string;
  icon: ReactNode;
  items: ForeignKeyInfo[];
  direction: 'in' | 'out';
  onOpen: (fk: ForeignKeyInfo) => void;
}) {
  return (
    <div className="relation-section">
      <div className="relation-title">
        {icon}
        {title}
        <span className="relation-count">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <div className="relation-empty">没有检测到相关外键</div>
      ) : (
        <div className="relation-list">
          {items.map((fk) => (
            <button className="relation-item" key={fk.name} onClick={() => onOpen(fk)} title={fk.reason || fk.name}>
              <span className="relation-name">
                {fk.name}
                {fk.source && fk.source !== 'db' && (
                  <span className={className('rel-source', fk.source)}>
                    {fk.source === 'dictionary' ? '字典' : '推断'}
                    {fk.confidence ? ` ${Math.round(fk.confidence * 100)}%` : ''}
                  </span>
                )}
              </span>
              <span className="relation-path mono">
                {direction === 'out'
                  ? `${fk.fromColumns.join(', ')}  →  ${fk.toTable}(${fk.toColumns.join(', ')})`
                  : `${fk.fromTable}(${fk.fromColumns.join(', ')})  →  ${fk.toColumns.join(', ')}`}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
