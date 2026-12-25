import { useEffect, useMemo, useState } from 'react';
import type { CellValue } from '../../shared/types';
import { className, formatNumber } from '../lib/format';

interface ResultChartProps {
  columns: string[];
  rows: CellValue[][];
}

type ChartType = 'bar' | 'line' | 'pie' | 'scatter';

interface ChartConfig {
  type: ChartType;
  labelColumn: string;
  valueColumn: string;
  xColumn: string;
  topN: number;
}

const COLORS = ['#7c6cff', '#45d6c3', '#f0a44c', '#f06a8b', '#4f8cff', '#8fd68b', '#c084fc', '#f0b45c'];

function toNumber(value: CellValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 判断某列是否适合作为数值指标：非空值中至少 60% 可转为数字。 */
function isNumericColumn(rows: CellValue[][], index: number): boolean {
  let total = 0;
  let numeric = 0;
  for (const row of rows.slice(0, 60)) {
    const value = row[index];
    if (value === null || value === undefined || value === '') continue;
    total += 1;
    if (toNumber(value) !== null) numeric += 1;
  }
  return total > 0 && numeric / total >= 0.6;
}

const ID_LIKE = /^(id|_id|pk|uuid|guid)$/i;
const CATEGORY_HINTS = [
  'name', 'title', 'label', 'category', 'type', 'status', 'kind',
  'group', 'region', 'country', 'city', 'product', 'customer', 'user',
  'email', 'code', 'tag', 'level'
];
const METRIC_HINTS = [
  'amount', 'total', 'price', 'count', 'qty', 'quantity', 'score',
  'sales', 'revenue', 'profit', 'sum', 'avg', 'rate', 'percent',
  'value', 'num', 'weight', 'cost', 'balance', 'stock', 'views', 'likes'
];

/** 像主键或外键的列不适合作为图表分类 / 指标。 */
function isIdLike(name: string): boolean {
  const lower = name.toLowerCase();
  return ID_LIKE.test(lower) || /_id$/.test(lower) || /^id_/.test(lower) || /_key$/.test(lower);
}

function hintScore(name: string, hints: string[], exactBonus: number): number {
  const lower = name.toLowerCase();
  let score = 0;
  for (let index = 0; index < hints.length; index += 1) {
    if (lower === hints[index]) score += exactBonus;
    else if (lower.includes(hints[index])) score += exactBonus / 2;
  }
  return score;
}

/** 分类列优先使用文本列与常见名称字段，排除 id 类字段。 */
function labelScore(name: string): number {
  return (isIdLike(name) ? -120 : 0) + hintScore(name, CATEGORY_HINTS, 60);
}

/** 数值列优先指标类字段，排除 id 类字段，并偏好取值差异较大的列。 */
function valueScore(name: string, rows: CellValue[][], index: number): number {
  const values = rows.slice(0, 60).map((row) => row[index]);
  const distinct = new Set(values.map((value) => String(value ?? ''))).size;
  const variation = Math.min(distinct, 20) * 2;
  return (isIdLike(name) ? -150 : 0) + hintScore(name, METRIC_HINTS, 60) + variation;
}

function storageKey(columns: string[]): string {
  let hash = 0;
  const text = columns.join('|');
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return `dbatlas:chart:${Math.abs(hash)}`;
}

function readConfig(key: string): Partial<ChartConfig> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChartConfig>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function arcPath(cx: number, cy: number, radius: number, start: number, end: number): string {
  const x1 = cx + radius * Math.cos(start);
  const y1 = cy + radius * Math.sin(start);
  const x2 = cx + radius * Math.cos(end);
  const y2 = cy + radius * Math.sin(end);
  const large = end - start > Math.PI ? 1 : 0;
  return `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`;
}

/** 查询结果图表：条形 / 折线 / 饼图 / 散点，配置会按结果列持久化。 */
export default function ResultChart({ columns, rows }: ResultChartProps) {
  const numericIndexes = useMemo(
    () => columns.map((_, index) => index).filter((index) => isNumericColumn(rows, index)),
    [columns, rows]
  );
  const columnsKey = columns.join('|');
  const key = useMemo(() => storageKey(columns), [columns]);

  const [type, setType] = useState<ChartType>('bar');
  const [labelColumn, setLabelColumn] = useState('');
  const [valueColumn, setValueColumn] = useState('');
  const [xColumn, setXColumn] = useState('');
  const [topN, setTopN] = useState(40);

  useEffect(() => {
    const saved = readConfig(key) || {};
    const pickLabel = () => {
      const textIndexes = columns
        .map((_, index) => index)
        .filter((index) => !numericIndexes.includes(index));
      const candidates = textIndexes.length ? textIndexes : columns.map((_, index) => index);
      return candidates.reduce(
        (best, index) => (labelScore(columns[index]) > labelScore(columns[best]) ? index : best),
        candidates[0]
      );
    };
    const pickMetric = (exclude?: string) => {
      const candidates = numericIndexes.filter((index) => columns[index] !== exclude);
      if (!candidates.length) return numericIndexes[0];
      return candidates.reduce(
        (best, index) =>
          valueScore(columns[index], rows, index) > valueScore(columns[best], rows, best)
            ? index
            : best,
        candidates[0]
      );
    };
    const labelCandidate =
      saved.labelColumn && columns.includes(saved.labelColumn)
        ? saved.labelColumn
        : columns[pickLabel()] || columns[0] || '';
    const valueCandidate =
      saved.valueColumn && columns.includes(saved.valueColumn)
        ? saved.valueColumn
        : columns[pickMetric()] || '';
    const xCandidate =
      saved.xColumn && columns.includes(saved.xColumn)
        ? saved.xColumn
        : numericIndexes.length > 1
          ? columns[pickMetric(valueCandidate)] || valueCandidate
          : valueCandidate;
    setType(saved.type || 'bar');
    setLabelColumn(labelCandidate);
    setValueColumn(valueCandidate);
    setXColumn(xCandidate);
    setTopN(typeof saved.topN === 'number' ? saved.topN : 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ type, labelColumn, valueColumn, xColumn, topN })
      );
    } catch {
      // 忽略存储异常
    }
  }, [key, type, labelColumn, valueColumn, xColumn, topN]);

  const allPoints = useMemo(() => {
    const labelIndex = columns.indexOf(labelColumn);
    const valueIndex = columns.indexOf(valueColumn);
    const xIndex = columns.indexOf(xColumn);
    if (labelIndex < 0 || valueIndex < 0) return [];
    return rows.map((row, index) => ({
      key: `${index}`,
      label:
        row[labelIndex] === null || row[labelIndex] === undefined
          ? `第 ${index + 1} 行`
          : String(row[labelIndex]),
      value: toNumber(row[valueIndex]) ?? 0,
      x: xIndex >= 0 ? toNumber(row[xIndex]) ?? index + 1 : index + 1
    }));
  }, [columns, rows, labelColumn, valueColumn, xColumn]);

  const sortedPoints = useMemo(
    () => [...allPoints].sort((a, b) => b.value - a.value).slice(0, topN || undefined),
    [allPoints, topN]
  );
  const linePoints = useMemo(() => allPoints.slice(0, topN || undefined), [allPoints, topN]);
  const scatterPoints = useMemo(
    () => allPoints.filter((point) => Number.isFinite(point.x)).slice(0, topN || undefined),
    [allPoints, topN]
  );
  const maxValue = Math.max(...sortedPoints.map((point) => Math.abs(point.value)), 0);
  const onlyIdMetrics =
    numericIndexes.length > 0 && numericIndexes.every((index) => isIdLike(columns[index]));

  if (!numericIndexes.length) {
    return (
      <div className="result-chart">
        <div className="grid-empty">
          <span>当前结果没有可统计的数值列，换一条包含数字的查询试试</span>
        </div>
      </div>
    );
  }

  const renderBar = () => (
    <div className="result-chart-bars">
      {sortedPoints.map((point) => {
        const percent = maxValue > 0 ? Math.max(2, (Math.abs(point.value) / maxValue) * 100) : 0;
        return (
          <div className="chart-row" key={point.key}>
            <span className="chart-label" title={point.label}>
              {point.label}
            </span>
            <span className="chart-track">
              <span
                className={className('chart-bar', point.value < 0 && 'negative')}
                style={{ width: `${percent}%` }}
              />
            </span>
            <span className="chart-value mono">{formatNumber(point.value)}</span>
          </div>
        );
      })}
    </div>
  );

  const renderLine = () => {
    if (!linePoints.length) return <div className="grid-empty">没有可绘制的数据</div>;
    const width = 760;
    const height = 300;
    const pad = 40;
    const values = linePoints.map((point) => point.value);
    const max = Math.max(...values, 0);
    const min = Math.min(...values, 0);
    const span = max - min || 1;
    const step = linePoints.length > 1 ? (width - pad * 2) / (linePoints.length - 1) : 0;
    const points = linePoints.map((point, index) => {
      const x = pad + index * step;
      const y = height - pad - ((point.value - min) / span) * (height - pad * 2);
      return { ...point, cx: x, cy: y };
    });
    return (
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img">
        <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="var(--border-strong)" />
        <line x1={pad} y1={pad} x2={pad} y2={height - pad} stroke="var(--border-strong)" />
        <polyline
          points={points.map((point) => `${point.cx},${point.cy}`).join(' ')}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={2}
        />
        {points.map((point) => (
          <g key={point.key}>
            <circle cx={point.cx} cy={point.cy} r={3.5} fill="var(--accent)">
              <title>{`${point.label}: ${formatNumber(point.value)}`}</title>
            </circle>
            {(linePoints.length <= 12 || points.indexOf(point) % Math.ceil(linePoints.length / 10) === 0) && (
              <text
                x={point.cx}
                y={height - pad + 16}
                fill="var(--text-faint)"
                fontSize={10}
                textAnchor="middle"
              >
                {point.label.slice(0, 10)}
              </text>
            )}
          </g>
        ))}
      </svg>
    );
  };

  const renderPie = () => {
    const total = sortedPoints.reduce((sum, point) => sum + Math.abs(point.value), 0);
    if (!total) return <div className="grid-empty">没有可绘制的数据</div>;
    const cx = 130;
    const cy = 130;
    const radius = 100;
    let angle = -Math.PI / 2;
    const slices = sortedPoints.map((point, index) => {
      const next = angle + (Math.abs(point.value) / total) * Math.PI * 2;
      const path = arcPath(cx, cy, radius, angle, next);
      const color = COLORS[index % COLORS.length];
      angle = next;
      return { ...point, path, color, percent: (Math.abs(point.value) / total) * 100 };
    });
    return (
      <div className="chart-pie">
        <svg className="chart-svg chart-pie-svg" viewBox="0 0 260 260" role="img">
          {slices.map((slice) => (
            <path key={slice.key} d={slice.path} fill={slice.color} stroke="var(--bg-elev)" strokeWidth={1}>
              <title>{`${slice.label}: ${formatNumber(slice.value)} (${slice.percent.toFixed(1)}%)`}</title>
            </path>
          ))}
        </svg>
        <div className="chart-legend">
          {slices.slice(0, 12).map((slice) => (
            <span className="chart-legend-item" key={slice.key}>
              <span className="chart-legend-dot" style={{ background: slice.color }} />
              <span className="chart-legend-label">{slice.label}</span>
              <span className="mono">{slice.percent.toFixed(1)}%</span>
            </span>
          ))}
        </div>
      </div>
    );
  };

  const renderScatter = () => {
    if (!scatterPoints.length) return <div className="grid-empty">没有可绘制的数据</div>;
    const width = 760;
    const height = 300;
    const pad = 40;
    const xs = scatterPoints.map((point) => point.x);
    const ys = scatterPoints.map((point) => point.value);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys, 0);
    const maxY = Math.max(...ys, 0);
    const spanX = maxX - minX || 1;
    const spanY = maxY - minY || 1;
    return (
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img">
        <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="var(--border-strong)" />
        <line x1={pad} y1={pad} x2={pad} y2={height - pad} stroke="var(--border-strong)" />
        {scatterPoints.map((point) => {
          const cx = pad + ((point.x - minX) / spanX) * (width - pad * 2);
          const cy = height - pad - ((point.value - minY) / spanY) * (height - pad * 2);
          return (
            <circle key={point.key} cx={cx} cy={cy} r={4} fill="var(--accent-2)" opacity={0.78}>
              <title>{`${point.label}: x=${point.x}, y=${formatNumber(point.value)}`}</title>
            </circle>
          );
        })}
      </svg>
    );
  };

  return (
    <div className="result-chart">
      <div className="result-chart-controls">
        <div className="chart-type-row">
          {(
            [
              ['bar', '条形'],
              ['line', '折线'],
              ['pie', '饼图'],
              ['scatter', '散点']
            ] as [ChartType, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              className={className('view-toggle-btn', type === value && 'active')}
              onClick={() => setType(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <label>
          分类列
          <select value={labelColumn} onChange={(event) => setLabelColumn(event.target.value)}>
            {columns.map((column) => (
              <option key={column} value={column}>
                {column}
              </option>
            ))}
          </select>
        </label>
        <label>
          数值列
          <select value={valueColumn} onChange={(event) => setValueColumn(event.target.value)}>
            {numericIndexes.map((index) => (
              <option key={columns[index]} value={columns[index]}>
                {columns[index]}
              </option>
            ))}
          </select>
        </label>
        {type === 'scatter' && numericIndexes.length > 1 && (
          <label>
            X 轴
            <select value={xColumn} onChange={(event) => setXColumn(event.target.value)}>
              {numericIndexes.map((index) => (
                <option key={columns[index]} value={columns[index]}>
                  {columns[index]}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Top N
          <select value={topN} onChange={(event) => setTopN(Number(event.target.value))}>
            <option value={10}>10</option>
            <option value={20}>20</option>
            <option value={40}>40</option>
            <option value={100}>100</option>
            <option value={0}>全部</option>
          </select>
        </label>
        <span className="result-chart-note">
          {onlyIdMetrics
            ? '当前结果只有主键类数值列，图表可能没有分析意义'
            : `共 ${rows.length} 行 · 配置会自动保存`}
        </span>
      </div>
      {type === 'bar'
        ? renderBar()
        : type === 'line'
          ? renderLine()
          : type === 'pie'
            ? renderPie()
            : renderScatter()}
    </div>
  );
}
