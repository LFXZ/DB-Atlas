import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { ColumnFilter, ColumnInfo, FilterOperator } from '../../shared/types';

interface FilterBuilderDialogProps {
  columns: ColumnInfo[];
  filters: ColumnFilter[];
  onApply: (filters: ColumnFilter[]) => void;
  onClose: () => void;
}

const OPERATORS: { value: FilterOperator; label: string }[] = [
  { value: 'eq', label: '等于 =' },
  { value: 'ne', label: '不等于 ≠' },
  { value: 'gt', label: '大于 >' },
  { value: 'gte', label: '大于等于 ≥' },
  { value: 'lt', label: '小于 <' },
  { value: 'lte', label: '小于等于 ≤' },
  { value: 'contains', label: '包含' },
  { value: 'is-null', label: '为空' },
  { value: 'not-null', label: '不为空' }
];

export default function FilterBuilderDialog({
  columns,
  filters,
  onApply,
  onClose
}: FilterBuilderDialogProps) {
  const [rows, setRows] = useState<ColumnFilter[]>(
    filters.length
      ? filters.map((filter) => ({ ...filter }))
      : [{ column: columns[0]?.name || '', op: 'eq', value: '', connector: 'and' }]
  );

  const updateRow = (index: number, patch: Partial<ColumnFilter>) => {
    setRows((current) =>
      current.map((row, position) => (position === index ? { ...row, ...patch } : row))
    );
  };

  const addRow = () => {
    setRows((current) => [
      ...current,
      {
        column: columns[0]?.name || '',
        op: 'eq',
        value: '',
        connector: current.length ? 'and' : undefined
      }
    ]);
  };

  const removeRow = (index: number) => {
    setRows((current) => current.filter((_row, position) => position !== index));
  };

  const apply = () => {
    const cleaned = rows
      .filter((row) => row.column)
      .map((row, index) => {
        const needsValue = row.op !== 'is-null' && row.op !== 'not-null';
        if (needsValue && (row.value === '' || row.value === null || row.value === undefined)) {
          return null;
        }
        return {
          ...row,
          value: needsValue ? row.value : undefined,
          connector: index === 0 ? undefined : row.connector || 'and'
        } as ColumnFilter;
      })
      .filter((row): row is ColumnFilter => Boolean(row));
    onApply(cleaned);
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog filter-builder-dialog"
        data-testid="filter-builder-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-head">
          <div>
            <h3>高级筛选</h3>
            <p>按顺序组合多个条件；AND / OR 会从左到右拼接，值会以参数化方式传给数据库。</p>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <X size={16} />
          </button>
        </header>
        <div className="dialog-body">
          <div className="filter-builder-list">
            {rows.map((row, index) => {
              const needsValue = row.op !== 'is-null' && row.op !== 'not-null';
              return (
                <div className="filter-builder-row" key={`${index}-${row.column}`}>
                  {index === 0 ? (
                    <span className="filter-builder-connector muted">WHERE</span>
                  ) : (
                    <select
                      value={row.connector || 'and'}
                      onChange={(event) =>
                        updateRow(index, { connector: event.target.value as 'and' | 'or' })
                      }
                    >
                      <option value="and">AND</option>
                      <option value="or">OR</option>
                    </select>
                  )}
                  <select
                    value={row.column}
                    onChange={(event) => updateRow(index, { column: event.target.value })}
                  >
                    {columns.map((column) => (
                      <option key={column.name} value={column.name}>
                        {column.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={row.op}
                    onChange={(event) =>
                      updateRow(index, { op: event.target.value as FilterOperator })
                    }
                  >
                    {OPERATORS.map((operator) => (
                      <option key={operator.value} value={operator.value}>
                        {operator.label}
                      </option>
                    ))}
                  </select>
                  <input
                    value={needsValue ? String(row.value ?? '') : ''}
                    placeholder={needsValue ? '值' : '无需填写'}
                    disabled={!needsValue}
                    onChange={(event) => updateRow(index, { value: event.target.value })}
                  />
                  <button
                    className="icon-btn tiny"
                    title="删除条件"
                    onClick={() => removeRow(index)}
                    disabled={rows.length === 1}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>
          <button className="link-btn filter-builder-add" onClick={addRow}>
            <Plus size={12} /> 添加条件
          </button>
        </div>
        <footer className="dialog-foot">
          <button className="btn ghost" onClick={() => setRows([])}>
            清空条件
          </button>
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={apply}>
            应用筛选
          </button>
        </footer>
      </div>
    </div>
  );
}
