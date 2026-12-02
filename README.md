# DSH 审计插件与场景（Web + 桌面双端同源）

基于 `@deepseek-ai/dsh@0.2.2-rc.2` 提供一套源码双端同源的独立审计能力与工作台：涵盖事项范围冻结、原件字节快照、逐页/逐行可验证读取回执、正反证据强校验、政策依据与三级问题分类快照匹配、证据原文精准预览及受控版本锁 Word 成果编辑与导出。

- **Web 平台全栈标准包（`dsh-web-audit`）**：面向 [dsh-web-intranet](../dsh-web-intranet/README.md)（「渝电光明」），一键产出含轻量公共素材托管后端（`service/app.py` → `dsh-app-audit`）与实例侧核查插件的标准 `.tgz`。平台管理员在审计界面指派「审计管理员」统一维护公共标准事项库模板、政策依据库与问题分类库；普通获权审计员只读引用并在本人隔离容器内开展核查，成果自动沉淀至个人「资料库 → 审计成果」。
- **桌面端离线插件包（`@dsh-audit/desktop-plugin`）**：面向官方及定制 DSH Desktop 客户端，完整保留本地工作区选择、多模型选择、页内 Word 编辑与本地文件导出。

## 唯一事实文档

| 文档 | 职责 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 5 条工程不变式与验证门禁入口 |
| [docs/specs/audit.md](docs/specs/audit.md) | 双端同源架构、公共素材服务与运行时能力自适应权威规格 |
| [GLOSSARY.md](GLOSSARY.md) | 标准术语表 |
| [docs/SOURCE-AND-INTERFACES.md](docs/SOURCE-AND-INTERFACES.md) | 宿主 Fetch 协议、公共素材网关接口与原生接缝说明 |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) | 模块地图、构建参数、验证分层与发布边界 |
| [desktop/OFFLINE-PAYLOAD.md](desktop/OFFLINE-PAYLOAD.md) | Windows 桌面端离线运行时装配说明 |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | 依赖许可与第三方源码说明 |

## 构建、打包与验证

```sh
# 1. 构建跨平台 OFD 按页提取/渲染组件（Java 17 字节码，剔除 AGPL 依赖）
npm run components:build

# 2. 构建宿主 TypeScript 与浏览器端 Bundle（对齐 DSH 0.2.2-rc.2）
npm run build

# 3. 打包 DSH Web 平台全栈标准一体包（输出至 dist/web/dsh-web-audit-<version>.tgz）
npm run pack:web

# 4. 运行门禁验证（前端青衡 ui-lint + 公共素材服务 pytest + 全量源码与双端契约校验）
node ../dsh-web-intranet/tools/ui-lint.mjs src/client
pytest tests/service -q
npm run verify
```

## 提交与数据边界

仓库仅保存源码、标准模板、默认参考种子、锁文件、合成测试与维护文档；模型密钥、真实被审项目资料、会话记录、金标答案及构建产出的压缩包（`dist/`、`*.tgz`）一律不进入 Git 版本库。
