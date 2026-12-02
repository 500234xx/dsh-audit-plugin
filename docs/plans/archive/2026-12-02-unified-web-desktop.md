# 审计智能体双端同源与平台合规准入实施计划（已归档）

- **状态**：已完成并归档（2026-12-02）
- **关联规格**：[docs/specs/audit.md](../../specs/audit.md)、[docs/adr/0004-unified-web-desktop-and-shared-assets.md](../../adr/0004-unified-web-desktop-and-shared-assets.md)

## 目标与范围

以单一代码库同时支撑 DSH 内网多用户 Web 平台（`dsh-web-intranet`）标准一体包（`dsh-web-audit`）与官方/定制 DSH Desktop 离线插件包（`@dsh-audit/desktop-plugin`），100% 保留确定性审计核查与受控 Word 编辑能力，增补场景内「审计管理员」与公共标准素材服务，并通过平台全部工程与合规门禁。

## 任务清单（稳定编号）

| ID | 任务 | 关键落点 | 状态 |
| --- | --- | --- | --- |
| `T1` | 规格先行与双端架构落档 | `docs/specs/audit.md`、`docs/architecture.md`、`docs/adr/0004-*.md`、`GLOSSARY.md` | 已完成 |
| `T2` | 轻量公共素材微后端与场景内管理员自管 | `service/app.py`、`tests/service/test_shared_service.py` | 已完成 |
| `T3` | 宿主运行时自适应与外部文档引擎寻址 | `src/io/process.ts`、`src/core/shared-client.ts`、`src/plugin.ts`、`src/scope.ts` | 已完成 |
| `T4` | 同源前端自适应、一键重启引导与青衡双主题改造 | `src/client/{urls,client,references,audit-ui.css,evidence-preview}.js` | 已完成 |
| `T5` | Web 标准一体包拆分构建与统一门禁工具链 | `scripts/pack-web.mjs`、`tools/{verify.py,repo-check.py,ui-lint.mjs,build_*.py}` | 已完成 |
| `T6` | 云端真栈上架与多角色浅/深双主题实机走查 | `/ops` 导入授权、平台管理员/审计管理员/普通审计员/未授权账号 `403` 验证 | 已完成 |

## 关键设计决策记录

1. **角色切分**：遵循纯底座原则，不在底座新增审计专属角色字段；由平台管理员在审计场景内从 `/api/idp/directory` 指派「审计管理员」维护公共素材。
2. **数据边界**：公共服务 `/data` 卷仅存标准事项库模板与参考词库；被审单位资料包与审计成果 100% 留在个人隔离容器或本机工作区。
3. **动态预载保护**：针对在线未重启实例首次热挂载 `client.js` 的过渡态，提供「立即重启工作台启用」按钮直连 `/services/platform/api/instance/restart`。

## 完成判据（Done Criteria）

- `python tools/verify.py fast --strict` 全绿通过（`0` 违规、`0` 断链、`.md`/`.docx` 双手册同源一致）。
- `dist/web/dsh-web-audit-0.5.0-rc.3.tgz` 成功通过真实平台 `/ops` 导入并完成多角色浏览器实机闭环走查。
