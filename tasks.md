# DB Atlas 26 项功能实施任务

按顺序执行；每组结束运行 `node node_modules\typescript\bin\tsc --noEmit`。

## A. 查询与效率（1–6、24、25）✅
- [x] 新增 `src/lib/sqlTemplates.ts`，实现 6 类模板生成。
- [x] 新增 `src/lib/snippets.ts`，localStorage 片段增删查。
- [x] QueryView：模板面板、表/字段选择、一键填入。
- [x] QueryView：片段面板、命名保存、插入、删除。
- [x] QueryView：`splitStatements` + 逐条执行 + 多结果标签。
- [x] QueryView：历史过滤（当前连接/失败/慢查询）。
- [x] QueryView：报错「AI 修复」与结果「AI 解读」按钮。
- [x] 类型检查 A 组。

## B. 数据浏览（2、3、7、8、10）✅
- [x] DataGrid：列宽拖拽、双击自适应、持久化。
- [x] DataGrid：冻结前 N 列（sticky + 偏移 + colgroup）。
- [x] DataGrid：Ctrl+F 查找、高亮、上下项定位、Esc 关闭。
- [x] DataGrid：行详情抽屉 + 外键导航 props。
- [x] DataGrid：右键复制 IN 列表 / 括号值列表。
- [x] DataGrid：单元格详情 JSON 树、图片缩略图、URL 链接。
- [x] 新增 `src/components/JsonTree.tsx`。
- [x] TableView：传入外键导航信息。
- [x] styles.css：resizer/frozen/find/mark/drawer/json-tree/image 样式。
- [x] 类型检查 B 组。

## C. 结构治理（9、11–14）✅
- [x] shared/types.ts：`ColumnFilter.connector`。
- [x] sqlUtils.buildWhereClause：支持 AND/OR。
- [x] 新增 `src/components/FilterBuilderDialog.tsx`。
- [x] TableView：高级筛选入口与应用。
- [x] 新增 `src/lib/snapshots.ts`、`src/lib/diff.ts`。
- [x] TableView：保存/对比/清除结构快照与差异展示。
- [x] TableView：重复索引与外键缺索引建议卡片（复制 SQL）。
- [x] 新增 `src/lib/ddlConvert.ts`。
- [x] TableView：DDL 方言转换选择、展示、复制/下载。
- [x] 新增 `src/lib/report.ts`。
- [x] TableView：数据字典 Markdown/HTML 报告导出。
- [x] 类型检查 C 组。

## D. 连接与安全（15–18）✅
- [x] shared/types.ts：连接 `group/tags`；`AuditEntry`；GeneralSettings 新字段。
- [x] ConnectionDialog：分组、标签、SSH 字段与说明。
- [x] Sidebar：按分组渲染、标签 chips、折叠。
- [x] 新增 `electron/sshTunnel.ts`（系统 ssh + 本地端口）。
- [x] ipc：sessionOpen/test 接入隧道与回收；Session 记录 tunnel。
- [x] electron/store.ts：审计读写、含密码导出、批量导入、设置默认值。
- [x] ipc/preload/api/shared/ipc：审计与安全连接包 IPC。
- [x] ipc：查询/行写/导入审计记录。
- [x] 新增 `src/components/AuditDialog.tsx`；store `auditOpen`；Settings 入口；App 渲染。
- [x] 新增 `src/lib/secureBundle.ts`（PBKDF2 + AES-GCM）。
- [x] Sidebar：加密导出/导入密码弹窗与流程。
- [x] 类型检查 D 组。

## E. 可视化与趣味（19–23）✅
- [x] ERView：上下游节点高亮 + 模块分组着色开关 + CSS。
- [x] ERView：SVG 导出（节点/边/箭头）。
- [x] ERView：`+/-/0` 缩放快捷键。
- [x] ResultChart：折线/饼图/散点、Top N、配置持久化。
- [x] store：`overview` tab 与 `openOverview`。
- [x] 新增 `src/components/OverviewView.tsx`（指标、Top5、行数探测、快捷入口）。
- [x] App/Sidebar：概览路由与入口。
- [x] SettingsDialog：强调色扩展、紧凑、动效、自动恢复开关。
- [x] App/store：dataset.compact/motion 应用；styles 新强调色与紧凑/动效规则。
- [x] 新增 `src/lib/achievements.ts`；StatusBar 奖杯与列表；触发点接入。
- [x] 类型检查 E 组。

## F. AI 协作与工作区（26）✅
- [x] store：`saveWorkspace(name, tabsOverride?)`、`restoreLastSession`、last-session 持久化。
- [x] WorkspaceDialog：三个模板与保存覆盖标签。
- [x] Sidebar：工作区 JSON 导出/导入。
- [x] App：booted 后自动恢复一次。
- [x] 类型检查 F 组。

## G. 回归与交付 ✅
- [x] 全量 `tsc --noEmit` 通过。
- [x] `node scripts/build.mjs` 通过。
- [x] 截图回归（capture.mjs），检查主要页面（含高级筛选、行详情、查找、模板、概览）。
- [x] 校验 demo 库 MD5 未变（80AB2A6D498D03EAD46C5305BE77537A）。
- [ ] 发送飞书完成通知并删除临时 `message.md`（发送被权限策略拦截，需用户明确授权后重试；临时文件已删除）。

## H. 数据库统计信息与执行计划入口 ✅
- [x] `shared/types.ts`：新增 `TableStat`、`DatabaseStats`，`TabKind` 增加 `stats`。
- [x] `shared/ipc.ts`、`shared/api.ts`、`electron/preload.ts`：新增 `dbStats` / `databaseStats`。
- [x] `electron/ipc.ts`：新增方言统计查询、归一化与 `IPC.dbStats` 处理器（MySQL/MariaDB、PostgreSQL、SQL Server、Oracle、SQLite、Snowflake；MongoDB/Redis 降级）。
- [x] `src/lib/format.ts`：新增 `formatBytes`。
- [x] 新增 `src/components/StatsView.tsx`：汇总卡片、搜索/排序、统计表格、刷新、错误与降级提示。
- [x] `src/store/useAppStore.ts`：`stats` 标签与 `openStats`、工作区/自动恢复兼容、`pendingExplainSql` 与 `setPendingExplain`。
- [x] `src/App.tsx`、`src/components/Sidebar.tsx`、`src/components/CommandPalette.tsx`：统计视图渲染与入口。
- [x] `src/components/TableView.tsx`：新增「执行计划」按钮并打开 SQL 工作台自动 EXPLAIN。
- [x] `src/components/QueryView.tsx`：消费 `pendingExplainSql` 自动执行执行计划。
- [x] `src/styles.css`：统计视图与浅色主题样式。
- [x] 类型检查、单元测试、构建、截图回归，校验 demo 库 MD5。
- [x] 同步 `PRD.md`、`功能操作文档.md`、`README.md`。

## I. v1.0.0 发布加固 ✅
- [x] 版本号升级到 1.0.0，同步 package-lock、侧栏与设置页兜底版本。
- [x] 渲染进程启用 Chromium 沙箱；CSP 允许远程图片缩略图；`contextIsolation` / `nodeIntegration` 保持安全配置。
- [x] SQLite 增加脏标记与临时文件原子回写，只读打开不再改写数据库文件。
- [x] 新增应用图标 `build/icon.png` / `build/icon.ico` 并接入 Windows 打包。
- [x] 类型检查、8 项单元测试、SQLite 写入持久化集成检查通过。
- [x] 开发模式无 `--no-sandbox` 截图回归通过。
- [x] `electron-builder --win --dir` 与完整 `--win` 打包通过，产出安装包、便携版、免安装压缩包。
- [x] 打包后的 `release/win-unpacked/DB Atlas.exe` 完整截图回归通过（55 张截图、正常退出）。
- [x] 清理旧版 0.1.0 发布产物，同步 README 发布与签名说明。
- [ ] 正式对外分发前配置代码签名证书（需外部证书，当前产物未签名）。

## J. 字典当前表字段搜索 ✅
- [x] 顶部搜索仅负责表名、中文名、模块与说明筛选。
- [x] `DictionaryView.tsx`、`styles.css`：右侧表详情新增当前表字段即时过滤、命中计数、清空与无结果空状态；切换表自动清空。
- [x] 按用户澄清移除跨全库字段搜索结果、定位高亮及不再使用的 IPC / 类型。
- [x] 类型检查、单元测试、构建与 Electron 截图回归；校验示例库 MD5 未变。
- [x] 同步 `PRD.md`、`功能操作文档.md`、`README.md`。
