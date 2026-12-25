import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  Loader2,
  Upload,
  X
} from 'lucide-react';
import type { CellValue, ColumnInfo, ImportMode, ImportRowsResult } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { className } from '../lib/format';
import {
  autoMapColumns,
  inferColumnType,
  inferValue,
  parseFileContent,
  type ParsedTable
} from '../lib/importData';

const MODES: { key: ImportMode; label: string; hint: string }[] = [
  { key: 'append', label: '追加', hint: '保留现有数据，直接插入新行' },
  { key: 'replace', label: '覆盖', hint: '先清空整张表，再写入导入数据（危险）' },
  { key: 'upsert', label: '按主键更新', hint: '按主键删除同主键旧行后写入；无主键的行直接追加' }
];

export default function ImportDialog({
  schema,
  table,
  onClose,
  onDone
}: {
  schema: string;
  table: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const session = useAppStore((s) => s.session);
  const notify = useAppStore((s) => s.notify);
  const [targets, setTargets] = useState<ColumnInfo[]>([]);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedTable | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<ImportMode>('append');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<ImportRowsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!session) return;
    window.dbx
      .listColumns(session.sessionId, schema, table)
      .then((columns) => setTargets(columns))
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }, [session, schema, table]);

  useEffect(() => {
    return window.dbx.onImportProgress((payload) => setProgress(payload));
  }, []);

  const mappedColumns = useMemo(() => Object.keys(mapping).filter((key) => mapping[key]), [mapping]);
  const dataRows = parsed?.rows || [];
  const sampleRows = dataRows.slice(0, 8);

  const handleFile = async (file: File) => {
    setError(null);
    setResult(null);
    setProgress(null);
    try {
      const text = await file.text();
      const next = parseFileContent(file.name, text);
      if (!next.columns.length) throw new Error('文件中没有可识别的列或数据');
      setFileName(file.name);
      setParsed(next);
      setMapping(autoMapColumns(next.columns, targets.map((column) => column.name)));
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const buildRows = (): Record<string, CellValue>[] => {
    if (!parsed) return [];
    return parsed.rows.map((row) => {
      const output: Record<string, CellValue> = {};
      for (const [source, target] of Object.entries(mapping)) {
        if (!target) continue;
        output[target] = inferValue(row[source]);
      }
      return output;
    });
  };

  const submit = async () => {
    if (!session || importing) return;
    if (!parsed) {
      notify('info', '请先选择 CSV 或 JSON 文件');
      return;
    }
    if (!mappedColumns.length) {
      notify('info', '请至少映射一个目标字段');
      return;
    }
    if (parsed.rows.length > 20000) {
      notify('error', '单次最多导入 20000 行，请拆分文件后重试');
      return;
    }
    if (
      mode === 'replace' &&
      !window.confirm(`覆盖模式会先清空 ${schema}.${table} 的全部数据，确定继续吗？`)
    ) {
      return;
    }
    setImporting(true);
    setError(null);
    setResult(null);
    setProgress({ done: 0, total: parsed.rows.length });
    try {
      const response = await window.dbx.importRows(session.sessionId, {
        schema,
        table,
        rows: buildRows(),
        mode
      });
      setResult(response);
      if (response.errors.length) {
        notify('error', response.errors[0].message);
      } else {
        notify('success', `已导入 ${response.inserted} 行`);
        onDone();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      notify('error', message);
    } finally {
      setImporting(false);
    }
  };

  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="overlay" onMouseDown={() => !importing && onClose()}>
      <div
        className="dialog import-dialog"
        data-testid="import-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-head">
          <div>
            <h3>导入数据到 {table}</h3>
            <p>支持 CSV / JSON，自动推断类型并按字段映射写入，单次上限 20000 行</p>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={importing}>
            <X size={16} />
          </button>
        </header>

        <div className="dialog-body">
          <div className="import-file-row">
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.json,text/csv,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleFile(file);
                event.target.value = '';
              }}
            />
            <button
              className="btn ghost"
              onClick={() => inputRef.current?.click()}
              disabled={importing}
              data-testid="import-pick"
            >
              <FileUp size={14} /> 选择文件
            </button>
            <span className="import-file-name">
              {fileName || '尚未选择文件（CSV 或 JSON 数组）'}
            </span>
            {parsed && (
              <span className="import-file-stat">
                {parsed.columns.length} 列 · {parsed.rows.length} 行
              </span>
            )}
          </div>

          {error && (
            <div className="import-error">
              <AlertTriangle size={14} /> {error}
            </div>
          )}

          {parsed && !result && (
            <>
              <div className="import-section-title">预览（前 {sampleRows.length} 行）</div>
              <div className="import-preview">
                <table>
                  <thead>
                    <tr>
                      {parsed.columns.map((column) => (
                        <th key={column}>{column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sampleRows.map((row, index) => (
                      <tr key={index}>
                        {parsed.columns.map((column) => (
                          <td key={column}>{row[column] || <span className="null">NULL</span>}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="import-section-title">字段映射与类型推断</div>
              <div className="import-map">
                <table>
                  <thead>
                    <tr>
                      <th>源字段</th>
                      <th>类型推断</th>
                      <th>示例值</th>
                      <th>目标字段</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.columns.map((column) => {
                      const samples = parsed.rows.slice(0, 50).map((row) => row[column] ?? '');
                      return (
                        <tr key={column}>
                          <td className="mono">{column}</td>
                          <td>
                            <span className="import-type">{inferColumnType(samples)}</span>
                          </td>
                          <td className="import-sample">
                            {samples.find((value) => value !== '') || '—'}
                          </td>
                          <td>
                            <select
                              value={mapping[column] || ''}
                              onChange={(event) =>
                                setMapping((prev) => ({ ...prev, [column]: event.target.value }))
                              }
                            >
                              <option value="">不导入</option>
                              {targets.map((target) => (
                                <option key={target.name} value={target.name}>
                                  {target.name}（{target.dataType}）
                                  {target.primaryKey ? ' · PK' : ''}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="import-section-title">冲突策略</div>
              <div className="import-modes">
                {MODES.map((item) => (
                  <button
                    key={item.key}
                    className={className('import-mode', mode === item.key && 'active')}
                    onClick={() => setMode(item.key)}
                    disabled={importing}
                  >
                    <b>{item.label}</b>
                    <span>{item.hint}</span>
                  </button>
                ))}
              </div>

              {importing && progress && (
                <div className="import-progress" data-testid="import-progress">
                  <div className="import-progress-head">
                    <span>正在写入…</span>
                    <span>
                      {progress.done} / {progress.total}
                    </span>
                  </div>
                  <div className="import-progress-track">
                    <div className="import-progress-bar" style={{ width: `${percent}%` }} />
                  </div>
                </div>
              )}
            </>
          )}

          {result && (
            <div className="import-result" data-testid="import-result">
              {result.errors.length ? (
                <>
                  <div className="import-result-head error">
                    <AlertTriangle size={16} /> 导入中断
                  </div>
                  <p>
                    已写入 {result.inserted} 行，删除 {result.deleted} 行。
                    错误：{result.errors[0].message}
                  </p>
                </>
              ) : (
                <>
                  <div className="import-result-head">
                    <CheckCircle2 size={16} /> 导入完成
                  </div>
                  <p>
                    写入 {result.inserted} 行
                    {result.deleted ? `，删除 ${result.deleted} 行` : ''}
                    {result.skipped ? `，跳过 ${result.skipped} 行` : ''}。
                  </p>
                </>
              )}
            </div>
          )}
        </div>

        <footer className="dialog-foot">
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose} disabled={importing}>
            关闭
          </button>
          <button
            className="btn primary"
            data-testid="import-submit"
            onClick={() => void submit()}
            disabled={importing || !parsed || Boolean(result && !result.errors.length)}
          >
            {importing ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
            {importing ? '导入中' : '开始导入'}
          </button>
        </footer>
      </div>
    </div>
  );
}
