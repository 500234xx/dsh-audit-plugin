# DSH 审计插件

在未经修改的官方 DeepSeek Harness 上提供审计发起、事项核查、证据原文预览、参考库和 Word 成果编辑。这里只维护独立审计插件；模型使用 DSH 原生配置，不携带模型配置插件、接口或密钥。

## 安装与使用

1. 安装官方 DSH `0.2.2-rc.1` Windows x64 客户端。
2. 在【插件 → 添加插件】填写审计 TGZ 的完整路径，按提示重启。
3. 在 DSH 原生【设置 → 模型】配置可用模型。
4. 从【审计 → 发起审计】选择模型、上传事项库 Excel 和项目资料包。也可在原生会话中选审计预设发起。
5. 【审计过程】只读核查；原文按钮打开证据弹窗。继续补查打开该任务会话；人工编辑集中在【审计成果】的 Word。

## 维护入口

| 内容 | 位置 |
| --- | --- |
| GitHub 唯一远端 | https://github.com/500234xx/dsh-audit-plugin ，私有仓库 |
| Windows 开发副本 | `C:\Users\uu\dev\dsh-audit-desktop` |
| 版本与验证边界 | [维护说明](docs/MAINTENANCE.md) |
| 源码职责与原生接缝 | [接口说明](docs/SOURCE-AND-INTERFACES.md) |
| Windows 构建与离线组件 | [构建说明](desktop/OFFLINE-PAYLOAD.md) |
| 依赖许可及来源限制 | [第三方说明](THIRD_PARTY_NOTICES.md) |

## 开发

官方源码是同版接口与测试依赖，独立放在审计目录旁，不复制到本仓库：

```powershell
git clone --branch dsh-v0.2.2-rc.1 https://github.com/deepseek-ai/deepseek-harness.git dsh-audit-desktop-harness
git clone https://github.com/500234xx/dsh-audit-plugin.git dsh-audit-desktop
cd dsh-audit-desktop-harness
pnpm install --frozen-lockfile
pnpm run build:lib:host
cd ..\dsh-audit-desktop
pnpm install --frozen-lockfile
npm.cmd run verify
```

使用 Node ≥24.9、pnpm 11.28.5。完整 Windows 发行还需要许可允许的 Office、Java、OFD、7-Zip 运行组件及精确 SuperDoc 对应源码，参数见构建说明。仓库不保存运行时二进制，不把源码检查通过等同于完整客户端或真实审计验收。

## 提交与数据边界

在分支上修改、验证后提交并推送，通过 PR 合并。仓库保存源码、模板、锁文件、合成测试和必要维护文档；模型 Key、私有部署文件、会话、真实项目资料、金标答案和人工成果不进入 Git。版本包通过 Releases 单独管理，不提交大安装器或 TGZ。

当前业务基线为 `0.4.0-rc.10`。本轮在 rc.9 边界修复之上完成客户端状态/错误层加固：前台操作错误与后台同步失败分离，深链/预览/busy 状态收口，启动只在用户选择时触发，Word 重载不变量与失败重试明确，服务端 staging 的修改/放弃不再因原生 persistence 不可读而失败（提交前仍核对原生入队事实），启动时有界恢复丢失索引。审计判断、证据规则、Word 生成语义与 agent 工具错误码未变。源码来源及本轮实际验证见维护说明。
