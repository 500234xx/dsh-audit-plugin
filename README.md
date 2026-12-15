# DSH 项目全过程智能审计（Web + 桌面双端同源）

> **当前版本**：`v0.7.5` ｜ **更新日志**：[CHANGELOG.md](CHANGELOG.md) ｜ **宿主基线**：`@deepseek-ai/dsh@0.2.2-rc.2` ｜ **场景全景详解**：[docs/scenario-overview.md](docs/scenario-overview.md)

面向工程竣工结算、物资采购合规、合同履约与财务专项核查的**防幻觉确定性资料审计工作台与原生数字员工**。一套 TypeScript / Python 同源源码同时产出 **DSH 内网多用户平台（「渝电小信」）全栈标准一体包 `dsh-web-audit`** 与 **DSH Desktop 桌面离线插件包 `@dsh-audit/desktop-plugin`**。

---

## 一、核心定位与四大防幻觉能力

传统对话大模型直接审阅大批工程与财务档案时，极易发生“漏读谎称已读、把工具报错当成缺资料、跨页拼凑虚假证据、重跑冲掉人工改稿”四类风险。本场景在宿主层通过确定性状态机予以硬约束：

1. **原表范围与原件字节三重冻结**：开审瞬间将所选事项库物理行与程序核查点、送审资料包（`.zip / .rar / .pdf / .ofd / 新旧 Office / 图片`）SHA-256 字节副本、当期政策法规与三级问题分类快照冻结至本人隔离空间，杜绝中途篡改口径。
2. **可验证读取回执（Read Receipt）、确定性复算与视觉防伪强校验**：模型只能通过 11 个审计宿主工具（含可选安全数值与工作表区间复算工具 `audit_compute`）与受控 `read_image` 取证（预设故意剥离通用 `bash` 与任意写文件工具防绕过）；提交任何证据摘录或签章观察时，宿主逐条核验本轮真实读取回执、页码/工作表选区与会话 `read_image` 事件流，无真实回执一律拒绝落库。
3. **「证据不足」与「技术读取受阻」严格分流**：文件损坏、加密或外部 OCR 未就绪统一记入 `blocked`（读取受阻）并保留待补查状态，绝不允许模型将技术解析失败臆断为被审单位“未提供资料”。
4. **原文精准溯源 + `Univer` 受控版本锁 Word 成稿**：审计过程页点击「查看原文」即刻定位高亮 Excel 工作表选区或渲染 PDF / OFD 数电发票签章 / Office 高清版式页图；标准母版自动生成真实《审计记录.docx》《审计底稿.docx》，页内复用平台零水印 `Univer` 打开即编辑，由 `ETag / If-Match` 乐观锁保护人工修订稿不被后续 AI 补查覆盖。

---

## 二、三种同源使用入口与双端交付形态

| 维度 | 说明 |
| --- | --- |
| **入口 ①：左侧「项目全过程智能审计」工作台** | 提供 `发起审计`（支持一键下载空白标准事项表模板、选用公共标准事项库、本地上传、从个人资料库多级目录选取，以及选表后即时解析工作表并勾选 **`整表全审 / 自选核查子集`**）、`审计历史`（任务总览看板）、`审计过程`（状态胶囊筛选、逐点只读原文弹窗、中途 **`补充资料续审`** 与单事项追问、三表 **`导出核查台账 (.xlsx)`**）、`审计成果`（页内 `Univer` 编辑保存与导出带项目名前缀的 Word）及 `公共参考库` 全流程界面。 |
| **入口 ②：对话首页「项目审计专员」数字员工** | 通过原生 `@deepseek-ai/dsh-agent-preset`（`id: audit-desktop`）随包注册；员工在对话首页点选「项目审计专员」上传事项库 Excel 与资料包即可直接开审，进度与成果实时同步至审计工作台及个人「资料库 → 项目审计专员/」专属目录。 |
| **入口 ③：平台服务中心标准 API** | 在 DSH 内网平台可通过内置「服务中心」`POST /api/open/v1/agent/chat` 指定 `preset_id: "audit-desktop"` 发起或续跑受控审计会话。 |
| **Web 平台全栈一体包（`dsh-web-audit`）** | 整包精简至 `< 1.5 MB`（`7/7` 通过平台离线兼容性预检），内含前端工作台、实例内核查宿主与轻量公共素材托管微后端（`service/app.py` → `dsh-app-audit`）；平台管理员在场景内指派**审计管理员**集中维护公共标准事项库、政策依据库与问题分类库，被审敏感资料 100% 留存审计员个人隔离容器；支持扫描件 PDF 与含影印件 `.ofd` 联动底座开放网关 `doc/convert + vision/ocr` 提取文字（未配 OCR 返回 `503` 时显式中文报错）。 |
| **Windows 桌面离线包（`@dsh-audit/desktop-plugin`）** | 面向官方及定制 DSH Desktop 客户端，保留本地多工作区切换、多模型选择、随包离线文档转换 /纯 Java 17 `ofdrw-renderer.jar` 渲染与系统原生另存为对话框。 |

---

## 三、仓库文档全景导航

| 文档 | 内容与适用读者 |
| --- | --- |
| **[docs/scenario-overview.md](docs/scenario-overview.md)** | **《项目全过程智能审计场景全景详解》（首选阅读）**：完整介绍业务痛点、角色分工、六步核查闭环、11 项宿主工具契约、全格式与 OCR 解析链、Word 版本锁机制、资料库目录结构及当前实际能力边界 |
| [CHANGELOG.md](CHANGELOG.md) | 语义化版本演进账本（每次发版自动提取生成 GitHub Release Notes） |
| [docs/specs/audit.md](docs/specs/audit.md) | 权威工程规格书：双端自适应契约、公共素材微后端接口、`P-CHECK-1~6` 准入自检、十条安全红线与版本演进记录 |
| [docs/architecture.md](docs/architecture.md) | 五维 Mermaid 架构视图：业务架构、双端应用架构、数据物理隔离架构、技术挂载门禁与全链路调用时序 |
| [GLOSSARY.md](GLOSSARY.md) | 标准业务与工程术语表 |
| [docs/manual.md](docs/manual.md) / [docs/审计智能体操作手册.docx](docs/审计智能体操作手册.docx) | 面向终端用户的完整图文操作手册（Markdown 与可打印 Word 同源构建） |
| [docs/审计智能体分角色快速上手指南.md](docs/审计智能体分角色快速上手指南.md) / [docs/审计智能体分角色快速上手指南.docx](docs/审计智能体分角色快速上手指南.docx) | 平台管理员、审计管理员、项目审计员三角色一页速查卡与常见排障表 |
| [docs/SOURCE-AND-INTERFACES.md](docs/SOURCE-AND-INTERFACES.md) | 宿主 Connection Fetch 相对路由、公共素材网关协议与原生槽位接缝清单 |
| [docs/adr/0004-unified-web-desktop-and-shared-assets.md](docs/adr/0004-unified-web-desktop-and-shared-assets.md) | 双端同源与公共素材托管架构决策记录（同目录含 `0001`–`0003` 历史 ADR） |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) / [docs/INSTALL-OFFLINE.md](docs/INSTALL-OFFLINE.md) / [desktop/OFFLINE-PAYLOAD.md](desktop/OFFLINE-PAYLOAD.md) | 源码目录地图、验证分层与 Windows 桌面离线运行时装配指南 |
| [AGENTS.md](AGENTS.md) / [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | 6 条核心工程不变式与第三方开源组件许可证声明（零 AGPL 传染依赖） |

---

## 四、构建、打包与自动化门禁

```sh
# 1. 一键运行全量严格验证门禁（Python 语法 + TS/JS 语义 + 青衡 UI 令牌规范 + 仓库合规 R1~R6 + 后端 pytest + 49 项双端构建与契约门禁 + Web 一体包校验）
python tools/verify.py fast --strict

# 2. 单独构建跨平台 OFD 组件、宿主/客户端产物与 Web 标准一体包（输出 dist/web/dsh-web-audit-<version>.tgz）
npm run components:build
npm run build
npm run pack:web

# 3. 同源重生成用户操作手册与分角色快速上手指南（.md + .docx）
python tools/build_manual.py
python tools/build_quickstart.py

# 4. 规范化发版：自动执行严格门禁 → 提取 CHANGELOG → 打 v<version> 标签 → 发布带 .tgz 与手册附件的 GitHub Release
python tools/release_github.py --dry-run   # 发版前预演
python tools/release_github.py             # 正式发布当前版本（或加 --bump X.Y.Z 升版发布）
```

---

## 五、当前已验证范围与待现场联调清单

| 事项 | 当前已验证状态（`v0.7.5`） | 待客户现场联调项 |
| --- | --- | --- |
| **生产内网 `ISC_SSO` 实名接入** | 已在全真 Docker 多租户栈完成人员/Excel 准入授权、场景内审计管理员选人任免、未授权 `403` 物理阻断及北京时间实名审计日志验真 | 接入生产内网真实 ISC（CAS 3.0）票据与全司实名组织花名册做上线冒烟 |
| **内网生产大模型长案卷盲测** | 已验证思考/极速模型池绑定、11 工具回执强校验与确定性数值复算、扫描件开放网关 OCR 联动、原文选区/页图预览与 `Univer` 受控 Word 生成改稿全闭环 | 复杂真实工程结算与财务大卷下的模型召回率与长上下文表现，须以现场独立盲测案卷评估（工程门禁全绿不等同于业务准确率承诺） |
| **Windows 物理机安装包复核** | 已在 Linux 容器 `/opt/dsh-runtime` 与 macOS 构建环境下完成全部宿主、客户端、Office/OFD 解析与 `Univer` 缓冲契约回归 | Windows x64 离线捆绑套件（`desktop/BUILD-WINDOWS.ps1` + Electron 实机运行包）发布前需在 Windows 物理构建机执行最终安装复核 |

## 六、提交与数据安全边界

本仓库仅保存源码、标准 Word 母版、默认政策与分类种子 CSV、同源用户手册、锁文件、合成测试夹具与工程文档；模型密钥、真实被审单位业务资料、会话日志、评测金标及构建压缩包（`dist/`、`*.tgz`）一律禁止进入 Git 版本库。
