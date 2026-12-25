export type DiffType = 'same' | 'add' | 'remove';

export interface DiffLine {
  type: DiffType;
  text: string;
}

/** 基于最长公共子序列的行级差异，用于结构快照对比。 */
export function diffLines(before: string, after: string): DiffLine[] {
  const left = before.replace(/\r\n/g, '\n').split('\n');
  const right = after.replace(/\r\n/g, '\n').split('\n');
  if (left.length > 400 || right.length > 400) {
    const result: DiffLine[] = [];
    const max = Math.max(left.length, right.length);
    for (let index = 0; index < max; index += 1) {
      if (left[index] === right[index]) {
        result.push({ type: 'same', text: left[index] ?? '' });
      } else {
        if (left[index] !== undefined) result.push({ type: 'remove', text: left[index] });
        if (right[index] !== undefined) result.push({ type: 'add', text: right[index] });
      }
    }
    return result;
  }
  const table: number[][] = Array.from({ length: left.length + 1 }, () =>
    new Array(right.length + 1).fill(0)
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        left[i] === right[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      result.push({ type: 'same', text: left[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      result.push({ type: 'remove', text: left[i] });
      i += 1;
    } else {
      result.push({ type: 'add', text: right[j] });
      j += 1;
    }
  }
  while (i < left.length) {
    result.push({ type: 'remove', text: left[i] });
    i += 1;
  }
  while (j < right.length) {
    result.push({ type: 'add', text: right[j] });
    j += 1;
  }
  return result;
}

export function diffSummary(lines: DiffLine[]): { added: number; removed: number } {
  return lines.reduce(
    (summary, line) => {
      if (line.type === 'add') summary.added += 1;
      if (line.type === 'remove') summary.removed += 1;
      return summary;
    },
    { added: 0, removed: 0 }
  );
}
