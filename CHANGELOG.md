# Changelog（版本更新日志）

本仓库所有面向用户与平台集成的重要变更均记录于此。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本 2.0.0（SemVer）](https://semver.org/lang/zh-CN/)，适配宿主基线 `@deepseek-ai/dsh@0.2.2-rc.2`。

---

## [0.7.6] - 2026-12-15

### 优化与修复 (Changed & Fixed)
- **纯百分比零硬编码上下文压缩（Web 与 Windows 桌面双端同源）**：在 `presets/audit-desktop/cordis.patch.yml` 将 `@deepseek-ai/dsh-compaction-basic` 收敛为纯比例策略（`thresholdRatio: 0.72, headroomTokens: 0, retainRatio: 0.12, maxTokens: 8192`），不写死固定 `headroomTokens` Token 数，使 `32K / 128K / 200K / 1M` 任意上下文窗口及高输出预留模型均严格按模型实际上下文比例触发压缩与保留近期对话，彻底消除上游 `65,536` 默认固定余量在 `128K~200K` 内网模型下过早连续触发双压缩的问题。

---

## [0.7.5] - 2026-12-15

### 新增 (Added)
- **面向内网模型的可选确定性复算与表格区间聚合工具（`audit_compute`）**：提供纯语法树安全算术/百分比/含税不含税换算/差额偏差求值（`sum`/`avg`/`min`/`max`/`abs`/`round`/`diff`/`ratio`/`tax_excl`/`tax_incl`）与已快照 Excel 工作表区间（`sheet!range`）金额聚合（自动剥离百分比、日期序列、表头文本及无缓存公式单元格），大幅降低中小参数内网模型心算失误率，同时完整保留智能体独立业务判断自由度。
- **记录提交后的待审进度锚点与非阻塞高阶自检提示**：`audit_record` 返回 `auditProgress`（已审/总计与剩余待审事项清单）及 `advisories`（如未发现问题正文含待核表述、已确认问题含未闭合前提或漏挂分类/建议的柔性自检提示），防止长对话裁剪后漏项或定性前后矛盾。
- **`补充资料续审` 补充核查说明字段**：在补充上传资料弹窗中新增输入法友好的「补充核查说明（选填）」输入框，审计员可指定补交材料对应的事项与重点核验要求。

### 优化与修复 (Changed & Fixed)
- **跨页 Excel 表头常驻、千分位数值宽容溯源与动态 IDF 缩写词库检索**：Excel 普通与分页读取（`offset > 0`）全程附带工作表顶部 `headerCells` 防列义错位；`quoteInSource` 兼容千分位数字分隔符（同时严守逐字标点与单页单回执真值校验）；`audit_reference` 升级动态词频逆文档频率（IDF）多粒度字段加权检索，解决「质保金 → 质量保证金」「签章 → 签字盖章」等业务简称零命中问题。
- **Web 资料库回收站原位恢复自愈、零 `404` 开审轮询与构建产物洁净度**：从「资料库 → 回收站」原位恢复审计目录后，`list()` 自动触发 `recoverWorkspace` 重建索引立即可见，并对外部已清理目录自动收敛孤儿指针与路径脱敏；`GET /api/audit-desktop/data?action=get&allowEmpty=1` 消除开审初期 `404` 轮询请求；AI 回合结束瞬间自动刷新任务与成果状态；`npm run build` 编译前自动清空 `lib/` 杜绝双端残留历史废弃编译文件。

---

## [0.7.4] - 2026-12-15

### 新增 (Added)
- **标准空白事项表模板下载与选表即时解析勾选**：发起审计页顶栏提供 **`下载空白事项表模板`**（`GET /api/audit-desktop/download?kind=template`，含 7 列规范表头、填写说明与自适应列宽）；选定 `.xlsx/.xls` 事项表后即时调用 `POST /api/audit-desktop/checklist-preview` 解析工作表与核查点数量，支持在 **`整表全审`** 与 **`自选核查子集`** 间一键切换并冻结指定事项范围。
- **中途补充资料续审与单事项追问复核闭环**：任务详情顶栏新增 **`补充资料续审`**（`POST /api/audit-desktop/supplement` + 个人资料库本地直导），支持向当前任务补充导入新收齐的合同、签证单或发票并自动触发待补事项复核；`审计过程` 每个事项内支持一键 **`追问 / 重新核查本项`**。
- **三表结构化 Excel 核查台账导出**：新增 **`导出核查台账`**（`GET /api/audit-desktop/download?session=<id>&kind=ledger`），一键导出含 `事项核查结论总表`、`发现问题与定性依据`、`待补充资料清单` 三个工作表的标准 `.xlsx` 台账。
- **宿主证据快照直读接口**：新增 `GET /api/audit-desktop/evidence-file`，使 Web 工作台「查看原文」直接从本轮持久化资料快照读取二进制与文本切片，彻底摆脱对原生对话会话存活的依赖，且打开证据弹窗不再触发全局左侧导航栏折叠。

### 优化变更 (Changed)
- **个人资料库清爽化与 7 天回收站衔接**：移除插件启动时预创建空 `项目审计专员/` 目录的行为（改为首次发起审计按需懒创建）；任务目录升级为可读中文项目前缀 `项目审计专员/<项目名称-时间戳-短标识>/`；Web 容器单工作空间模式下删除审计任务改为移入个人「资料库 → 回收站」（`.trash/` + `index.json`，保留 7 天可还原），并在无剩余任务时自动清理空 `项目审计专员/` 目录。
- **大项目审阅体验、Word 版式与青衡 2.0 界面精修**：
  - 任务详情页新增固定顶栏（项目名称、实时进度条、顶层 `审计过程 | 审计成果` 分段切换器）；`审计过程` 事项卡片直接展示结构化发现问题、三级分类、法规依据与待补资料清单，支持按状态胶囊筛选、中文输入法 `isComposing` 无打断搜索及 20 项分页；`审计历史` 右侧展示任务总览指标与快捷卡片；
  - 证据「查看原文」与历史版本 Word 强制 `readOnly: true` 只读保护；导出《审计记录》《审计底稿》自动还原原始文件名（剥离 16 位十六进制快照前缀）、去除刺眼黄色高亮底纹与多余断页，下载文件名自动冠以项目名称前缀；
  - 页面顶部长说明统一收纳至 `?` 帮助气泡，修复浅色主题禁用主按钮对比度，公共事项库同名上传支持 `409` 二次确认覆盖，通讯录支持中文二元分词检索与超 20 人截断提示。

### 清理移除 (Removed)
- **彻底清退静态假示范样例与历史僵尸脚本**：移除 `src/core/demo-project.ts`、`assets/demo/sample-invoice.ofd`、`POST /api/audit-desktop/demo-project` 及全部「加载示范样例」入口，100% 聚焦真实生产审计闭环；清理无引用的历史脚本并将 `audit-task-delete-check`、`file-search-check`、`ofd-preview-check` 纳入 `scripts/verify.mjs` 常态门禁，扩展 `repo-check.py` `R1` 扫描全仓源码/脚本个人本机路径残留。

---

## [0.7.3] - 2026-12-09

### 缺陷修复 (Fixed)
- **32 位 Chrome 109 深度链接路由兼容修复**：将 `src/client/client.js` 中依赖 Chrome 113+ 的 `URLSearchParams.prototype.size` 替换为标准 `route.toString()`，确保 Win7 国网安全浏览器（Chrome 109）下任务深链切换与删除任务路由清理 100% 稳定。
- **开放网关 OCR 鉴权头协议修正**：修正 `src/io/open-ocr.ts` 中回退使用个人实例 Hub Token 时的鉴权格式——仅显式配置 `DSH_OPEN_API_KEY` 时发送 `Authorization: Bearer <key>`，回退 `readHostHubToken()` 时按平台契约发送 `Authorization: token <hubToken>`。
- **公共素材服务畸形 JSON 异常与大请求体防护**：`service/app.py` 统一收敛 `_read_json_body()` 捕获 `JSONDecodeError` 返回 `400` 并按 `DSH_AUDIT_MAX_JSON_BYTES`（默认 `20MB`）流式拦截超大请求体返回 `413`。

### 优化变更 (Changed)
- **低内存后台轮询与宿主摘要缓存体系**：
  - `src/core/runs.ts` 与 `src/core/service.ts` 建立按文件 `mtime/size/inode` 键控的历史轮次与成果摘要缓存，消除 `list()` 轮询时对所有历史 `run.json` / `result.json` 的重复全量读盘与深度克隆；
  - `GET /api/audit-desktop/data?action=session` 默认返回轻量化 UI 投影（剔除 `reads[].text/cells/rows/matches` 超大正文与 `referenceSnapshot` 全量政策/分类数组，仅保留摘要计数与版本号；需完整数据时通过 `full=1` 显式获取）；
  - 前端 6 秒轮询在审计面板关闭/切换或页面 `document.hidden === true` 时自动暂停并释放定时器，附带并发互斥锁防止请求堆积，重新打开或切回可见页时即时恢复刷新。
- **个人资料库容器本地直导（防 32 位浏览器大文件 OOM）**：新增宿主动作 `POST /api/audit-desktop/data?action=import-library`（严格校验工作空间相对路径与防软链接逃逸），在 Web 容器内选用个人资料库大体积资料包时直接在本地磁盘流式快照导入，零浏览器 `ArrayBuffer` 内存占用与重复上传；旧宿主返回 `404` 时自动平滑回退原下载上传链路。
- **大包流式解包、全格式对齐与过期临时目录自动清理**：
  - `src/io/archives.ts` 对超过阈值（默认 `50 MiB`，可通过 `DSH_AUDIT_JSZIP_MAX_BYTES` 配置）的大型 `.zip` 切换为 `7z` / `unzip` 流式解包，避免 Node V8 堆 OOM，并补齐 `.7z` 与 `.tar.gz` / `.tgz` 原生安全解包，与资料库选择器接受后缀 100% 对齐；
  - `src/io/reader.ts` 在宿主启动阶段自动清理工作区及本轮资料目录下超过 24 小时（`DSH_AUDIT_TEMP_TTL_MS` 可配）的遗留 `.audit-temp-*` 临时页图目录，防止容器重启后磁盘空间持续泄漏。
- **公共素材服务参考库缓存与智能压缩跳过**：`service/app.py` 按 CSV 文件元数据缓存 `load_references()` 并预计算小写检索索引文本，大幅降低搜索按键延迟；使用 `_SafeGZipMiddleware` 跳过 `.xlsx` / `.zip` / `.pdf` / `.png` 等已压缩二进制下载的重复 GZip 压缩。

---

## [0.7.2] - 2026-12-09

### 缺陷修复 (Fixed)
- **纯 HTTP 与老内核浏览器兼容加固**：替换发起审计中裸调的 `crypto.randomUUID()` 为纯 HTTP 安全的 `safeRandomUuid()`；替换 `structuredClone` 为 `safeClone()`、清理 8 处 `.at(-1)` 与 3 处 `color-mix()`，将前端打包目标降至 `chrome88`，全面兼容 Win7 Chrome/Edge 109 与国产信创 Chromium 88+。

### 优化变更 (Changed)
- **公共素材服务提速与连接复用**：`service/app.py` 挂载 `GZipMiddleware` 并复用进程级 `httpx.AsyncClient` 连接池，加速大体积政策库/三级分类库与目录同步响应。

---

## [0.7.1] - 2026-12-08

### 优化变更 (Changed)
- **全景文档与仓库门面体系升级**：新增 [docs/scenario-overview.md](docs/scenario-overview.md)《项目全过程智能审计场景全景详解》，重构首页 [README.md](README.md)，建立根目录标准 `CHANGELOG.md` 与一键 GitHub 规范发版脚本 `tools/release_github.py`，同步校准辅助维护与操作文档口径。

### 缺陷修复 (Fixed)
- **审计成果 `Univer` Word 视口全高撑满**：修复「审计成果」弹性容器高度计算（`flex: 1 1 0; min-height: 0`），消除状态栏下方约 `150px` 底部留白。

---

## [0.7.0] - 2026-12-07

### 新增 (Added)
- **双网关无感回退（Mode A / Mode B）**：客户端与实例宿主自动兼容 `/services/platform/apps/audit`（模式 A）与 `/services/audit`（模式 B）两种平台同源网关挂载路径，并对门户 `text/html` 异常页进行可读中文提炼。
- **全视图首屏自解释操作引导**：在 `发起审计`、`审计历史`、`审计过程`、`审计成果` 及公共参考库四子面板顶部补齐一句话第一步操作指引，发起页顶栏支持一键直达 **`加载示范样例`**。

### 优化变更 (Changed)
- **场景正式定名「项目全过程智能审计」**：统一更新 `package.json` `dsh.title`、多语言词典、左侧栏入口与主面板标题，与随包对话数字员工「项目审计专员」（`audit-desktop`）形成清晰双入口配合。
- **证据「查看原文」与包体积全面收口**：`.xlsx / .csv / .tsv / .docx` 原件预览 100% 复用平台 `Univer` 缓冲视图并支持工作表 `sheet` 与单元格 `range` 自动高亮定位；`.pdf / .ofd / .pptx / .doc / .xls / .ppt` 渲染免 PDFium 高清可缩放版式页图；Web 标准一体包剔除重复前端引擎与容器无用 JAR，体积收敛至 **`0.4 MB`**。
- **成果文稿打开即编辑对齐**：当前《审计记录》《审计底稿》（含已完成轮次）通过 `Univer` 打开即默认进入可编辑保存态（仅管理员跨实例巡检态 `inspectActive` 强制只读，历史归档文稿保持只读）。
- **青衡交互细节统一**：6 处原生阻塞 `confirm()` 全部升级为青衡异步确认弹窗；模型选择器过滤内部视觉池 `dsh-vl` 并默认绑定 `思考模式`（`dsh-default`）。

### 缺陷修复 (Fixed)
- **个人资料库多级目录树选件修复**：适配 `dsh-web-library/tree` 真实 `root.children` 嵌套结构与 `flatFiles` 回退，展示文件大小与修改时间。
- **Linux 容器超长中文文件名兼容**：快照文件名按 UTF-8 `≤ 180` 字节安全截断并保留原始扩展名，根治 Linux `ext4` / `overlay2` 原子写入 `.UUID.tmp` 时的 `ENAMETOOLONG` 报错。
- **核查表与导出工作簿排版精修**：锁定逐点核查表 `<colgroup>` 列宽对齐，修复审计管理员表单纵向间距与弹窗顶栏避让，并为生成 Excel 写入自适应列宽行高。

---

## [0.6.0] - 2026-12-06

### 优化变更 (Changed)
- **办公文档编辑器统一收口至平台 `Univer`**：审计成果页内改稿与历史文稿查看全面迁移至 `@dsh-web/ui` `mountOfficeBuffer`（桥接 Apache-2.0 `dsh-univer-office@0.6.2` 受控字节缓冲模式，共享 49 款国网公文字库与零水印画布），完整保留 `ETag / If-Match` 版本锁与人工改稿防覆盖保护。

### 清理移除 (Removed)
- **清退 AGPL-3.0 `SuperDoc` 依赖**：彻底移除第三方 `SuperDoc` 编辑器包及配套补丁脚本，实现全仓宽松开源协议合规与零重复编辑器。

---

## [0.5.1] - 2026-12-05

### 新增 (Added)
- **内置一键示范审计样例项目**：新增 `POST /api/audit-desktop/demo-project`，5 秒内在个人隔离工作区生成《营销2.0计量资产数字化改造项目竣工结算审计（示范样例）》全套原件、读取回执、正反证据链、`.ofd` 签章预览与可编辑 Word 成果。
- **个人资料库直接选件与分步发审**：发起页支持 **`从个人资料库选择`** 事项库与送审资料，改为分步暂存增删后显式点击 **`开始智能取证核查`** 启动。
- **扫描件 PDF 与 `.ofd` 开放网关 OCR 联动**：Web 模式下针对无原生文字层的扫描页自动联动底座 `/api/open/v1` `doc/convert` + `vision/ocr` 提取文字并签发回执（外部 OCR 未配置返回 `503` 时显式中文报错，严禁伪造识别文本）。

---

## [0.5.0] - 2026-12-04

### 新增 (Added)
- **Web + 桌面双端一套源码同源架构**：新增 `npm run pack:web` 产出 `dsh-web-audit` 全栈标准一体包，随包附带 FastAPI 公共素材微后端（`service/app.py` → `dsh-app-audit`），支持平台管理员在场景内指派**审计管理员**维护公共标准事项库模板、政策依据库与问题三级分类库。
- **原生数字员工与统一资料库目录对齐**：通过原生 `@deepseek-ai/dsh-agent-preset` 声明「项目审计专员」（`audit-desktop`），双端工作空间与 Web「资料库」统一落盘于一级目录 `项目审计专员/`（正式成果与 `审计资料/` 原件快照分层存放），通过底座 7 项离线兼容性预检、`P-CHECK-1~6` 及十条安全红线门禁。

---

## [0.4.0-rc.10] - 2026-11-17

### 新增与加固 (Added & Fixed)
- **桌面端独立审计基线**：确立 10 项确定性审计宿主工具、原表事项与核查点范围冻结、读取回执与 `read_image` 视觉防伪核验、待继续任务恢复、启动工作区有界扫描自愈及前台/后台双通道错误分离机制。
