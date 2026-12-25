import { useState } from 'react';

interface JsonTreeProps {
  value: unknown;
  name?: string;
  depth?: number;
}

function preview(value: unknown): string {
  if (Array.isArray(value)) return `[${value.length}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value as object).length}}`;
  return JSON.stringify(value);
}

/** 轻量 JSON 折叠树，用于单元格详情中查看对象/数组。 */
export default function JsonTree({ value, name, depth = 0 }: JsonTreeProps) {
  const [open, setOpen] = useState(depth < 2);
  const isObject = value !== null && typeof value === 'object';
  const entries: [string, unknown][] = isObject
    ? Array.isArray(value)
      ? value.map((item, index) => [String(index), item])
      : Object.entries(value as Record<string, unknown>)
    : [];
  if (!isObject) {
    return (
      <div className="json-leaf" style={{ paddingLeft: depth * 14 }}>
        {name !== undefined && <span className="json-key">{name}: </span>}
        <span className={`json-value ${value === null ? 'null' : typeof value}`}>{preview(value)}</span>
      </div>
    );
  }
  const label = Array.isArray(value) ? 'array' : 'object';
  return (
    <div className="json-node">
      <button
        className="json-toggle"
        style={{ paddingLeft: depth * 14 }}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="json-caret">{open ? '▾' : '▸'}</span>
        {name !== undefined && <span className="json-key">{name}: </span>}
        <span className="json-summary">
          {label} {preview(value)}
        </span>
      </button>
      {open && (
        <div className="json-children">
          {entries.slice(0, 200).map(([key, item]) => (
            <JsonTree key={key} name={key} value={item} depth={depth + 1} />
          ))}
          {entries.length > 200 && (
            <div className="json-more" style={{ paddingLeft: (depth + 1) * 14 }}>
              还有 {entries.length - 200} 项…
            </div>
          )}
        </div>
      )}
    </div>
  );
}
