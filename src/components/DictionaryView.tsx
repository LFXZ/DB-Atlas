import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  FileArchive,
  Loader2,
  RefreshCw,
  Search,
  Upload,
  X
} from 'lucide-react';
import type {
  DictionaryColumnDetail,
  DictionaryTableDetail,
  DictionaryTablePage,
  DictionaryTableSummary
} from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { className, formatNumber } from '../lib/format';

const PAGE_SIZE = 100;
const sameName = (a?: string | null, b?: string | null) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export default function DictionaryView() {
  const dictionary = useAppStore((s) => s.dictionary);
  const openDictionary = useAppStore((s) => s.openDictionary);
  const notify = useAppStore((s) => s.notify);

  const [tableKeyword, setTableKeyword] = useState('');
  const [columnKeyword, setColumnKeyword] = useState('');
  const [page, setPage] = useState<DictionaryTablePage | null>(null);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<DictionaryTableDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreLoading, setMoreLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const tableOffsetRef = useRef(0);
  const tableRequestSeq = useRef(0);
  const columnSearchRef = useRef<HTMLInputElement>(null);

  // 表内字段搜索只过滤已经加载的当前表，不查询其他表。
  const normalizedColumnKeyword = columnKeyword.trim().toLowerCase();
  const filteredColumns = useMemo(() => {
    const columns = detail?.columns || [];
    if (!normalizedColumnKeyword) return columns;
    return columns.filter((column) =>
      [
        column.name,
        column.displayName,
        column.dataType,
        column.defaultValue,
        column.enumValues,
        column.tag,
        column.referenceTable
      ].some((value) => String(value || '').toLowerCase().includes(normalizedColumnKeyword))
    );
  }, [detail, normalizedColumnKeyword]);

  useEffect(() => {
    if (!dictionary?.imported) {
      setPage(null);
      setDetail(null);
      setSelected('');
      return;
    }
    let cancelled = false;
    const requestSeq = ++tableRequestSeq.current;
    setLoading(true);
    setMoreLoading(false);
    setError(null);
    const timer = setTimeout(() => {
      window.dbx
        .dictionaryTables({ keyword: tableKeyword, offset: 0, limit: PAGE_SIZE })
        .then((result) => {
          if (cancelled || requestSeq !== tableRequestSeq.current) return;
          setPage(result);
          tableOffsetRef.current = result.tables.length;
          setSelected((prev) =>
            result.tables.some((item) => sameName(item.table, prev))
              ? prev
              : result.tables[0]?.table || ''
          );
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dictionary?.imported, dictionary?.importedAt, tableKeyword, refreshToken]);

  useEffect(() => {
    setColumnKeyword('');
  }, [selected]);

  useEffect(() => {
    if (!selected) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetail((prev) => (prev && sameName(prev.table, selected) ? prev : null));
    window.dbx
      .dictionaryTableDetail(selected)
      .then((result) => {
        if (!cancelled) {
          setDetail(result);
          if (result) {
            setPage((prev) =>
              prev
                ? {
                    ...prev,
                    tables: prev.tables.map((item) =>
                      sameName(item.table, result.table)
                        ? {
                            ...item,
                            columnCount: result.columns.length,
                            displayName: result.displayName,
                            comment: result.comment
                          }
                        : item
                    )
                  }
                : prev
            );
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, refreshToken]);

  const loadMore = useCallback(async () => {
    if (!page?.hasMore || moreLoading) return;
    setMoreLoading(true);
    const requestSeq = tableRequestSeq.current;
    try {
      const next = await window.dbx.dictionaryTables({
        keyword: tableKeyword,
        offset: tableOffsetRef.current,
        limit: PAGE_SIZE
      });
      if (requestSeq !== tableRequestSeq.current) return;
      tableOffsetRef.current += next.tables.length;
      setPage((prev) => {
        const current = prev?.tables || page.tables;
        return {
          ...next,
          tables: [
            ...current,
            ...next.tables.filter(
              (item) => !current.some((existing) => sameName(existing.table, item.table))
            )
          ]
        };
      });
    } catch (err) {
      if (requestSeq === tableRequestSeq.current) {
        notify('error', err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (requestSeq === tableRequestSeq.current) setMoreLoading(false);
    }
  }, [page, tableKeyword, moreLoading, notify]);

  const refresh = () => setRefreshToken((value) => value + 1);
  const hasColumnFilter = Boolean(normalizedColumnKeyword);

  return (
    <div className="view dictionary-view" data-testid="dictionary-view">
      <header className="view-header">
        <div className="view-title">
          <span className="view-avatar dictionary-avatar">
            <BookOpen size={18} />
          </span>
          <div className="view-heading">
            <h2>离线数据字典</h2>
            <div className="view-meta">
              {dictionary?.imported ? (
                <>
                  <span className="meta-chip">
                    {formatNumber(dictionary.tableCount)} 张表
                  </span>
                  <span className="meta-chip">
                    {formatNumber(dictionary.columnCount)} 个字段
                  </span>
                  <span className="meta-chip">{formatNumber(dictionary.moduleCount)} 个模块</span>
                  {dictionary.fileName && <span className="meta-chip mono">{dictionary.fileName}</span>}
                </>
              ) : (
                <span className="meta-chip">尚未导入字典</span>
              )}
            </div>
          </div>
        </div>
        <div className="view-actions">
          {dictionary?.imported && (
            <>
              <div className="health-search dict-table-search">
                <Search size={13} />
                <input
                  data-testid="dictionary-search"
                  placeholder="搜索表名 / 中文名 / 模块…"
                  value={tableKeyword}
                  onChange={(event) => setTableKeyword(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && tableKeyword) setTableKeyword('');
                  }}
                  maxLength={200}
                  spellCheck={false}
                  aria-label="搜索字典表"
                />
                {tableKeyword && (
                  <button
                    className="dict-search-clear"
                    aria-label="清空表搜索"
                    onClick={() => setTableKeyword('')}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <button className="btn ghost small" onClick={refresh} disabled={loading}>
                <RefreshCw size={13} className={loading ? 'spin' : undefined} /> 刷新
              </button>
            </>
          )}
          <button className="btn ghost small" data-testid="dictionary-manage" onClick={openDictionary}>
            <Upload size={13} /> {dictionary?.imported ? '管理字典' : '导入字典'}
          </button>
        </div>
      </header>

      {dictionary?.imported ? (
        <div className="view-body dict-browse">
          <aside className="dict-browse-side">
            <div className="dict-browse-side-head">
              <span>
                {page ? `${formatNumber(page.total)} 张表` : '字典表'}
                {tableKeyword ? ' · 搜索结果' : ''}
              </span>
              {dictionary.importedAt && (
                <span className="dict-browse-time">
                  {new Date(dictionary.importedAt).toLocaleDateString('zh-CN')}
                </span>
              )}
            </div>
            <div className="dict-browse-list">
              {(page?.tables || []).map((item: DictionaryTableSummary) => (
                <button
                  key={item.table}
                  className={className('dict-table-item', sameName(selected, item.table) && 'active')}
                  data-testid={`dict-table-${item.table}`}
                  onClick={() => setSelected(item.table)}
                  title={item.comment || item.table}
                >
                  <span className="dict-table-item-name">{item.displayName || item.table}</span>
                  {item.displayName && <span className="dict-table-item-code mono">{item.table}</span>}
                  <span className="dict-table-item-meta">
                    {item.module || '未分组'} · {formatNumber(item.columnCount)} 字段
                  </span>
                </button>
              ))}
              {page && page.tables.length === 0 && !loading && (
                <div className="side-empty">
                  {tableKeyword ? '没有匹配的表' : '字典中没有可展示的表'}
                </div>
              )}
              {loading && (
                <div className="dict-browse-loading">
                  <Loader2 size={14} className="spin" /> 读取字典…
                </div>
              )}
              {page?.hasMore && (
                <button className="btn ghost small dict-browse-more" onClick={() => void loadMore()} disabled={moreLoading}>
                  {moreLoading ? <Loader2 size={13} className="spin" /> : null}
                  {moreLoading ? '加载中' : '加载更多'}
                </button>
              )}
            </div>
          </aside>

          <section className="dict-browse-main">
            {error && <div className="inline-error">{error}</div>}
            {detail ? (
              <>
                <div className="dict-detail-head">
                  <div>
                    <h3>{detail.displayName || detail.table}</h3>
                    <div className="view-meta">
                      {detail.displayName && <span className="meta-chip mono">{detail.table}</span>}
                      {detail.module && <span className="meta-chip">{detail.module}</span>}
                      <span className="meta-chip">
                        {hasColumnFilter
                          ? `${formatNumber(filteredColumns.length)} / ${formatNumber(detail.columns.length)} 个字段`
                          : `${formatNumber(detail.columns.length)} 个字段`}
                      </span>
                    </div>
                    {detail.comment && <p className="dict-detail-comment">{detail.comment}</p>}
                  </div>
                  <div className="dict-detail-tools">
                    <div className="health-search dict-column-search">
                      <Search size={13} />
                      <input
                        ref={columnSearchRef}
                        data-testid="dict-column-search"
                        value={columnKeyword}
                        onChange={(event) => setColumnKeyword(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && columnKeyword) {
                            event.preventDefault();
                            setColumnKeyword('');
                          }
                        }}
                        placeholder="在当前表中搜索字段…"
                        maxLength={200}
                        spellCheck={false}
                        aria-label="在当前表中搜索字段"
                      />
                      {columnKeyword && (
                        <button
                          className="dict-search-clear"
                          aria-label="清空字段搜索"
                          data-testid="dict-column-search-clear"
                          onClick={() => {
                            setColumnKeyword('');
                            columnSearchRef.current?.focus();
                          }}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                    {detailLoading && <Loader2 size={14} className="spin" />}
                  </div>
                </div>

                <div className="stats-table-wrap dict-column-wrap">
                  <table className="stats-table dict-column-table">
                    <thead>
                      <tr>
                        <th>字段名</th>
                        <th>中文名</th>
                        <th>类型</th>
                        <th>必填</th>
                        <th>主键</th>
                        <th>默认值</th>
                        <th>枚举 / 取值范围</th>
                        <th>标签</th>
                        <th>引用表</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredColumns.map((column: DictionaryColumnDetail) => (
                        <tr key={column.name} data-testid={`dict-column-row-${column.name}`}>
                          <td className="mono dict-field-name">{column.name}</td>
                          <td>{column.displayName || <span className="dict-empty-cell">—</span>}</td>
                          <td>{column.dataType || <span className="dict-empty-cell">—</span>}</td>
                          <td>
                            {column.required ? (
                              <span className="dict-flag required">
                                <CheckCircle2 size={10} /> 必填
                              </span>
                            ) : (
                              <span className="dict-empty-cell">否</span>
                            )}
                          </td>
                          <td>
                            {column.isPk ? (
                              <span className="dict-flag pk">主键</span>
                            ) : (
                              <span className="dict-empty-cell">—</span>
                            )}
                          </td>
                          <td>{column.defaultValue || <span className="dict-empty-cell">—</span>}</td>
                          <td className="dict-enum-cell">
                            {column.enumValues || <span className="dict-empty-cell">—</span>}
                          </td>
                          <td>
                            {column.tag ? (
                              <span className="conn-tag">{column.tag}</span>
                            ) : (
                              <span className="dict-empty-cell">—</span>
                            )}
                          </td>
                          <td className="mono">
                            {column.referenceTable || <span className="dict-empty-cell">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {hasColumnFilter && filteredColumns.length === 0 && !detailLoading && (
                    <div className="empty-state dict-search-empty" data-testid="dict-column-empty">
                      <Search size={22} />
                      <p>当前表中没有匹配的字段，可尝试字段名、中文名、类型、枚举值或标签。</p>
                      <button className="btn ghost small" onClick={() => setColumnKeyword('')}>
                        清空字段搜索
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="empty-state">
                <BookOpen size={22} />
                <p>{detailLoading ? '正在读取表字段…' : '从左侧选择一张表查看字段说明。'}</p>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="view-body">
          <div className="dict-browse-empty">
            <span className="dict-empty-icon">
              <BookOpen size={26} />
            </span>
            <b>还没有导入离线数据字典</b>
            <p>
              导入 HTML 导出包、Excel、CSV 或 JSON 后，可在这里按表浏览字段中文名、类型、必填、枚举、
              标签与引用关系。
            </p>
            <button className="btn primary" data-testid="dictionary-empty-import" onClick={openDictionary}>
              <FileArchive size={14} /> 导入数据字典
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
