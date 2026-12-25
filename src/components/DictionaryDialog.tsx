import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  FileArchive,
  FileDiff,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import type {
  DictionaryColumnMapping,
  DictionaryDiff,
  DictionaryPreview
} from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { downloadCsv } from '../lib/csv';

function formatBytes(bytes?: number): string {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

const PHASE_LABEL: Record<string, string> = {
  reading: '读取文件',
  index: '解析目录',
  models: '解析模型',
  writing: '写入索引',
  done: '完成'
};

type WizardRoleKey =
  | 'table'
  | 'tableDisplay'
  | 'tableComment'
  | 'module'
  | 'column'
  | 'columnDisplay'
  | 'dataType'
  | 'required'
  | 'defaultValue'
  | 'enumValues'
  | 'tag'
  | 'isPk'
  | 'refTable';

const WIZARD_ROLES: { key: WizardRoleKey; label: string; required?: boolean }[] = [
  { key: 'table', label: '表名' },
  { key: 'column', label: '字段名', required: true },
  { key: 'columnDisplay', label: '字段中文名' },
  { key: 'dataType', label: '字段类型' },
  { key: 'required', label: '是否必填' },
  { key: 'isPk', label: '是否主键' },
  { key: 'defaultValue', label: '默认值' },
  { key: 'enumValues', label: '枚举 / 取值范围' },
  { key: 'tag', label: '标签' },
  { key: 'refTable', label: '关联表 / 外键' },
  { key: 'module', label: '所属模块' },
  { key: 'tableDisplay', label: '表中文名' },
  { key: 'tableComment', label: '表说明' }
];

export default function DictionaryDialog() {
  const dictionary = useAppStore((s) => s.dictionary);
  const importing = useAppStore((s) => s.dictImporting);
  const progress = useAppStore((s) => s.dictProgress);
  const session = useAppStore((s) => s.session);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const notify = useAppStore((s) => s.notify);
  const tables = useAppStore((s) => s.tables);
  const tablesTotal = useAppStore((s) => s.tablesTotal);
  const closeDictionary = useAppStore((s) => s.closeDictionary);
  const openDictionaryView = useAppStore((s) => s.openDictionaryView);
  const importDictionary = useAppStore((s) => s.importDictionary);
  const previewDictionary = useAppStore((s) => s.previewDictionary);
  const cancelDictionaryImport = useAppStore((s) => s.cancelDictionaryImport);
  const clearDictionary = useAppStore((s) => s.clearDictionary);
  const [wizard, setWizard] = useState<DictionaryPreview | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [previewing, setPreviewing] = useState(false);

  const coveredTables = useMemo(
    () => tables.filter((table) => table.dictionary).length,
    [tables]
  );
  const [diff, setDiff] = useState<DictionaryDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);

  const loadDiff = async () => {
    if (!session) return;
    setDiffLoading(true);
    try {
      setDiff(await window.dbx.dictionaryDiff(session.sessionId, activeSchema));
      setDiffOpen(true);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setDiffLoading(false);
    }
  };

  const exportDiff = () => {
    if (!diff) return;
    const rows: (string | number | null)[][] = [];
    for (const table of diff.missingTables) rows.push(['表未收录', table, null, null, null]);
    for (const item of diff.missingColumns) {
      rows.push(['字段未收录', item.table, item.column, item.dataType, null]);
    }
    for (const item of diff.typeMismatches) {
      rows.push(['类型冲突', item.table, item.column, item.dbType, item.dictType]);
    }
    for (const table of diff.extraDictionaryTables) {
      rows.push(['字典多余表', table, null, null, null]);
    }
    downloadCsv(`${diff.schema}-dictionary-diff`, ['问题类型', '表', '字段', '数据库类型', '字典类型'], rows);
    notify('success', '字典差异报告已导出');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !importing) closeDictionary();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeDictionary, importing]);

  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : progress?.phase === 'reading'
        ? 6
        : progress?.phase === 'done'
          ? 100
          : 0;

  const handleClear = () => {
    if (importing) return;
    if (window.confirm('确定清除已导入的离线数据字典吗？清除后表/字段的中文名与补全主键将不再显示。')) {
      void clearDictionary();
    }
  };

  const startImport = async () => {
    if (importing || previewing) return;
    setPreviewing(true);
    try {
      const preview = await previewDictionary();
      if (!preview) return;
      if (!preview.supported) {
        // ZIP / JSON 没有表格列映射，直接进入原有导入流程
        await importDictionary(preview.path);
        return;
      }
      setWizard(preview);
      setHeaderRow(preview.headerRow);
      const initial: Record<string, number> = {};
      for (const role of WIZARD_ROLES) {
        const value = preview.suggested[role.key];
        if (typeof value === 'number' && value >= 0) initial[role.key] = value;
      }
      setMapping(initial);
    } finally {
      setPreviewing(false);
    }
  };

  const wizardHeaders = wizard?.sampleRows[headerRow] || [];
  const wizardRows = wizard ? wizard.sampleRows.slice(headerRow + 1, headerRow + 6) : [];

  const confirmWizard = async () => {
    if (!wizard) return;
    if (mapping.column === undefined || mapping.column < 0) {
      notify('info', '请先指定“字段名”所在的列');
      return;
    }
    const payload = { headerRow, ...mapping } as DictionaryColumnMapping;
    setWizard(null);
    await importDictionary(wizard.path, payload);
  };

  return (
    <div className="overlay" onMouseDown={() => !importing && closeDictionary()}>
      <div
        className="dialog dictionary-dialog"
        data-testid="dictionary-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-head">
          <div>
            <h3>离线数据字典</h3>
            <p>用数据字典补齐数据库缺失的中文名、字段说明与主键信息，支持 HTML ZIP 与 Excel / CSV / JSON</p>
          </div>
          <button className="icon-btn" onClick={closeDictionary} disabled={importing}>
            <X size={16} />
          </button>
        </header>

        <div className="dialog-body">
          {dictionary?.imported ? (
            <div className="dict-status" data-testid="dict-status">
              <div className="dict-status-head">
                <span className="dict-status-icon">
                  <CheckCircle2 size={18} />
                </span>
                <div className="dict-status-main">
                  <b>字典已生效</b>
                  <span>{dictionary.title || dictionary.fileName || '离线数据字典'}</span>
                </div>
                <span className="badge dict">字典</span>
              </div>
              <div className="dict-stats">
                <div className="dict-stat">
                  <b>{dictionary.tableCount.toLocaleString('zh-CN')}</b>
                  <span>张表</span>
                </div>
                <div className="dict-stat">
                  <b>{dictionary.columnCount.toLocaleString('zh-CN')}</b>
                  <span>个字段</span>
                </div>
                <div className="dict-stat">
                  <b>{dictionary.moduleCount.toLocaleString('zh-CN')}</b>
                  <span>个模块</span>
                </div>
                <div className="dict-stat">
                  <b>{formatBytes(dictionary.sizeBytes)}</b>
                  <span>本地索引</span>
                </div>
              </div>
              <div className="dict-file">
                <FileArchive size={13} />
                <span className="dict-file-name">{dictionary.fileName || 'dictionary.zip'}</span>
                <span className="dict-file-time">
                  {dictionary.importedAt
                    ? new Date(dictionary.importedAt).toLocaleString('zh-CN', { hour12: false })
                    : ''}
                </span>
              </div>
              {session && (tables.length > 0 || tablesTotal > 0) && (
                <div className="dict-coverage" data-testid="dict-coverage">
                  <span>当前已加载 Schema 命中</span>
                  <b>
                    {coveredTables.toLocaleString('zh-CN')} /{' '}
                    {Math.max(tablesTotal, tables.length).toLocaleString('zh-CN')}
                  </b>
                  <span>张表</span>
                </div>
              )}
              {(dictionary.warnings ?? 0) > 0 && (
                <div className="dict-warning" data-testid="dict-warnings">
                  <AlertTriangle size={14} />
                  <span>
                    导入时跳过 {dictionary.warnings} 条重复或无法解析的记录，不影响其余字典信息。
                  </span>
                </div>
              )}
              <p className="dict-note">
                表名、字段中文名、备注、必填与枚举来自字典；数据库没有声明主键时，会用字典中的主键补全显示。
                推断出的外键只在 ER 图与关联视图中以虚线/「推断」标记呈现，不会写入数据库。
              </p>
            </div>
          ) : (
            <div className="dict-empty">
              <span className="dict-empty-icon">
                <BookOpen size={24} />
              </span>
              <b>还没有导入离线数据字典</b>
              <p>
                支持 HTML 导出包（含 <code>index.html</code> 与 <code>models/*.html</code> 的 ZIP）、
                <code>.xlsx</code> 工作簿、<code>.csv</code> 表格与 <code>.json</code> 字典。
                表格首行需包含「表名 / 字段名」等表头，导入后会自动匹配当前库中的表名与字段名。
              </p>
            </div>
          )}

          {diffOpen && diff && (
            <div className="dict-diff" data-testid="dict-diff">
              <div className="dict-diff-head">
                <span>
                  <FileDiff size={14} /> 字典差异报告 · {diff.schema}
                </span>
                <div className="spacer" />
                <button className="link-btn" onClick={exportDiff}>
                  <Download size={12} /> 导出 CSV
                </button>
                <button className="icon-btn tiny" onClick={() => setDiffOpen(false)}>
                  <X size={13} />
                </button>
              </div>
              <div className="dict-stats">
                <div className="dict-stat">
                  <b>{diff.missingTables.length}</b>
                  <span>表未收录</span>
                </div>
                <div className="dict-stat">
                  <b>{diff.missingColumns.length}</b>
                  <span>字段未收录</span>
                </div>
                <div className="dict-stat">
                  <b>{diff.typeMismatches.length}</b>
                  <span>类型不一致</span>
                </div>
                <div className="dict-stat">
                  <b>{diff.extraDictionaryTables.length}</b>
                  <span>字典多余表</span>
                </div>
              </div>
              <div className="dict-diff-lists">
                {diff.missingTables.slice(0, 12).map((table) => (
                  <div className="dict-diff-line" key={`t-${table}`}>
                    <span className="badge dict">表</span>
                    <span className="mono">{table}</span>
                    <span className="muted">字典未收录</span>
                  </div>
                ))}
                {diff.missingColumns.slice(0, 12).map((item) => (
                  <div className="dict-diff-line" key={`c-${item.table}.${item.column}`}>
                    <span className="badge unique">字段</span>
                    <span className="mono">
                      {item.table}.{item.column}
                    </span>
                    <span className="muted">{item.dataType}</span>
                  </div>
                ))}
                {diff.typeMismatches.slice(0, 12).map((item) => (
                  <div className="dict-diff-line" key={`m-${item.table}.${item.column}`}>
                    <span className="badge warn">类型</span>
                    <span className="mono">
                      {item.table}.{item.column}
                    </span>
                    <span className="muted">
                      {item.dbType} → {item.dictType}
                    </span>
                  </div>
                ))}
                {diff.missingTables.length === 0 &&
                  diff.missingColumns.length === 0 &&
                  diff.typeMismatches.length === 0 && (
                    <div className="dict-diff-line">
                      <CheckCircle2 size={13} /> 字典与当前 Schema 结构一致
                    </div>
                  )}
              </div>
              {diff.truncated && (
                <div className="dict-warning">
                  <AlertTriangle size={14} />
                  <span>表数量较多，本次只对比前 2000 张表；导出内容同样受此限制。</span>
                </div>
              )}
            </div>
          )}

          {importing && (
            <div className="dict-progress" data-testid="dict-progress">
              <div className="dict-progress-head">
                <span>
                  <Loader2 size={13} className="spin" />
                  {PHASE_LABEL[progress?.phase || 'reading'] || '导入中'}
                </span>
                <b>{percent}%</b>
              </div>
              <div className="dict-progress-track">
                <span style={{ width: `${percent}%` }} />
              </div>
              <div className="dict-progress-meta">
                <span className="mono">
                  {progress?.total
                    ? `${progress.processed.toLocaleString('zh-CN')} / ${progress.total.toLocaleString('zh-CN')}`
                    : '准备中…'}
                </span>
                <span className="dict-progress-table">{progress?.message || ''}</span>
              </div>
            </div>
          )}

          {!importing && dictionary?.imported && (
            <div className="dict-warning">
              <AlertTriangle size={14} />
              <span>重新导入会覆盖当前字典索引；导入期间请勿关闭应用。</span>
            </div>
          )}
        </div>

        <footer className="dialog-foot">
          <div className="spacer" />
          {dictionary?.imported && !importing && (
            <button
              className="btn ghost"
              data-testid="dict-browse"
              onClick={() => {
                closeDictionary();
                openDictionaryView();
              }}
            >
              <BookOpen size={14} /> 浏览字典
            </button>
          )}
          {session && dictionary?.imported && !importing && (
            <button
              className="btn ghost"
              data-testid="dict-diff-btn"
              onClick={() => void loadDiff()}
              disabled={diffLoading}
            >
              {diffLoading ? <Loader2 size={14} className="spin" /> : <FileDiff size={14} />}
              {diffLoading ? '对比中' : '差异报告'}
            </button>
          )}
          {dictionary?.imported && (
            <button
              className="btn ghost"
              data-testid="dict-clear"
              onClick={handleClear}
              disabled={importing}
            >
              <Trash2 size={14} /> 清除字典
            </button>
          )}
          {importing && (
            <button
              className="btn ghost"
              data-testid="dict-cancel"
              onClick={() => void cancelDictionaryImport()}
            >
              <X size={14} /> 取消导入
            </button>
          )}
          <button
            className="btn primary"
            data-testid="dict-import"
            onClick={() => void startImport()}
            disabled={importing || previewing}
          >
            {importing || previewing ? (
              <Loader2 size={14} className="spin" />
            ) : dictionary?.imported ? (
              <RefreshCw size={14} />
            ) : (
              <Upload size={14} />
            )}
            {importing ? '正在导入' : dictionary?.imported ? '重新导入' : '选择字典文件'}
          </button>
        </footer>
      </div>

      {wizard && (
        <div className="overlay" onMouseDown={() => setWizard(null)}>
          <div
            className="dialog dict-wizard-dialog"
            data-testid="dict-wizard"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog-head">
              <div>
                <h3>导入预览与列映射</h3>
                <p>
                  {wizard.fileName}
                  {wizard.sheet ? ` · 工作表 ${wizard.sheet}` : ''} · 约 {wizard.rowCount.toLocaleString()} 行数据
                </p>
              </div>
              <button className="icon-btn" onClick={() => setWizard(null)}>
                <X size={16} />
              </button>
            </header>
            <div className="dialog-body">
              <div className="wizard-header-row">
                <label>
                  表头所在行
                  <select
                    value={headerRow}
                    onChange={(event) => setHeaderRow(Number(event.target.value))}
                  >
                    {wizard.sampleRows.map((row, index) => (
                      <option value={index} key={index}>
                        第 {index + 1} 行：{row.slice(0, 3).join(' / ').slice(0, 42) || '（空行）'}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="muted">
                  已识别 {Object.keys(mapping).length} 个字段角色，请确认“字段名”列
                </span>
              </div>

              <div className="wizard-grid">
                <div className="wizard-mapping">
                  {WIZARD_ROLES.map((role) => (
                    <label className="wizard-map-row" key={role.key}>
                      <span>
                        {role.label}
                        {role.required && <b className="required-mark"> *</b>}
                      </span>
                      <select
                        value={mapping[role.key] ?? -1}
                        onChange={(event) => {
                          const value = Number(event.target.value);
                          setMapping((current) => {
                            const next = { ...current };
                            if (value < 0) delete next[role.key];
                            else next[role.key] = value;
                            return next;
                          });
                        }}
                      >
                        <option value={-1}>不映射</option>
                        {wizardHeaders.map((header, index) => (
                          <option value={index} key={index}>
                            {index + 1}. {header || '（空表头）'}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>

                <div className="wizard-preview-wrap">
                  <div className="wizard-preview-title">前 5 行数据预览</div>
                  <div className="wizard-preview-scroll">
                    <table className="wizard-preview">
                      <thead>
                        <tr>
                          {wizardHeaders.map((header, index) => (
                            <th key={index}>{header || `列 ${index + 1}`}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {wizardRows.map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {wizardHeaders.map((_header, columnIndex) => (
                              <td key={columnIndex}>{row[columnIndex] ?? ''}</td>
                            ))}
                          </tr>
                        ))}
                        {wizardRows.length === 0 && (
                          <tr>
                            <td colSpan={Math.max(1, wizardHeaders.length)}>没有数据行</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <p className="wizard-tip">
                    提示：表名/字段名不映射时，将沿用工作表或文件名作为表名。
                  </p>
                </div>
              </div>
            </div>
            <footer className="dialog-foot">
              <div className="spacer" />
              <button className="btn ghost" onClick={() => setWizard(null)}>
                取消
              </button>
              <button
                className="btn primary"
                data-testid="dict-wizard-confirm"
                onClick={() => void confirmWizard()}
                disabled={mapping.column === undefined || mapping.column < 0}
              >
                <CheckCircle2 size={14} /> 确认并导入
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
