# 第三方素材与组件说明

本包用于用户内部开发交付；内部政策、分类、原始资料与模板素材不因软件组件许可而获得公开发布授权。软件组件分别遵循下列原始许可。

## 随包组件与已核实依据

交付包含未经修改的官方 DSH 签名安装器、独立审计插件与审计文件运行组件。官方客户端及各组件保留各自许可证、版权和 NOTICE；对应源码位于交付根目录，本页不能替代原始许可或实际资源库存。

| 组件 | 实际版本、用途 | 许可与已核实材料 |
| --- | --- | --- |
| DSH / Cordis | DSH `0.2.2-rc.1`、Cordis `4.1.0`；使用官方未改客户端及公开插件接口 | 官方DSH源码LICENSE为MIT、版权DeepSeek；保留官方签名原件与来源身份，不改客户端、ASAR或通信核心。Cordis及传递依赖保留各包许可。 |
| JSZip | `3.10.1`；ZIP读取、DOCX封装 | 实际package.json为`MIT OR GPL-3.0-or-later`；本产品采用MIT选项，保留LICENSE.markdown。 |
| XMLDOM | `@xmldom/xmldom 0.9.12`；XML读取 | MIT；实际依赖包含LICENSE。 |
| SuperDoc | `1.46.3`；直接编辑DOCX并回存原文稿 | AGPL-3.0，原LICENSE随`assets/licenses/superdoc/`交付。精确tag `v1.46.3`、commit `e096323e7d5e54f95b4817d1d3aefde8c37d52cf`；完整对应上游源码、本项目编辑器集成、补丁、锁文件和构建入口放在交付根目录的`corresponding-source.zip`。选定版本不含专有`@superdoc/docx-engine`；不能用仅保留LICENSE替代对应源码。 |
| PDF.js（Host） | `pdfjs-dist 6.2.108`；审计文件读取和页处理 | Apache-2.0；保留此版本的worker、cmaps、standard_fonts、wasm及LICENSE。 |
| PDF.js（客户端） | `pdfjs-dist 6.3.289`；与目标官方公开PDF预览组件配套 | Apache-2.0；构建验证与官方renderer版本一致，独立保留该版worker和资源许可，不能与Host资源混用。 |
| Fortune Sheet | `@fortune-sheet/core`、`@fortune-sheet/react 1.0.4`；复用官方表格预览能力 | 两包实际清单均为MIT；LICENSE及formula-parser等传递组件的原文按客户端构建库存保留。 |
| Canvas | `@napi-rs/canvas 1.0.8`及win32-x64-msvc `1.0.8`；页图渲染 | 两包manifest为MIT；主包含LICENSE，原生构件及其嵌入第三方组件的完整notice还需随发行来源核对。 |
| Sharp | `0.35.4`及`@img/sharp-win32-x64 0.35.4`；图像解码 | Sharp主包Apache-2.0；Windows二进制包manifest明确`Apache-2.0 AND LGPL-3.0-or-later`，不能仅用主包许可覆盖原生图像库。保留两包LICENSE及对应来源说明。 |
| LibreOffice | `26.2.6.3`，buildid `8221e31b3ac356a1623c672912a3d2b492f7e3d1`；Office转换 | soffice.exe VersionInfo与program/version.ini核实TDF来源身份；本地license.txt开头为MPL-2.0，并列第三方附加许可。资源含LICENSE.html、license.txt、NOTICE及CREDITS.fodt；完整保留。 |
| Microsoft Visual C++ Runtime | `14.51.36247.0`；审计LibreOffice所需的五项AppLocal DLL | 已核实的正式Build Tools `18.10.12210.168`之`VC/Redist/MSVC/14.51.36231/x64/Microsoft.VC145.CRT/`提供未经修改的`msvcp140.dll`、`msvcp140_1.dll`、`msvcp140_2.dll`、`vcruntime140.dll`、`vcruntime140_1.dll`；原五项签名与来源证据保留其身份。按Build Tools的Distributable Code和[VS2026 REDIST清单](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution)放在审计插件自己的`office/program/`，保留`licenses/microsoft-visual-cpp-runtime-LICENSE.docx`。不向官方客户端、Office Kit或ASAR追加文件。[Build Tools许可](https://visualstudio.microsoft.com/license-terms/vs2026-ga-diagnostic-buildtools/)与[Runtime最终用户许可](https://visualstudio.microsoft.com/license-terms/vs2026-ga-visualcpp-v14-redist-runtime/)职责不同。 |
| Microsoft OpenJDK | `21.0.12.1`；OFD包装器所需12模块运行时 | java/release与java.exe、jvm.dll VersionInfo核实Microsoft身份；java/legal包含GPLv2、Classpath说明、Assembly Exception及各模块第三方许可，完整保留legal目录。 |
| 7-Zip | `26.03`；ZIP/RAR解包 | 7z.exe、7z.dll VersionInfo和License.txt已核实；主要LGPL-2.1-or-later，7z.dll还含unRAR限制与BSD部分，完整保留原License.txt，不能概括为单一MIT许可。 |
| OFD包装器 | `cn.dsh.audit:ofdrw-renderer 0.1.0`；按页文本/图片导出 | 重建来源为本项目`components/ofdrw-renderer/`与pom.xml；实际JAR核对见下节。 |

客户端构建根据实际esbuild输入收集许可，输出`assets/licenses/client-dependencies/index.json`与各包原始LICENSE/NOTICE，包含客户端PDF.js、Fortune及实际引入的原生预览/工作区依赖。具体成员和数量以本次实际生成的索引与打包文件为准，不证明所有原生二进制来源问题已解决。

## OFD Java依赖与来源

实际运行JAR含30份Maven pom.properties：包装器自身及29个外部坐标。OFDRW converter/gv/reader/core/gm/graphics2d/layout/pkg/font均为`2.4.0`；另包含Commons Compress `1.28.0`、Codec `1.19.0`、Lang3 `3.18.0`、IO `2.16.1`、Logging `1.2`，Jaxen `1.2.0`，PDFBox/FontBox `2.0.27`、JBIG2 ImageIO `3.0.3`，UJMP Core `0.3.0`，XMLGraphics Commons `2.11`，TwelveMonkeys六组件`3.13.0`，Zip4j `2.11.3`，SLF4J API/NOP `1.7.36`。

- OFDRW `2.4.0`官方tag许可证为Apache-2.0，源码与重建入口：[ofdrw/ofdrw 2.4.0](https://github.com/ofdrw/ofdrw/tree/2.4.0)。
- UJMP Core `0.3.0`仍在运行JAR中，其原许可证为LGPLv3；保留原LICENSE/NOTICE、版本及源获取入口：[UJMP官方源码](https://github.com/ujmp/universal-java-matrix-package)、[0.3.0 Maven源码包](https://repo.maven.apache.org/maven2/org/ujmp/ujmp-core/0.3.0/ujmp-core-0.3.0-sources.jar)。不声称排除iText后所有依赖均为Apache/MIT。
- pom排除不用的iText/JSON分支，实际运行JAR中`com/itextpdf`、`org/json`、UJMP JsonUtil与PDFExporterIText类计数为0。此检查只证明所列类未嵌入。
- 除29份嵌入元数据，还核对BouncyCastle bcprov/bcpkix/bcutil `1.84`、Batik All `1.19`、XML APIs `1.4.01`与XML APIs Ext `1.3.04`六坐标：精确依赖POM与代表类SHA256均和运行fatjar一致。BouncyCastle保留对应版本官方LICENSE；Batik保留Apache许可、NOTICE和图标许可；XML APIs保留Apache、W3C、SAX等原有许可文本，不用单一Apache声明覆盖。
- dom4j `2.1.4`也未嵌入pom.properties。重建shade记录、精确原JAR/POM和DocumentHelper.class字节核验确认：旧Windows与重建运行JAR均含198个dom4j类，代表类SHA256一致。该POM无parent，许可名为Plexus；原JAR无LICENSE/NOTICE，已补[官方version-2.1.4原LICENSE](https://github.com/dom4j/dom4j/blob/version-2.1.4/LICENSE)，保留其完整条件，不改写为通用BSD-3-Clause。
- fatjar中的同名META-INF许可/NOTICE会发生覆盖；已从Windows `.m2/repository`原JAR归集34份LICENSE/NOTICE，保存各精确POM与声明许可的父POM；无原文的组件另补OFDRW、TwelveMonkeys、Zip4j、SLF4J、BouncyCastle、dom4j六份精确官方版本LICENSE。36/36坐标均有许可原文及声明来源。发行时保留`runtime/win32-x64/licenses/maven/`中的原件、manifest.json、shade-coordinate-evidence.json及库存摘要；代表类抽样不冒称逐类全量等价。

## 仍需闭合的发行材料

T071保持未闭合；下列已核实身份和许可材料不替代原始二进制下载、提取及定制制作链。[接入与验证说明](docs/SOURCE-AND-INTERFACES.md)保留此前检查和验证分层的原始边界。

- LibreOffice、Microsoft OpenJDK和7-Zip的实际版本身份与本地许可已核实；本地输入没有完整记录最初下载URL、原发行文件摘要及Java定制模块制作命令。随构建记录补回这些来源，不能把厂商身份当成下载链已核实。
- 已核实存在的对应版本官方源码入口：[LibreOffice 26.2.6.3](https://github.com/LibreOffice/core/tree/libreoffice-26.2.6.3)、[Microsoft OpenJDK 21.0.12.1 GA](https://github.com/microsoft/openjdk-jdk21u/tree/jdk-21.0.12.1-ga)、[7-Zip 26.03](https://github.com/ip7z/7zip/tree/26.03)。这些源获取入口不代替原二进制下载摘要与定制runtime重建记录。
- 36个已识别Maven坐标的许可原文与精确声明POM/父POM已归集；清单保留UJMP等对应版本源码获取入口，OFD包装器重建源码留在本项目。最后安装包资源库存仍按实际材料核验。
- 原生Canvas/Sharp嵌入库的声明与源获取材料按实际二进制包对应归集；本页不声称全部原生传递依赖已完成逐项核查。
- 本页记录已检查的组件输入。最终审计TGZ、模型TGZ与交付目录是否含全部许可及对应源码，须以该批资源库存和归档成员核对；官方EXE身份独立核对。

## 用户内部资料

- DOCX模板页眉图来自用户提供的底稿文件，仅为该内部审计用途保留；原样例事实、日期和人员已清空。
- policies.csv和classifications.csv是用户提供的本地参考材料，不是在线核验过的现行政策全集。

本包不包含从开发容器提取的字体文件。模板仅引用字体名称。

## DOCX编辑器对应源码与构建

上游源码来自[SuperDoc v1.46.3 官方tag](https://github.com/superdoc/docx-editor/tree/v1.46.3)，归档SHA256为`6119b62521a58e24b4dfebc791a8508f25d2b2b0de12b27e1014a916620ecf4e`。构建核对该摘要，把原始源码压缩包、实际审计插件源码、本地补丁和锁文件放入交付根目录的对应源码包。接收者按其中README-SOURCE、业务package.json/pnpm-lock.yaml、scripts/build-client.mjs及插件装配入口检查集成；编辑器原件保留自己的LICENSE、锁文件与构建说明。官方DSH客户端不修改，其来源和版本另行记录。客户端依赖在构建时打包，不在打开Word时下载；AGPL组件不被表述为可无条件闭源再分发的专有组件。

本项目对固定版本`superdoc@1.46.3`应用标准pnpm补丁；pnpm 11在`pnpm-workspace.yaml`的`patchedDependencies`声明`patches/superdoc@1.46.3.patch`，配置和补丁随业务对应源码包交付。补丁修改发布包的四个ESM/CJS对应模块：`dist/chunks/src-CZNV1SVe.es.js`、`src-_sFY8_fo.cjs`、`create-headless-toolbar-BET9KtBw.es.js`及`create-headless-toolbar-DXE83z5F.cjs`。修正`toggleMarkCascade`在显式非粗体且继承样式非粗体时首次切换未开启粗体，以及工具栏把非粗体标记误显示为激活。同一补丁还将工具栏可视隐藏状态句改读 `modules.toolbar.texts` 的 `ariaLabel` 与 `selected`/`unset`/`options`/`disabled`，避免默认英文或 `undefined unset` 进入页面文本。对应上游可编辑源码为`packages/super-editor/src/editors/v1/core/commands/toggleMarkCascade.js`及工具栏的粗体状态推导；上游原始归档保持不变。本地修改同样按AGPL-3.0提供；锁文件绑定补丁摘要，`pnpm install --frozen-lockfile`应用补丁后由现有客户端构建入口打包。`scripts/superdoc-bold-check.mjs`使用合成DOCX和实际浏览器编辑器命令验证格式，不包含真实审计资料。
