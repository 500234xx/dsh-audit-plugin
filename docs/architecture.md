# 架构视图（Web 与桌面双端同源目标态）

项目全过程智能审计（`dsh-audit-plugin` / `dsh-web-audit`）的五维架构图：业务架构、应用与双端同源架构、数据与隔离架构、技术挂载与质量门禁、全生命周期闭环调用时序。在 DSH 内网多用户平台（`dsh-web-intranet`）上，底座统一收口实名身份（`ISC_SSO`）、以用户为中心的人员与 Excel 准入授权、一人一隔离容器、极速/思考逻辑模型路由池网关与通用离线文档运行时（`/opt/dsh-runtime`）；本仓作为独立 **「业务应用」** 一体包上架，同时保持桌面端离线插件包（`@dsh-audit/desktop-plugin`）一套源码同源演进。

## 一、业务架构

```mermaid
flowchart TB
    subgraph 前置治理["前置治理与公共标准素材维护"]
        AUTH["平台管理员在运营管理台（/ops → 运营管控 → 能力目录与上架审批）通过 7 项兼容性预检导入包并配置全员开放（public）或按人员/Excel 指定（assigned）可见范围<br/>进入项目全过程智能审计 → 参考库 → 审计管理员，从平台通讯录选人指派专职审计管理员"]
        CURATE["审计管理员维护三大公共标准资产（真实浏览器会话写保护 + 乐观锁）：<br/>1. 公共标准事项库 Excel 模板  2. 公共政策法规依据库  3. 问题三级分类库"]
    end

    subgraph 立项快照["任务发起与防篡改范围冻结"]
        START["获权审计员发起审计（支持下载空白标准事项表模板 / 选用公共模板 / 本地或资料库选件）<br/>即时预览识别工作表与事项行（支持整表全审或勾选事项子集）+ 上传送审资料包(ZIP/RAR/PDF/OFD/Office)"]
        FREEZE["开审瞬间冻结三大快照至个人工作区：<br/>所选事项行与程序核查点 + 原始资料字节 SHA256 + 当期政策与三级分类参考库快照"]
    end

    subgraph 确定性核查["防幻觉逐页核查与正反证据链校验"]
        READ["离线文档引擎按页/按表解析 PDF · OFD · 新旧 Office · 压缩包 · 扫描图<br/>每次真实读取生成可验证读取回执（Read Receipt），技术异常独立记录绝不混同缺证"]
        CHECK["按冻结核查点逐一挂接支持/反证原文定位与页图观察<br/>宿主强校验回执真实性、单元格/页码定位与完备性，拒绝无回执幻觉引用"]
    end

    subgraph 成果归档["原文只读溯源、补件续审与受控 Word/台账成果"]
        PREVIEW["审计过程顶栏统计筛选 + 逐事项彩色结论与定性依据呈现（支持补充资料续审与单项追问重核）<br/>点击「查看原文」经宿主独立快照通道严格只读定位 PDF/OFD 页图、Excel 选区或 Office 版式"]
        WORD["标准母版自动生成《审计记录》《审计底稿》DOCX 及《审计核查与待补资料台账.xlsx》<br/>页内复用底座 Univer 受控版本锁精修（历史版本与巡检态严格只读）→ 沉淀个人资料库（可读项目目录 + 7天回收站保护）"]
    end

    AUTH --> CURATE --> START --> FREEZE --> READ --> CHECK --> PREVIEW --> WORD
```

## 二、应用与双端同源架构

```mermaid
flowchart LR
    UI["审计人员浏览器 / DSH Desktop 客户端<br/>左侧一级业务应用入口「项目全过程智能审计」"]

    subgraph ClientBundle["同源前端工作台（src/client/ → lib/client.js）"]
        ENTRY["client.js + urls.js + state.js<br/>子路径自适应(/user/<name>/ vs /) · 单模型/单工作区自适应 · 未重启一键引导"]
        PANELS["StartAudit + AuditSidebar + AuditProcess + ReferencePanel<br/>公共标准事项库选用 / 审计过程只读核对 / 分角色参考库与管理员面板"]
        EDITORS["WordEditor + EvidencePreview（统一复用 @dsh-web/ui/office-buffer）<br/>ETag/If-Match 版本锁编辑 + Univer 选区定位与免 PDFium 高清页图预览"]
    end

    subgraph HostEngine["个人实例容器 / 桌面本机宿主（src/ → lib/plugin.js + lib/scope.js）"]
        API_H["plugin.ts Connection Fetch 相对路由<br/>/api/audit-desktop/{data,document,download,evidence-file}"]
        CORE["core/{service,runs,launches,checklist,references,compute,exporter,ledger}.ts<br/>写锁顺序(exporter→service→runs→launches) + 回执强校验/精确复算 + 母版与台账渲染"]
        IO_H["io/{archive,office,pdf,excel,ofd,process}.ts<br/>DSH_DOC_RUNTIME_DIR(/opt/dsh-runtime) 或随包 win32-x64 离线运行时"]
        SCLIENT["core/shared-client.ts<br/>内网只读同步公共参考库与标准事项库字节"]
    end

    subgraph SharedSvc["审计公共素材微后端（service/app.py → dsh-app-audit :8000）"]
        FAST["FastAPI 轻量托管服务<br/>X-DSH-User 实名采信 + X-DSH-Source=='browser' 写保护 + 北京时间审计日志"]
        STORE["SharedAuditStore（/data 独立持久卷）<br/>audit_admins.json + policies.csv + classifications.csv + checklists/*.xlsx"]
    end

    subgraph Base["DSH 平台底座（dsh-web-intranet）"]
        HUB["hub 统一同源网关<br/>/user/<name>/* 与 /services/platform/apps/audit/*"]
        PLAT["platform :8000<br/>运营管理台（/ops）人员与 Excel 准入授权 + /api/idp/directory 实名通讯录 + 实例重启 API"]
        GW["model-gateway :4000（极速/思考逻辑模型路由池）"]
    end

    UI --> ENTRY --> PANELS & EDITORS
    ENTRY & PANELS & EDITORS -->|"同源 Cookie + 子路径相对请求"| HUB
    HUB -->|"实例内业务请求"| API_H --> CORE --> IO_H
    HUB -->|"公共素材读写(/services/platform/apps/audit/*)"| FAST --> STORE
    CORE --> SCLIENT -->|"容器只读拉取"| PLAT --> FAST
    FAST -->|"只读拉取组织名录"| PLAT
    CORE -->|"原生 Session 模型调用"| GW
```

宿主切出审计面板时，主槽会卸载，但未保存的 Word 编辑器仍由 `shell.overlay` 保持挂载，并移入 `document.body` 上的停靠节点。该节点始终计算为 `display: none`，同时 `hidden`、`inert` 与 `aria-hidden`，离开面板后不参与可见内容、焦点和 `innerText`。

## 三、数据与隔离架构

```mermaid
flowchart TB
    subgraph SharedVol[("dsh-app-audit 独占 /data 卷（全员共用标准资产 · 零项目敏感数据）")]
        S1[("audit_admins.json<br/>场景内指派的审计管理员账号清单")]
        S2[("references/{policies.csv, classifications.csv}<br/>公共政策法规依据库与问题三级分类库（SHA256 digest 乐观锁）")]
        S3[("checklists/{index.json, <id>.xlsx}<br/>公共标准审计事项库 Excel 模板及原件摘要")]
    end

    subgraph UserVol[("审计员个人隔离容器 /home/dsh 或桌面工作区（一人一卷物理隔离）")]
        U1[("工作空间/项目审计专员/审计资料/<任务目录>/<br/>本轮冻结事项库副本、原始资料包解压快照、参考库任务级快照")]
        U2[("工作空间/项目审计专员/<任务目录>/<br/>当前《审计记录.docx》《审计底稿.docx》、versions/ 历史人工稿及 run.json/result.json 账本")]
        U3[(".dsh 宿主任务索引<br/>runs 指针表与 pending 未提交准备态恢复账本")]
    end

    subgraph BaseDB[("平台底座域（零跨仓 SQL 耦合）")]
        B1[("ISC 实名通讯录 / 以用户为中心准入授权（public/assigned） / 实例生命周期状态")]
    end

    SharedVol -->|"开审瞬间单向只读复制冻结快照"| U1
    U1 -->|"确定性回执校验通过后生成"| U2
    U3 ---|"按 sessionId + createdAt 精确关联"| U1 & U2
    S1 -.->|"仅经 HTTP GET /api/idp/directory 映射姓名部门"| B1
```

## 四、技术挂载与质量门禁

```mermaid
flowchart TB
    subgraph Onboarding["底座 All-in-One 标准一体包准入（dsh-web-audit-<ver>.tgz）"]
        M1["单包双载荷自动分发<br/>package/lib+assets+presets 发布内网 verdaccio；package/service 由 Guardian 拉起 dsh-app-audit"]
        M2["轻量纯前端+服务一体包（< 1.5MB）<br/>统一复用 @dsh-web/ui + Univer + 公共文档服务，剔除重复 FortuneSheet/PDF.js 与无用 JAR"]
        M3["动态预载热保护<br/>在线未重启容器预载 client.js 时渲染「立即重启工作台启用」，杜绝未挂载宿主导致白屏"]
    end

    subgraph Gates["仓库统一自动化硬门禁（python tools/verify.py fast --strict）"]
        G1["青衡 UI 与主题门禁（tools/ui-lint.mjs）<br/>0 Emoji · 0 硬编码色值 · 0 dashed 虚线框 · 浅色/深色双主题令牌齐全"]
        G2["仓库卫生与合规门禁（tools/repo-check.py + check-agents-docs）<br/>R1 零个人路径 · R2 相对链接全通 · R3 零废弃接口 · R4 ADR 元数据 · R5 P-CHECK-1~6 · R6 手册 .docx 同源同步"]
        G3["全链路确定性回归（pytest + npm run verify）<br/>公共素材 RBAC/乐观锁/实名日志 + 49 项双端构建与契约门禁"]
    end

    Onboarding --> Gates
```

## 五、全生命周期闭环调用时序

```mermaid
sequenceDiagram
    autonumber
    actor PAdmin as 平台管理员
    actor AAdmin as 审计管理员
    actor Auditor as 获权审计员
    participant Hub as 平台同源网关 / Platform
    participant App as dsh-app-audit (公共素材服务)
    participant Host as 个人实例容器 AuditDesktop 宿主

    PAdmin->>Hub: 运营管理台（/ops）导入 dsh-web-audit.tgz 并配置人员/Excel 可见授权
    Hub->>App: 自动构建启动 dsh-app-audit 并巡检 /healthz
    PAdmin->>App: 项目全过程智能审计 → 参考库 → 审计管理员 PUT /api/shared/admins
    App->>Hub: GET /api/idp/directory 解析真实姓名并记录 +08:00 审计日志
    AAdmin->>App: 上传公共标准事项库 .xlsx / 维护政策依据与问题分类(digest 乐观锁)
    Auditor->>Host: 打开左侧「项目全过程智能审计」→ 选用公共事项库模板 + 上传项目资料包 .zip
    Host->>App: 只读拉取公共事项库字节与当期参考库快照并冻结至个人容器
    Host->>Host: 离线解析 PDF/OFD/Office/Excel 生成读取回执 → 逐核查点强校验正反证据
    Auditor->>Host: 审计过程点击「查看原文」核对页码/选区 → 审计成果页内编辑保存并导出 Word
```
