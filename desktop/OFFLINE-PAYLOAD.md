# Windows 离线插件装配

成品为官方未改签名EXE与独立审计TGZ；模型使用原生DSH配置，不再装配模型插件。官方兼容版本为0.2.2-rc.1，维护边界见[维护说明](../docs/MAINTENANCE.md)。

## 交付边界

| 层 | 装配要求 |
|---|---|
| 官方客户端 | 使用官方下载原件，保留签名、SHA256 和版本；不修改 EXE、ASAR 或内置运行时 |
| 审计插件 | 自有 Host、客户端、预设、工具、Skill、模板、生产依赖和文件运行组件 |
| 安装工具 | `Install-Audit.cmd/ps1` 调用 `setup-audit.mjs`，只安装审计TGZ，不配置模型 |
| 用户数据 | Home、会话、资料、成果、人工 Word 及凭据独立于插件，不打进 TGZ 或公开源码 |
| 对应源码与许可 | 位于交付根目录，包含精确编辑器上游源码、本地补丁、锁文件及组件声明 |

后续直接使用官方原入口。安装工具不是启动器；更新插件也只在明确运行一次配置工具时发生，不在启动时回装或回写模型。

## 审计文件组件

```text
runtime/win32-x64/
  office/                完整的无交互转换程序及所需 program/share
    program/soffice.com
    program/soffice.bin
    program/msvcp140.dll
    program/msvcp140_1.dll
    program/msvcp140_2.dll
    program/vcruntime140.dll
    program/vcruntime140_1.dll
  java/                  Windows x64 JRE，至少 Java 17 及 java.desktop
    bin/java.exe
    bin/server/jvm.dll
    lib/...
  ofd/ofdrw-renderer.jar  本仓源码构建的按页读取组件
  7zip/
    7z.exe
    7z.dll               保留 RAR 支持
  licenses/              原许可、NOTICE、来源与必要源码获取材料
```

运行依赖是物理 Windows 生产树：Host PDF.js 与 worker/cmaps/standard_fonts/wasm、Windows Canvas、Sharp及其图像库、JSZip、XMLDOM和递归依赖。不能把开发机的链接树或其他平台的原生模块装入插件，也不能复制第二套 DSH/Cordis。审计插件复用目标官方peers，不打包另一份内核。

Office 所需的五项 VC AppLocal DLL 保留在审计插件自己的 `office/program/`，从有依据的正式 Redist 输入取得，保留原许可；不散拷 System32，不向官方 Office Kit 或 ASAR 追加文件。组件输入和原二进制来源边界见[第三方说明](../THIRD_PARTY_NOTICES.md)。

## 资源配方

`scripts/release-resources.mjs` 统一定义资源白名单与排除项。配方 `win32-x64-headless-audit-1` 保留 `office/java/ofd/7zip/licenses`；Office MSI、交互帮助和无用拼写／同义词词典不进入新 payload。转换器、字体与编码资源、过滤器、注册资源和原许可按现役链路保留，不删除原始构建输入。

stage 输出的 `offline-payload.json` 记录配方及逐项摘要。审计 TGZ 由 `scripts/pack-plugin-tarball.mjs` 包含完整生产依赖和 runtime，声明 bundledDependencies；模型 TGZ 只包含接入代码、bundle patch 和说明，通过 peers 使用官方能力。两份 TGZ 各有自己的版本、大小及 SHA256，不能混用上一包清单。

客户端编译统一内联零外部框架依赖的 `@dsh-web/ui/office-buffer` 桥接层（运行期复用同源 `dsh-univer-office@0.6.2` 与高清版式页图接口），不再打包冗余客户端 PDF.js 或 FortuneSheet 副本。Host 的 `pdfjs-dist 6.2.108` 专用于宿主确定性文件读取。客户端许可证原文和 `assets/licenses/client-dependencies/index.json` 根据实际构建依赖生成，具体成员和数量以本次实际生成的索引及打包文件为准。

## 构建机步骤

开发机的 Node、pnpm、Maven及 JDK按 manifest、锁文件和 OFD 构建目标准备；这些不是终端依赖。开发依赖准备可访问网络，成品安装不依赖现场下载。

1. **检查当前源码和输入。** 从维护说明进入审计模块，官方 tag 只读作接口、类型及同版构建依赖核对；不构建替代官方 EXE。保留运行组件、物理生产模块和配套生产锁文件。
2. **构建业务并验证。** 执行业务 `npm.cmd run verify`；OFD 源码变化时重新构建 JAR。文件运行资源变化时使用对应新输入执行组件检查。
3. **装配审计 TGZ。** 按实际输入设置下面五个路径变量，输出目录使用尚不存在且不与输入树重叠的位置：

   ```powershell
   node scripts/stage-offline.mjs --runtime "$RuntimeInput" --modules "$ProductionModules" --lock "$ProductionLock" --out "$PayloadOutput"
   node scripts/pack-plugin-tarball.mjs "$PayloadOutput" "$BundleOutput"
   ```

   stage 核对关键资源、Windows PE、原生依赖和许可；pack 产生完整 TGZ 与摘要，不以只有业务 JS 的包代替完整审计能力。
5. **组装交付目录。** 官方 EXE、`official-client.json`、两个 `packages/` 子目录、一次性工具、私有部署种子、手册、测试输入、对应源码及许可放在同一批输出中。公开源码包排除种子、凭据、项目、会话、金标和内部验证证据。
6. **核对实际成员与 Windows 安装。** 比对官方 EXE 签名与摘要、两份 TGZ 及清单，检查完整目录解压后的首次配置、重复配置、原入口启动和用户数据保护。构建通过不等于安装、UI或内网模型通过。

对原生产树重建使用它自己的 `package-lock.json`；业务开发依赖仍使用本项目锁文件。页内 Word 编辑统一复用底座 Apache-2.0 `dsh-univer-office@0.6.2` 预装包（随离线插件目录一并安装），不再携带 AGPL `SuperDoc` 归档及补丁。

## 一次性配置流程

`Install-Audit.ps1` 定位已安装官方客户端，退出其运行进程后，以内置 Electron Node 模式运行 `setup-audit.mjs`；默认使用实际 `DSH_HOME` 或 `%USERPROFILE%\.dsh`。setup 核对官方版本，通过原生离线插件事务安装 `packages/audit`，不读取模型部署种子。

模型配置写入标准 `llm-pi-ai.providers`；既有地址、Key、模型和容量优先。旧独立行只迁移一次，鉴权值进入原生 credentials；初始化不修改会话、资料或人工稿。正常启动不再读取交付种子。安装工具的参数、退出码和诊断必须与实际脚本一致，不把 marker 或代码断言当成界面验收。

## 验证与尚未闭合项

组件范围包括 PDF、图片、新旧 Office、OFD、文本、ZIP/RAR和 Word 编辑导出；加密、损坏或技术读取失败要明确报错，不能充当资料未提供的证据。Office/Java/7z仅以短时子进程运行，不启用常驻转换服务；原生桌面本机回环连接按官方实现保留。

合成测试、组件格式检查、官方安装版启动、插件安装、UI、模型调用和内容质量分别留证。本轮尚未完成的安装及 UI 验收必须继续在[状态页](../docs/MAINTENANCE.md)和[验证记录](../docs/MAINTENANCE.md)说明。

T071 原始二进制取得、提取及 Java 定制制作链仍有缺口。已有版本身份、许可归集和摘要检查保留其证据范围，不扩大为来源链完全闭合。
