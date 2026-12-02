# dsh-audit-plugin（DSH 审计场景 · Web 与桌面双端同源仓）

面向 DSH 内网多用户平台（`dsh-web-intranet`，「渝电光明」）与官方/定制 DSH Desktop 客户端（统一对齐 `@deepseek-ai/dsh@0.2.2-rc.2`）的独立审计业务场景与插件仓库。一套源码同时支撑 **Web 端全栈标准包（`dsh-web-audit`：含公共素材微后端 + 实例内确定性核查宿主 + 全屏审计工作台）** 与 **桌面端离线插件包（`@dsh-audit/desktop-plugin`）**。

## 5 条核心工程不变式

1. **先对齐、先落档、后编码**：交互或跨端边界调整前，先更新唯一规格主页 [docs/specs/audit.md](docs/specs/audit.md)、[docs/architecture.md](docs/architecture.md) 与 [GLOSSARY.md](GLOSSARY.md)，重大架构取舍写入 `docs/adr/`，再修改源码；结构演进在源头模块直接收敛为单一实现，严禁双轨兼容补丁或静默假数据兜底（Fail-Loud）。
2. **双端一套代码、100% 保留原始审计能力**：事项范围冻结、原件 SHA256 快照、逐页读取回执（Receipt）、正反证据强校验、参考库任务级快照、证据原文定位预览及页内受控版本锁 Word 编辑（`SuperDoc` + 同步落盘工作空间 `审计成果/`）双端完全同源；子路径、单/多模型选择、工作空间形态与公共素材同步均通过宿主运行时能力自适应切换。
3. **纯底座零耦合与场景内角色自管**：严守与 `dsh-web-intranet` 的纯底座契约（仅消费 `X-DSH-User`、`X-DSH-Is-Admin`、`X-DSH-Source` 请求头、`GET /api/idp/directory` 组织名录与 `DSH_DOC_RUNTIME_DIR=/opt/dsh-runtime` 通用文档运行时）；「审计管理员」在审计场景内由平台管理员从组织名录选人指派，独立维护公共事项库模板、政策依据库与问题分类库。
4. **敏感项目资料不出个人容器**：公共素材服务（`dsh-app-audit` `/data` 持久卷）**仅存储全员共用的标准事项库模板、政策依据与问题分类**；每位审计员上传的被审单位资料包（ZIP/RAR）、逐点核查过程与审计记录/底稿 Word 成果 **100% 保留在其本人隔离容器或本机工作区内**，所有公共素材写接口强制校验 `X-DSH-Source == "browser"` 并打印 `+08:00` 实名日志。
5. **自动化门禁、同源手册与代码洁净度**：所有改动须通过统一门禁 `python tools/verify.py fast --strict`（含 `tools/ui-lint.mjs` 0 违规、`tools/repo-check.py` 仓库零漂移与 `.md`/`.docx` 同源手册同步校验、公共服务单测与 44 项双端回归），涉及用户可见界面须经真实栈浏览器浅/深双主题走查。

## 构建、打包与验证命令

- **一键全量门禁（交付必跑）**：`python tools/verify.py fast --strict`
- 构建跨平台 OFD 组件：`npm run components:build`
- 构建宿主与客户端（对齐 `0.2.2-rc.2`）：`npm run build`
- 打包 Web 全栈标准一体包（输出 `dist/web/dsh-web-audit-<ver>.tgz`）：`npm run pack:web`
- 重新生成同源操作手册与分角色指南（`.md` + `.docx`）：`python tools/build_manual.py && python tools/build_quickstart.py`
- 单独运行青衡 UI 门禁 / 仓库卫生检查：`node tools/ui-lint.mjs src/client && python tools/repo-check.py --strict`

## 唯一事实文档索引

- [docs/specs/audit.md](docs/specs/audit.md) — **审计场景双端同源架构、公共素材契约与十条红线合规规格**
- [docs/architecture.md](docs/architecture.md) — 五维架构视图（业务、双端应用、数据隔离、挂载门禁、全链路时序）
- [GLOSSARY.md](GLOSSARY.md) — 标准术语表（双端与公共素材统一口径）
- [docs/manual.md](docs/manual.md) / [docs/审计智能体分角色快速上手指南.md](docs/审计智能体分角色快速上手指南.md) — 用户操作手册与分角色速查卡（配套同源 `.docx`）
- [docs/SOURCE-AND-INTERFACES.md](docs/SOURCE-AND-INTERFACES.md) — 宿主 Fetch 协议、公共素材接口与原生接缝契约
- [docs/MAINTENANCE.md](docs/MAINTENANCE.md) / [desktop/OFFLINE-PAYLOAD.md](desktop/OFFLINE-PAYLOAD.md) — 源码模块地图、验证分层与 Windows 桌面端离线运行时装配说明
