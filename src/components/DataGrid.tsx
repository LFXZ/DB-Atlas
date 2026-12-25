import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  CopyPlus,
  Download,
  Eye,
  FileJson,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react';
import type { CellValue, ColumnFilter, SortSpec } from '../../shared/types';
import { downloadCsv, downloadJson, downloadText } from '../lib/csv';
import { className, formatNumber } from '../lib/format';
import { useAppStore } from '../store/useAppStore';
import JsonTree from './JsonTree';
import { unlockAchievement } from '../lib/achievements';

interface DataGridProps {
  columns: string[];
  rows: CellValue[][];
  loading?: boolean;
  error?: string | null;
  page?: number;
  pageSize?: number;
  total?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  emptyText?: string;
  rowNumbers?: boolean;
  filterable?: boolean;
  exportName?: string;
  /** 表名，用于在单元格详情中生成 INSERT / UPDATE */
  tableName?: string;
  /** 服务端排序（受控）；提供 onSortChange 时表头排序将请求服务端重新查询 */
  sort?: SortSpec | null;
  onSortChange?: (sort: SortSpec | null) => void;
  /** 服务端列筛选（受控） */
  columnFilters?: ColumnFilter[];
  onColumnFiltersChange?: (filters: ColumnFilter[]) => void;
  keyColumns?: string[];
  editDisabledReason?: string;
  onEditCell?: (rowIndex: number, column: string, value: CellValue) => void | Promise<void>;
  onDeleteRow?: (rowIndex: number) => void | Promise<void>;
  onInsertRow?: () => void;
  /** 返回 true 表示已处理（例如外键跳转），不再弹出单元格详情 */
  onCellClick?: (rowIndex: number, column: string, value: CellValue) => boolean | void;
  /** 开启多选与批量操作 */
  selectionEnabled?: boolean;
  onDeleteRows?: (rowIndices: number[]) => void | Promise<void>;
  onCloneRows?: (rows: Record<string, CellValue>[]) => void | Promise<void>;
  onUpdateRows?: (rowIndices: number[], column: string, value: CellValue) => void | Promise<void>;
  /** 生成 SQL 时的标识符引用风格 */
  quoteStyle?: 'backtick' | 'bracket' | 'double';
  /** 用于持久化列显示配置的键（通常为 连接:库.表），不传则不持久化 */
  stateKey?: string;
  /** 外键信息，用于行详情抽屉中的跳转 */
  foreignKeys?: { column: string; table: string; toColumn: string }[];
  onForeignKeyNavigate?: (table: string, column: string, value: CellValue) => void;
}

interface GridState {
  hidden: string[];
  limit: number;
  widths: Record<string, number>;
  freeze: number;
  freezeRows: number;
}

const DEFAULT_COL_WIDTH = 160;
const ROWNUM_WIDTH = 56;
const SELECT_WIDTH = 36;

function readGridState(key: string): GridState | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GridState>;
    const widths: Record<string, number> = {};
    if (parsed.widths && typeof parsed.widths === 'object') {
      for (const [name, value] of Object.entries(parsed.widths)) {
        if (typeof value === 'number' && value >= 60) widths[name] = value;
      }
    }
    return {
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden.filter((item) => typeof item === 'string') : [],
      limit: typeof parsed.limit === 'number' && parsed.limit > 0 ? parsed.limit : 60,
      widths,
      freeze: typeof parsed.freeze === 'number' ? Math.max(0, Math.min(4, parsed.freeze)) : 0,
      freezeRows:
        typeof parsed.freezeRows === 'number' ? Math.max(0, Math.min(5, parsed.freezeRows)) : 0
    };
  } catch {
    return null;
  }
}

function writeGridState(key: string, state: GridState) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // 忽略存储配额等异常
  }
}

function sqlValue(value: CellValue): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function quoteSqlId(name: string, style: 'backtick' | 'bracket' | 'double' = 'double'): string {
  if (style === 'backtick') return '`' + name.replace(/`/g, '``') + '`';
  if (style === 'bracket') return '[' + name.replace(/]/g, ']]') + ']';
  return '"' + name.replace(/"/g, '""') + '"';
}

/** 按一行数据生成 INSERT / UPDATE 语句，供单元格详情与批量复制复用。 */
function buildSqlForRow(
  mode: 'insert' | 'update',
  row: CellValue[],
  columns: string[],
  tableName: string,
  keyColumns: string[],
  style: 'backtick' | 'bracket' | 'double'
): string | null {
  const q = (name: string) => quoteSqlId(name, style);
  const pairs = columns.map((column, index) => [column, row[index] ?? null] as const);
  if (mode === 'insert') {
    return `INSERT INTO ${q(tableName)} (${columns.map(q).join(', ')}) VALUES (${pairs
      .map(([, value]) => sqlValue(value))
      .join(', ')});`;
  }
  const keySet = new Set(keyColumns.map((key) => key.toLowerCase()));
  const assignments = pairs
    .filter(([column]) => !keySet.has(column.toLowerCase()))
    .map(([column, value]) => `${q(column)} = ${sqlValue(value)}`);
  const conditions = pairs
    .filter(([column]) => keySet.has(column.toLowerCase()))
    .map(([column, value]) => `${q(column)} = ${sqlValue(value)}`);
  if (!assignments.length || !conditions.length) return null;
  return `UPDATE ${q(tableName)} SET ${assignments.join(', ')} WHERE ${conditions.join(' AND ')};`;
}

function prettyValue(value: CellValue): string {
  if (value === null || value === undefined) return 'NULL';
  const text = String(value);
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return text;
    }
  }
  return text;
}

let measureCanvas: HTMLCanvasElement | null = null;

function measureTextWidth(text: string): number {
  if (typeof document === 'undefined') return text.length * 7;
  if (!measureCanvas) measureCanvas = document.createElement('canvas');
  const context = measureCanvas.getContext('2d');
  if (!context) return text.length * 7;
  context.font = '12px "Cascadia Code", Consolas, monospace';
  return context.measureText(text).width;
}

/** 单元格详情内容：JSON 折叠树、图片缩略图、URL 链接或纯文本。 */
function CellDetailBody({ value }: { value: CellValue }) {
  const text = value === null || value === undefined ? 'NULL' : String(value);
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object') {
        return (
          <div className="cell-detail-body">
            <JsonTree value={parsed} />
          </div>
        );
      }
    } catch {
      // 非合法 JSON，回退为文本
    }
  }
  const isImage =
    trimmed.startsWith('data:image/') ||
    /^https?:\/\/[^\s]+\.(png|jpe?g|gif|webp|svg)(\?[^\s]*)?$/i.test(trimmed);
  if (isImage) {
    return (
      <div className="cell-detail-body">
        <img className="cell-image" src={trimmed} alt="图片预览" />
        <pre>{text}</pre>
      </div>
    );
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return (
      <div className="cell-detail-body">
        <a className="cell-link" href={trimmed} target="_blank" rel="noreferrer">
          {trimmed}
        </a>
      </div>
    );
  }
  return <pre className="cell-detail-body">{prettyValue(value)}</pre>;
}

export default function DataGrid({
  columns,
  rows,
  loading,
  error,
  page = 1,
  pageSize = 100,
  total,
  onPageChange,
  onPageSizeChange,
  emptyText = '没有数据',
  rowNumbers = true,
  filterable = true,
  exportName,
  tableName,
  sort: serverSort,
  onSortChange,
  columnFilters,
  onColumnFiltersChange,
  keyColumns = [],
  editDisabledReason,
  onEditCell,
  onDeleteRow,
  onInsertRow,
  onCellClick,
  selectionEnabled,
  onDeleteRows,
  onCloneRows,
  onUpdateRows,
  quoteStyle = 'double',
  stateKey,
  foreignKeys = [],
  onForeignKeyNavigate
}: DataGridProps) {
  const notify = useAppStore((s) => s.notify);
  const [filter, setFilter] = useState('');
  const [localSort, setLocalSort] = useState<{ column: string; dir: 1 | -1 } | null>(null);
  const [detail, setDetail] = useState<{
    column: string;
    value: CellValue;
    rowNumber: number;
    rowIndex: number;
  } | null>(null);
  const [editing, setEditing] = useState<{ row: number; column: string; value: string } | null>(null);
  const serverMode = Boolean(onSortChange);
  const editable = Boolean(onEditCell);
  const filters = columnFilters || [];
  const filterValue = (column: string) =>
    filters.find((item) => item.column === column && item.op === 'contains')?.value ?? '';
  // 几百个字段的表一次渲染全部单元格会明显卡顿，按批展示列。
  const [columnLimit, setColumnLimit] = useState(60);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [freeze, setFreeze] = useState(0);
  const [freezeRows, setFreezeRows] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [findIndex, setFindIndex] = useState(0);
  const [rowDetail, setRowDetail] = useState<number | null>(null);
  const [pageInput, setPageInput] = useState(String(page));
  const selectable = Boolean(selectionEnabled);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [batchEdit, setBatchEdit] = useState<{ column: string; value: string; setNull: boolean } | null>(
    null
  );
  /** 单元格 / 表头右键菜单的定位与命中信息 */
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    column: string;
    rowIndex: number | null;
  } | null>(null);
  const gridStateKey = stateKey ? `dbatlas:grid:${stateKey}` : null;
  const persistGridState = (
    nextHidden: Set<string>,
    limit: number,
    nextWidths: Record<string, number>,
    nextFreeze: number,
    nextFreezeRows: number
  ) => {
    if (!gridStateKey) return;
    writeGridState(gridStateKey, {
      hidden: [...nextHidden],
      limit,
      widths: nextWidths,
      freeze: nextFreeze,
      freezeRows: nextFreezeRows
    });
  };
  // 行虚拟化：仅渲染视口附近的行，避免大结果集把 DOM 撑爆。
  const bodyRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [rowHeight, setRowHeight] = useState(31);

  const columnsKey = columns.join('|');
  useEffect(() => {
    setFilter('');
    setLocalSort(null);
    setDetail(null);
    setEditing(null);
    setPickerOpen(false);
    setSelected(new Set());
    setBatchEdit(null);
    setMenu(null);
    const saved = gridStateKey ? readGridState(gridStateKey) : null;
    setHiddenColumns(new Set(saved?.hidden || []));
    setColumnLimit(saved?.limit || 60);
    setWidths(saved?.widths || {});
    setFreeze(saved?.freeze || 0);
    setFreezeRows(saved?.freezeRows || 0);
    setFindOpen(false);
    setFindText('');
    setFindIndex(0);
    setRowDetail(null);
  }, [columnsKey, gridStateKey]);

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  useEffect(() => {
    setSelected(new Set());
  }, [rows]);

  // 右键菜单：点击空白、滚动、按 Esc 或窗口失焦时关闭。
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    const body = bodyRef.current;
    body?.addEventListener('scroll', close, { passive: true });
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
      body?.removeEventListener('scroll', close);
    };
  }, [menu]);

  // Esc 依次关闭右键菜单、单元格详情、列选择器与编辑框。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (menu) {
        setMenu(null);
        return;
      }
      if (editing) {
        setEditing(null);
        return;
      }
      if (batchEdit) {
        setBatchEdit(null);
        return;
      }
      if (pickerOpen) {
        setPickerOpen(false);
        return;
      }
      if (rowDetail !== null) {
        setRowDetail(null);
        return;
      }
      if (detail) setDetail(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu, editing, batchEdit, pickerOpen, detail, rowDetail]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight);
    const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const orderedColumns = useMemo(
    () => columns.filter((column) => !hiddenColumns.has(column)),
    [columns, hiddenColumns]
  );
  const visibleColumns = useMemo(() => orderedColumns.slice(0, columnLimit), [orderedColumns, columnLimit]);
  const hiddenCount = Math.max(0, orderedColumns.length - visibleColumns.length);
  const columnIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    columns.forEach((column, index) => map.set(column, index));
    return map;
  }, [columns]);

  const pages = total !== undefined ? Math.max(1, Math.ceil(total / Math.max(1, pageSize))) : 1;
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = total === undefined ? rows.length : Math.min(total, page * pageSize);

  const viewRows = useMemo(() => {
    const entries = rows.map((row, index) => ({ row, index }));
    const keyword = filter.trim().toLowerCase();
    const filtered = keyword
      ? entries.filter(({ row }) =>
          row.some((cell) => cell !== null && String(cell).toLowerCase().includes(keyword))
        )
      : entries;
    if (!localSort || serverMode) return filtered;
    const index = columns.indexOf(localSort.column);
    if (index < 0) return filtered;
    const { dir } = localSort;
    return [...filtered].sort((a, b) => {
      const av = a.row[index];
      const bv = b.row[index];
      if (av === null || av === undefined) return bv === null || bv === undefined ? 0 : 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv), 'zh-CN', { numeric: true }) * dir;
    });
  }, [rows, filter, localSort, serverMode, columns]);

  useEffect(() => {
    const row = bodyRef.current?.querySelector('tbody tr[data-row]') as HTMLElement | null;
    if (row && row.offsetHeight > 0 && Math.abs(row.offsetHeight - rowHeight) > 1) {
      setRowHeight(row.offsetHeight);
    }
  }, [viewRows.length, rowHeight]);

  // 翻页/本地过滤/排序/列变化时回到顶部；自动刷新时保留滚动位置。
  const serverFilterKey = JSON.stringify(columnFilters || []);
  const serverSortKey = JSON.stringify(serverSort || null);
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [page, filter, localSort, columnsKey, serverFilterKey, serverSortKey]);

  const virtualize = viewRows.length > 150;
  const headerHeight = headRef.current?.offsetHeight ?? 64;
  const pinnedCount = Math.min(freezeRows, viewRows.length);
  const pinnedRows = pinnedCount > 0 ? viewRows.slice(0, pinnedCount) : [];
  const start = virtualize
    ? Math.max(0, Math.floor(Math.max(0, scrollTop - headerHeight) / rowHeight) - 8)
    : 0;
  const end = virtualize
    ? Math.min(viewRows.length, start + Math.ceil((viewportHeight || 600) / rowHeight) + 16)
    : viewRows.length;
  const restStart = Math.max(start, pinnedCount);
  const restRows = virtualize ? viewRows.slice(restStart, end) : viewRows.slice(pinnedCount);
  const renderedRows = [
    ...pinnedRows.map((entry, pinned) => ({ entry, pinned })),
    ...restRows.map((entry) => ({ entry, pinned: -1 }))
  ];
  const rowSpan =
    1 + (rowNumbers ? 1 : 0) + visibleColumns.length + (onDeleteRow ? 1 : 0) + (selectable ? 1 : 0);

  const widthOf = (column: string) => widths[column] ?? DEFAULT_COL_WIDTH;
  const freezeLeftOf = (index: number) => {
    let left = (selectable ? SELECT_WIDTH : 0) + (rowNumbers ? ROWNUM_WIDTH : 0);
    for (let position = 0; position < index; position += 1) {
      left += widthOf(visibleColumns[position]);
    }
    return left;
  };

  const startResize = (event: ReactMouseEvent, column: string) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = widthOf(column);
    let latestWidths = { ...widths };
    let latest = startWidth;
    const onMove = (moveEvent: MouseEvent) => {
      latest = Math.max(60, Math.min(560, startWidth + moveEvent.clientX - startX));
      latestWidths = { ...latestWidths, [column]: latest };
      setWidths(latestWidths);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      persistGridState(hiddenColumns, columnLimit, latestWidths, freeze, freezeRows);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp, { once: true });
  };

  const autoFitColumn = (column: string) => {
    const index = columnIndexMap.get(column) ?? -1;
    if (index < 0) return;
    let max = measureTextWidth(column) + 30;
    for (const entry of viewRows.slice(0, 200)) {
      const value = entry.row[index];
      if (value === null || value === undefined) continue;
      max = Math.max(max, measureTextWidth(String(value)) + 24);
    }
    const next = { ...widths, [column]: Math.max(70, Math.min(520, Math.ceil(max))) };
    setWidths(next);
    persistGridState(hiddenColumns, columnLimit, next, freeze, freezeRows);
  };

  const applyFreeze = (next: number) => {
    setFreeze(next);
    persistGridState(hiddenColumns, columnLimit, widths, next, freezeRows);
  };

  const applyFreezeRows = (next: number) => {
    setFreezeRows(next);
    persistGridState(hiddenColumns, columnLimit, widths, freeze, next);
  };

  const findMatches = useMemo(() => {
    const needle = findText.trim().toLowerCase();
    if (!needle) return [] as { rowIndex: number; column: string }[];
    const result: { rowIndex: number; column: string }[] = [];
    for (const entry of viewRows) {
      for (const column of visibleColumns) {
        const index = columnIndexMap.get(column) ?? -1;
        if (index < 0) continue;
        const value = entry.row[index];
        if (value === null || value === undefined) continue;
        if (String(value).toLowerCase().includes(needle)) {
          result.push({ rowIndex: entry.index, column });
          if (result.length >= 5000) return result;
        }
      }
    }
    return result;
  }, [viewRows, visibleColumns, findText, columnIndexMap]);

  const matchKeys = useMemo(
    () => new Set(findMatches.map((item) => `${item.rowIndex}|${item.column}`)),
    [findMatches]
  );
  const currentMatch =
    findMatches.length > 0 ? findMatches[Math.min(findIndex, findMatches.length - 1)] : null;

  const scrollToRow = (rowIndex: number) => {
    const body = bodyRef.current;
    const position = viewRows.findIndex((entry) => entry.index === rowIndex);
    if (!body || position < 0) return;
    const top = Math.max(0, position * rowHeight - 80);
    body.scrollTo({ top, behavior: 'smooth' });
    setScrollTop(top);
  };

  const moveFind = (direction: 1 | -1) => {
    if (!findMatches.length) return;
    const next = (findIndex + direction + findMatches.length) % findMatches.length;
    setFindIndex(next);
    scrollToRow(findMatches[next].rowIndex);
  };

  const renderCellText = (
    value: CellValue,
    column: string,
    rowIndex: number
  ): ReactNode => {
    const text =
      value === null || value === undefined
        ? 'NULL'
        : typeof value === 'number'
          ? value.toLocaleString('en-US')
          : typeof value === 'boolean'
            ? value ? 'true' : 'false'
            : String(value);
    const needle = findText.trim();
    if (!needle || !matchKeys.has(`${rowIndex}|${column}`)) return text;
    const lower = text.toLowerCase();
    const needleLower = needle.toLowerCase();
    const nodes: ReactNode[] = [];
    let cursor = 0;
    let at = lower.indexOf(needleLower);
    let key = 0;
    while (at >= 0) {
      if (at > cursor) nodes.push(text.slice(cursor, at));
      nodes.push(<mark key={`m-${key++}`}>{text.slice(at, at + needle.length)}</mark>);
      cursor = at + needle.length;
      at = lower.indexOf(needleLower, cursor);
    }
    if (cursor < text.length) nodes.push(text.slice(cursor));
    return nodes;
  };

  const fkMap = useMemo(() => {
    const map = new Map<string, { table: string; toColumn: string }>();
    for (const fk of foreignKeys) {
      map.set(fk.column.toLowerCase(), { table: fk.table, toColumn: fk.toColumn });
    }
    return map;
  }, [foreignKeys]);

  const detailRow = rowDetail !== null ? rows[rowDetail] : null;
  const detailRecord = detailRow
    ? columns.reduce<Record<string, CellValue>>((record, column, index) => {
        record[column] = detailRow[index] ?? null;
        return record;
      }, {})
    : null;

  useEffect(() => {
    setFindIndex(0);
    if (findText.trim() && findMatches.length) {
      scrollToRow(findMatches[0].rowIndex);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findText]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        const active = document.activeElement as HTMLElement | null;
        if (active?.closest('.cm-editor')) return;
        event.preventDefault();
        setFindOpen(true);
        return;
      }
      if (event.key === 'Escape' && findOpen) {
        setFindOpen(false);
        setFindText('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [findOpen]);

  const markExportAchievement = () => {
    const achievement = unlockAchievement('first-export');
    if (achievement) notify('success', `成就解锁：${achievement.title}`);
  };

  const copyColumnList = (mode: 'in' | 'values') => {
    if (!menu) return;
    const indices = selectedEntries.length
      ? selectedEntries.map((entry) => entry.index)
      : viewRows.map((entry) => entry.index);
    const index = columnIndexMap.get(menu.column) ?? -1;
    if (index < 0) return;
    const values = indices
      .map((rowIndex) => rows[rowIndex]?.[index])
      .filter((value): value is CellValue => value !== null && value !== undefined)
      .map((value) => sqlValue(value));
    if (!values.length) {
      notify('info', '没有可复制的值');
      setMenu(null);
      return;
    }
    menuCopy(
      mode === 'in' ? `IN (${values.join(', ')})` : `(${values.join(', ')})`,
      mode === 'in' ? '已复制 IN 列表' : '已复制值列表'
    );
  };

  const selectedEntries = useMemo(
    () => viewRows.filter((entry) => selected.has(entry.index)),
    [viewRows, selected]
  );
  const allSelected = viewRows.length > 0 && viewRows.every((entry) => selected.has(entry.index));
  const editableColumns = visibleColumns.filter(
    (col) => !keyColumns.some((key) => key.toLowerCase() === col.toLowerCase())
  );

  const rowRecord = (row: CellValue[]) => {
    const record: Record<string, CellValue> = {};
    columns.forEach((column, index) => {
      record[column] = row[index] ?? null;
    });
    return record;
  };

  const toggleRow = (index: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(viewRows.map((entry) => entry.index)));
  };

  const tsvCell = (value: CellValue) => {
    if (value === null || value === undefined) return 'NULL';
    return String(value).replace(/\t/g, ' ').replace(/\r?\n/g, '\\n');
  };

  const copySelectedTsv = () => {
    if (!selectedEntries.length) return;
    const lines = [columns.join('\t')];
    for (const entry of selectedEntries) {
      lines.push(entry.row.map((value) => tsvCell(value ?? null)).join('\t'));
    }
    void navigator.clipboard.writeText(lines.join('\n'));
    notify('success', `已复制 ${selectedEntries.length} 行为 TSV`);
  };

  const copySelectedJson = () => {
    if (!selectedEntries.length) return;
    const payload = selectedEntries.map((entry) => rowRecord(entry.row));
    void navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    notify('success', `已复制 ${payload.length} 行为 JSON`);
  };

  const cloneSelected = () => {
    if (!onCloneRows || !selectedEntries.length) return;
    void onCloneRows(selectedEntries.map((entry) => rowRecord(entry.row)));
  };

  const deleteSelected = () => {
    if (!onDeleteRows || !selectedEntries.length) return;
    if (
      !window.confirm(
        `确定删除选中的 ${selectedEntries.length} 行吗？此操作会逐行写入数据库，可在删除后使用“撤销删除”恢复。`
      )
    ) {
      return;
    }
    void onDeleteRows(selectedEntries.map((entry) => entry.index));
  };

  const applyBatchEdit = () => {
    if (!batchEdit || !batchEdit.column || !onUpdateRows) return;
    const value = batchEdit.setNull || batchEdit.value === '' ? null : batchEdit.value;
    const indices = selectedEntries.map((entry) => entry.index);
    setBatchEdit(null);
    void onUpdateRows(indices, batchEdit.column, value);
  };

  const toggleSort = (column: string) => {
    if (serverMode && onSortChange) {
      if (!serverSort || serverSort.column !== column) {
        onSortChange({ column, dir: 'asc' });
      } else if (serverSort.dir === 'asc') {
        onSortChange({ column, dir: 'desc' });
      } else {
        onSortChange(null);
      }
      return;
    }
    setLocalSort((current) => {
      if (!current || current.column !== column) return { column, dir: 1 };
      if (current.dir === 1) return { column, dir: -1 };
      return null;
    });
  };

  const applyHiddenColumns = (next: Set<string>) => {
    setHiddenColumns(next);
    persistGridState(next, columnLimit, widths, freeze, freezeRows);
  };

  const toggleColumn = (column: string) => {
    const next = new Set(hiddenColumns);
    if (next.has(column)) {
      next.delete(column);
    } else {
      if (columns.length - next.size <= 1) {
        notify('info', '至少保留一列');
        return;
      }
      next.add(column);
    }
    applyHiddenColumns(next);
  };

  const hideColumn = (column: string) => {
    if (!hiddenColumns.has(column) && columns.length - hiddenColumns.size <= 1) {
      notify('info', '至少保留一列');
      return;
    }
    const next = new Set(hiddenColumns);
    next.add(column);
    applyHiddenColumns(next);
  };

  const showOnlyColumn = (column: string) => {
    applyHiddenColumns(new Set(columns.filter((item) => item !== column)));
  };

  const bumpColumnLimit = () => {
    const next = columnLimit + 60;
    setColumnLimit(next);
    persistGridState(hiddenColumns, next, widths, freeze, freezeRows);
  };

  const openContextMenu = (
    event: ReactMouseEvent,
    column: string,
    rowIndex: number | null
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, column, rowIndex });
  };

  const menuCopy = (text: string, message: string) => {
    void navigator.clipboard.writeText(text);
    notify('success', message);
    setMenu(null);
  };

  const setColumnSort = (dir: 'asc' | 'desc') => {
    if (!menu) return;
    if (serverMode && onSortChange) onSortChange({ column: menu.column, dir });
    else setLocalSort({ column: menu.column, dir: dir === 'asc' ? 1 : -1 });
    setMenu(null);
  };

  const clearColumnSort = () => {
    if (serverMode && onSortChange) onSortChange(null);
    else setLocalSort(null);
    setMenu(null);
  };

  const filterByMenuValue = () => {
    if (!menu || !onColumnFiltersChange) return;
    const index = columnIndexMap.get(menu.column) ?? -1;
    const value = menu.rowIndex === null ? null : rows[menu.rowIndex]?.[index] ?? null;
    const next = filters.filter((item) => item.column !== menu.column);
    next.push(
      value === null
        ? { column: menu.column, op: 'is-null' }
        : { column: menu.column, op: 'eq', value }
    );
    onColumnFiltersChange(next);
    notify('success', `已按 ${menu.column}${value === null ? ' 筛选空值' : ' 精确筛选'}`);
    setMenu(null);
  };

  const commitPage = () => {
    if (!onPageChange) return;
    const next = Math.max(1, Math.min(pages, Number(pageInput) || 1));
    setPageInput(String(next));
    if (next !== page) onPageChange(next);
  };

  const commitEdit = async () => {
    if (!editing || !onEditCell) return;
    const { row, column, value } = editing;
    setEditing(null);
    await onEditCell(row, column, value === '' ? null : value);
  };

  const updateFilter = (column: string, value: string) => {
    if (!onColumnFiltersChange) return;
    const next = filters.filter(
      (item) => !(item.column === column && item.op === 'contains')
    );
    if (value.trim()) next.push({ column, op: 'contains', value });
    onColumnFiltersChange(next);
  };

  const copyDetail = () => {
    if (!detail) return;
    void navigator.clipboard.writeText(detail.value === null ? 'NULL' : String(detail.value));
    notify('success', '单元格内容已复制');
  };

  const buildRowSql = (mode: 'insert' | 'update'): string | null => {
    if (!detail || !tableName) return null;
    const row = rows[detail.rowIndex];
    if (!row) return null;
    return buildSqlForRow(mode, row, columns, tableName, keyColumns, quoteStyle);
  };

  const copyRowSql = (mode: 'insert' | 'update') => {
    const sql = buildRowSql(mode);
    if (!sql) {
      notify('info', '当前表缺少主键或行数据，无法生成 SQL');
      return;
    }
    void navigator.clipboard.writeText(sql);
    notify('success', `已复制 ${mode.toUpperCase()} 语句`);
  };

  const copySelectedSql = (mode: 'insert' | 'update') => {
    if (!tableName || !selectedEntries.length) return;
    const statements = selectedEntries
      .map((entry) => buildSqlForRow(mode, entry.row, columns, tableName, keyColumns, quoteStyle))
      .filter((sql): sql is string => Boolean(sql));
    if (!statements.length) {
      notify('info', mode === 'update' ? '当前表缺少主键，无法生成 UPDATE' : '没有可生成的语句');
      return;
    }
    void navigator.clipboard.writeText(statements.join('\n'));
    notify('success', `已复制 ${statements.length} 条 ${mode.toUpperCase()} 语句`);
  };

  const markdownTable = (entries: { row: CellValue[] }[]) => {
    const escape = (value: CellValue) =>
      value === null || value === undefined
        ? 'NULL'
        : String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    return [
      `| ${columns.join(' | ')} |`,
      `| ${columns.map(() => '---').join(' | ')} |`,
      ...entries.map(
        (entry) => `| ${entry.row.map((value) => escape(value ?? null)).join(' | ')} |`
      )
    ].join('\n');
  };

  const copySelectedMarkdown = () => {
    if (!selectedEntries.length) return;
    void navigator.clipboard.writeText(markdownTable(selectedEntries));
    notify('success', `已复制 ${selectedEntries.length} 行为 Markdown 表格`);
  };

  const copyPageMarkdown = () => {
    if (!viewRows.length) return;
    void navigator.clipboard.writeText(markdownTable(viewRows));
    notify('success', `已复制 ${viewRows.length} 行为 Markdown 表格`);
  };

  const exportSelectedSql = () => {
    if (!tableName || !selectedEntries.length) return;
    const statements = selectedEntries
      .map((entry) => buildSqlForRow('insert', entry.row, columns, tableName, keyColumns, quoteStyle))
      .filter((sql): sql is string => Boolean(sql));
    if (!statements.length) {
      notify('info', '没有可导出的语句');
      return;
    }
    downloadText(
      `${exportName || tableName}-selected.sql`,
      statements.join('\n') + '\n',
      'application/sql;charset=utf-8'
    );
    notify('success', `已导出 ${statements.length} 条 INSERT 语句`);
  };

  const exportSelected = (format: 'csv' | 'json') => {
    if (!exportName || !selectedEntries.length) return;
    const selectedRows = selectedEntries.map((entry) => entry.row);
    if (format === 'csv') {
      downloadCsv(`${exportName}-selected`, columns, selectedRows);
      notify('success', `已导出选中 ${selectedRows.length} 行为 CSV`);
    } else {
      downloadJson(`${exportName}-selected`, columns, selectedRows);
      notify('success', `已导出选中 ${selectedRows.length} 行为 JSON`);
    }
  };

  const menuValue =
    menu && menu.rowIndex !== null
      ? rows[menu.rowIndex]?.[columnIndexMap.get(menu.column) ?? -1] ?? null
      : null;

  return (
    <div className="grid-wrap">
      {columns.length > 0 && (
        <div className="grid-toolbar">
          {filterable && (
            <div className="grid-filter">
              <Search size={12} />
              <input
                data-testid="grid-filter"
                value={filter}
                placeholder="过滤当前结果…"
                onChange={(event) => setFilter(event.target.value)}
                spellCheck={false}
              />
              {filter && (
                <button className="filter-clear" title="清除过滤" onClick={() => setFilter('')}>
                  <X size={11} />
                </button>
              )}
            </div>
          )}
          <span className="grid-count">
            {filter.trim() || localSort ? `筛选 ${viewRows.length} / ${rows.length} 行` : `${rows.length} 行`}
            {localSort && !serverMode ? ` · 按 ${localSort.column} 排序` : ''}
            {serverSort ? ` · 服务端按 ${serverSort.column} ${serverSort.dir === 'asc' ? '升序' : '降序'}` : ''}
          </span>
          <div className="spacer" />
          <label className="grid-freeze" title="表头默认固定；可额外冻结前 N 行，纵向滚动时保持可见">
            冻结行
            <select
              data-testid="grid-freeze-rows"
              value={freezeRows}
              onChange={(event) => applyFreezeRows(Number(event.target.value))}
            >
              {[0, 1, 2, 3, 5].map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          <label className="grid-freeze" title="冻结前 N 列，横向滚动时保持可见">
            冻结列
            <select
              data-testid="grid-freeze-cols"
              value={freeze}
              onChange={(event) => applyFreeze(Number(event.target.value))}
            >
              {[0, 1, 2, 3, 4].map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          <button
            className={className('link-btn', findOpen && 'active')}
            data-testid="grid-find-toggle"
            title="在结果中查找（Ctrl / Cmd + F）"
            onClick={() => {
              setFindOpen((value) => !value);
              if (findOpen) setFindText('');
            }}
          >
            <Search size={12} /> 查找
          </button>
          {editable && onInsertRow && (
            <button className="link-btn" data-testid="grid-insert-row" onClick={onInsertRow}>
              <Plus size={12} /> 新增行
            </button>
          )}
          {!editable && editDisabledReason && (
            <span className="grid-readonly" title={editDisabledReason}>
              只读
            </span>
          )}
          <div className="grid-col-picker">
            <button
              className="link-btn"
              onClick={() => setPickerOpen((value) => !value)}
              title="选择要显示的列（导出仍包含全部字段）"
            >
              <Eye size={12} /> 列 {visibleColumns.length}/{columns.length}
            </button>
            {pickerOpen && (
              <>
                <div className="grid-col-mask" onClick={() => setPickerOpen(false)} />
                <div className="grid-col-menu">
                  <div className="grid-col-menu-head">
                    <span>显示列</span>
                    <button className="link-btn" onClick={() => applyHiddenColumns(new Set())}>
                      全部显示
                    </button>
                  </div>
                  <div className="grid-col-menu-list">
                    {columns.map((col) => (
                      <label key={col} className="grid-col-option">
                        <input
                          type="checkbox"
                          checked={!hiddenColumns.has(col)}
                          onChange={() => toggleColumn(col)}
                        />
                        <span className="mono" title={col}>
                          {col}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
          {exportName && (
            <>
              <button
                className="link-btn"
                title="导出当前筛选与排序后的结果"
                onClick={() => {
                  downloadCsv(exportName, columns, viewRows.map((entry) => entry.row));
                  notify('success', '已导出 CSV');
                  markExportAchievement();
                }}
              >
                <Download size={12} /> 导出 CSV
              </button>
              <button
                className="link-btn"
                title="导出当前筛选与排序后的结果（JSON 对象数组）"
                onClick={() => {
                  downloadJson(exportName, columns, viewRows.map((entry) => entry.row));
                  notify('success', '已导出 JSON');
                  markExportAchievement();
                }}
              >
                <FileJson size={12} /> 导出 JSON
              </button>
              <button
                className="link-btn"
                title="复制当前筛选与排序后的结果为 Markdown 表格"
                onClick={copyPageMarkdown}
              >
                <Copy size={12} /> 复制表格
              </button>
            </>
          )}
        </div>
      )}

      {findOpen && (
        <div className="grid-find-bar" data-testid="grid-find-bar">
          <Search size={12} />
          <input
            autoFocus
            value={findText}
            placeholder="在当前结果中查找…"
            onChange={(event) => setFindText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                moveFind(event.shiftKey ? -1 : 1);
              } else if (event.key === 'Escape') {
                setFindOpen(false);
                setFindText('');
              }
            }}
            spellCheck={false}
          />
          <span className="grid-find-count">
            {findMatches.length ? `${Math.min(findIndex + 1, findMatches.length)} / ${findMatches.length}` : '0 / 0'}
          </span>
          <button className="icon-btn tiny" title="上一个（Shift+Enter）" onClick={() => moveFind(-1)}>
            <ChevronUp size={13} />
          </button>
          <button className="icon-btn tiny" title="下一个（Enter）" onClick={() => moveFind(1)}>
            <ChevronDown size={13} />
          </button>
          <button
            className="icon-btn tiny"
            title="关闭"
            onClick={() => {
              setFindOpen(false);
              setFindText('');
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {selectable && selected.size > 0 && (
        <div className="grid-batch-bar" data-testid="grid-batch-bar">
          <span className="grid-batch-count">已选 {selected.size} 行</span>
          <button className="link-btn" onClick={copySelectedTsv} title="复制选中行为制表符分隔文本">
            <Copy size={12} /> 复制 TSV
          </button>
          <button className="link-btn" onClick={copySelectedJson} title="复制选中行为 JSON 对象数组">
            <FileJson size={12} /> 复制 JSON
          </button>
          <button className="link-btn" onClick={copySelectedMarkdown} title="复制选中行为 Markdown 表格">
            <Copy size={12} /> 复制 Markdown
          </button>
          {exportName && (
            <>
              <button className="link-btn" onClick={() => exportSelected('csv')} title="将选中行导出为 CSV">
                <Download size={12} /> 导出 CSV
              </button>
              <button className="link-btn" onClick={() => exportSelected('json')} title="将选中行导出为 JSON">
                <FileJson size={12} /> 导出 JSON
              </button>
            </>
          )}
          {tableName && (
            <>
              <button className="link-btn" onClick={() => copySelectedSql('insert')} title="复制选中行的 INSERT 语句">
                <Copy size={12} /> 复制 INSERT
              </button>
              {keyColumns.length > 0 && (
                <button className="link-btn" onClick={() => copySelectedSql('update')} title="复制选中行的 UPDATE 语句">
                  <Copy size={12} /> 复制 UPDATE
                </button>
              )}
              <button className="link-btn" onClick={exportSelectedSql} title="将选中行的 INSERT 语句导出为 .sql 文件">
                <Download size={12} /> 导出 SQL
              </button>
            </>
          )}
          {onCloneRows && (
            <button className="link-btn" onClick={cloneSelected} title="按选中行复制出新行">
              <CopyPlus size={12} /> 克隆选中
            </button>
          )}
          {onUpdateRows && (
            <button
              className="link-btn"
              disabled={!editableColumns.length}
              title={editableColumns.length ? '批量修改选中行的某一列' : '没有可修改的非主键列'}
              onClick={() =>
                setBatchEdit({ column: editableColumns[0] || '', value: '', setNull: false })
              }
            >
              <Pencil size={12} /> 批量修改列
            </button>
          )}
          {onDeleteRows && (
            <button className="link-btn danger" onClick={deleteSelected} title="逐行删除选中数据">
              <Trash2 size={12} /> 删除选中
            </button>
          )}
          <div className="spacer" />
          <button className="link-btn" onClick={() => setSelected(new Set())}>
            取消选择
          </button>
        </div>
      )}

      <div
        className={className('grid-body', loading && 'is-loading')}
        ref={bodyRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <table className="data-grid">
          <colgroup>
            {selectable && <col style={{ width: SELECT_WIDTH }} />}
            {rowNumbers && <col style={{ width: ROWNUM_WIDTH }} />}
            {visibleColumns.map((col) => (
              <col key={col} style={{ width: widthOf(col) }} />
            ))}
            {onDeleteRow && <col style={{ width: 46 }} />}
          </colgroup>
          <thead ref={headRef}>
            <tr>
              {selectable && (
                <th className="select-col">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    title="全选当前结果"
                    aria-label="全选当前结果"
                  />
                </th>
              )}
              {rowNumbers && <th className="rownum-col">#</th>}
              {visibleColumns.map((col, columnPosition) => {
                const sorted = serverMode
                  ? serverSort?.column === col
                  : localSort?.column === col;
                const dir = serverMode ? (serverSort?.dir === 'desc' ? -1 : 1) : localSort?.dir;
                const frozen = columnPosition < freeze;
                return (
                  <th
                    key={col}
                    title={`${col}${sorted ? '（再次点击切换排序）' : '（点击排序）'}｜拖动手柄调宽，双击自适应｜右键更多操作`}
                    className={className('sortable', sorted && 'sorted', frozen && 'frozen-col')}
                    style={frozen ? { position: 'sticky', left: freezeLeftOf(columnPosition), zIndex: 6 } : undefined}
                    onClick={() => toggleSort(col)}
                    onContextMenu={(event) => openContextMenu(event, col, null)}
                  >
                    <span className="th-inner">
                      {col}
                      {sorted ? (
                        dir === 1 ? (
                          <ArrowUp size={11} />
                        ) : (
                          <ArrowDown size={11} />
                        )
                      ) : (
                        <ArrowUpDown size={10} className="sort-hint" />
                      )}
                    </span>
                    <span
                      className="col-resizer"
                      title="拖动调整列宽，双击自适应"
                      onMouseDown={(event) => startResize(event, col)}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        autoFitColumn(col);
                      }}
                      onClick={(event) => event.stopPropagation()}
                    />
                  </th>
                );
              })}
              {onDeleteRow && <th className="row-actions-col" />}
            </tr>
            {onColumnFiltersChange && (
              <tr className="grid-filter-row">
                {selectable && <th className="select-col" />}
                {rowNumbers && <th className="rownum-col" />}
                {visibleColumns.map((col, columnPosition) => {
                  const frozen = columnPosition < freeze;
                  return (
                    <th
                      key={col}
                      className={frozen ? 'frozen-col' : undefined}
                      style={frozen ? { position: 'sticky', left: freezeLeftOf(columnPosition), zIndex: 6 } : undefined}
                    >
                      <input
                        value={String(filterValue(col) ?? '')}
                        placeholder="筛选…"
                        onChange={(event) => updateFilter(col, event.target.value)}
                        spellCheck={false}
                      />
                    </th>
                  );
                })}
                {onDeleteRow && <th className="row-actions-col" />}
              </tr>
            )}
          </thead>
          <tbody>
            {virtualize && restStart > pinnedCount && (
              <tr className="grid-spacer" aria-hidden="true">
                <td colSpan={rowSpan} style={{ height: (restStart - pinnedCount) * rowHeight }} />
              </tr>
            )}
            {renderedRows.map(({ entry, pinned }) => (
              <tr
                key={entry.index}
                data-row
                className={pinned >= 0 ? 'pinned-row' : undefined}
                style={
                  pinned >= 0
                    ? ({ '--pin-top': `${headerHeight + pinned * rowHeight}px` } as CSSProperties)
                    : undefined
                }
              >
                {selectable && (
                  <td className="select-col" onClick={(event) => event.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selected.has(entry.index)}
                      onChange={() => toggleRow(entry.index)}
                      aria-label={`选择第 ${from + entry.index} 行`}
                    />
                  </td>
                )}
                {rowNumbers && (
                  <td
                    className="rownum-col rownum-clickable"
                    title="查看整行详情"
                    onClick={() => setRowDetail(entry.index)}
                  >
                    {from + entry.index}
                  </td>
                )}
                {visibleColumns.map((col, columnPosition) => {
                  const value = entry.row[columnIndexMap.get(col) ?? -1];
                  const cellClass =
                    value === null || value === undefined
                      ? 'cell-null'
                      : typeof value === 'number'
                        ? 'cell-number'
                        : typeof value === 'boolean'
                          ? 'cell-bool'
                          : '';
                  const columnEditable =
                    editable &&
                    !keyColumns.some((key) => key.toLowerCase() === col.toLowerCase());
                  const isEditing =
                    editing?.row === entry.index && editing?.column === col;
                  const frozen = columnPosition < freeze;
                  const matched = matchKeys.has(`${entry.index}|${col}`);
                  const current =
                    currentMatch?.rowIndex === entry.index && currentMatch.column === col;
                  return (
                    <td
                      key={col}
                      className={className(
                        cellClass,
                        'cell-clickable',
                        isEditing && 'cell-editing',
                        frozen && 'frozen-col',
                        matched && 'cell-match',
                        current && 'cell-match-current'
                      )}
                      style={frozen ? { position: 'sticky', left: freezeLeftOf(columnPosition), zIndex: 3 } : undefined}
                      title={
                        columnEditable
                          ? `${value === null || value === undefined ? 'NULL' : String(value)}（双击编辑）`
                          : value === null || value === undefined
                            ? 'NULL'
                            : String(value)
                      }
                      onClick={() => {
                        if (isEditing) return;
                        if (onCellClick?.(entry.index, col, value ?? null)) return;
                        setDetail({
                          column: col,
                          value: value ?? null,
                          rowNumber: from + entry.index,
                          rowIndex: entry.index
                        });
                      }}
                      onDoubleClick={() => {
                        if (!columnEditable) return;
                        setEditing({
                          row: entry.index,
                          column: col,
                          value: value === null || value === undefined ? '' : String(value)
                        });
                      }}
                      onContextMenu={(event) => openContextMenu(event, col, entry.index)}
                    >
                      {isEditing ? (
                        <input
                          className="cell-editor"
                          autoFocus
                          value={editing?.value ?? ''}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) =>
                            setEditing((current) =>
                              current ? { ...current, value: event.target.value } : current
                            )
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              void commitEdit();
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              setEditing(null);
                            }
                          }}
                        />
                      ) : (
                        renderCellText(value, col, entry.index)
                      )}
                    </td>
                  );
                })}
                {onDeleteRow && (
                  <td className="row-actions-col">
                    <button
                      className="icon-btn tiny row-delete"
                      title="删除该行"
                      onClick={() => {
                        if (!window.confirm('确定删除该行吗？此操作会直接写入数据库，无法撤销。')) return;
                        void onDeleteRow(entry.index);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {virtualize && end < viewRows.length && (
              <tr className="grid-spacer" aria-hidden="true">
                <td colSpan={rowSpan} style={{ height: (viewRows.length - end) * rowHeight }} />
              </tr>
            )}
          </tbody>
        </table>
        {hiddenCount > 0 && (
          <div className="grid-columns-more">
            <span>
              仅显示前 {visibleColumns.length} 列（共 {columns.length} 列），导出 CSV / JSON 仍包含全部字段
            </span>
            <button className="link-btn" onClick={bumpColumnLimit}>
              显示更多列（剩余 {hiddenCount} 列）
            </button>
          </div>
        )}
        {!rows.length && !loading && !error && (
          <div className="grid-empty">
            <span>{emptyText}</span>
          </div>
        )}
        {rows.length > 0 && !viewRows.length && !loading && (
          <div className="grid-empty">
            <span>没有匹配「{filter}」的行</span>
          </div>
        )}
        {error && <div className="grid-error">{error}</div>}
        {loading && (
          <div className="grid-loading">
            <Loader2 size={16} className="spin" /> 读取中…
          </div>
        )}
      </div>

      {menu && (
        <div
          className="grid-context-menu"
          data-testid="grid-context-menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 220)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 300))
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="grid-context-title">
            {menu.rowIndex === null ? menu.column : `${menu.column} · 第 ${from + menu.rowIndex} 行`}
          </div>
          {menu.rowIndex !== null && (
            <>
              <button
                onClick={() => {
                  setRowDetail(menu.rowIndex as number);
                  setMenu(null);
                }}
              >
                查看整行详情
              </button>
              <button
                onClick={() =>
                  menuCopy(menuValue === null ? 'NULL' : String(menuValue), '已复制单元格值')
                }
              >
                复制该值
              </button>
              <button
                onClick={() => {
                  const row = rows[menu.rowIndex as number];
                  menuCopy(JSON.stringify(rowRecord(row || []), null, 2), '已复制整行为 JSON');
                }}
              >
                复制整行 JSON
              </button>
              {tableName && (
                <>
                  <button
                    onClick={() => {
                      const row = rows[menu.rowIndex as number];
                      const sql = row
                        ? buildSqlForRow('insert', row, columns, tableName, keyColumns, quoteStyle)
                        : null;
                      if (!sql) {
                        notify('info', '当前行没有可生成的数据');
                        return;
                      }
                      void navigator.clipboard.writeText(sql);
                      notify('success', '已复制 INSERT 语句');
                      setMenu(null);
                    }}
                  >
                    复制 INSERT
                  </button>
                  {keyColumns.length > 0 && (
                    <button
                      onClick={() => {
                        const row = rows[menu.rowIndex as number];
                        const sql = row
                          ? buildSqlForRow('update', row, columns, tableName, keyColumns, quoteStyle)
                          : null;
                        if (!sql) {
                          notify('info', '当前表缺少主键，无法生成 UPDATE');
                          return;
                        }
                        void navigator.clipboard.writeText(sql);
                        notify('success', '已复制 UPDATE 语句');
                        setMenu(null);
                      }}
                    >
                      复制 UPDATE
                    </button>
                  )}
                </>
              )}
            </>
          )}
          <button onClick={() => menuCopy(menu.column, '已复制列名')}>复制列名</button>
          <button onClick={() => copyColumnList('in')}>复制为 IN 列表</button>
          <button onClick={() => copyColumnList('values')}>复制为值列表</button>
          {onColumnFiltersChange && menu.rowIndex !== null && (
            <button onClick={filterByMenuValue}>
              {menuValue === null ? '筛选空值' : '按该值筛选'}
            </button>
          )}
          {menu.rowIndex === null && (
            <>
              <div className="grid-context-sep" />
              <button onClick={() => setColumnSort('asc')}>升序排序</button>
              <button onClick={() => setColumnSort('desc')}>降序排序</button>
              <button onClick={clearColumnSort}>清除排序</button>
            </>
          )}
          <div className="grid-context-sep" />
          <button
            onClick={() => {
              hideColumn(menu.column);
              setMenu(null);
            }}
          >
            隐藏该列
          </button>
          <button
            onClick={() => {
              showOnlyColumn(menu.column);
              setMenu(null);
            }}
          >
            仅显示该列
          </button>
        </div>
      )}

      {detail && (
        <div className="cell-detail" data-testid="cell-detail">
          <div className="cell-detail-head">
            <span className="cell-detail-col">{detail.column}</span>
            <span className="muted">第 {detail.rowNumber} 行</span>
            <div className="spacer" />
            {tableName && (
              <>
                <button
                  className="link-btn tiny"
                  data-testid="cell-copy-insert"
                  title="复制该行的 INSERT 语句"
                  onClick={() => copyRowSql('insert')}
                >
                  INSERT
                </button>
                {keyColumns.length > 0 && (
                  <button
                    className="link-btn tiny"
                    data-testid="cell-copy-update"
                    title="复制该行的 UPDATE 语句"
                    onClick={() => copyRowSql('update')}
                  >
                    UPDATE
                  </button>
                )}
              </>
            )}
            <button className="icon-btn tiny" title="复制内容" onClick={copyDetail}>
              <Copy size={12} />
            </button>
            <button
              className="icon-btn tiny"
              title="关闭"
              data-testid="cell-detail-close"
              onClick={() => setDetail(null)}
            >
              <X size={13} />
            </button>
          </div>
          <CellDetailBody value={detail.value} />
        </div>
      )}

      {rowDetail !== null && detailRow && detailRecord && (
        <>
          <div className="row-detail-mask" onClick={() => setRowDetail(null)} />
          <aside className="row-detail-drawer" data-testid="row-detail-drawer">
            <div className="row-detail-head">
              <span className="row-detail-title">整行详情</span>
              <span className="muted">第 {from + rowDetail} 行</span>
              <div className="spacer" />
              <button
                className="link-btn tiny"
                title="复制该行 JSON"
                onClick={() => {
                  void navigator.clipboard.writeText(JSON.stringify(detailRecord, null, 2));
                  notify('success', '已复制整行为 JSON');
                }}
              >
                <Copy size={11} /> JSON
              </button>
              <button className="icon-btn tiny" title="关闭" onClick={() => setRowDetail(null)}>
                <X size={13} />
              </button>
            </div>
            <div className="row-detail-list">
              {columns.map((column) => {
                const index = columnIndexMap.get(column) ?? -1;
                const value = index >= 0 ? detailRow[index] ?? null : null;
                const fk = fkMap.get(column.toLowerCase());
                return (
                  <div className="row-detail-row" key={column}>
                    <span className="row-detail-key">{column}</span>
                    <span className={className('row-detail-value', (value === null || value === undefined) && 'is-null')}>
                      {value === null || value === undefined ? 'NULL' : String(value)}
                    </span>
                    {fk && value !== null && value !== undefined && onForeignKeyNavigate && (
                      <button
                        className="link-btn tiny row-detail-fk"
                        title={`跳到 ${fk.table}.${fk.toColumn}`}
                        onClick={() => {
                          onForeignKeyNavigate(fk.table, fk.toColumn, value);
                          setRowDetail(null);
                        }}
                      >
                        <Link2 size={11} /> {fk.table}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </>
      )}

      {(onPageChange || onPageSizeChange) && (
        <div className="grid-footer">
          <div className="grid-total">
            {total !== undefined ? (
              <>
                共 <b>{formatNumber(total)}</b> 行 · 当前 {from}–{to}
              </>
            ) : (
              <>本次返回 {rows.length} 行</>
            )}
          </div>
          <div className="grid-pager">
            {onPageSizeChange && (
              <select
                className="page-size"
                value={pageSize}
                onChange={(event) => onPageSizeChange(Number(event.target.value))}
                title="每页行数"
              >
                {[50, 100, 200, 500].map((size) => (
                  <option key={size} value={size}>
                    {size} 行 / 页
                  </option>
                ))}
              </select>
            )}
            {onPageChange && (
              <>
                <button className="icon-btn tiny" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
                  <ChevronLeft size={14} />
                </button>
                <div className="page-jump">
                  <input
                    value={pageInput}
                    onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, ''))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitPage();
                      }
                    }}
                    onBlur={commitPage}
                    inputMode="numeric"
                    aria-label="跳转页码"
                  />
                  <span>/ {pages}</span>
                </div>
                <button
                  className="icon-btn tiny"
                  disabled={page >= pages}
                  onClick={() => onPageChange(page + 1)}
                >
                  <ChevronRight size={14} />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {batchEdit && (
        <div className="overlay" onMouseDown={() => setBatchEdit(null)}>
          <div
            className="dialog batch-edit-dialog"
            data-testid="batch-edit-dialog"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog-head">
              <div>
                <h3>批量修改 {selected.size} 行</h3>
                <p>选中的行会逐行写入数据库，主键列不可批量修改。</p>
              </div>
              <button className="icon-btn" onClick={() => setBatchEdit(null)}>
                <X size={16} />
              </button>
            </header>
            <div className="dialog-body">
              <div className="field">
                <label>目标列</label>
                <select
                  value={batchEdit.column}
                  onChange={(event) =>
                    setBatchEdit((current) =>
                      current ? { ...current, column: event.target.value } : current
                    )
                  }
                >
                  {editableColumns.map((column) => (
                    <option key={column} value={column}>
                      {column}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>新值</label>
                <input
                  value={batchEdit.value}
                  disabled={batchEdit.setNull}
                  placeholder={batchEdit.setNull ? '将写入 NULL' : '输入新值，留空视为 NULL'}
                  onChange={(event) =>
                    setBatchEdit((current) =>
                      current ? { ...current, value: event.target.value } : current
                    )
                  }
                  spellCheck={false}
                  autoFocus
                />
              </div>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={batchEdit.setNull}
                  onChange={(event) =>
                    setBatchEdit((current) =>
                      current ? { ...current, setNull: event.target.checked } : current
                    )
                  }
                />
                设为 NULL
              </label>
            </div>
            <footer className="dialog-foot">
              <div className="spacer" />
              <button className="btn ghost" onClick={() => setBatchEdit(null)}>
                取消
              </button>
              <button className="btn primary" onClick={applyBatchEdit} disabled={!batchEdit.column}>
                应用到 {selected.size} 行
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
