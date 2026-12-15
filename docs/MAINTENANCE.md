# 审计场景源码维护与验证分层

本仓库（`dsh-audit-plugin`）是 **「项目全过程智能审计」** 的唯一权威源码仓，一套源码同时产出 **DSH 内网多用户平台全栈一体包（`dsh-web-audit`）** 与 **DSH Desktop 桌面离线插件包（`@dsh-audit/desktop-plugin`）**，统一对齐 `@deepseek-ai/dsh@0.2.2-rc.2`（当前版本 `0.7.5`）。完整场景介绍见 [docs/scenario-overview.md](scenario-overview.md)，权威行为契约见 [docs/specs/audit.md](specs/audit.md)。

## 源码模块地图

| 变更领域 | 对应源码路径 |
| --- | --- |
| 工作台界面、事项子集预览、补充续审、原文弹窗与 Univer Word 改稿 | `src/client/`（`client.js`、`urls.js`、`state.js`、`audit-process.js`、`library-picker.js`、`evidence-preview.js`、`audit-word-editor.js`、`references.js`、`audit-ui.css`） |
| 审计提示词、「项目审计专员」原生预设与内置技能 | `src/skill.ts`、`src/scope.ts`、`presets/audit-desktop/cordis.patch.yml` |
| 宿主路由、事项范围冻结、回执强校验、确定性复算、三表核查台账与回收站自愈 | `src/plugin.ts`、`src/core/`（`service.ts`、`compute.ts`、`runs.ts`、`launches.ts`、`checklist.ts`、`ledger.ts`、`references.ts`、`shared-client.ts`） |
| 多格式文档解析、开放网关扫描件 OCR 联动与 Word/Excel 成稿 | `src/io/`（`archives.ts`、`ooxml.ts`、`xlsx-writer.ts`、`reader.ts`、`open-ocr.ts`、`process.ts`）、`src/core/exporter.ts`、`assets/templates/` |
| Web 公共素材托管微后端（标准事项库、政策库、问题分类与审计管理员） | `service/app.py`、`tests/service/` |
| 跨平台纯 Java 17 OFD 签章版式渲染器 | `components/ofdrw-renderer/` → `assets/ofd/ofdrw-renderer.jar` |
| 自动化门禁、同源手册生成与双端打包脚本 | `tools/`（`verify.py`、`js-check.mjs`、`repo-check.py`、`ui-lint.mjs`、`build_manual.py`、`build_quickstart.py`）、`scripts/`、`desktop/BUILD-WINDOWS.ps1` |

## 验证分层与交付自动三步收尾硬门禁

每次编码或交互改动在向维护者汇报完成前，必须自动按序执行以下三步收尾并附六维洁净度审查结论与未验证边界声明：

1. **第一步 · 统一严格机器门禁（每次提交与发版必跑）**：
   执行 `python tools/verify.py fast --strict`，一次性完成：
   - Python AST / Ruff 静态与 Fail-Loud 吞异常检查；
   - JS/TS 静态语义与 Cordis `inject` 硬门禁（`node tools/js-check.mjs --strict`：串联 `check-source-syntax.mjs` + `oxlint` 拦截 `no-undef` 未定义变量、TDZ 声明前引用、React Hooks 条件调用、对象重复键及 `src/plugin.ts` `inject` 声明完整性）；
   - 青衡 2.0 UI 规范静态门禁（`node tools/ui-lint.mjs src/client`：零 Emoji、零硬编码色值、零虚线框、浅/深双主题令牌完备）；
   - 仓库防漂移与安全红线巡检（`python tools/repo-check.py --strict`：`R1~R6` 路径脱敏、相对链接连通、无废弃接口、ADR 元数据、`P-CHECK-1~6` 结构契约及 `.md/.docx` 同源手册同步校验）；
   - 公共素材服务 `pytest` RBAC / 乐观锁 / 实名日志测试；
   - 49 项双端构建与契约门禁（`npm run verify`，含 45 项宿主与前端回归脚本）及 Web `.tgz` 打包体积与兼容性校验。
2. **第二步 · 独立子智能体双盲审查（`>=3` 文件或功能/界面重构自动触发）**：
   自动调用 `code-review` 派发零历史上下文的独立只读 Subagent，对照规格与全局「六维代码与产品表面洁净度规范」（僵尸文件、死导出、废弃兼容分支、同仓重复轮子、死依赖、交互双入口/同域重叠能力/黑盒状态点/私货设置槽位）盲审 `git diff`，清零全部「必须改」。
3. **第三步 · 动作级真栈浏览器闭环走查**：
   在多租户 Docker 真栈导入 `dist/web/dsh-web-audit-<version>.tgz`（并刷新在线用户实例插件缓存防止旧前端残留），真点验证平台管理员上架授权、审计管理员公共素材维护、普通审计员下载空白事项表模板/事项子集勾选真实发审、证据只读预览、补充资料续审、导出三表 Excel 台账、`Univer` 页内改稿保存导出、删除移入 7 天回收站及未获权用户 `403` 物理隔离，确认浏览器控制台 `0 error`、网络 `0 4xx/5xx`。
4. **现场盲测与 Windows 物理机复核**：
   真实复杂工程/财务案卷的模型核查召回质量以客户现场独立盲测评估（工程回归通过不替代业务准确率承诺）；Windows 离线捆绑目录在 Windows 物理构建机按 [desktop/OFFLINE-PAYLOAD.md](../desktop/OFFLINE-PAYLOAD.md) 完成发布前安装复核。

## 发布原则

源码与用户业务数据严格分离：升级插件包或重启容器绝不覆盖用户工作空间（`项目审计专员/` 目录）、历史会话或已保存的人工修订 Word 文稿；真实被审资料、模型密钥与构建产物（`dist/`、`*.tgz`）严禁提交入库。
