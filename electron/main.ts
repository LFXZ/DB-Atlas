import { app, BrowserWindow, Menu, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDemoDatabase, buildDemoConnection } from './demo';
import { ensureDemoConnection, listConnections } from './store';
import { registerIpcHandlers, closeAllSessions } from './ipc';
import { importDictionary, initDictionary } from './dictionary';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const captureDir = process.env.DBX_CAPTURE_SHOTS || '';

// 截图回归时使用独立 userData，避免与正在运行的实例争抢单实例锁。
if (captureDir && process.env.DBX_USER_DATA) {
  app.setPath('userData', process.env.DBX_USER_DATA);
}

let mainWindow: BrowserWindow | null = null;

async function bootstrapDemo() {
  const file = await ensureDemoDatabase(app.getPath('userData'));
  const existing = listConnections();
  if (existing.some((c) => c.demo)) {
    ensureDemoConnection(buildDemoConnection(file));
  } else if (existing.length === 0) {
    ensureDemoConnection(buildDemoConnection(file));
  }
}

function createWindow(): BrowserWindow {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1520, Math.max(1180, workArea.width - 80));
  const height = Math.min(980, Math.max(760, workArea.height - 60));

  const win = new BrowserWindow({
    width,
    height,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#0b0d12',
    title: 'DB Atlas · 数据库可视化探索',
    autoHideMenuBar: true,
    titleBarStyle: 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 渲染层只通过 preload 暴露的 IPC 访问能力，启用沙箱缩小攻击面
      sandbox: true,
      spellcheck: false
    }
  });

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  if (captureDir) {
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      console.log(`[renderer:${level}] ${message} (${source}:${line})`);
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      console.error('[renderer gone]', details);
    });
  }

  if (isDev) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL!);
  } else {
    void win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow = win;
  win.on('closed', () => {
    mainWindow = null;
  });
  return win;
}

async function captureScreens(win: BrowserWindow) {
  fs.mkdirSync(captureDir, { recursive: true });
  // 截图回归时窗口可能被其他窗口遮挡，关闭后台节流避免捕获到旧帧。
  win.webContents.setBackgroundThrottling(false);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
  win.focus();
  win.webContents.session.on('will-download', (_event, item) => {
    const safe = item.getFilename().replace(/[\\/:*?"<>|]/g, '_');
    item.setSavePath(path.join(captureDir, `export-${Date.now()}-${safe}`));
  });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const shot = async (name: string) => {
    try {
      // 等待一次渲染帧提交，避免窗口被遮挡时捕获到旧帧。
      await win.webContents.executeJavaScript(
        'new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 80)))'
      );
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(captureDir, `${name}.png`), image.toPNG());
      console.log(`[capture] ${name}.png`);
    } catch (error) {
      console.error('[capture] failed', name, error);
    }
  };
  const click = async (selector: string) => {
    const ok = await win.webContents.executeJavaScript(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`
    );
    console.log(`[capture] click ${selector}: ${ok}`);
    return Boolean(ok);
  };
  const waitFor = async (selector: string, timeout = 12000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const exists = await win.webContents.executeJavaScript(
        `Boolean(document.querySelector(${JSON.stringify(selector)}))`
      );
      if (exists) return true;
      await sleep(300);
    }
    return false;
  };
  const setInputValue = async (selector: string, value: string) => {
    const ok = await win.webContents.executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`
    );
    console.log(`[capture] set ${selector}: ${ok}`);
    return Boolean(ok);
  };

  try {
    await waitFor('[data-testid="welcome-view"]');
    await sleep(1200);
    await shot('01-welcome');

    await click('[data-testid="open-dictionary"]');
    const dictionaryDialog = await waitFor('[data-testid="dictionary-dialog"]', 3000);
    if (dictionaryDialog) {
      await sleep(500);
      await shot('01b-dictionary');
      await click('.dictionary-dialog .dialog-head .icon-btn');
      await sleep(300);
    } else if (await waitFor('[data-testid="dictionary-view"]', 3000)) {
      // 已预置字典时侧栏入口直接打开浏览视图
      await sleep(1400);
      await shot('01b-dictionary-view');
      await win.webContents.executeJavaScript(
        "document.querySelector('.tab.active .tab-close')?.click()"
      );
      await waitFor('[data-testid="welcome-view"]');
      await sleep(400);
    }

    await click('[data-testid="welcome-open-demo"]');
    await waitFor('[data-testid="tree-table-orders"]', 20000);
    await waitFor('[data-testid="er-view"]', 20000);
    await sleep(2600);
    await shot('02-explorer-er');

    await setInputValue('[data-testid="tree-search"]', 'email');
    await sleep(1400);
    await shot('02b-column-search');
    await setInputValue('[data-testid="tree-search"]', '');
    await sleep(400);

    await click('[data-testid="tree-table-orders"]');
    await waitFor('[data-testid="table-view"]');
    await sleep(1200);
    await shot('03-table-data');

    // 表视图直接查看执行计划
    await click('[data-testid="table-explain"]');
    await waitFor('[data-testid="explain-view"]', 12000);
    await sleep(900);
    await shot('03q-table-explain');
    await click('[data-testid="tree-table-orders"]');
    await waitFor('[data-testid="table-view"]');
    await sleep(700);

    // 已导入字典时补一张字典浏览截图
    const hasDictionary = await win.webContents.executeJavaScript(
      "Boolean(document.querySelector('.dict-badge'))"
    );
    if (hasDictionary) {
      await click('[data-testid="open-dictionary"]');
      await waitFor('[data-testid="dictionary-view"]');
      await sleep(1200);
      await shot('03r-dictionary-view');

      // 表内字段搜索：只过滤当前选中表，切换表后清空，无结果可恢复
      await waitFor('[data-testid="dict-column-row-id"]');
      await setInputValue('[data-testid="dict-column-search"]', '客户');
      await sleep(400);
      const localHits = await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.dict-column-table tbody tr')]
          .map((row) => row.getAttribute('data-testid'))
          .filter(Boolean)`
      );
      if (localHits.length !== 2 || !localHits.includes('dict-column-row-customer_name')) {
        throw new Error(`当前表字段过滤结果异常：${JSON.stringify(localHits)}`);
      }
      await shot('03s-dict-column-search');
      await click('[data-testid="dict-table-orders"]');
      await waitFor('[data-testid="dict-column-row-status"]');
      const clearedOnTableChange = await win.webContents.executeJavaScript(
        `document.querySelector('[data-testid="dict-column-search"]').value === ''
          && document.querySelectorAll('.dict-column-table tbody tr').length === 3`
      );
      if (!clearedOnTableChange) throw new Error('切换表后字段搜索未清空或字段未恢复');
      await setInputValue('[data-testid="dict-column-search"]', 'not_exists_field');
      await waitFor('[data-testid="dict-column-empty"]');
      await shot('03t-dict-column-empty');
      await click('[data-testid="dict-column-empty"] .btn');
      await sleep(300);
      const restored = await win.webContents.executeJavaScript(
        'document.querySelectorAll(".dict-column-table tbody tr").length'
      );
      if (restored !== 3) throw new Error(`清空字段搜索后行数异常：${restored}`);
      console.log('[capture] local dictionary column search: ok');
      await click('[data-testid="tree-table-orders"]');
      await waitFor('[data-testid="table-view"]');
      await sleep(500);
    }

    // 冻结前 2 行 + 前 2 列，并向下滚动验证固定效果
    await win.webContents.executeJavaScript(`(() => {
      const setSelect = (selector, value) => {
        const el = document.querySelector(selector);
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setSelect('[data-testid="grid-freeze-rows"]', '2');
      setSelect('[data-testid="grid-freeze-cols"]', '2');
      const body = document.querySelector('.grid-body');
      if (body) { body.scrollTop = 260; body.dispatchEvent(new Event('scroll', { bubbles: true })); }
    })()`);
    await sleep(900);
    await shot('03p-grid-freeze');
    await win.webContents.executeJavaScript(`(() => {
      const setSelect = (selector, value) => {
        const el = document.querySelector(selector);
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setSelect('[data-testid="grid-freeze-rows"]', '0');
      setSelect('[data-testid="grid-freeze-cols"]', '0');
      const body = document.querySelector('.grid-body');
      if (body) body.scrollTop = 0;
    })()`);
    await sleep(500);

    // 高级筛选构建器
    await click('[data-testid="table-advanced-filter"]');
    await waitFor('[data-testid="filter-builder-dialog"]');
    await sleep(400);
    await shot('03m-advanced-filter');
    await click('.filter-builder-dialog .dialog-head .icon-btn');
    await sleep(300);

    // 行详情抽屉
    await click('.data-grid tbody tr:first-child td.rownum-col');
    await sleep(400);
    await shot('03n-row-detail');
    await click('.row-detail-drawer .icon-btn');
    await sleep(300);

    // Ctrl+F 结果查找
    await click('[data-testid="grid-find-toggle"]');
    await sleep(300);
    await setInputValue('.grid-find-bar input', 'paid');
    await sleep(500);
    await shot('03o-grid-find');
    await click('.grid-find-bar .icon-btn:last-child');
    await sleep(300);

    // Phase 2：批量选择行后展示批量操作栏
    const selectedCount = await win.webContents.executeJavaScript(
      `(() => {
        const boxes = [...document.querySelectorAll('.data-grid tbody tr .select-col input')];
        boxes.slice(0, 3).forEach((box) => box.click());
        return boxes.length;
      })()`
    );
    console.log('[capture] batch select boxes:', selectedCount);
    await sleep(500);
    await shot('03k-batch-select');
    await click('.grid-batch-bar .link-btn:last-child');
    await sleep(300);

    // Phase 3：列显示选择器
    await click('.grid-col-picker .link-btn');
    await sleep(400);
    await shot('03l-column-picker');
    await click('.grid-col-mask');
    await sleep(250);

    await click('[data-testid="open-command"]');
    await waitFor('[data-testid="command-palette"]');
    await sleep(500);
    await shot('03b-command-palette');
    await setInputValue('[data-testid="command-input"]', 'pay');
    await sleep(500);
    await shot('03c-command-search');
    await click('[data-testid="command-close"]');
    await sleep(300);

    await win.webContents.executeJavaScript(
      `document.querySelector('.data-grid tbody tr:first-child td:nth-child(10)')?.click()`
    );
    await sleep(400);
    await shot('03d-cell-detail');
    await click('[data-testid="cell-detail-close"]');
    await sleep(250);

    await setInputValue('[data-testid="grid-filter"]', 'paid');
    await sleep(500);
    await shot('03e-grid-filter');

    // Phase 3：服务端列筛选 + 表头排序 + 新增行弹窗
    await setInputValue('[data-testid="grid-filter"]', '');
    await setInputValue('.grid-filter-row th:nth-child(7) input', 'paid');
    await sleep(900);
    await shot('03f-grid-column-filter');
    await click('.data-grid thead tr:first-child th.sortable');
    await sleep(900);
    await shot('03g-grid-server-sort');

    // Phase 3：点击外键单元格跳转到关联表并自动筛选
    const fkJumped = await win.webContents.executeJavaScript(
      `(() => {
        const headers = [...document.querySelectorAll('.data-grid thead tr:first-child th')]
          .map((th) => th.textContent.trim().toLowerCase());
        const index = headers.findIndex((text) => text.startsWith('customer_id'));
        if (index < 0) return false;
        const rows = [...document.querySelectorAll('.data-grid tbody tr')];
        for (const row of rows) {
          const cell = row.children[index];
          const text = cell ? cell.textContent.trim() : '';
          if (cell && text && text !== 'NULL') {
            cell.click();
            return true;
          }
        }
        return false;
      })()`
    );
    console.log('[capture] fk jump:', fkJumped);
    await sleep(1200);
    await shot('03i-fk-jump');
    await click('[data-testid="tree-table-orders"]');
    await sleep(700);

    await click('[data-testid="grid-insert-row"]');
    await waitFor('[data-testid="insert-row-dialog"]');
    await sleep(400);
    await shot('03h-insert-row');
    await click('.insert-row-dialog .dialog-head .icon-btn');
    await sleep(300);

    await click('[data-testid="table-import"]');
    await waitFor('[data-testid="import-dialog"]');
    await sleep(600);
    await shot('03j-import-dialog');
    await click('.import-dialog .dialog-head .icon-btn');
    await sleep(300);

    await click('[data-testid="mode-structure"]');
    await sleep(700);
    await shot('04-table-structure');

    await click('[data-testid="tree-table-v_order_summary"]');
    await sleep(500);
    await click('[data-testid="mode-structure"]');
    await sleep(700);
    await shot('04b-dictionary-view');
    await click('[data-testid="tree-table-orders"]');
    await sleep(500);

    await click('[data-testid="mode-relations"]');
    await sleep(700);
    await shot('05-table-relations');

    await click('[data-testid="open-er"]');
    await waitFor('[data-testid="er-view"]');
    await sleep(2200);
    await shot('06-er-diagram');

    // 选中节点后的详情浮层，验证按钮不被裁切
    await click('.er-node');
    await sleep(500);
    await shot('06i-er-detail');
    await click('.er-canvas');
    await sleep(300);

    // 窄窗口 + AI 面板下的头部布局，验证按钮与元信息自动换行
    const [origWidth, origHeight] = win.getSize();
    await click('[data-testid="toggle-ai"]');
    win.setSize(1090, 760);
    await sleep(1200);
    await shot('06g-er-narrow');
    await click('[data-testid="toggle-ai"]');
    win.setSize(origWidth, origHeight);
    await sleep(800);

    await click('[data-testid="er-export"]');
    await sleep(2600);
    await shot('06c-er-export');
    await click('[data-testid="er-export-dbml"]');
    await sleep(1200);
    await shot('06d-er-dbml');

    await click('[data-testid="open-overview"]');
    await waitFor('[data-testid="overview-view"]');
    await sleep(1200);
    await shot('06f-overview');

    await click('[data-testid="open-stats"]');
    await waitFor('[data-testid="stats-view"]');
    await sleep(2600);
    await shot('06n-stats');

    await click('[data-testid="open-health"]');
    await waitFor('[data-testid="health-view"]', 20000);
    await sleep(1600);
    await shot('06b-health');

    // 窄窗口 + AI 面板下的健康概览筛选栏
    await click('[data-testid="toggle-ai"]');
    win.setSize(1090, 760);
    await sleep(1200);
    await shot('06h-health-narrow');
    await click('[data-testid="toggle-ai"]');
    win.setSize(origWidth, origHeight);
    await sleep(800);

    await click('[data-testid="health-export-csv"]');
    await sleep(700);
    await click('[data-testid="health-export-html"]');
    await sleep(900);

    await click('[data-testid="open-schema-compare"]');
    await waitFor('[data-testid="schema-compare-dialog"]');
    await sleep(500);
    await shot('06e-schema-compare');
    await click('.schema-compare-dialog .dialog-head .icon-btn');
    await sleep(300);

    const fullScan = await click('[data-testid="health-full-scan"]');
    if (fullScan) {
      await sleep(3500);
      await shot('06c-health-full-scan');
    }

    await click('[data-testid="open-query"]');
    await waitFor('[data-testid="query-view"]');
    await sleep(900);
    await shot('07-query-workbench');

    // SQL 模板面板
    await click('[data-testid="query-templates"]');
    await sleep(600);
    await shot('07f-query-templates');
    await click('.template-panel .icon-btn');
    await sleep(300);

    await click('[data-testid="query-run"]');
    await sleep(1200);
    await shot('07b-query-result');

    // 查询结果图表视图
    await click('[data-testid="query-view-chart"]');
    await sleep(600);
    await shot('07e-query-chart');
    await click('[data-testid="query-view-table"]');
    await sleep(400);

    // 查询结果多选：复制 / 导出选中
    const querySelected = await win.webContents.executeJavaScript(
      `(() => {
        const boxes = [...document.querySelectorAll('.data-grid tbody tr .select-col input')];
        boxes.slice(0, 2).forEach((box) => box.click());
        return boxes.length;
      })()`
    );
    console.log('[capture] query select boxes:', querySelected);
    await sleep(400);
    await shot('07d-query-selection');
    await click('.grid-batch-bar .link-btn:last-child');
    await sleep(250);

    await click('[data-testid="query-explain"]');
    await sleep(1400);
    await shot('07c-query-explain');

    await click('[data-testid="toggle-ai"]');
    await sleep(900);
    await shot('08-ai-panel');
    await click('[data-testid="ai-sql-mode"]');
    await sleep(500);
    await shot('08b-ai-sql-mode');

    await click('[data-testid="save-workspace"]');
    await waitFor('[data-testid="workspace-dialog"]');
    await sleep(500);
    await shot('10-workspace-dialog');
    await click('[data-testid="workspace-save"]');
    await sleep(900);
    await shot('10b-workspace-saved');

    await click('[data-testid="open-settings"]');
    await waitFor('[data-testid="settings-dialog"]');
    await sleep(500);
    await shot('11-settings');
    await click('.theme-option:nth-child(2)');
    await sleep(600);
    await shot('11c-theme-light');
    await click('[data-testid="settings-dialog"] .dialog-head .icon-btn');
    await win.webContents.executeJavaScript("document.documentElement.dataset.theme='light'");
    await sleep(700);
    await shot('11d-light-main');

    // 浅色模式统计视图
    await click('[data-testid="open-stats"]');
    await waitFor('[data-testid="stats-view"]');
    await sleep(2400);
    await shot('11h-light-stats');

    // 浅色模式提示条
    await win.webContents.executeJavaScript(`(() => {
      const el = document.createElement('div');
      el.id = 'capture-toast';
      el.className = 'toast error';
      el.textContent = '请选择不同的 Schema';
      document.body.appendChild(el);
    })()`);
    await sleep(300);
    await shot('11g-light-toast');
    await win.webContents.executeJavaScript(`document.getElementById('capture-toast')?.remove()`);

    // 浅色模式单元格详情浮层
    await click('[data-testid="tree-table-orders"]');
    await waitFor('.data-grid');
    await sleep(700);
    await click('.data-grid tbody tr:first-child td.cell-clickable');
    await sleep(500);
    await shot('11f-light-cell-detail');
    await click('[data-testid="cell-detail-close"]');

    // 浅色模式 ER 图
    await click('[data-testid="open-er"]');
    await waitFor('.er-canvas');
    await sleep(1000);
    await shot('11e-light-er');

    await win.webContents.executeJavaScript("document.documentElement.dataset.theme='dark'");
    await sleep(200);
    await click('[data-testid="open-shortcuts"]');
    await waitFor('[data-testid="shortcuts-dialog"]');
    await sleep(400);
    await shot('11b-shortcuts');
    await click('.shortcuts-dialog .dialog-head .icon-btn');
    await sleep(200);
    await sleep(400);

    await click('[data-testid="sidebar-new-connection"]');
    await waitFor('[data-testid="connection-dialog"]');
    await sleep(500);
    await shot('09-connection-dialog');
    await click('[data-testid="connection-test"]');
    await sleep(2200);
    await shot('09b-connection-test');
    await click('[data-testid="connection-cancel"]');
    await sleep(400);
  } catch (error) {
    console.error('[capture] sequence error', error);
  } finally {
    await sleep(600);
    app.quit();
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.dbatlas.app');
    Menu.setApplicationMenu(null);
    registerIpcHandlers();
    try {
      await initDictionary();
    } catch (error) {
      console.error('[dictionary] init failed', error);
    }
    if (captureDir && process.env.DBX_DICT_ZIP) {
      try {
        console.log('[capture] importing dictionary', process.env.DBX_DICT_ZIP);
        const result = await importDictionary(process.env.DBX_DICT_ZIP, (progress) => {
          if (progress.processed % 2000 === 0 || progress.phase !== 'models') {
            console.log(
              `[dictionary] ${progress.phase} ${progress.processed}/${progress.total} ${progress.message || ''}`
            );
          }
        });
        console.log(
          `[capture] dictionary imported: tables=${result.status.tableCount} columns=${result.status.columnCount} elapsed=${result.elapsedMs}ms warnings=${result.warnings} size=${result.status.sizeBytes}`
        );
      } catch (error) {
        console.error('[capture] dictionary import failed', error);
      }
    }
    try {
      await bootstrapDemo();
    } catch (error) {
      console.error('[demo] init failed', error);
    }
    const win = createWindow();
    if (captureDir) {
      win.webContents.once('did-finish-load', () => {
        void captureScreens(win);
      });
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    closeAllSessions().catch((error) => console.error('[sessions] close failed', error));
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
