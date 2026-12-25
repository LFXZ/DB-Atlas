# DB Atlas · 数据库可视化探索台

> 让复杂的数据库结构变得直观：连接数据库后自动还原表结构、字段、索引与外键关系，用 ER 图、数据预览、SQL 工作台和 AI 助手帮助你「看懂」数据库。全部在本机运行。

当前版本：**v1.0.0**

## 文档

- [产品需求文档（PRD）](./PRD.md)：产品定位、功能需求、验收标准与变更记录
- [功能操作文档](./功能操作文档.md)：按场景编写的完整使用指南

## 功能

- **多数据库连接**：MySQL、MariaDB、PostgreSQL、SQL Server、Oracle、SQLite、MongoDB、Redis、Snowflake（9 种）；支持分组、标签与侧栏搜索
- **对象结构树**：库 / 模式 → 表 / 视图 / 集合 → 字段，逐层展开；支持表名与字段级搜索，列命中也直接跳转
- **快速跳转面板**：`Ctrl / Cmd + K` 唤起，搜索表名、最近连接，并直达 ER、数据库概览、数据库统计、健康概览、SQL 工作台、AI、新建连接
- **最近连接**：欢迎页与命令面板展示最近使用的连接，点击即可重新进入
- **ER 关系图**：自动读取外键、Dagre 自动布局、节点拖动、字段显隐、缩放 / 小地图、关系高亮、双击打开表，支持导出完整 PNG 图片
- **Schema 健康概览**：自动检查空表、缺少主键、没有二级索引等常见问题，给出健康度与问题筛选
- **数据库统计**：按 Schema 汇总数据库/数据/索引大小与表数量，表级展示行数、引擎、排序规则、更新时间与分析时间；支持搜索、排序与刷新，SQLite 可精确统计行数
- **数据预览**：分页读取表记录，查看字段定义、建表 DDL、索引、出站 / 入站关联
- **表格工具**：列排序、当前结果过滤、单元格详情（完整值 / JSON 查看与复制）、右键复制 INSERT/UPDATE、冻结行与冻结列、一键导出 CSV
- **AI 数据库助手**：基于真实 Schema（字段 + DDL + 外键 + 样例行）解释结构、字段含义、关联关系；支持「SQL 模式」把自然语言转成 SQL，一键执行
- **SQL 工作台**：CodeMirror 6 语法高亮、Ctrl/Cmd+Enter 执行、SQL 模板与命名片段、多语句结果标签、查询历史筛选、结果图表（条形/折线/饼图/散点，智能默认分类与数值列）、执行计划（表视图与统计视图可一键打开）、导出；窄工作区下历史/模板/片段以浮层展示，结果工具条与分页自动换行，避免与 AI 面板互相挤压
- **数据工具**：列宽拖拽/冻结、Ctrl+F 结果查找、整行详情与外键跳转、高级 AND/OR 筛选、复制 IN 列表、JSON 折叠树与图片/URL 预览、批量编辑与导入导出
- **结构治理**：结构快照对比、重复索引与外键缺索引建议、DDL 方言转换、数据字典 Markdown/HTML 报告
- **连接与安全**：连接分组/标签、SSH 隧道、只读连接、写操作审计、带口令的加密连接包导入导出
- **可视化与协作**：ER 上下游高亮/SVG/模块着色、数据库概览仪表盘、数据库统计、主题与紧凑模式、成就、工作区模板/自动恢复/JSON 分享
- **离线数据字典**：导入 HTML 数据字典压缩包（`index.html` + `models/*.html`），自动按表名 / 字段名补齐中文名、字段说明、必填、枚举与缺失主键；内置字典浏览视图，可按模块查看每张表的字段中文名、类型、必填、主键、默认值、枚举、标签与引用表，并支持表名搜索与当前表字段即时筛选；字典引用与命名推断出的外键以虚线 /「推断」标记展示，不写入数据库
- **工作区管理**：保存 / 恢复连接、打开的标签（含健康概览与数据库统计）以及 ER 节点位置
- **内置示例库**：首次启动可一键打开「示例电商库」（SQLite，12 张业务表 + 完整外键），无需准备数据库即可体验全部功能

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面框架 | Electron 33 + Vite 5 |
| 界面 | React 18 + TypeScript（自研样式系统，无第三方 UI 库） |
| 关系图 | @xyflow/react（React Flow 12）+ dagre 自动布局 |
| 图片导出 | html-to-image（ER 图导出 PNG） |
| SQL 编辑器 | CodeMirror 6（`@codemirror/lang-sql`） |
| 状态管理 | Zustand |
| 数据库驱动 | mysql2 / pg / mssql / oracledb / sql.js / mongodb / ioredis / snowflake-sdk |
| AI | 任意兼容 OpenAI Chat Completions 协议的接口（流式 SSE） |

## 快速开始

环境：Node.js 18+（推荐 22，已在 22.23.4 验证）。若本机默认 Node 低于 18，先切换到 22：

```powershell
nvm use 22.23.4
node -v
```

```powershell
npm install
npm run dev        # 开发模式：Vite + Electron 热更新
```

生产构建与本地运行：

```powershell
npm run build      # 构建主进程（esbuild）+ 渲染进程（vite）
npm test           # 单元测试（格式化 / 容量 / 标识符引用 / 时间 / 数据库元信息）
npm start          # 以构建产物启动 Electron
```

打包 Windows 产物（安装包 + 便携单文件 + 免安装压缩包）：

```powershell
npm run dist       # 一次产出三种产物，输出到 release/
```

| 产物 | 文件名 | 使用方法 |
| --- | --- | --- |
| NSIS 安装包 | `DB-Atlas-<版本>.exe` | 双击安装，可自选安装目录并创建桌面快捷方式；默认装到当前用户目录，不需要管理员权限 |
| 便携单文件 | `DB-Atlas-<版本>-portable.exe` | 双击直接运行，启动时自解压到临时目录（首次启动略慢）；不写注册表，适合放 U 盘或临时试用 |
| 免安装压缩包 | `DB-Atlas-<版本>.zip` | 解压后双击 `DB Atlas.exe` 运行；必须保留解压出的整个文件夹，不能只拷贝 exe |

当前版本实测体积：安装包约 105 MB，便携版约 104 MB，免安装压缩包约 143 MB。

只打某一种产物：

```powershell
npx electron-builder --win nsis
npx electron-builder --win portable
npx electron-builder --win zip
```

分发说明：

- 接收方无需安装 Node.js、数据库客户端或 Oracle Instant Client，Electron 运行时与依赖已打进产物。
- 仅支持 64 位 Windows 10 / 11。
- 产物未做代码签名，首次运行会触发 SmartScreen 提示，点「更多信息 → 仍要运行」即可。
- 三种产物的配置与数据都写在 `%APPDATA%\DB Atlas`；换电脑后连接密码与 AI Key 需重新填写（`safeStorage` 加密绑定当前系统用户，直接拷贝目录无法解密）。
- SSH 隧道依赖系统 `ssh` 客户端（Windows 10 1809+ 默认自带 OpenSSH Client，精简系统需手动安装）。

国内网络建议：

```powershell
npm config set registry https://registry.npmmirror.com
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
```

构建提示：首次打包会下载 Electron 运行时与 NSIS 等构建资源，国内网络建议使用上面的镜像。若 Windows 上出现 `Cannot create symbolic link ... libcrypto.dylib` 错误，是 winCodeSign 解压符号链接权限不足，开启「Windows 开发者模式」或用管理员终端重试。

正式对外分发前建议配置 Windows 代码签名证书（环境变量 `CSC_LINK` / `CSC_KEY_PASSWORD`）。未签名的安装包在首次运行时可能被 SmartScreen 提示「未知发布者」，属于系统安全策略，不影响安装与使用。

## 使用说明

1. 启动后点击 **打开示例电商库**，即可体验对象树、ER 图、数据预览与 AI 助手。
2. 点击左侧 **新建数据库连接**，选择数据库类型并填写连接信息，点击「测试连接」验证后保存。
3. 连接成功后：
   - 左侧对象树浏览结构，点击表名打开数据视图；搜索框同时匹配表名和字段名；
   - 顶部工具栏打开 ER 关系图 / SQL 工作台；侧栏「数据库统计」查看表行数与空间占用，「Schema 健康概览」检查空表、缺主键与无索引；
   - 按 `Ctrl / Cmd + K` 快速搜索表、最近连接或唤起常用操作；
   - 数据表格支持点表头排序、关键字过滤、点击单元格查看完整内容、导出 CSV；
   - ER 图右上角可把完整关系图导出为 PNG；
   - 右侧 AI 助手基于当前表结构、外键与样例行回答；打开「SQL 模式」后用自然语言描述查询，点「一键执行」直接在工作台运行；
   - 顶部「保存工作区」可保存当前布局；
   - 侧栏 **离线数据字典** 可导入 HTML 字典 ZIP；再次点击进入字典浏览视图，按模块查看表与字段中文名、类型、必填、枚举和引用关系。导入后表 / 字段会显示中文名与说明，缺失主键会自动补全标记，关联视图与 ER 图会展示字典 / 推断关系。
4. AI 助手需先在 **设置 → AI 数据库助手** 中配置接口地址、模型与 API Key（默认示例为 DeepSeek）。

## 飞书远程指挥 Trae

不在电脑前时，可以通过飞书私聊机器人下发任务，由 Trae 自动执行并把结果回传。

链路：飞书消息 → `scripts/feishu-bridge.mjs`（`lark-cli` 长连接）→ `bridge/tasks.json` 队列 → Trae 定时任务（每 10 分钟）执行 → 结果自动回发飞书。

启用步骤：

1. 确认 `lark-cli` 已登录且 bot 身份可用：`lark-cli auth status`（`bot.status` 为 `ready`），并预检事件订阅：`lark-cli event consume im.message.receive_v1 --as bot --dry-run`（三项前置条件均为 `ok`）。
2. 启动桥接并保持窗口常驻，退出时用 `Ctrl + C`：

```powershell
npm run bridge
```

3. 在飞书中私聊机器人，直接发送任务内容（例如「检查项目类型错误并修复」）。
4. Trae 中的定时任务「飞书指令队列执行」每 10 分钟读取一次队列并执行，单次最多处理 2 条。

机器人指令：

| 指令 | 说明 |
| --- | --- |
| 任意文字 | 作为任务入队 |
| `/status` | 查看队列与任务状态 |
| `/cancel <任务ID>` | 取消排队中的任务 |
| `/help` | 显示帮助 |

说明与限制：

- 首个私聊机器人的账号会被自动绑定为唯一指令来源，之后忽略其他账号；需要更换时删除 `bridge/config.json` 后重启桥接。
- `bridge/` 是运行时目录（任务队列、配置、日志），已加入 `.gitignore`。
- 任务最长等待一个轮询周期（10 分钟）。`lark-cli` 同一应用只允许一条事件连接，桥接进程务必用 `Ctrl + C` 正常退出；异常强杀后需等待平台连接超时释放再重启。
- 执行依赖 Trae 客户端保持运行；电脑休眠 / 关机期间任务会停留在队列中，恢复后继续。

## 支持的数据库与能力差异

| 数据库 | 结构树 | 数据预览 | ER（外键） | SQL 执行 |
| --- | --- | --- | --- | --- |
| MySQL / MariaDB | ✅ | ✅ | ✅ | ✅ |
| PostgreSQL | ✅ | ✅ | ✅ | ✅ |
| SQL Server | ✅ | ✅ | ✅ | ✅ |
| Oracle | ✅ | ✅ | ✅ | ✅ |
| SQLite | ✅ | ✅ | ✅ | ✅ |
| Snowflake | ✅ | ✅ | ✅（依赖约束元数据） | ✅ |
| MongoDB | ✅（库/集合） | ✅（文档） | —（无外键） | JSON 查询（collection/filter/sort/limit） |
| Redis | ✅（db/键分组） | ✅（键、类型、TTL） | — | 原生命令行（GET/HGETALL/KEYS…） |

说明：

- Oracle 使用 oracledb 6 的 Thin 模式，无需安装 Instant Client。
- SQLite 通过 sql.js（WASM）读取，修改后会写回原文件。
- MongoDB 的「查询」是 JSON 描述对象，不是 SQL。
- Redis 的「表」是按键名前缀聚合的键分组。

## 数据存储

所有配置保存在 Electron `userData` 目录（Windows 默认 `%APPDATA%\DB Atlas`）：

- `connections.json`：连接配置；密码 / API Key 通过 Electron `safeStorage`（Windows DPAPI）加密，无法加密时退化为 Base64 编码
- `settings.json`：AI 与通用设置
- `workspaces.json`：保存的工作区（最多 50 个）
- `dictionary.db`：离线数据字典的本地 SQLite 索引（导入后可随时清除）
- `demo/commerce-demo.db`：内置示例 SQLite 数据库

## 目录结构

```
electron/            主进程
  db/                数据库适配器（每种数据库一个文件）
  demo.ts            内置示例库生成
  dictionary.ts      离线数据字典解析、索引与元数据叠加
  store.ts           连接 / 设置 / 工作区持久化
  ai.ts              AI 流式调用
  ipc.ts             IPC 注册与会话管理
  main.ts            窗口与启动流程
  preload.ts         contextBridge 安全桥
shared/              主进程与渲染进程共享类型 / IPC 常量 / API 契约
src/                 渲染进程（React）
  components/        Sidebar、ObjectTree、TableView、ERView、QueryView、AIPanel 等
  store/             Zustand 全局状态
  styles.css         设计系统与全部样式
scripts/             构建 / 开发 / 截图验收脚本
```

## 安全说明

- 渲染进程开启 `contextIsolation` 与 Chromium 沙箱、关闭 `nodeIntegration`，仅通过 preload 暴露白名单 IPC；页面配置 CSP，禁止远程脚本执行。
- 连接密码使用系统安全存储（Windows DPAPI / macOS Keychain）加密后落盘。
- 数据库凭据不会上传，AI 请求只发送你显式触发的上下文（结构 / DDL / 关系）。
- SQL 工作台默认开启写操作二次确认；连接可设为只读，主进程会拒绝所有写操作；写 SQL、单元格更新、行增删与批量导入会记录到审计日志。

## 验证

```powershell
npm run typecheck   # TypeScript 类型检查
npm run capture     # 构建后自动启动应用，按脚本操作并截图到系统临时目录
```
