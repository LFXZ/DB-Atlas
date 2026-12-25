import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const outDir = await mkdtemp(path.join(tmpdir(), 'db-atlas-test-'));

const entry = `
export {
  className,
  formatBytes,
  formatNumber,
  quoteIdentifier,
  tableHue,
  timeAgo,
  truncate
} from ${JSON.stringify(path.join(root, 'src/lib/format.ts').replace(/\\/g, '/'))};
export { dbMeta } from ${JSON.stringify(path.join(root, 'shared/types.ts').replace(/\\/g, '/'))};
`;

async function loadModules() {
  const entryFile = path.join(outDir, 'entry.ts');
  const outFile = path.join(outDir, 'bundle.mjs');
  await writeFile(entryFile, entry, 'utf8');
  await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
    logLevel: 'silent'
  });
  return import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
}

const mod = await loadModules();
const { className, formatBytes, formatNumber, quoteIdentifier, tableHue, timeAgo, truncate, dbMeta } = mod;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('formatNumber 处理空值与中文单位', () => {
  assert.equal(formatNumber(undefined), '—');
  assert.equal(formatNumber(null), '—');
  assert.equal(formatNumber(999), '999');
  assert.equal(formatNumber(12345), '1.2 万');
  assert.equal(formatNumber(123456789), '1.2 亿');
});

test('formatBytes 格式化容量', () => {
  assert.equal(formatBytes(undefined), '—');
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1024 * 1024), '1.0 MB');
  assert.equal(formatBytes(1024 * 1024 * 1024), '1.0 GB');
});

test('className 过滤空值', () => {
  assert.equal(className('a', false, null, undefined, 'b'), 'a b');
  assert.equal(className(), '');
});

test('truncate 截断并追加省略号', () => {
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc', 4), 'abc');
});

test('quoteIdentifier 按数据库引用标识符', () => {
  assert.equal(quoteIdentifier('a`b', 'mysql'), '`a``b`');
  assert.equal(quoteIdentifier('a]b', 'sqlserver'), '[a]]b]');
  assert.equal(quoteIdentifier('a"b', 'postgres'), '"a""b"');
});

test('timeAgo 相对时间', () => {
  const now = Date.now();
  assert.equal(timeAgo(now - 30 * 1000), '刚刚');
  assert.equal(timeAgo(now - 5 * 60 * 1000), '5 分钟前');
  assert.equal(timeAgo(now - 2 * 60 * 60 * 1000), '2 小时前');
  assert.equal(timeAgo(now - 3 * 24 * 60 * 60 * 1000), '3 天前');
});

test('tableHue 稳定且在色相范围内', () => {
  const first = tableHue('orders');
  assert.equal(first, tableHue('orders'));
  assert.ok(first >= 0 && first < 360);
});

test('dbMeta 返回各数据库展示信息', () => {
  assert.match(dbMeta('mysql').label, /MySQL/);
  assert.match(dbMeta('postgres').label, /PostgreSQL/);
  assert.ok(dbMeta('redis').color.length > 0);
});

let failed = 0;
for (const item of tests) {
  try {
    item.fn();
    console.log(`  ✓ ${item.name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${item.name}`);
    console.error(`    ${error instanceof Error ? error.message : String(error)}`);
  }
}

await rm(outDir, { recursive: true, force: true });
console.log(`\n单元测试：${tests.length - failed}/${tests.length} 通过`);
if (failed > 0) process.exit(1);
