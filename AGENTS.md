# dsh-audit-plugin（DSH 审计场景 · Web 与桌面双端同源仓）

面向 DSH 内网多用户平台（`dsh-web-intranet`，「渝电光明」）与官方/定制 DSH Desktop 客户端（统一对齐 `@deepseek-ai/dsh@0.2.2-rc.2`）的独立审计场景与插件仓库。一套源码同时支撑 **Web 端全栈标准包（`dsh-web-audit`：含公共素材微后端 + 实例内确定性核查宿主 + 全屏审计工作台）** 与 **桌面端离线插件包（`@dsh-audit/desktop-plugin`）**。

## 5 条核心工程不变式

1. **先对齐、先落档、后编码**：交互或跨端边界调整前，先更新唯一规格主页 `docs/specs/audit.md` 与 `GLOSSARY.md`，再修改源码；结构演进在源头模块直接收敛为单一实现，严禁双轨兼容补丁或静默假数据兜底（Fail-Loud）。
2. **双端一套代码、100% 保留原始审计能力**：事项范围冻结、原件 SHA256 快照、逐页读取回执（Receipt）、正反证据强校验、参考库任务级快照、证据原文定位预览及页内受控版本锁 Word 编辑（`SuperDoc` + 同步落盘工作空间 `审计成果/`）双端完全同源；模型选择、工作区形态与公共素材同步全部通过**宿主运行时能力自适应**实现。
3. **纯底座零耦合与场景内角色自管**：严守与 `dsh-web-intranet` 的纯底座契约（仅消费 `X-DSH-User`、`X-DSH-Is-Admin`、`X-DSH-Source` 请求头、`GET /api/idp/directory` 组织名录与 `DSH_DOC_RUNTIME_DIR=/opt/dsh-runtime` 通用文档运行时）；「审计管理员」在审计场景内部由平台管理员从组织名录选人指派，日常独立维护公共事项库模板、政策依据库与问题分类库。
4. **敏感项目资料不出个人容器**：公共素材服务（`dsh-app-audit` `/data` 持久卷）**仅存储全员共用的标准事项库模板、政策依据与问题分类**；每位审计员上传的被审单位资料包（ZIP/RAR）、逐点核查过程与审计记录/底稿 Word 成果 **100% 保留在其本人隔离容器（`/home/dsh`）或本机工作区内**，写接口强制校验 `X-DSH-Source == "browser"`。
5. **前端合规与代码洁净度硬门禁**：所有前端源码须通过青衡设计门禁 `node ../dsh-web-intranet/tools/ui-lint.mjs src/client`（`0 violations`：无 Emoji、无硬编码色值、无 `dashed` 虚线框、无幽灵 `--q-*` 令牌，浅色/深色双兼容），交付前执行代码洁净度五维审查与全套验证脚本。

## 构建、打包与验证命令

- 构建跨平台 OFD 组件：`npm run components:build`
- 构建宿主与客户端（对齐 `0.2.2-rc.2`）：`npm run build`
- Web 全栈标准包打包（产出 `dist/web/dsh-web-audit-<ver>.tgz`，直接导入 `/ops`）：`npm run pack:web`
- 前端设计规范门禁：`node ../dsh-web-intranet/tools/ui-lint.mjs src/client`
- 后端公共素材服务单测：`pytest tests/service -q`
- 全量源码与双端契约验证：`npm run verify`

## 唯一事实文档索引

- `docs/specs/audit.md` — **审计场景双端同源架构与公共素材权威行为规格**
- `GLOSSARY.md` — 标准术语表（双端与公共素材统一口径）
- `docs/SOURCE-AND-INTERFACES.md` — 宿主 Fetch 协议、公共素材服务接口与原生接缝契约
- `docs/MAINTENANCE.md` — 源码模块地图、验证层次与版本发布边界
- `desktop/OFFLINE-PAYLOAD.md` — Windows 桌面端离线运行时装配说明
