# dsh-audit-plugin（DSH 审计场景 · Web 与桌面双端同源仓）

面向 DSH 内网多用户平台（`dsh-web-intranet`，「渝电小信」）与官方/定制 DSH Desktop 客户端（统一对齐 `@deepseek-ai/dsh@0.2.2-rc.2`）的独立审计业务场景与插件仓库。一套源码同时支撑 **Web 端全栈标准包（`dsh-web-audit`：含公共素材微后端 + 实例内确定性核查宿主 + 扫描件 PDF/OFD 开放网关 OCR 兜底 + 全屏审计工作台）** 与 **桌面端离线插件包（`@dsh-audit/desktop-plugin`）**。

## 6 条核心工程不变式

1. **先对齐、先落档、后编码**：交互或跨端边界调整前，先更新唯一规格主页 [docs/specs/audit.md](docs/specs/audit.md)、[docs/architecture.md](docs/architecture.md) 与 [GLOSSARY.md](GLOSSARY.md)，重大架构取舍写入 `docs/adr/`，再修改源码；结构演进在源头模块直接收敛为单一实现，严禁双轨兼容补丁或静默假数据兜底（Fail-Loud）。
2. **优先复用双端宿主、底座公共能力与成熟开源组件（严禁从 0 造轮子）**：UI 控件、主题与页内办公文档预览改稿优先复用 `@dsh-web/ui`（`mountOfficeBuffer` 统一桥接底座 `dsh-univer-office@0.6.2` Apache-2.0，零重复捆绑第二套办公编辑器）及双端宿主原生侧栏/工作区接缝，Web 端身份名录、模型网关与通用离线文档/归档处理优先复用 `dsh-web-intranet` 底座契约（`GET /api/idp/directory`、`/api/open/v1/*` 开放公共能力网关 / `DSH_DOC_RUNTIME_DIR` 及内网黄金包），OFD/PDF/Office 解析与图像渲染优先采用 GitHub 成熟开源方案（OFDRW/PDFBox、`pdfjs-dist`、`jszip`、`@napi-rs/canvas`、`sharp` 等，统一登记于 `THIRD_PARTY_NOTICES.md`）；本仓仅聚焦审计事项范围冻结、逐页回执（Receipt）强校验与双端同源业务编排，严禁从 0 手写底层解析器、文档编辑器或重复基础轮子。
3. **统一语义层、渐进式披露（禁阉割）与开放健壮性**：Web 端、桌面端、左侧审计工作台页面与「项目审计专员」数字员工对话入口共享**完全同一套业务语义层**（同一 `audit-desktop` 预设「项目审计专员」、同一工作空间一级目录 `项目审计专员/`［内含各轮成果目录与 `审计资料/` 原件子目录，与平台各 `XX专员/` 目录完全对齐］及 11 个确定性工具契约）；普通用户高频入口与正式 Word 成果显眼直达，底层原始资料快照、过程账本、局部工作表/行号抽审与原生对话轨迹全部真实保留、开放可达（不黑盒隐藏、不阉割能力），通过原子写入备份、版本锁（`ETag / digest`）、单任务故障隔离与工作区扫描自愈保障系统健壮性。
4. **纯底座零耦合与场景内角色自管**：严守与 `dsh-web-intranet` 的纯底座契约（仅消费 `X-DSH-User`、`X-DSH-Is-Admin`、`X-DSH-Source` 请求头、`GET /api/idp/directory` 组织名录、`/api/open/v1/*` 公共服务与 `DSH_DOC_RUNTIME_DIR=/opt/dsh-runtime` 通用运行时）；「审计管理员」在审计场景内由平台管理员从组织名录选人指派，独立维护公共事项库模板、政策依据库与问题分类库。
5. **敏感项目资料不出个人容器**：公共素材服务（`dsh-app-audit` `/data` 持久卷）**仅存储全员共用的标准事项库模板、政策依据与问题分类**；每位审计员上传的被审单位资料包（ZIP/RAR）、逐点核查过程与审计记录/底稿 Word 成果 **100% 保留在其本人隔离容器或本机工作区内**，所有公共素材写接口强制校验 `X-DSH-Source == "browser"` 并打印 `+08:00` 实名日志。
6. **自动三步收尾硬门禁、六维洁净度与同源手册**：每次交付前无需用户手动提醒，自动依次完成 **① 统一严格门禁 `python tools/verify.py fast --strict`**（含 `tools/js-check.mjs` 拦截 JS/TS 未定义标识符 `no-undef`、TDZ 声明前引用、React Hooks 违规与 Cordis `inject` 契约、`tools/ui-lint.mjs` 0 违规、`tools/repo-check.py --strict` 零漂移与 `.md`/`.docx` 同源手册校验、公共服务单测、49 项双端构建与契约门禁［含 45 项回归脚本］及 Web `.tgz` 体积校验，附原始输出）→ **② 独立盲审**（改动 `>=3` 个文件或新增/重构功能时，自动按 `code-review` 派独立只读 Subagent 审查 `git diff` 与六维代码及产品表面洁净度）→ **③ 动作级真栈浏览器走查**（涉及界面/接口改动须在真实栈点通发审、改稿导出与删除闭环，浅/深双主题下控制台 `0 error`、网络 `0 4xx/5xx`），并如实声明未实测边界。

## 构建、打包与验证命令

- **一键全量门禁（交付必跑）**：`python tools/verify.py fast --strict`
- **单独运行 JS/TS 语义与 Cordis `inject` 硬门禁**：`node tools/js-check.mjs --strict`
- 构建跨平台 OFD 组件：`npm run components:build`
- 构建宿主与客户端（对齐 `0.2.2-rc.2`）：`npm run build`
- 打包 Web 全栈标准一体包（输出 `dist/web/dsh-web-audit-<ver>.tgz`）：`npm run pack:web`
- 重新生成同源操作手册与分角色指南（`.md` + `.docx`）：`python tools/build_manual.py && python tools/build_quickstart.py`
- 单独运行青衡 UI 门禁 / 仓库卫生检查：`node tools/ui-lint.mjs src/client && python tools/repo-check.py --strict`

## 唯一事实文档索引

- [docs/scenario-overview.md](docs/scenario-overview.md) — **项目全过程智能审计场景全景详解（业务闭环、11 工具防伪与复算机制及双端架构总览）**
- [docs/specs/audit.md](docs/specs/audit.md) — **审计场景双端同源架构、公共素材契约与十条红线合规规格**
- [docs/architecture.md](docs/architecture.md) — 五维架构视图（业务、双端应用、数据隔离、挂载门禁、全链路时序）
- [GLOSSARY.md](GLOSSARY.md) — 标准术语表（双端与公共素材统一口径）
- [docs/manual.md](docs/manual.md) / [docs/审计智能体分角色快速上手指南.md](docs/审计智能体分角色快速上手指南.md) — 用户操作手册与分角色速查卡（配套同源 `.docx`）
- [docs/SOURCE-AND-INTERFACES.md](docs/SOURCE-AND-INTERFACES.md) — 宿主 Fetch 协议、公共素材接口与原生接缝契约
- [docs/MAINTENANCE.md](docs/MAINTENANCE.md) / [desktop/OFFLINE-PAYLOAD.md](desktop/OFFLINE-PAYLOAD.md) — 源码模块地图、验证分层与 Windows 桌面端离线运行时装配说明
