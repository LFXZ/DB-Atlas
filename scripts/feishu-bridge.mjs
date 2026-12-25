#!/usr/bin/env node
/**
 * 飞书 ↔ Trae 指令桥接
 *
 * 职责：
 *  1. 通过 lark-cli 长连接接收飞书私聊消息（im.message.receive_v1）
 *  2. 把任务写入 bridge/tasks.json，等待 Trae 定时任务执行
 *  3. 定时扫描已完成任务，把执行结果回发到飞书
 *
 * 该脚本本身不执行任何业务命令，所有任务都由 Trae 侧完成。
 */
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE_DIR = path.join(ROOT, 'bridge');
const CONFIG_FILE = path.join(BRIDGE_DIR, 'config.json');
const TASKS_FILE = path.join(BRIDGE_DIR, 'tasks.json');
const STATE_FILE = path.join(BRIDGE_DIR, 'state.json');
const LOG_FILE = path.join(BRIDGE_DIR, 'bridge.log');

const LARK = process.env.LARK_CLI || 'lark-cli';
const EVENT_KEY = 'im.message.receive_v1';
const execFileAsync = promisify(execFile);

const DEFAULT_CONFIG = {
  // 允许下发指令的用户 open_id；为空时自动绑定第一个私聊用户
  allowFrom: [],
  // 是否允许群聊中的指令（需要 @ 机器人）
  allowGroup: false,
  maxReplyChars: 3000,
  pollIntervalMs: 2000,
};

const config = { ...DEFAULT_CONFIG, ...readJson(CONFIG_FILE, {}) };
let state = readJson(STATE_FILE, { seen: [], boundOpenId: '' });
let tasks = readJson(TASKS_FILE, []);
let shuttingDown = false;

/* ------------------------------ 基础工具 ------------------------------ */

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** 写 JSON 文件；队列文件很小，直接覆盖即可 */
function writeJsonAtomic(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function saveTasks() {
  writeJsonAtomic(TASKS_FILE, tasks);
}

function saveState() {
  // 只保留最近 800 条消息 ID，防止无限增长
  if (state.seen.length > 800) state.seen = state.seen.slice(-800);
  writeJsonAtomic(STATE_FILE, state);
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf8');
  } catch {
    // 日志失败不影响主流程
  }
}

function ensureDirs() {
  fs.mkdirSync(BRIDGE_DIR, { recursive: true });
  if (!fs.existsSync(TASKS_FILE)) saveTasks();
  if (!fs.existsSync(CONFIG_FILE)) writeJsonAtomic(CONFIG_FILE, DEFAULT_CONFIG);
  if (!fs.existsSync(STATE_FILE)) saveState();
}

function newTaskId() {
  return `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/* ------------------------------ 飞书收发 ------------------------------ */

async function sendText(chatId, text) {
  const body = text.length > config.maxReplyChars
    ? `${text.slice(0, config.maxReplyChars)}\n…（内容过长已截断）`
    : text;
  // 本地调试：只打印不真正发送
  if (process.env.BRIDGE_DRY_SEND === '1') {
    log(`[dry-send] -> ${chatId}: ${body.replace(/\n/g, ' / ')}`);
    return true;
  }
  try {
    await execFileAsync(
      LARK,
      ['im', '+messages-send', '--as', 'bot', '--chat-id', chatId, '--text', body],
      { windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
    );
    return true;
  } catch (error) {
    log(`发送飞书消息失败: ${error.message}`);
    return false;
  }
}

/* ------------------------------ 指令处理 ------------------------------ */

const HELP_TEXT = [
  '【Trae 指令助手】',
  '直接发送一段文字 = 给 Trae 下任务，例如：',
  '  「检查项目类型错误并修复」',
  '  「看一下最近一次构建失败的原因」',
  '命令：',
  '  /status  查看任务队列',
  '  /cancel <任务ID>  取消排队中的任务',
  '  /help    显示本说明',
  '说明：任务由 Trae 定时任务每 10 分钟取一次执行，结果会自动回到这里。',
].join('\n');

function taskSummary() {
  if (!tasks.length) return '队列为空。直接发一段文字即可下发任务。';
  const counters = tasks.reduce((acc, task) => {
    acc[task.status] = (acc[task.status] || 0) + 1;
    return acc;
  }, {});
  const head = Object.entries(counters).map(([k, v]) => `${k}: ${v}`).join(' | ');
  const recent = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').slice(-5);
  const lines = [`任务总计 ${tasks.length} 条（${head}）`];
  for (const task of recent) {
    lines.push(`- ${task.id} [${task.status}] ${task.text.slice(0, 40)}`);
  }
  return lines.join('\n');
}

function handleCommand(text, chatId) {
  if (/^\/(help|帮助)\b/i.test(text)) {
    return sendText(chatId, HELP_TEXT);
  }
  if (/^\/(status|状态)\b/i.test(text)) {
    return sendText(chatId, taskSummary());
  }
  const cancelMatch = text.match(/^\/(cancel|取消)\s+(\S+)/i);
  if (cancelMatch) {
    const target = tasks.find((t) => t.id === cancelMatch[2]);
    if (!target) return sendText(chatId, `未找到任务 ${cancelMatch[2]}`);
    if (target.status !== 'pending') {
      return sendText(chatId, `任务 ${target.id} 当前状态为 ${target.status}，无法取消。`);
    }
    target.status = 'cancelled';
    target.finishedAt = new Date().toISOString();
    target.result = '用户取消';
    saveTasks();
    return sendText(chatId, `已取消任务 ${target.id}`);
  }
  return Promise.resolve(false);
}

async function onMessage(event) {
  if (!event || event.type !== EVENT_KEY) return;
  if (event.sender_type !== 'user') return;

  const messageId = event.message_id || event.id;
  if (!messageId || state.seen.includes(messageId)) return;
  state.seen.push(messageId);

  const chatId = event.chat_id;
  const senderId = event.sender_id;
  if (!chatId || !senderId) return;

  if (event.chat_type === 'group' && !config.allowGroup) {
    log(`忽略群聊消息（未开启 allowGroup）chat=${chatId}`);
    saveState();
    return;
  }

  // 首次私聊自动绑定，之后只接受白名单用户的指令
  if (!config.allowFrom.length) {
    config.allowFrom = [senderId];
    state.boundOpenId = senderId;
    writeJsonAtomic(CONFIG_FILE, config);
    log(`已绑定飞书用户 ${senderId}`);
  } else if (!config.allowFrom.includes(senderId)) {
    log(`忽略未授权用户 ${senderId} 的消息`);
    saveState();
    return;
  }

  const text = (event.content || '').trim();
  saveState();
  if (!text) return;

  const handled = await handleCommand(text, chatId);
  if (handled) return;

  // 群聊里只有 @ 机器人才会走到这里，去掉占位符
  const cleanText = text.replace(/@_user_\d+/g, '').trim();
  if (!cleanText) return;

  const task = {
    id: newTaskId(),
    messageId,
    chatId,
    senderId,
    text: cleanText,
    status: 'pending',
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    result: '',
    notified: false,
  };
  tasks.push(task);
  saveTasks();
  log(`新任务 ${task.id}: ${cleanText.slice(0, 60)}`);
  await sendText(chatId, `已收到任务 ${task.id}，Trae 将在下次轮询（最多 10 分钟）执行。\n发 /status 查看队列。`);
}

/* ------------------------------ 结果回传 ------------------------------ */

async function flushFinishedTasks() {
  let changed = false;
  for (const task of tasks) {
    const finished = task.status === 'done' || task.status === 'failed';
    if (!finished || task.notified) continue;
    const title = task.status === 'done' ? '✅ 任务完成' : '⚠️ 任务失败';
    const body = `${title} ${task.id}\n${(task.result || '（无输出）').slice(0, config.maxReplyChars)}`;
    const ok = await sendText(task.chatId, body);
    // 发送失败保留未通知状态，下一轮重试
    if (ok) {
      task.notified = true;
      changed = true;
    }
  }
  if (changed) saveTasks();
}

/* ------------------------------ 事件消费进程 ------------------------------ */

// 事件串行处理，保证「发任务 → 查状态」的先后顺序不被并发打乱
let eventChain = Promise.resolve();
function dispatch(event) {
  eventChain = eventChain
    .then(() => onMessage(event))
    .catch((error) => log(`处理消息异常: ${error.message}`));
}

function startConsumer() {
  if (shuttingDown) return;
  const args = ['event', 'consume', EVENT_KEY, '--as', 'bot'];
  log(`启动事件消费: ${LARK} ${args.join(' ')}`);
  // stdin 必须保持打开：lark-cli 把 stdin EOF 当成退出信号
  const child = spawn(LARK, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {});
  const rl = readline.createInterface({ input: child.stdout });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) return;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return;
    }
    dispatch(event);
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim();
    if (text) log(`[consumer] ${text}`);
  });

  child.on('exit', (code) => {
    if (shuttingDown) return;
    // code=2 表示飞书侧仍有旧连接未释放（如上次被强杀），放慢重试避免刷日志
    const delay = code === 2 ? 30000 : 5000;
    log(`事件消费进程退出（code=${code}），${delay / 1000} 秒后重启`);
    setTimeout(startConsumer, delay);
  });
}

/* ------------------------------ 启动 ------------------------------ */

function shutdown(signal) {
  shuttingDown = true;
  log(`收到 ${signal}，正在退出`);
  process.exit(0);
}

async function main() {
  ensureDirs();
  // 调试模式：从 stdin 读取 NDJSON 事件，不连接飞书
  if (process.argv.includes('--stdin')) {
    log('飞书桥接已启动（stdin 调试模式）');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      try {
        dispatch(JSON.parse(line));
      } catch {
        // 忽略非法行
      }
    });
    // 管道输入结束后退出，便于本地调试；留出时间处理完队列
    rl.on('close', () => setTimeout(() => process.exit(0), 5000));
    return;
  }
  log('飞书桥接已启动');
  startConsumer();
  setInterval(() => {
    flushFinishedTasks().catch((error) => log(`回传结果异常: ${error.message}`));
  }, config.pollIntervalMs);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(signal));
}

main().catch((error) => {
  log(`启动失败: ${error.stack || error.message}`);
  process.exit(1);
});
