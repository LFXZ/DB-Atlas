import { useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  GitCompare,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Shuffle,
  Star,
  Table2,
  Unplug,
  Boxes,
  Columns3,
  Key,
  BookOpen
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { className, formatNumber } from '../lib/format';
import type { ColumnSearchHit, TableInfo } from '../../shared/types';

function TableIcon({ kind }: { kind: TableInfo['kind'] }) {
  if (kind === 'view') return <Eye size={14} className="ic-view" />;
  if (kind === 'collection') return <Boxes size={14} className="ic-collection" />;
  if (kind === 'keygroup') return <Key size={14} className="ic-key" />;
  return <Table2 size={14} className="ic-table" />;
}

export default function ObjectTree() {
  const session = useAppStore((s) => s.session);
  const schemas = useAppStore((s) => s.schemas);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const loadSchema = useAppStore((s) => s.loadSchema);
  const tables = useAppStore((s) => s.tables);
  const tablesLoading = useAppStore((s) => s.tablesLoading);
  const tablesTotal = useAppStore((s) => s.tablesTotal);
  const tablesLoadingMore = useAppStore((s) => s.tablesLoadingMore);
  const loadMoreTables = useAppStore((s) => s.loadMoreTables);
  const searchTables = useAppStore((s) => s.searchTables);
  const expanded = useAppStore((s) => s.expanded);
  const toggleExpanded = useAppStore((s) => s.toggleExpanded);
  const ensureColumns = useAppStore((s) => s.ensureColumns);
  const columnsCache = useAppStore((s) => s.columnsCache);
  const schemaFks = useAppStore((s) => s.schemaFks);
  const openTable = useAppStore((s) => s.openTable);
  const disconnect = useAppStore((s) => s.disconnect);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const tabs = useAppStore((s) => s.tabs);
  const setCompareOpen = useAppStore((s) => s.setCompareOpen);
  const notify = useAppStore((s) => s.notify);
  const [search, setSearch] = useState('');
  const [columnHits, setColumnHits] = useState<ColumnSearchHit[]>([]);
  const [hitsLoading, setHitsLoading] = useState(false);
  const [renderLimit, setRenderLimit] = useState(300);
  const [pins, setPins] = useState<Set<string>>(new Set());
  const pinStorageKey = session ? `dbatlas:pins:${session.connectionId}` : null;
  const keyword = search.trim();
  // 几十万张表时，把筛选放到低优先级渲染，保证输入框输入不卡顿。
  const deferredKeyword = useDeferredValue(keyword);
  const previousKeyword = useRef('');

  useEffect(() => {
    setRenderLimit(300);
  }, [search, activeSchema]);

  // 每个连接单独保存置顶的表，方便快速回到常用表。
  useEffect(() => {
    if (!pinStorageKey) {
      setPins(new Set());
      return;
    }
    try {
      const raw = localStorage.getItem(pinStorageKey);
      const list = raw ? (JSON.parse(raw) as string[]) : [];
      setPins(new Set(Array.isArray(list) ? list : []));
    } catch {
      setPins(new Set());
    }
  }, [pinStorageKey]);

  const togglePin = (event: MouseEvent, name: string) => {
    event.stopPropagation();
    const key = `${activeSchema}.${name}`;
    const next = new Set(pins);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPins(next);
    if (pinStorageKey) {
      try {
        localStorage.setItem(pinStorageKey, JSON.stringify([...next]));
      } catch {
        // 忽略存储异常
      }
    }
  };

  useEffect(() => {
    if (!session) return;
    if (deferredKeyword) {
      previousKeyword.current = deferredKeyword;
      return;
    }
    if (previousKeyword.current) {
      previousKeyword.current = '';
      void loadSchema(activeSchema);
    }
  }, [deferredKeyword, session, activeSchema, loadSchema]);

  // 表名搜索走服务端分页：未加载到内存的表也能被搜到。
  useEffect(() => {
    if (!session || !deferredKeyword) return;
    const timer = setTimeout(() => {
      void searchTables(deferredKeyword);
    }, 300);
    return () => clearTimeout(timer);
  }, [session, activeSchema, deferredKeyword, searchTables]);

  const activeTableName = tabs.find((t) => t.id === activeTabId)?.table;

  useEffect(() => {
    if (!session || keyword.length < 2) {
      setColumnHits([]);
      setHitsLoading(false);
      return;
    }
    let cancelled = false;
    setHitsLoading(true);
    const timer = setTimeout(() => {
      window.dbx
        .searchColumns(session.sessionId, activeSchema, keyword)
        .then((hits) => {
          if (!cancelled) setColumnHits(hits);
        })
        .catch(() => {
          if (!cancelled) setColumnHits([]);
        })
        .finally(() => {
          if (!cancelled) setHitsLoading(false);
        });
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session, activeSchema, keyword]);

  const filtered = useMemo(() => {
    if (!deferredKeyword) return tables;
    const needle = deferredKeyword.toLowerCase();
    return tables.filter(
      (t) =>
        t.name.toLowerCase().includes(needle) ||
        (t.displayName || '').toLowerCase().includes(needle) ||
        (t.comment || '').toLowerCase().includes(needle)
    );
  }, [tables, deferredKeyword]);

  const grouped = useMemo(() => {
    const buckets: Record<TableInfo['kind'], TableInfo[]> = {
      table: [],
      view: [],
      collection: [],
      keygroup: []
    };
    for (const table of filtered) buckets[table.kind].push(table);
    const isPinned = (name: string) => pins.has(`${activeSchema}.${name}`);
    for (const bucket of Object.values(buckets)) {
      bucket.sort((a, b) => Number(isPinned(b.name)) - Number(isPinned(a.name)));
    }
    const groups: { label: string; items: TableInfo[] }[] = [];
    if (buckets.table.length) groups.push({ label: '数据表', items: buckets.table });
    if (buckets.view.length) groups.push({ label: '视图', items: buckets.view });
    if (buckets.collection.length) groups.push({ label: '集合', items: buckets.collection });
    if (buckets.keygroup.length) groups.push({ label: '键分组', items: buckets.keygroup });
    return groups;
  }, [filtered, pins, activeSchema]);

  const limited = useMemo(() => {
    let remaining = renderLimit;
    return grouped.map((group) => {
      const items = group.items.slice(0, Math.max(0, remaining));
      remaining -= items.length;
      return { ...group, items, hidden: group.items.length - items.length };
    });
  }, [grouped, renderLimit]);
  const shownCount = limited.reduce((sum, group) => sum + group.items.length, 0);
  const hiddenCount = Math.max(0, filtered.length - shownCount);

  const dictionaryTableCount = useMemo(
    () => tables.filter((table) => table.dictionary).length,
    [tables]
  );

  const fkTables = useMemo(() => {
    const set = new Set<string>();
    for (const fk of schemaFks) {
      set.add(fk.fromTable);
      set.add(fk.toTable);
    }
    return set;
  }, [schemaFks]);

  const openRandomTable = () => {
    const candidates = tables.filter(
      (table) => table.kind === 'table' || table.kind === 'collection'
    );
    if (!candidates.length) {
      notify('info', '还没有可打开的表');
      return;
    }
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    openTable(activeSchema, pick.name);
    notify('info', `随便看看：${pick.name}`);
  };

  if (!session) return null;

  return (
    <aside className="explorer">
      <div className="explorer-head">
        <div className="explorer-title">
          <Columns3 size={14} />
          <span>对象</span>
        </div>
        <div className="explorer-tools">
          <button className="icon-btn tiny" title="随便看看：随机打开一张表" onClick={openRandomTable}>
            <Shuffle size={13} />
          </button>
          <button
            className="icon-btn tiny"
            data-testid="open-schema-compare"
            title={schemas.length < 2 ? '当前连接只有一个 Schema' : '对比两个 Schema'}
            onClick={() => setCompareOpen(true)}
          >
            <GitCompare size={13} />
          </button>
          <button className="icon-btn tiny" title="刷新对象" onClick={() => void loadSchema(activeSchema, true)}>
            <RefreshCw size={13} />
          </button>
          <button className="icon-btn tiny" title="断开连接" onClick={() => void disconnect()}>
            <Unplug size={13} />
          </button>
        </div>
      </div>

      {schemas.length > 1 ? (
        <select className="schema-select" value={activeSchema} onChange={(event) => void loadSchema(event.target.value)}>
          {schemas.map((schema) => (
            <option key={schema} value={schema}>
              {schema}
            </option>
          ))}
        </select>
      ) : (
        <div className="schema-static">{activeSchema || 'main'}</div>
      )}

      <div className="tree-search">
        <Search size={13} />
        <input
          data-testid="tree-search"
          placeholder="搜索表 / 字段…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          spellCheck={false}
        />
      </div>

      <div className="tree-scroll">
        {tablesLoading && (
          <div className="tree-loading">
            <Loader2 size={14} className="spin" /> 正在读取元数据…
          </div>
        )}
        {!tablesLoading &&
          limited.map((group) => (
            <div className="tree-group" key={group.label}>
              <div className="tree-group-label">
                {group.label}
                <span>{group.items.length}</span>
              </div>
              {group.items.map((table) => {
                const key = `${activeSchema}.${table.name}`;
                const isOpen = Boolean(expanded[key]);
                const columns = columnsCache[key];
                const hasFk = fkTables.has(table.name);
                const pinned = pins.has(`${activeSchema}.${table.name}`);
                return (
                  <div className="tree-node" key={table.name}>
                    <div
                      className={className('tree-row', activeTableName === table.name && 'active', pinned && 'pinned')}
                      data-testid={`tree-table-${table.name}`}
                      onClick={() => openTable(activeSchema, table.name)}
                    >
                      <button
                        className="tree-chevron"
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleExpanded(key);
                          if (!isOpen) void ensureColumns(table.name);
                        }}
                      >
                        {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>
                      <TableIcon kind={table.kind} />
                      <span
                        className="tree-name"
                        title={[table.name, table.displayName || table.comment].filter(Boolean).join(' · ')}
                      >
                        {table.name}
                        {table.displayName && <span className="tree-display">{table.displayName}</span>}
                      </span>
                      {table.dictionary && <BookOpen size={10} className="dict-mark" />}
                      {hasFk && <Link2 size={11} className="fk-mark" />}
                      <button
                        className={className('tree-pin', pinned && 'pinned')}
                        title={pinned ? '取消置顶' : '置顶该表'}
                        aria-label={pinned ? '取消置顶' : '置顶该表'}
                        onClick={(event) => togglePin(event, table.name)}
                      >
                        <Star size={11} fill={pinned ? 'currentColor' : 'none'} />
                      </button>
                      {table.rowCount !== undefined && (
                        <span className="tree-count">{formatNumber(table.rowCount)}</span>
                      )}
                    </div>
                    {isOpen && (
                      <div className="tree-columns">
                        {!columns && <div className="tree-col-empty">加载字段…</div>}
                        {columns?.map((col) => (
                          <div className="tree-col" key={col.name}>
                            {col.primaryKey ? (
                              <KeyRound size={11} className="col-pk" />
                            ) : (
                              <span className="col-dot" />
                            )}
                            <span
                              className="col-name"
                              title={[col.name, col.comment].filter(Boolean).join(' · ')}
                            >
                              {col.name}
                            </span>
                            <span className="col-type">{col.dataType}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        {hiddenCount > 0 ? (
          <button className="tree-more-btn" onClick={() => setRenderLimit((v) => v + 300)}>
            显示更多（剩余 {hiddenCount.toLocaleString('zh-CN')} 个）
          </button>
        ) : tables.length < tablesTotal ? (
          <button
            className="tree-more-btn"
            disabled={tablesLoadingMore}
            onClick={() => void loadMoreTables()}
          >
            {tablesLoadingMore
              ? '正在加载更多对象…'
              : `加载更多对象（已加载 ${tables.length.toLocaleString('zh-CN')} / ${tablesTotal.toLocaleString('zh-CN')}）`}
          </button>
        ) : null}
        {keyword.length >= 2 && (
          <div className="tree-hits" data-testid="tree-column-hits">
            <div className="tree-group-label">
              字段匹配
              <span>
                {hitsLoading ? '…' : columnHits.length}
                {!hitsLoading && columnHits.length >= 200 ? '+' : ''}
              </span>
            </div>
            {hitsLoading && (
              <div className="tree-loading">
                <Loader2 size={13} className="spin" /> 搜索字段…
              </div>
            )}
            {!hitsLoading && columnHits.length === 0 && (
              <div className="tree-col-empty">没有匹配的字段</div>
            )}
            {columnHits.slice(0, 40).map((hit) => (
              <button
                className="tree-hit"
                key={`${hit.table}.${hit.column}`}
                onClick={() => openTable(activeSchema, hit.table)}
                title={[`${hit.table}.${hit.column}`, hit.dataType, hit.comment].filter(Boolean).join(' · ')}
              >
                <Table2 size={12} className="hit-icon" />
                <span className="hit-table">{hit.table}</span>
                <span className="hit-col">{hit.column}</span>
                {hit.dictionary && <BookOpen size={10} className="dict-mark" />}
                <span className="hit-type">{hit.dataType}</span>
              </button>
            ))}
            {columnHits.length > 40 && (
              <div className="tree-col-empty">还有 {columnHits.length - 40} 个匹配字段…</div>
            )}
          </div>
        )}
        {!tablesLoading && !grouped.length && !(keyword.length >= 2 && (hitsLoading || columnHits.length > 0)) && (
          <div className="tree-loading">没有匹配的对象</div>
        )}
      </div>

      <div className="explorer-foot">
        <span>
          {tablesTotal > tables.length
            ? `${tables.length.toLocaleString('zh-CN')} / ${tablesTotal.toLocaleString('zh-CN')} 个对象`
            : `${tables.length.toLocaleString('zh-CN')} 个对象`}
        </span>
        <span className="dot-sep" />
        <span>{schemaFks.length} 条外键</span>
        {dictionaryTableCount > 0 && (
          <>
            <span className="dot-sep" />
            <span className="dict-foot">已加载 {dictionaryTableCount} 张命中字典</span>
          </>
        )}
      </div>
    </aside>
  );
}
