# 审计场景源码维护与验证分层

本仓库（`dsh-audit-plugin`）是 **「项目全过程智能审计」** 的唯一权威源码仓，一套源码同时产出 **DSH 内网多用户平台全栈一体包（`dsh-web-audit`）** 与 **DSH Desktop 桌面离线插件包（`@dsh-audit/desktop-plugin`）**，统一对齐 `@deepseek-ai/dsh@0.2.2-rc.2`（当前版本 `0.7.1`）。完整场景介绍见 [docs/scenario-overview.md](scenario-overview.md)，权威行为契约见 [docs/specs/audit.md](specs/audit.md)。

## 源码模块地图

| 变更领域 | 对应源码路径 |
| --- | --- |
| 工作台界面、资料库选件、原文弹窗与 Univer Word 改稿 | `src/client/`（`client.js`、`urls.js`、`library-picker.js`、`evidence-preview.js`、`word-editor.js`、`references.js`、`audit-ui.css`） |
| 审计提示词、「项目审计专员」原生预设与内置技能 | `src/skill.ts`、`src/scope.ts`、`presets/audit-desktop/cordis.patch.yml` |
| 宿主路由、事项范围冻结、回执强校验、示范项目与自愈恢复 | `src/plugin.ts`、`src/core/`（`service.ts`、`runs.ts`、`launches.ts`、`checklists.ts`、`references.ts`、`shared-client.ts`） |
| 多格式文档解析、开放网关扫描件 OCR 联动与 Word 母版成稿 | `src/io/`（`archive.ts`、`excel.ts`、`office.ts`、`pdf.ts`、`ofd.ts`、`open-gateway.ts`、`process.ts`）、`src/core/exporter.ts`、`assets/templates/` |
| Web 公共素材托管微后端（标准事项库、政策库、问题分类与审计管理员） | `service/app.py`、`tests/service/` |
| 跨平台纯 Java 17 OFD 签章版式渲染器 | `components/ofdrw-renderer/` → `assets/ofd/ofdrw-renderer.jar` |
| 自动化门禁、同源手册生成与双端打包脚本 | `tools/`（`verify.py`、`repo-check.py`、`ui-lint.mjs`、`build_manual.py`、`build_quickstart.py`）、`scripts/`、`desktop/BUILD-WINDOWS.ps1` |

## 验证分层与交付门禁

1. **统一严格门禁（每次提交与发版必跑）**：
   执行 `python tools/verify.py fast --strict`，一次性完成：
   - Python 与 79 项 TS/JS 模块语法检查；
   - 青衡 2.0 UI 规范静态门禁（`node tools/ui-lint.mjs src/client`：零 Emoji、零硬编码色值、零虚线框、浅/深双主题令牌完备）；
   - 仓库防漂移与安全红线巡检（`python tools/repo-check.py --strict`：`R1~R6` 路径脱敏、相对链接连通、无废弃接口、ADR 元数据、`P-CHECK-1~6` 结构契约及 `.md/.docx` 同源手册同步校验）；
   - 公共素材服务 `pytest` RBAC / 乐观锁 / 实名日志测试；
   - 44 项宿主与前端双端契约回归测试（`npm run verify`）及 Web `.tgz` 打包体积与兼容性校验。
2. **真栈浏览器走查**：
   在多租户 Docker 真栈导入 `dist/web/dsh-web-audit-<version>.tgz`，验证平台管理员上架授权、审计管理员公共素材维护、普通审计员示范项目/真实发审、`Univer` 页内改稿保存导出、浅/深双主题切换及未获权用户 `403` 物理隔离。
3. **现场盲测与 Windows 物理机复核**：
   真实复杂工程/财务案卷的模型核查召回质量以客户现场独立盲测评估（工程回归通过不替代业务准确率承诺）；Windows 离线捆绑目录在 Windows 物理构建机按 [desktop/OFFLINE-PAYLOAD.md](../desktop/OFFLINE-PAYLOAD.md) 完成发布前安装复核。

## 发布原则

源码与用户业务数据严格分离：升级插件包或重启容器绝不覆盖用户工作空间（`项目审计专员/` 目录）、历史会话或已保存的人工修订 Word 文稿；真实被审资料、模型密钥与构建产物（`dist/`、`*.tgz`）严禁提交入库。
