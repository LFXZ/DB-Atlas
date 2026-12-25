# DB Atlas 功能增强 Spec（26 项）

## 背景与目标

在现有 Electron + React + TypeScript 桌面数据库工作台上，按顺序补齐 26 项增强能力，覆盖查询效率、数据浏览、结构治理、连接安全、可视化趣味与 AI/协作。保持纯前端优先、少加依赖；高成本能力（SSH、DDL 方言转换、AI 修复）提供可用的最小实现并明确降级说明。

## 现有能力（避免重复实现）

- DataGrid：服务端排序/列筛选、列显示配置持久化、右键菜单、Markdown/JSON/CSV 导出、批量操作、行虚拟化、单元格详情、INSERT/UPDATE 复制。
- QueryView：多数据库方言补全、执行计划可视化、结果图表（条形）、历史记录收藏/搜索/一键执行、出错人话提示、只读拦截、写操作二次确认。
- TableView：数据/结构/关联/索引四种模式、DDL 与字段 CSV 导出、行内编辑、批量删除/克隆/批量改列/撤销、导入、全表流式导出、自动刷新、外键单元格跳转。
- ERView：ReactFlow 图、聚焦、路径查找、自动布局、PNG 导出、DBML 导出、选中高亮连线。
- 结构治理：Schema 对比对话框、健康概览（空表/缺主键/无索引/重复索引/孤儿外键/超长文本/注释不全）、离线数据字典导入与差异。
- 连接：分组尚未实现；仅支持本地端口映射说明，无 SSH 隧道；连接 JSON 导入导出（不含密码）。
- 工作区：保存/载入/删除；无模板、无自动恢复、无 JSON 分享。
- 设置：强调色 4 种、主题、默认页大小、写操作确认；无紧凑模式/动效开关/自动恢复。

## 总体约束

- 中文 UI 与注释；优先纯前端实现；不引入新依赖。
- 主进程安全兜底不可绕过：只读连接、危险 SQL 确认、参数化查询。
- 所有新增持久化数据使用 localStorage（界面偏好/片段/快照/成就）或 userData JSON（审计/连接/设置/工作区）。
- 每批次完成后运行 `node node_modules\typescript\bin\tsc --noEmit`；全部完成后 `node scripts\build.mjs` 并做截图回归。

---

## 功能 1：SQL 模板库

**新增** `src/lib/sqlTemplates.ts`
- `buildSqlTemplates(opts: { type?: DbType; schema?: string; table?: string; columns: ColumnInfo[]; column?: string; }): { key: string; label: string; sql: string }[]`
- 模板：前 100 行（SQL Server `TOP 100`、Oracle `FETCH FIRST 100 ROWS ONLY`、其余 `LIMIT 100`）、总数、重复值（按所选列 GROUP BY HAVING COUNT>1）、空值检查（SUM CASE）、时间倒序（自动挑选 date/time 字段）、字段分布（GROUP BY + COUNT + 排序 + LIMIT）。
- 标识符统一走 `quoteIdentifier`，支持 schema 前缀。

**修改** `src/components/QueryView.tsx`
- 工具栏新增「模板」按钮，打开右侧模板面板。
- 面板含表选择（来自 `tables`）与字段选择（来自 `columnsCache`，切换表时调用 `ensureColumns`）。
- 点击模板将 SQL 填入编辑器。
- 面板样式复用现有 `history-panel` 结构。

## 功能 2：结果列宽拖拽 + 双击自适应 + 冻结前 N 列

**修改** `src/components/DataGrid.tsx`
- `GridState` 扩展 `widths?: Record<string, number>`、`freeze?: number`，读写 localStorage 兼容旧数据。
- 表头增加拖拽手柄 `.col-resizer`：mousedown 记录起点，mousemove 更新列宽（60–520px），mouseup 持久化。
- 双击手柄调用 Canvas `measureText` 采样前 200 行 + 列名自动计算宽度。
- 工具栏增加「冻结列」选择（0–4）：前 N 列 `position: sticky` + 计算 left 偏移（考虑多选列 36px、行号 56px），表头 z-index 更高。
- 通过 `<colgroup>` 应用宽度，保证冻结定位稳定。

## 功能 3：结果内 Ctrl+F 查找高亮定位

**修改** `src/components/DataGrid.tsx`
- 新增查找栏状态：`findOpen`、`findText`、`findIndex`；窗口 `Ctrl/Cmd+F` 打开（焦点在 CodeMirror 时忽略）。
- 在全部列与过滤后的 `viewRows` 中做大小写不敏感匹配，最多 5000 条。
- 匹配单元格 class `cell-match`，当前项 `cell-match-current`；显示 `当前/总数`。
- 上一项/下一项/回车切换，自动按行索引滚动定位（兼容虚拟化）。
- 渲染单元格文本时对匹配子串加 `<mark>`。
- Esc 关闭查找栏；关闭后清除高亮。

## 功能 4：多语句结果集分标签查看

**修改** `src/components/QueryView.tsx`
- 新增 `splitStatements(sql)`：识别引号/注释外的分号，最多 20 条。
- 执行时若语句数 > 1：逐条调用 `window.dbx.query`（各自超时），记录 `{ sql, result?, error? }`。
- 结果区上方渲染「结果 1…N」标签，成功/失败有状态标记；切换标签显示对应 DataGrid 或错误信息。
- 单语句路径保持原逻辑；历史记录由主进程逐条写入。
- 写操作确认、只读拦截仍按整条文本执行前判断。

## 功能 5：历史按当前连接/耗时/失败筛选

**修改** `src/components/QueryView.tsx`
- `filteredHistory` 增加三维过滤：
  - `historyConnOnly`：仅当前 `session.connectionId`。
  - `historyFailedOnly`：`item.error` 为真。
  - `historySlow`：`全部 / >500ms / >2s`。
- 面板头部提供开关与下拉，与现有收藏/搜索组合。

## 功能 6：收藏 SQL 片段命名保存

**新增** `src/lib/snippets.ts`
- `SqlSnippet { id, name, sql, createdAt }`
- `listSnippets()`、`saveSnippet(name, sql)`、`deleteSnippet(id)`，localStorage key `dbatlas:sql-snippets`。

**修改** `src/components/QueryView.tsx`
- 工具栏新增「片段」按钮，打开片段面板。
- 支持输入名称保存当前 SQL；列表项一键填入/删除。
- 保存后 `notify('success')`。

## 功能 7：行详情侧边抽屉 + 外键导航

**修改** `src/components/DataGrid.tsx`
- 新增 `rowDetail: number | null`；点击行号单元格或右键「查看整行」打开右侧抽屉。
- 抽屉展示整行全部字段与值，支持复制整行 JSON、跳到单元格详情。
- 新增 props：
  - `foreignKeys?: { column: string; table: string; toColumn: string }[]`
  - `onForeignKeyNavigate?: (table: string, column: string, value: CellValue) => void`
- 外键列非空时显示跳转按钮，触发导航并关闭抽屉。

**修改** `src/components/TableView.tsx`
- 由 `schemaFks` 计算当前表出站外键，传入 DataGrid；导航时 `openTable(schema, table, 'data', [{ column: toColumn, op: 'eq', value }])`。

## 功能 8：复制为 IN 列表 / 括号值列表

**修改** `src/components/DataGrid.tsx`
- 右键菜单新增：
  - 「复制为 IN 列表」：`IN (v1, v2, …)`，字符串加引号，NULL 跳过。
  - 「复制为值列表」：`(v1, v2, …)`。
- 有选中行时使用选中行，否则使用当前过滤视图；列取右键所在列。
- 空集合提示「没有可复制的值」。

## 功能 9：高级筛选构建器（AND/OR、区间、为空）

**修改** `shared/types.ts`
- `ColumnFilter` 增加可选 `connector?: 'and' | 'or'`，表示与前一条件的连接方式。

**修改** `electron/db/sqlUtils.ts`
- `buildWhereClause` 按 `filter.connector` 拼接（默认 AND），保持参数化与字段白名单校验。所有适配器自动生效。

**新增** `src/components/FilterBuilderDialog.tsx`
- Props：`columns: ColumnInfo[]`、`filters: ColumnFilter[]`、`onApply`、`onClose`。
- 条件行：连接方式（首行隐藏）、字段、操作符（=、≠、>、≥、<、≤、包含、为空、不为空）、值。
- 支持新增/删除条件，应用后回写 `filters` 并回到第一页。
- 顶部说明：条件按从左到右组合；括号分组不在本期范围。

**修改** `src/components/TableView.tsx`
- 数据模式工具栏新增「高级筛选」按钮，打开对话框；已有筛选数量显示。

## 功能 10：图片/URL 缩略图、JSON 折叠树

**新增** `src/components/JsonTree.tsx`
- 递归渲染对象/数组，节点可展开/收起，显示类型与条目数，最大深度 8，超长数组折叠。

**修改** `src/components/DataGrid.tsx`
- 单元格详情内容判定：
  - JSON（`{`/`[` 可解析）：使用 `JsonTree`。
  - 图片 URL 或 `data:image/*`：显示缩略图 `<img class="cell-image">`。
  - 普通 http(s) URL：显示可点击链接。
  - 其余保留 `<pre>`。

## 功能 11：结构快照保存与对比

**新增** `src/lib/snapshots.ts`
- Key：`dbatlas:snapshot:<connectionId>:<schema>.<table>`。
- `loadSnapshot`、`saveSnapshot(ddl)`、`clearSnapshot`，含 `savedAt`。

**新增** `src/lib/diff.ts`
- `diffLines(before, after): { type: 'same' | 'add' | 'remove'; text: string }[]`，LCS；超过 400 行退化为逐行对比。

**修改** `src/components/TableView.tsx`
- 结构模式「建表语句」卡片新增：
  - 「保存快照」：保存当前 DDL。
  - 「对比快照」：显示快照时间与差异列表（新增绿色、删除红色）。
  - 「清除快照」。

## 功能 12：外键缺索引 / 重复索引建议

**修改** `src/components/TableView.tsx`
- 索引模式新增「索引建议」卡片：
  - 重复索引：列组合签名相同的二级索引，建议删除多余项。
  - 外键缺索引：出站外键的前导列没有对应索引时，生成 `CREATE INDEX <table>_<cols>_idx ON ...`。
  - 每条建议提供复制 SQL；无建议时显示通过提示。
- 复用 `session.type` 决定引号风格。

## 功能 13：DDL 方言转换

**新增** `src/lib/ddlConvert.ts`
- `convertDdl(ddl: string, target: 'mysql' | 'postgres' | 'sqlite' | 'sqlserver' | 'oracle'): string`
- 规则：标识符引号（反引号/双引号/方括号）、自增（AUTO_INCREMENT ↔ SERIAL/IDENTITY/IDENTITY(1,1)/AUTOINCREMENT）、`VARCHAR(n)`→`VARCHAR2(n)`/`NVARCHAR(n)`、`TEXT`→`CLOB`/`NVARCHAR(MAX)`、`BOOLEAN`→`NUMBER(1)`（Oracle）、`DATETIME`→`TIMESTAMP`、`LIMIT` 注释提示。
- 输出顶部注释「启发式转换，请人工复核」。

**修改** `src/components/TableView.tsx`
- 建表语句卡片增加目标方言下拉，展示转换结果，支持复制/下载。

## 功能 14：数据字典报告导出（Markdown/HTML）

**新增** `src/lib/report.ts`
- `tableReportMarkdown({ table, schema, columns, comment })`
- `tableReportHtml(...)`：自包含样式，列出字段名/中文名/类型/可空/主键/默认值/枚举/标签/说明。

**修改** `src/components/TableView.tsx`
- 结构模式卡片头新增「导出 MD」「导出 HTML」，使用 `downloadText`。
- 文件名 `${table}-dictionary.md/html`。

## 功能 15：连接分组/标签与排序

**修改** `shared/types.ts`
- `ConnectionConfig` 增加 `group?: string`、`tags?: string[]`。

**修改** `src/components/ConnectionDialog.tsx`
- 新增「分组」输入与「标签（逗号分隔）」输入，保存到连接配置。

**修改** `src/components/Sidebar.tsx`
- 按 `group || '未分组'` 分组渲染，组名可折叠并显示数量。
- 连接项展示标签 chips；组按名称排序，组内维持服务端最近使用顺序。

## 功能 16：SSH 隧道（可用最小实现 + 降级说明）

**新增** `electron/sshTunnel.ts`
- `openSshTunnel(config): Promise<{ host: string; port: number; close(): void } | null>`
- 使用系统 `ssh` 客户端：`ssh -N -L 127.0.0.1:<freePort>:<dbHost>:<dbPort> -p <sshPort> -o StrictHostKeyChecking=no -o ServerAliveInterval=30 [-i keyPath] [user@]sshHost`。
- 通过 `net` 探测本地端口就绪（最多 10s）；失败时杀死进程并抛出「系统未安装 ssh 客户端或密钥认证失败」的明确错误。
- 密码认证不支持非交互注入，UI 明确提示使用密钥。

**修改** `electron/ipc.ts`
- `Session` 增加 `tunnel?: { close(): void }`。
- `sessionOpen` 与 `connectionsTest`：存在 `options.sshHost` 时先开隧道，用 `127.0.0.1:localPort` 覆盖连接目标；关闭会话/测试结束时关闭隧道。
- 失败时确保隧道进程被回收。

**修改** `src/components/ConnectionDialog.tsx`
- 非 SQLite 连接增加 SSH 折叠区：主机、端口、用户名、私钥路径；写入 `options.sshHost/sshPort/sshUser/sshKeyPath`。
- 保留并更新降级说明：未安装 ssh 客户端或仅密码认证时会失败。

## 功能 17：写操作审计日志

**修改** `shared/types.ts`
- 新增 `AuditAction = 'query' | 'update' | 'insert' | 'delete' | 'import'`。
- `AuditEntry { id; at; connectionId?; connectionName?; action; target?; sql?; affectedRows?; error? }`。

**修改** `electron/store.ts`
- `audit-log.json`，最多 500 条；`recordAudit`、`listAudit(connectionId?)`、`clearAudit()`。

**修改** `electron/ipc.ts`
- 查询：检测写语句（insert/update/delete/drop/alter/truncate/create/merge/grant/revoke）成功/失败均记录，含 SQL（截断 1000 字符）与影响行数。
- `dbUpdateCell` / `dbInsertRow` / `dbDeleteRow` / `dbImportRows` 成功后记录 action 与目标表、影响行数；失败记录 error。
- 新增 `audit:list`、`audit:clear` 处理器。

**修改** `shared/ipc.ts`、`electron/preload.ts`、`shared/api.ts`
- 新增 `listAudit`、`clearAudit`。

**新增** `src/components/AuditDialog.tsx`
- 列表展示时间、连接、动作、目标、影响行数、SQL 摘要；支持按连接筛选、清空。
- 在 SettingsDialog 增加「查看审计日志」入口；store 增加 `auditOpen` 状态，App 渲染。

## 功能 18：带密码的加密连接包导出/导入

**修改** `electron/store.ts`
- `exportConnectionsWithSecrets(): ConnectionInput[]`（解密密码）。
- `importConnectionBundle(list: ConnectionInput[]): number`（逐个 `saveConnection`）。

**修改** `shared/ipc.ts`、`electron/preload.ts`、`shared/api.ts`、`electron/ipc.ts`
- 新增 `connections:exportSecure`、`connections:import`.

**新增** `src/lib/secureBundle.ts`
- Web Crypto：PBKDF2(SHA-256, 120000 次) 派生 AES-GCM 密钥；输出 `{ format: 'dbatlas-secure', v: 1, salt, iv, data }`。
- `encryptBundle(obj, password)`、`decryptBundle(text, password)`。

**修改** `src/components/Sidebar.tsx`
- 新增「加密导出」「加密导入」入口与密码弹窗。
- 导出：主进程取含密码配置 → 加密 → 下载 `.dbatlas`。
- 导入：识别加密文件 → 输入密码 → 解密 → 主进程导入 → 刷新列表。
- 明文 JSON 导入导出保留。

## 功能 19：ER 图上下游高亮、SVG 导出、缩放快捷键、模块分组

**修改** `src/components/ERView.tsx`
- 选中节点时计算上下游（出站/入站外键）集合；相关节点加 `related` 高亮，其余节点降低透明度（通过 `data` 标记 + CSS）。
- 新增「导出 SVG」：基于节点位置、尺寸与边生成 `<svg>`（矩形、文本、连线箭头），下载 `${schema}-er.svg`。
- 键盘快捷键：`+`/`-` 缩放、`0` 适应画布（忽略输入框）。使用 `useReactFlow().zoomIn/zoomOut/fitView`。
- 模块分组：按表名前缀（`_` 前）着色，工具栏提供「按模块着色」开关；图例显示模块色块。

## 功能 20：结果图表升级（折线/饼图/散点、Top N、保存配置）

**修改** `src/components/ResultChart.tsx`
- 图表类型：条形（现有 CSS）、折线（SVG polyline）、饼图（SVG arc）、散点（SVG 点，X 轴为行序或可选数值列）。
- Top N 可调：10/20/50/100/全部。
- 配置 `{ type, labelColumn, valueColumn, topN }` 按 `columns.join('|')` 存入 localStorage `dbatlas:chart:<hash>`，打开时恢复。
- 保持空数据与无数值列提示。

## 功能 21：数据库概览仪表盘

**修改** `src/store/useAppStore.ts`
- Tab kind 增加 `'overview'`；新增 `openOverview(schema?)`，与 health 类似去重。

**新增** `src/components/OverviewView.tsx`
- 指标卡：表数量（`tablesTotal`）、总行数（可用 rowCount 求和，标注覆盖范围）、外键数量（`schemaFks`）、字典命中率（`tables.dictionary`）。
- 最大表 Top5（有 rowCount 时按行数降序）。
- 「补全行数统计」按钮：对最多 100 张表调用 `preview(...,1,1)` 取 `total`，带进度与中断提示。
- 快捷入口：打开 ER、健康概览、SQL 工作台。

**修改** `src/App.tsx`、`src/components/Sidebar.tsx`
- 路由渲染 OverviewView；侧边栏新增「数据库概览」按钮。

## 功能 22：强调色扩展、紧凑模式、动效开关

**修改** `shared/types.ts`
- `GeneralSettings` 增加 `compact: boolean`、`motion: boolean`、`autoRestore: boolean`。

**修改** `electron/store.ts`
- 默认值：`compact=false`、`motion=true`、`autoRestore=true`；读取时补默认。

**修改** `src/components/SettingsDialog.tsx`
- 强调色增加 `rose`、`blue`；新增紧凑模式、界面动效、自动恢复上次会话开关；保存 payload 同步字段。

**修改** `src/App.tsx`、`src/store/useAppStore.ts`（`setSettings`）
- 设置 `dataset.compact`、`dataset.motion`。

**修改** `src/styles.css`
- 新增 `[data-accent='rose']`、`[data-accent='blue']`。
- `[data-compact='true']` 减少卡片/表格内边距与行高。
- `[data-motion='false'] *` 关闭动画与过渡。

## 功能 23：轻量成就提示

**新增** `src/lib/achievements.ts`
- 成就定义：初次查询、查询 20 次、首次导出、保存快照、Schema 对比、字典导入、ER 导出。
- `unlockAchievement(id)`：localStorage 去重，成功后派发 `window` 自定义事件 `dbatlas:achievement` 并返回成就。

**修改** `src/components/StatusBar.tsx`
- 奖杯按钮显示已解锁数量；点击弹出成就列表（已解锁高亮）。
- 监听成就事件刷新。

**触发点**
- QueryView 查询成功后（累计次数写 localStorage）。
- DataGrid 导出 CSV/JSON 成功后。
- TableView 保存快照、ERView 导出成功后。

## 功能 24：报错一键 AI 修复

**修改** `src/components/QueryView.tsx`
- 错误面板新增「AI 修复」按钮：调用 `sendAi`，提示包含失败 SQL、错误信息、当前数据库类型与 Schema，要求给出修正后的 SQL 与解释；同时 `toggleAi(true)`、`setAiSqlMode(true)`。
- 无 AI Key 时按钮仍可用，AI 面板会提示未配置。

## 功能 25：结果 AI 解读

**修改** `src/components/QueryView.tsx`
- 结果头部新增「AI 解读」按钮：把列名、行数、前 20 行（截断 4000 字符）作为上下文，提示 AI 用业务语言总结与异常点；打开 AI 面板。

## 功能 26：工作区模板、自动恢复、JSON 分享

**修改** `src/store/useAppStore.ts`
- `saveWorkspace(name, tabsOverride?)` 支持模板标签。
- 新增 `restoreLastSession()`：读取 `dbatlas:last-session`（连接 id + tabs + activeIndex），若 `autoRestore` 且连接存在，自动 `connect` 后恢复标签；失败静默并提示。
- 在各标签操作后写入 localStorage `dbatlas:last-session`（连接 id、当前 tabs、activeIndex、schema）。

**修改** `src/components/WorkspaceDialog.tsx`
- 增加模板：数据巡检（健康 + ER）、开发调试（SQL 工作台 + ER）、快速浏览（ER）；点击填入名称并记录模板标签，保存时使用模板标签。
- 当前连接与标签预览保持。

**修改** `src/components/Sidebar.tsx`
- 工作区区块增加「导出工作区 JSON」「导入工作区 JSON」按钮；导入时逐个 `saveWorkspace` 合并。

**修改** `src/App.tsx`
- `booted` 后调用一次 `restoreLastSession()`。

---

## 验证步骤

1. 类型检查：`node node_modules\typescript\bin\tsc --noEmit`，每批次结束运行。
2. 构建：`node scripts\build.mjs`。
3. Docker/演示库回归：
   - 截图前记录 `%APPDATA%\DB Atlas\demo\commerce-demo.db` 的 MD5，应为 `80AB2A6D498D03EAD46C5305BE77537A`。
   - `Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force; node scripts/capture.mjs`（需 `dangerouslyDisableSandbox=true`）。
   - 截图后再次校验 MD5 不变。
4. 关键人工检查：
   - 模板生成 SQL 可执行；多语句结果标签切换正确。
   - 列宽拖拽/冻结/查找定位在虚拟化大结果集下正常。
   - 高级筛选 AND/OR 在 SQLite 演示库生效；行详情外键跳转。
   - 快照对比、索引建议、DDL 转换、字典报告可导出。
   - SSH 配置缺失时给出明确错误；审计日志记录写操作；加密连接包可导出并用同一密码导入。
   - ER 高亮与 SVG 导出、图表类型切换与配置恢复、概览指标、紧凑/动效设置、成就提示。
   - 报错 AI 修复与结果解读可打开 AI 面板；工作区模板、自动恢复、JSON 导入导出。
5. 飞书通知：完成后在项目根写 `message.md`，通过 `lark-cli im +messages-send` 发送，成功后删除临时文件。

## 风险与降级

- SSH 依赖系统 `ssh` 客户端，仅密钥认证可非交互工作；失败时保留清晰提示。
- DDL 方言转换为启发式文本变换，界面注明需人工复核。
- 多语句执行逐条串行，最多 20 条，避免误执行超大脚本。
- 概览总行数依赖各数据库行数统计能力；缺失时提示并允许按需探测（最多 100 张表）。

---

# 增量 Spec：数据库统计信息与执行计划便捷入口

## 目标

新增「数据库统计信息」标签页，展示每张表的行数、数据大小、索引大小、引擎/排序规则、最近更新时间与分析时间，并提供 Schema 级汇总；同时让用户可以从统计视图和表视图一键打开 SQL 工作台并自动执行执行计划。

## 总体约束

- 全部查询只读，不新增依赖，不修改各数据库适配器。
- 无法获取统计信息的数据库（MongoDB / Redis）返回明确降级说明，不阻塞界面。
- 中文 UI 与注释；主题样式同时适配深色/浅色。

## 功能 27：数据库统计信息视图

### 类型定义 `shared/types.ts`

新增：

```ts
export interface TableStat {
  schema: string;
  table: string;
  kind: TableKind;
  rows: number | null;
  dataBytes: number | null;
  indexBytes: number | null;
  totalBytes: number | null;
  engine?: string;
  collation?: string;
  updatedAt?: string | null;
  analyzedAt?: string | null;
  comment?: string;
  /** 行数为数据库估算值 */
  estimated?: boolean;
}

export interface DatabaseStats {
  schema: string;
  type: DbType;
  generatedAt: number;
  tables: TableStat[];
  totals: {
    tables: number;
    rows: number | null;
    dataBytes: number | null;
    indexBytes: number | null;
    totalBytes: number | null;
  };
  /** 降级 / 不支持说明 */
  note?: string;
  unsupported?: boolean;
}
```

`TabKind` 增加 `'stats'`。

### IPC 链路

- `shared/ipc.ts` 新增 `dbStats: 'db:stats'`。
- `shared/api.ts` 新增 `databaseStats(sessionId: string, schema: string): Promise<DatabaseStats>`。
- `electron/preload.ts` 新增 `databaseStats` 转发。
- `electron/ipc.ts` 新增 `ipcMain.handle(IPC.dbStats, ...)`：
  - 用 `sessions.get(sessionId)` 取会话，`adapterOf(sessionId)` 执行 SQL；不修改任何适配器。
  - 新增内部函数：
    - `sqlLiteral(value: string)`：单引号转义。
    - `statRows(result: QueryResult)`：按小写列名归一化为 `Record<string, CellValue>[]`。
    - `statNum / statStr`：安全取值。
    - `collectDatabaseStats(sessionId, type, schema): Promise<DatabaseStats>`：按方言查询并归一化。
  - 方言查询：
    - MySQL / MariaDB：`information_schema.TABLES`，取 `TABLE_ROWS`（估算）、`DATA_LENGTH`、`INDEX_LENGTH`、`ENGINE`、`TABLE_COLLATION`、`UPDATE_TIME`、`CHECK_TIME`、`TABLE_COMMENT`、`TABLE_TYPE`。
    - PostgreSQL：`pg_class` + `pg_namespace` + `pg_stat_user_tables`，`pg_table_size` / `pg_indexes_size` / `pg_total_relation_size`，`last_analyze/last_autoanalyze`；`relkind` 为 `v/m` 视为视图。
    - SQL Server：`sys.objects` + `sys.schemas` + `sys.partitions`，`used_page_count * 8192` 计算数据/索引大小，`rows` 估算。
    - Oracle：`all_tables`（`num_rows`、`blocks * 8192`、`last_analyzed`）+ `all_indexes/all_segments` 汇总索引大小；仅覆盖表。
    - SQLite：`PRAGMA page_count` / `PRAGMA page_size` 得数据库文件大小；`sqlite_master` 列表；逐表 `SELECT COUNT(*)`（最多 500 张，使用 4 路并发）；尝试 `dbstat` 汇总每表页大小，失败则置空。
    - Snowflake：`information_schema.tables`，取 `row_count`、`bytes`、`last_altered`、`comment`。
    - MongoDB / Redis：返回 `unsupported: true` 与说明，`tables` 为空。
  - 汇总：行数/数据/索引/总大小对非空值求和；SQLite 总大小优先使用数据库文件大小并写入 `note`。
  - 单项查询失败时返回带 `note` 的空结果，而不是让整个标签页报错。

### 视图 `src/components/StatsView.tsx`（新增）

- 读取 `session`、`tab.schema || activeSchema`，挂载及 Schema 变化时调用 `window.dbx.databaseStats`。
- 头部：标题「数据库统计信息」、Schema/连接/类型 chips、「刷新」按钮。
- 汇总卡片（复用 `overview-grid/overview-card` 样式）：数据库大小、数据大小、索引大小、表数量与总行数。
- 工具栏：表名搜索、「行数/数据大小/索引大小/合计」排序切换。
- 表格列：表名、类型、行数、数据大小、索引大小、合计、引擎、排序规则、更新时间、分析时间；行尾「执行计划」按钮。
- 状态：加载、错误、`unsupported` 与 `note` 提示；空表提示。
- 新增 `formatBytes` 辅助函数（`src/lib/format.ts`，B/KB/MB/GB/TB，保留 1 位小数）。

### 入口与标签

- `src/store/useAppStore.ts`：`Tab.kind` 增加 `'stats'`；新增 `openStats(schema?: string)`（按 `stats:<schema>` 去重，无会话时提示）；`saveWorkspace` 与 `writeLastSession` 的 kind 联合类型加入 `'stats'`；`applyWorkspace` 增加 stats 分支。
- `src/App.tsx`：按 `activeTab.kind === 'stats'` 渲染 `StatsView`。
- `src/components/Sidebar.tsx`：快捷入口新增「数据库统计」（`BarChart3` 图标，`data-testid="open-stats"`）。
- `src/components/CommandPalette.tsx`：操作新增「打开数据库统计信息」。
- `src/styles.css`：新增 `.stats-summary`、`.stats-toolbar`、`.stats-table` 等样式，使用现有主题变量，保证浅色/深色可读；表格表头 sticky。

## 功能 28：执行计划便捷入口

### Store

`src/store/useAppStore.ts` 新增：

```ts
pendingExplainSql: string | null;
setPendingExplain(sql: string | null): void;
```

### QueryView

`src/components/QueryView.tsx`：
- 读取 `pendingExplainSql` / `setPendingExplain`。
- 新增 effect（放在 `run` 定义之后）：有待执行 SQL 时清空状态、写入编辑器并调用 `run(false, sql, 'explain')`。
- 「当前数据库暂不支持执行计划可视化」提示补充已支持数据库列表。

### 入口

- `src/components/TableView.tsx`：`view-actions` 增加「执行计划」按钮，生成 `SELECT * FROM <quoted schema.table>`（复用 `quoteIdentifier`），调用 `setPendingExplain` 后 `openQuery()`。
- `src/components/StatsView.tsx`：每行「执行计划」按钮使用相同逻辑。
- 复用现有 `ExplainView`，不改变执行计划渲染逻辑。

## 验证

1. `node node_modules\typescript\bin\tsc --noEmit`。
2. `node scripts\test.mjs`（单元测试）。
3. `node scripts\build.mjs`。
4. 截图回归：`node scripts\capture.mjs`，新增统计视图截图；检查浅色主题。
5. SQLite 演示库：打开「数据库统计」，确认表数量、行数、数据库大小有值且 `note` 合理；点击「执行计划」自动打开 SQL 工作台并进入执行计划视图。
6. 校验 `%APPDATA%\DB Atlas\demo\commerce-demo.db` MD5 仍为 `80AB2A6D498D03EAD46C5305BE77537A`。
7. 同步 `PRD.md`、`功能操作文档.md`、`README.md`。

## 风险与降级

- MySQL/SQL Server/PostgreSQL 行数为统计估算值，界面标注「估算」。
- SQLite 逐表 `COUNT(*)` 在超大库上较慢，限制 500 张表；`dbstat` 不可用时单表大小置空。
- MongoDB/Redis 暂不提供统计信息，返回明确提示。
- SQL Server / Oracle 仍不支持执行计划可视化，给出明确说明。
