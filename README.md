# DSH 项目全过程智能审计（Web + 桌面双端同源）

基于 `@deepseek-ai/dsh@0.2.2-rc.2` 提供一套源码双端同源的独立审计能力与工作台：涵盖事项范围冻结、原件字节快照、逐页/逐行可验证读取回执、正反证据强校验、政策依据与三级问题分类快照匹配、证据原文精准定位预览及受控版本锁 Word 成果编辑与导出。

- **Web 平台全栈标准一体包（`dsh-web-audit`）**：面向 DSH 内网多用户平台 V3（`dsh-web-intranet`，「渝电小信」，对外唯一门户 `:31081`），一键产出含轻量公共素材托管微后端（`service/app.py` → `dsh-app-audit`）与原生 `@deepseek-ai/dsh-agent-preset` 核查插件的标准 `.tgz`，通过运营管理台（`/ops`）「运营管控 → 能力目录与上架审批」（内置 7 项无副作用离线兼容性预检）一键导入上架并配置全员开放（`public`）或按人员/Excel 指定（`assigned`）授权。内网 Web 运行模式下，针对纯扫描图片型工程结算单/签证单 PDF 或含影印件的 `.ofd` 数电发票自动联动底座开放网关 `doc/convert` 与 `vision/ocr` 提取文字（外部 OCR 未配置返回 `503` 时 Fail-Loud 返回清晰中文说明，绝不编造识别结果；Windows 桌面单机版保持原有本地 `ofdrw-renderer.jar` 行为不变）。平台管理员在审计界面指派「审计管理员」统一维护公共标准事项库模板、政策依据库与问题分类库；普通获权审计员只读引用并在本人隔离容器内通过左侧「项目全过程智能审计」工作台、「项目审计专员」（`audit-desktop`）数字员工或平台「服务中心」标准 `POST /api/open/v1/agent/chat` 接口开展核查，成果与底层取证资料自动归档至个人「资料库 → 项目审计专员」（与平台其他数字员工专属目录 1:1 同构对齐）。
- **桌面端离线插件包（`@dsh-audit/desktop-plugin`）**：面向官方及定制 DSH Desktop 客户端，完整保留本地多工作区选择、多模型选择、页内 Word 编辑与系统原生保存导出。

## 唯一事实文档与使用手册

| 文档 | 职责 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 5 条核心工程不变式与统一验证门禁入口 |
| [docs/specs/audit.md](docs/specs/audit.md) | 双端同源架构、公共素材服务、准入自检 `P-CHECK-1~6` 与十条安全红线权威规格 |
| [docs/architecture.md](docs/architecture.md) | 五维 Mermaid 架构图（业务、应用、数据隔离、技术门禁、闭环时序） |
| [GLOSSARY.md](GLOSSARY.md) | 标准术语表 |
| [docs/adr/0004-unified-web-desktop-and-shared-assets.md](docs/adr/0004-unified-web-desktop-and-shared-assets.md) | 双端同源与场景内公共素材托管架构决策记录（含 `0001`–`0003` 历史 ADR） |
| [docs/manual.md](docs/manual.md) / [docs/审计智能体操作手册.docx](docs/审计智能体操作手册.docx) | 完整用户操作手册（Markdown 与可打印 Word 同源生成） |
| [docs/审计智能体分角色快速上手指南.md](docs/审计智能体分角色快速上手指南.md) / [docs/审计智能体分角色快速上手指南.docx](docs/审计智能体分角色快速上手指南.docx) | 三类角色一页速查卡与高频排障指南（同源生成） |
| [docs/SOURCE-AND-INTERFACES.md](docs/SOURCE-AND-INTERFACES.md) | 宿主相对 Fetch 协议、公共素材网关接口与原生接缝说明 |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) / [desktop/OFFLINE-PAYLOAD.md](desktop/OFFLINE-PAYLOAD.md) | 模块地图、验证分层与 Windows 桌面端离线运行时装配说明 |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | 依赖许可与第三方源码说明 |

## 构建、打包与统一门禁

```sh
# 1. 一键运行全量严格验证门禁（UI 令牌规范 + 仓库卫生与文档同源检查 + 后端 pytest + 44 项双端回归 + Web 一体包校验）
python tools/verify.py fast --strict

# 2. 单独构建跨平台 OFD 组件、宿主/客户端与 Web 标准一体包（输出 dist/web/dsh-web-audit-<version>.tgz）
npm run components:build
npm run build
npm run pack:web

# 3. 同源重生成用户操作手册与分角色快速上手指南（.md + .docx）
python tools/build_manual.py
python tools/build_quickstart.py
```

## 仍未验证与待现场联调清单（Honest Unverified Ledger）

| 项目 | 当前已验证范围 | 待目标现场联调项 |
| --- | --- | --- |
| **生产内网 `ISC_SSO` 实名网关** | 已在云端全真 Docker 栈（`mock-isc` 实名目录与多角色会话）完成人员/Excel 准入授权、管理员选人、未授权 `403` 与实名日志闭环验真 | 待接入客户生产内网真实 ISC 单点登录票据与真实人员名录做生产冒烟 |
| **内网生产大模型实际审计长程质量** | 已验证逻辑模型池默认思考模式（`dsh-default`）绑定、会话入队、回执强校验、证据定位弹窗与受控 Word 生成编辑全链路 | 真实复杂工程/财务案卷下的模型召回率与长上下文表现须以现场独立盲测案卷评估（工程测试通过不等同于业务准确率承诺） |
| **Windows 物理客户端安装包（`.exe`）实机回归** | 已在 Linux 容器 `/opt/dsh-runtime` 与 macOS 构建环境下完成全部宿主/客户端/Office/OFD/Univer 受控缓冲契约验证 | Windows x64 离线捆绑目录（`BUILD-WINDOWS.ps1` + Electron 实机安装运行套件 `installed-runtime`）需在 Windows 物理机构建机执行发布前复核 |

## 提交与数据边界

仓库仅保存源码、标准模板、默认参考种子、同源用户手册、锁文件、合成测试与工程文档；模型密钥、真实被审项目资料、会话记录、金标答案及构建产出的压缩包（`dist/`、`*.tgz`）一律不进入 Git 版本库。
