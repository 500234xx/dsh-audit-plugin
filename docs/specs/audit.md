# DSH 审计场景权威规格（Web 与桌面双端同源架构）

> **唯一规格主页**：本文件定义项目全过程智能审计在 DSH 内网多用户平台（`dsh-web-intranet`，「渝电小信」）与官方/定制 DSH Desktop 客户端（基准版本 `@deepseek-ai/dsh@0.2.2-rc.2`）上的完整行为契约。底座通用契约见 `dsh-web-intranet/docs/specs/platform.md` 与 `docs/scenario-onboarding.md`。

---

## 一、定位与挂载边界

1. **核心定位**：提供通用对话无法替代的**防幻觉确定性资料核查工作台**——贯通「公共/本地事项库范围冻结 → 原始资料包（ZIP/RAR/PDF/OFD/新旧Office/图片）字节快照隔离 → 逐页/逐行可验证读取回执（Read Receipt） → 逐核查点正反证据挂接与完备性硬校验 → 政策依据与三级问题分类快照匹配 → 标准母版渲染与受控版本锁 Word 成果精修归档」。
2. **与 DSH 底座的边界切分**：
   - **底座负责**：统一实名认证（ISC_SSO）、以用户为中心的人员与 Excel 准入授权（运营管理台 `/ops`：`基础管控 → 用户与权限及实例配额`、`运营管控 → 能力目录与上架审批`，支持 `public` 全员开放与 `assigned` 按人员指定）、7 项无副作用离线兼容性预检（`POST /api/admin/catalog/preflight`）、一人一隔离容器与 Golden Profile 极速启动、多节点逻辑模型路由池（`dsh-default` 思考模式 / `dsh-fast` 极速模式）、个人「资料库」（同源映射 `/home/dsh/工作空间`）、通用离线文档处理运行时（`DSH_DOC_RUNTIME_DIR=/opt/dsh-runtime` 与 `/opt/dsh-fonts` 国网公文四体字库）、离线内置 Scalar「服务中心」（含 `POST /api/open/v1/agent/chat` 原生对话网关）及内网 `verdaccio` 黄金依赖包。
   - **本场景负责**：
     - **实例内核查引擎、工作台 UI 与随包原生数字员工**（`lib/plugin.js` + `lib/scope.js` + `lib/client.js` + `presets/audit-desktop/cordis.patch.yml`）：运行在每位审计员本人的隔离容器（Web 端）或本机进程（桌面端）内，通过原生 `@deepseek-ai/dsh-agent-preset` 声明「项目审计专员」（`audit-desktop`，彻底移除过渡字段 `dsh.digitalEmployee`），承载全部敏感被审资料读取、AI 审阅会话与 Word 成果生成；
     - **轻量公共素材托管服务**（`service/app.py` → 平台 Guardian 在 `32200~32299` 确定性高端口池自动拉起 `dsh-app-audit` 容器，独占持久化 `/data` 卷并挂载 `/opt/dsh-fonts`）：对标督办场景角色自管范式，由平台管理员在审计场景内任命 **「审计管理员」**，集中维护全员共用的 **「标准审计事项库 Excel 模板、政策法规依据库、问题三级分类库」**。

---

## 二、角色权限与公共素材服务契约（`service/app.py`）

### 2.1 三类角色与场景内自管任免（零底座权限耦合）

| 角色 | 识别依据 | 权限边界 |
| --- | --- | --- |
| **平台管理员** | 底座网关注入 `X-DSH-Is-Admin == "1"` | 最高兜底权限：可在审计界面「公共素材与参考库 → 审计管理员设置」中，基于底座 `GET /api/idp/directory` 组织人员名录搜索并授予/撤销 **审计管理员**；同时具备全部公共素材维护权限 |
| **审计管理员**<br>（公共素材维护人） | 账号位于 `/data/audit_admins.json` 名单内 | 在真实浏览器会话（`X-DSH-Source == "browser"`）下，可新增/编辑/删除/导入导出 **公共政策依据库**、**公共问题分类库**，以及上传/更新/删除 **公共标准事项库 Excel 模板** |
| **普通获权审计员** | 账号在底座运营管理台（`/ops`）获授本应用可见范围（`public` 全员开放或 `assigned` 按人员/Excel 指定） | **公共素材严格只读引用**（可搜索浏览公共政策与分类、导出 CSV 备查、在发起审计时一键下拉选用公共标准事项库模板，亦可上传本地自定义事项库 Excel）；在本人隔离容器内独立开展项目核查与成果编辑，各人项目数据物理隔离互不可见 |

### 2.2 公共素材服务安全与接口契约（同源网关 `/services/platform/apps/audit`）

1. **安全铁律**：
   - 操作人身份**唯一采信**底座网关注入的 `X-DSH-User`（严禁信任请求体/参数中的用户名）；
   - 所有 `POST / PUT / PATCH / DELETE` 写接口强制双重校验 `X-DSH-Source == "browser"` 且当前用户为「平台管理员或审计管理员」，非浏览器来源（如实例脚本通道）或非管理员一律返回 `403`；
   - 员工个人容器内的审计宿主通过内网只读通道 `GET ${DSH_PLATFORM_URL}/apps/audit/api/shared/...`（携带 `Authorization: token <hostHubToken>`）拉取最新公共参考库与所选公共事项库原件字节，全程只读零写操作；
   - 关键管理写操作（任免审计管理员、变更公共事项库或导入/修改参考库）均向标准输出打印带北京时间与真实账号姓名的审计日志（`flush=True`），供 `/ops`「运行日志」实时巡检；
   - 暴露标准健康探针 `GET /healthz` 返回 `{"ok": true, "service": "audit"}`。

2. **核心 HTTP 接口表**：
   - `GET /healthz` — 健康巡检探针
   - `GET /api/shared/bootstrap` — 返回当前登录人身份权限（`username`, `isPlatformAdmin`, `isAuditAdmin`, `canManage`）、公共参考库状态摘要（`digest`, `policyCount`, `classificationCount`）与公共标准事项库模板清单（`checklists: [{id, name, description, fileName, bytes, digest, updatedAt, updatedBy}]`）
   - `GET /api/shared/admins` / `PUT /api/shared/admins` — 查询当前审计管理员名单及组织候选人员（调底座 `/api/idp/directory`）；平台管理员提交 `{"usernames": [...]}` 更新审计管理员名单
   - `GET /api/shared/references/bundle` — 实例宿主与前端同步完整公共参考库原始内容（`{digest, policyCsv, classificationCsv, updatedAt}`；首次启动若 `/data/references/` 未初始化，自动装载随包预置种子 CSV）
   - `GET /api/shared/references?kind=policy|classification&q=...&offset=0&limit=12` — 分页检索公共参考条目
   - `GET /api/shared/references/export?kind=policy|classification` — 导出公共参考库 CSV
   - `POST /api/shared/references/import` / `POST /api/shared/references/upsert` / `POST /api/shared/references/remove` — 审计管理员维护公共参考条目（强制 `digest` 乐观锁防并发覆盖，冲突返回 `409`）
   - `POST /api/shared/checklists` — 审计管理员上传公共标准事项库 Excel（校验 `.xlsx/.xls` 头、清洗安全文件名、计算 SHA256 并落盘 `/data/checklists/`）
   - `GET /api/shared/checklists/{checklist_id}/bytes` — 前端下载或实例宿主在开审时拉取指定公共标准事项库原始字节流（响应头附 `X-Checklist-Digest` 与 `X-Checklist-Filename`）
   - `DELETE /api/shared/checklists/{checklist_id}` — 审计管理员下架删除某份公共标准事项库模板（不影响此前已开审项目冻结在各自容器内的快照）

---

## 三、统一语义层、渐进式披露（禁阉割）与运行时自适应契约

全仓严格遵循平台 **「统一语义层、渐进式披露（禁阉割）与开放健壮性」** 产品与工程理念——不论是 **DSH 内网 Web 端**、**DSH Desktop 桌面端**、**左侧「项目全过程智能审计」工作台页面** 还是 **「项目审计专员」（`audit-desktop`）数字员工会话入口**，统一共享同一岗位专员命名、同一工作空间一级目录 **`项目审计专员/`**（与平台各 `XX专员/` 数字员工目录完全对齐：下设各轮正式成果目录 `项目审计专员/<任务目录>/` 与底层原件目录 `项目审计专员/审计资料/<任务目录>/`）及同一套 11 工具高准确率核查契约（含可选确定性金额与表格区间复算工具 `audit_compute`，面向内网中小参数模型强化数值勾稽、跨页表头锚定、缩写词库检索与非阻塞自我复核建议，同时保留 Agent Harness 独立推理与定性空间，绝不硬编码业务规则）；面向通用普通用户的发起、审阅、改稿导出显眼直达，面向高阶用户的底层原件快照、过程账本（`run.json` / `result.json`）、局部工作表/行号范围抽审与原生对话轨迹完整开放保留（绝不黑盒隐藏或阉割能力），并通过原子备份写入、`ETag / digest` 版本锁、单任务故障隔离与 `recoverWorkspace` 索引扫描自愈保障开放访问下的系统健壮性：

| 维度 | 统一实现机制 | DSH 内网 Web 端表现 | 官方/多配置桌面端表现 |
| --- | --- | --- | --- |
| **1. 同源路径解析 (`P-CHECK-3`)** | 客户端统一经 `resolveHostApiUrl(subpath)` 识别当前页面是否位于 JupyterHub `/user/<username>/` 子路径下，并对公共素材服务实施双网关自动回退与非 JSON/HTML 报错净化 | 自动请求 `/user/<username>/api/audit-desktop/*`，并在 `/services/platform/apps/audit/api/shared/*`（模式 A）与 `/services/audit/api/shared/*`（模式 B）间无感回退；门户返回 `text/html` 时提取可读中文状态指引，绝不暴露原始 `<!DOCTYPE html>` | 自动请求根路径 `/api/audit-desktop/*` |
| **2. 模型选择自适应** | 读取原生 `ctx.remote.session.modelCatalog()`，自动过滤内部视觉池 `dsh-vl`，优先默认选中 `dsh-default`（`思考模式`） | 存在多档对话池时展示无后缀中文标签（`思考模式` / `极速模式`）并默认选中 `思考模式`；仅暴露单一可用模型时自动绑定并展示只读当前模型标识 | 暴露 `≥ 2` 个模型时，完整展示分组模型下拉选择框并在开审前调用 `selectModel` |
| **3. 专员目录对齐、可读命名与回收站自愈闭环** | 统一以数字员工名 **`项目审计专员/`** 作为工作空间唯一一级落盘目录（**按需懒建**，不在实例启动时预建空目录），任务目录带可读项目中文名前缀（`项目审计专员/<项目名>-<时间戳>-<短标识>/`） | 自动复用唯一默认工作空间 `/home/dsh/工作空间`（隐藏新建多工作区选择器），成果与底层资料统一落盘于 `资料库 → 项目审计专员/`（严禁裸露 `/home/dsh` 底层路径）；在 Web 容器内删除审计任务时，自动将任务目录与审计资料快照移入个人资料库 `.trash/` 7 天回收站，且从回收站「原位恢复」后由 `list()` 自动触发 `recoverWorkspace` 索引自愈立即可见、外部已清理的孤儿指针自动静默收敛 | 完整保留「新建审计项目工作区（`~/Documents/审计工作区`）/ 选择已有工作区」，工作区内同样统一归入 `项目审计专员/`；桌面端删除任务执行本机物理清理 |
| **4. 事项库即时预览抽审、空白模板与续审台账闭环** | 彻底清退静态假数据示范项目；发起页直连 OOXML/XLS 确定性解析引擎预览工作表、表头与事项行，支持冻结全表或勾选子集，并在执行与复核期贯通补件续审（含选填补充核查说明）与结构化台账导出 | **发起页**支持「选用公共标准事项库模板 / 下载空白标准事项表模板（`.xlsx`）/ 从本地选择 / 从个人资料库选择」，选定事项库后即时展示工作表与事项预览、支持 **`整表全审` 或 `勾选本次核查事项子集`**；送审资料包支持多批次增删，开审后支持 **`补充上传资料续审`（可附补充核查说明）**、**`单项追问/重新核查`** 与一键 **`导出核查与待补资料台账 (.xlsx)`** | 无远程公共服务或工作台资料库服务时，自动优雅回退为本机参考库维护、空白标准事项表模板下载、本地事项库子集勾选、本地补件续审与核查台账导出 |
| **5. Word 成果受控编辑与证据原文独立只读溯源** | 统一复用底座 `@dsh-web/ui` `mountOfficeBuffer`（桥接 `dsh-univer-office@0.6.2` 受控字节缓冲模式：保留 `ETag / If-Match` 版本锁、多历史版本切换、分析更新不覆盖人工稿）+ 宿主独立快照直读通道 `GET /api/audit-desktop/evidence-file`（与原生对话会话存活状态彻底解耦） | 当前《审计记录》《审计底稿》通过 `Univer` 在线编辑并保存（同步更新 `资料库 → 项目审计专员/<项目目录>/` 下的真实 `.docx`）；**历史文稿版本、管理员跨实例巡检态（`inspectActive`）及审计过程「查看原文」弹窗（`readOnly: true`）一律强制只读**，且即使原对话记录已被清理仍可随时打开查看证据原文 | 依托桌面预装 `dsh-univer-office` 在页内在线编辑并保存当前《审计记录》《审计底稿》，历史版本与「查看原文」同样强制只读，点击「导出 Word」弹出系统原生另存为对话框 |
| **6. 扫描件 PDF 与 `.ofd` 开放网关 OCR 兜底** | 在内网 Web 模式下（存在 `DSH_OPEN_API_URL` 或容器内 `127.0.0.1:18935/api/open/v1`），当单页无原生文字层时自动联动 `doc/convert` 与 `vision/ocr` | 针对纯扫描图片型工程结算单/签证单 PDF 或含影印件的 `.ofd` 数电发票自动提取扫描文字并记录可验证回执；外部 OCR 未配置返回 `503` 时 Fail-Loud 返回清晰中文说明，严禁编造识别结果 | 保持 100% 本地 `pdfjs-dist` 与 `ofdrw-renderer.jar` 原生提取 + `read_image` 视觉核查行为不变，零外部网络请求 |

---

## 四、外部文档运行时、宿主热挂载保护与双端打包规范

1. **跨平台文档处理运行时同构寻址（`src/io/process.ts`）**：
   - 优先级 ①：显式配置 `config.runtimeRoot` 或环境变量 `DSH_DOC_RUNTIME_DIR`（Web 容器固定为 `/opt/dsh-runtime`，内含 `office/program/soffice`、`java/bin/java`、`7zip/7z`）；
   - 优先级 ②：插件包内随附目录 `runtime/<platform>-<arch>/`（Windows 桌面离线安装包 `runtime/win32-x64`）；
   - **OFD 渲染器**：纯 Java 17 跨平台字节码 `ofdrw-renderer.jar`（剔除 AGPL `itextpdf` 与 `org.json`）编译产物同步置于 `assets/ofd/ofdrw-renderer.jar`，当 `runtime/ofd/ofdrw-renderer.jar` 不存在时自动回退使用 `assets/ofd/ofdrw-renderer.jar`，实现 Windows 与 Linux 容器 100% 零拷贝共用。
2. **宿主未就绪优雅提示（兼容 `hotAppsManager` 免重启预载）**：
   - 客户端打包收敛为**单一顶层 `window.__ModuleLoader__.load`** 入口（将证据预览渲染器内聚于同一模块内部按需懒加载，不再向全局注册第二个伪插件 ID）；
   - 若管理员在运营管理台（`/ops`）刚对已在线未重启的用户实例新授权本应用，`hotAppsManager` 动态预执行 `client.js` 时（此时容器 Node 宿主侧 `AuditDesktop` 尚未重启加载，或动态 `scopedCtx` 未注入完整会话控制器），面板渲染清晰的青衡风格引导卡：**「项目全过程智能审计已启用 / 当前工作台尚未完成项目全过程智能审计宿主路由装载，请重启工作台后即可进入。」**（附「立即重启工作台启用」按钮），严禁抛未捕获异常导致工作台白屏。
3. **青衡设计系统与 `ui-lint` 合规门禁**：
   - 全面采用 `var(--q-<青衡语义令牌>, var(--dsw-alias-<原生令牌>))` 双兼容 CSS 变量，适配浅色与深色双主题；
   - 文件选择框改用实线边框与表面层级色（彻底清除 `dashed` 虚线边框），零 Emoji 装饰符、零硬编码十六进制或 `rgb()` 色值，100% 通过 `node ../dsh-web-intranet/tools/ui-lint.mjs src/client`。
4. **双产物标准构建**：
   - **Web 原生标准一体包（`npm run pack:web`）**：产出 `dist/web/dsh-web-audit-<version>.tgz`（包名 `dsh-web-audit`，`dsh.title: "项目全过程智能审计"` 且随附 `package/locale/{zh,en}.json`，严格区分随包对话专员「项目审计专员」，`dsh.kind: "plugin"`, `dsh.appKind: "business-app"`, `dsh.backend: { "serviceName": "audit", "port": 8000, "healthz": "/healthz" }`，不含已废止的 `dsh.digitalEmployee` 字段，随包「项目审计专员」元数据直接内聚于 `package/presets/audit-desktop/cordis.patch.yml` 原生 `@deepseek-ai/dsh-agent-preset` 声明中；Web 包不再捆绑容器无用的 `ofdrw-renderer.jar` / `bcprov.jar`、第二套表格引擎 `@fortune-sheet/*` 与私有前端 `pdfjs-dist` 渲染包，整包体积精简至 `< 1.5 MB`，100% 通过平台 7 项离线兼容性预检）；
   - **Windows 桌面离线包（`stage:offline` + `pack-plugin-tarball`）**：保持 `@dsh-audit/desktop-plugin` 离线全量捆绑能力不变。

---

## 五、平台准入自检与十条安全合规红线矩阵

### 5.1 平台上架六项自检（`P-CHECK-1 ~ P-CHECK-6`）

| 编号 | 准入检查项 | 本仓库落位与自动化验真 |
| --- | --- | --- |
| `P-CHECK-1` | 包结构与 `dsh` 元数据齐全 | `scripts/pack-web.mjs` 生成 `dsh-web-audit`，声明 `appKind: "business-app"`、`backend: { serviceName: "audit", port: 8000 }`，含 `lib/client.js`、`lib/plugin.js` 与 `service/app.py` |
| `P-CHECK-2` | 无外网 URL、无废弃平台 API | 零 `https://` 外网静态资源引用，零 `/hub/api/user`、`/api/me/vault`、`redirect: 'manual'`（由 `tools/repo-check.py` `R3` 强锁） |
| `P-CHECK-3` | 同源相对路径与凭据规范 | `src/client/urls.js` 自动适配 `/user/<username>/api/audit-desktop/*` 与 `/services/platform/apps/audit/api/shared/*`，全量 `fetch` 携带 `credentials: 'same-origin'` |
| `P-CHECK-4` | 零静默兜底（Fail-Loud） | 前台操作错误独立展示于 `role="alert"` 行动栏，后台轮询异常独立走 `syncError` 通道，公共素材写冲突显式返回 `409` |
| `P-CHECK-5` | 青衡设计系统与双主题适配 | `src/client/audit-ui.css` 与 `evidence-preview.js` 全量对齐 `--q-*` 令牌，零硬编码色值、零 Emoji、零 `dashed` 虚线框（`node tools/ui-lint.mjs src/client` `0 violations`） |
| `P-CHECK-6` | 体积与单文件红线合规 | Web 标准一体包整包约 `0.4 MB`（`< 50 MB`，单文件 `< 20 MB`），Windows 桌面离线包拆分 `ofdrw-renderer.jar` 与 `bcprov.jar` 后最大单文件约 `17.0 MB`（`< 20 MB`），由 `scripts/web-package-and-shared-check.mjs` 自动校验 |

### 5.2 十条安全与架构红线逐条核验（`红线 01 ~ 10`）

| 红线 | 平台要求 | 本仓库实现保障 |
| --- | --- | --- |
| `01` | 严禁侵入纯底座源码与共享基础设施 | 100% 独立仓库打包 `.tgz` 经 `/ops` 标准目录接口上架，零修改底座源码、零跨仓直连底座数据库 |
| `02` | 严禁硬编码任何测试或生产明文口令 | 代码、测试、构建脚本与用户手册全量执行禁词扫描（`tools/repo-check.py`），零明文密码与内测账号残留 |
| `03` | 严守青衡视觉规范与浅/深双主题可读性 | 移除全部硬编码 RGB/Hex 与虚线拖拽框，通过 `tools/ui-lint.mjs` 静态门禁与实机双主题走查 |
| `04` | 操作人身份唯一采信网关头且写接口限浏览器来源 | `service/app.py` 唯一读取 `X-DSH-User`，所有写路由强制校验 `X-DSH-Source == "browser"`，实例脚本写调用一律 `403` |
| `05` | 严守按人员准入与个人实例数据物理隔离 | 未获准入用户由底座网关直接拦截 `403`；被审项目资料与成果 100% 留存个人容器（文件名按 UTF-8 `≤ 180` 字节安全截断并保留原始格式扩展名，兼容 Linux `ext4`/`overlay2` 255 字节 `NAME_MAX` 与 `.UUID.tmp`/`.bak` 原子写入），公共卷仅存标准模板与词库 |
| `06` | 全内网离线闭环运行 | 宿主依赖全部命中平台 `verdaccio` 黄金包，文档解析复用 `/opt/dsh-runtime` 与随包纯 Java 17 `ofdrw-renderer.jar` |
| `07` | 严禁前端裸露容器底层物理路径 | Web 单工作空间模式隐藏底层路径选择，界面与提示词统一表述为「资料库 → 项目审计专员」 |
| `08` | 大模型调用统一走平台网关且异常显式报错 | 100% 复用宿主原生 `remote.session` 经 `model-gateway` 调用，读取受阻与模型异常结构化呈现，绝不伪造结论 |
| `09` | 并发写入乐观锁与多步文件事务防损坏 | 公共参考库强制 `digest` 乐观锁，Word 保存强制 `ETag / If-Match` 校验，宿主遵守 `exporter → service → runs → launches` 锁序 |
| `10` | 健康检查探针与北京时间实名审计日志 | 暴露 `GET /healthz`，管理写操作实时输出 `+08:00` 含 `操作人` 与 `姓名` 的标准日志（`flush=True`），直通 `/ops` 运行日志面板 |

---

## 修订记录

| 日期 | 版本 | 变更摘要 |
| --- | --- | --- |
| 2026-12-02 | `0.5.0-rc.2` | 确立 Web 与桌面双端一套源码同源架构、场景内「审计管理员」自管公共素材服务（`service/app.py`）、客户端单入口模块 ID 重写与热挂载重启引导、运行时五维能力自适应及平台 `P-CHECK-1~6` / 十条红线合规矩阵 |
| 2026-12-02 | `0.5.0-rc.3` | 统一数字员工与工作空间目录语义层：预设统一命名为「项目审计专员」，双端工作空间收敛为唯一一级目录 `项目审计专员/`（下含各轮成果目录与 `审计资料/` 原件子目录），并在一体包声明 `dsh.digitalEmployee` 供首页卡片同源联动 |
| 2026-12-04 | `0.5.0` | 对齐平台底座 V3 生产定版规范：清退过渡字段 `dsh.digitalEmployee`，改为在 `presets/audit-desktop/cordis.patch.yml` 原生 `@deepseek-ai/dsh-agent-preset` 中内聚声明头像、职责副标题与开场引导词；构建期彻底剥离 PDF.js 内置公网 CDN 回退字面量，通过底座 7 项离线兼容性预检（`7/7 PASS`），同步更新 `31081+` 端口与极简四板块 `/ops` 操作手册 |
| 2026-12-04 | `0.5.1` | 品牌对齐「渝电小信」与青衡 2.0 视觉微光升级；内网 Web 模式新增纯扫描件 PDF 与含影印件 `.ofd` 数电发票联动底座开放网关（`DSH_OPEN_API_URL` / `127.0.0.1:18935/api/open/v1`）`doc/convert` + `vision/ocr` 文字提取兜底（外部 OCR `503` 未配置时 Fail-Loud 返回清晰中文说明，Windows 桌面独立版保持离线 `ofdrw-renderer.jar` 契约 100% 不变） |
| 2026-12-05 | `0.5.1` | 新增一键「加载示范审计样例项目」（`POST /api/audit-desktop/demo-project`，在个人隔离工作区内确定性生成《营销2.0计量资产数字化改造项目竣工结算审计（示范样例）》全套原件、读取回执、正反证据链与可导出 `审计记录.docx`/`审计底稿.docx`）；`发起审计` 改为显式分步选件 + **`开始智能取证核查`** 主按钮，并支持 **`从个人资料库选择`**（同源联动 `./api/dsh-web-library/tree` 与 `download`） |
| 2026-12-05 | `0.5.1` | 走查交互：Word 工具栏经 SuperDoc `modules.toolbar.texts` 使用中文，并补丁隐藏状态词避免英文 `selected`/`unset`；已完成且未在执行或等待的当前文稿只读、不提供保存；离开审计面板时停靠树计算为 `display: none`；读取完成前审计过程不显示「等待上传事项库」；禁用主按钮使用灰色表面令牌；政策依据与问题分类区分读取中、空库与无匹配 |
| 2026-12-06 | `0.6.0` | 全平台办公编辑器统一收口：清退 AGPL-3.0 `SuperDoc` 依赖、补丁与归档脚本，审计成果页内改稿与历史查看全面复用底座 `@dsh-web/ui` `mountOfficeBuffer`（桥接 `dsh-univer-office@0.6.2` Apache-2.0 受控缓冲模式，完整保留 `ETag / If-Match` 乐观锁、已完成只读、分析更新不覆盖人工稿与离开面板停靠保护，共享 49 款国网公文字库并大幅缩减前端包体积） |
| 2026-12-06 | `0.7.0` | 「查看原文」与包体积全面收口：① 证据原文预览彻底清退 `@fortune-sheet/*` 与 `5.8 MB` 私有 `pdfjs-dist` 渲染包，`.xlsx/.csv/.tsv/.docx` 100% 复用底座 `Univer` 缓冲视图（支持证据工作表 `sheet` 与单元格选区 `range` 自动定位高亮），`.pdf/.ofd/.pptx/.doc/.xls/.ppt` 100% 渲染免 PDFium 高清可缩放只读版式页图并定位页码；② 业务应用入口与随包对话专员「项目审计专员」职责清晰分层；③ Web `.tgz` 剔除容器无用的 `25.9 MB` Java JAR（保留于 Windows 桌面离线包），前端同源复用 `@dsh-web/ui` `formatBytes`；④ `safeName` 与快照落盘按 UTF-8 `≤ 180` 字节安全截断并保留原始扩展名，修复超长中文文件名在 Linux `ext4`/`overlay2` 容器内原子拷贝 `.UUID.tmp` 触发 `ENAMETOOLONG` 的跨平台缺陷 |
| 2026-12-07 | `0.7.0` | 双网关无感回退、门户 HTML 报错净化与全平台 `Univer` 打开即编辑对齐：① 浏览器客户端（`urls.js` / `client.js`）与实例宿主（`SharedAssetsClient`）支持模式 A（`/services/platform/apps/audit`）与模式 B（`/services/audit`）自动探测回退，且全量 HTTP 异常响应统一拦截 `text/html` 门户页并转化为可读中文状态指引（严禁向横幅/抽屉倾泻 `<!DOCTYPE html>` 源码）；② 对齐全平台办公套件统一口径，当前《审计记录》《审计底稿》（含已完成轮次）及 `.docx`/`.xlsx` 原件通过 `Univer` 打开即直接进入可编辑态并支持保存写回（仅管理员跨人巡检态 `inspectActive` 强制只读） |
| 2026-12-07 | `0.7.0` | 正式更名「项目全过程智能审计」、全视图首屏自解释引导与核查表/工作簿对齐精修：① 业务场景显示名称统一规范为 **`项目全过程智能审计`**（覆盖 `package.json` `dsh.title`、`locale/{zh,en}.json`、侧栏槽位标题、工作台主面板顶栏标题与同源手册）；② `发起审计`（三步开审指引 + 顶栏一键「加载示范样例」直达）、`审计历史`、`审计过程`、`审计成果` 及公共参考库四子面板顶部全面补齐直白的一句话第一步操作提示；③ 审计过程逐点核查表（`.ad-checkpoints`）增设显式 `<colgroup>` 锁定原文列宽与表头/按钮右对齐，修复审计管理员表单 `flex-basis` 纵向间距异常与弹窗顶栏遮挡（`--q-top-banner-h`），并为生成工作簿写入 `xl/styles.xml` 与自适应 `<cols>` 列宽行高消除 `Univer` 预览截断 |
| 2026-12-07 | `0.7.0` | 生产细节与青衡交互一致性收口：① 修复「从个人资料库选择」（`library-picker.js`）解析 `dsh-web-library/tree` 真实返回结构（`root.children` 多级目录树 + `flatFiles` 回退，展示文件体积与修改时间，移除顶栏重复文字「关闭」按钮保留统一 `×` 与底栏「取消 / 确认选择」）；② `StartAudit` 模型选择过滤内部视觉池 `dsh-vl`、Web 模式下展示无后缀「思考模式 / 极速模式」并默认选中 `dsh-default`（思考模式）；③ 全量替换 6 处原生阻塞 `confirm()` 为青衡异步确认弹窗（支持 `Escape` / 遮罩 / `×` 安全取消返回 `false`），按钮高度与边框统一对齐 `32px / 1px`，补齐 `.ad-gap` 与 `.ad-danger` 悬停令牌，修正热挂载未重启提示文案与 `tools/tokens.css` `--q-top-banner-h` `:root` 作用域 |
| 2026-12-07 | `0.7.1` | 审计成果视口撑满修复与增量发版：`审计成果` 弹性容器与 `Univer` Word 编辑视口设置 `flex: 1 1 0; min-height: 0` 全高伸展，消除状态栏下方约 `150px` 底部无效留白，随同升级 Web 精简包至 `0.7.1` 以对齐平台不可变包源校验 |
| 2026-12-15 | `0.7.4` | 全生产真实核查闭环升级与六维洁净度收口：① 彻底清退静态示范样例（移除 `POST /api/audit-desktop/demo-project` 与 `demo-project.ts`），发起页新增 **`下载空白标准事项表模板 (.xlsx)`** 与选表后即时解析预览、支持 **`整表全审 / 勾选事项子集`** 冻结范围；② 新增宿主快照直读接口 `GET /api/audit-desktop/evidence-file`（解耦原生对话生命周期），修复「查看原文」与历史文稿版本强制只读（`readOnly: true`）、Word 导出附件还原真实原始文件名并移除空白字段刺眼亮黄底纹；③ 贯通真实审计续审闭环（实时执行进度条、**`补充上传资料续审`**、**`单项追问/重核`**、一键 **`导出核查与待补资料台账 (.xlsx)`**）与大项目复核体验（任务顶栏统计筛选胶囊、`[审计过程 | 审计成果]` 主切换器、折叠态彩色结论徽标、审计历史项目总览表）；④ `项目审计专员/` 改为按需懒建、任务目录采用可读项目中文名前缀，Web 单工作空间模式下删除任务接入个人资料库 `.trash/` 7 天回收站 |
| 2026-12-15 | `0.7.5` | 面向内网模型的核查准确率增强与双端（Web + 桌面）实测自愈收口：① 新增可选只读确定性复算工具 `audit_compute`（安全四则/百分比/税率/差额公式求值 + 已导入 Excel 工作表单元格区间数值聚合与公式缺缓存告警），不硬编码业务定性规则，消除中小模型多行汇总与比例心算误差；② Excel 普通与分页读取（`offset > 0`）全程附带工作表冻结表头 `headerCells` 防跨页张冠李戴，`quoteInSource` 兼容数值千分位分隔符且严守逐字标点与原文回执真值边界，`audit_reference` 升级动态 IDF 多粒度字段加权检索（解决「质保金 → 质量保证金」等缩写零命中），`audit_record` 返回剩余待审事项锚点与非阻塞定性一致性自检提示；③ 修复 Web 资料库回收站「原位恢复」后自动扫描自愈恢复审计历史、自动收敛孤儿指针并脱敏路径、`action=get&allowEmpty=1` 消除开审初期 `404` 轮询噪音、`补充资料续审` 补齐选填补充核查说明输入框及回合结束即时刷新状态，构建前清空 `lib/` 杜绝双端残留废弃编译产物 |
| 2026-12-15 | `0.7.6` | 纯百分比零硬编码上下文压缩适配（Web + Windows 桌面双端同源）：随包「项目审计专员（`audit-desktop`）」预设将 `@deepseek-ai/dsh-compaction-basic` 收敛为纯比例模式（`thresholdRatio: 0.72, headroomTokens: 0, retainRatio: 0.12, maxTokens: 8192`），不写死任何窗口相关的 `headroomTokens` 固定值，使 `32K / 128K / 200K / 1M` 任意上下文窗口模型均 100% 按实际容量比例计算压缩阈值与保留窗口，彻底消除上游 `65,536` 固定余量导致的过早连续双压缩循环 |
