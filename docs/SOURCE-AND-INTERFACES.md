# 接入依据与接口

审计能力以一套同源源码同时适配 DSH 内网多用户平台（`dsh-web-intranet` `0.2.2-rc.2`）与官方/定制 DSH Desktop `0.2.2-rc.2` 客户端。权威架构与双端自适应契约见 [docs/specs/audit.md](specs/audit.md)，本页列出宿主相对接口与公共素材服务协议。

## 原生接入

| 接缝 | 当前使用方式 |
|---|---|
| 插件bundle/preset | `cordis.patch.yml` 正式附加审计插件；原生 `llm-pi-ai` entry 不替换，审计作用域只增加自己的能力 |
| `sidebar.panellist`、layout/main | 新增唯一“项目全过程智能审计”入口及Panel，内部含发起审计/审计历史/审计过程/审计成果/公共参考库；不覆盖brand、workspaces或conversation渲染 |
| `uiWorkspace`、sessions、fileUpload | 页面和聊天共用原生Workspace/Session、附件收据、prompt、状态、取消和归档；单工作空间环境自动绑定默认工作空间 |
| 原生 `fileActions` | Word及CSV通过公开文件保存服务导出（桌面端弹出系统保存框并反馈实际路径，Web 端触发浏览器下载） |
| `skills.register` | 在审计scope注册`audit-project`，content直接复用`AUDIT_PROMPT`，不维护第二份方法文本 |
| `connection.fetch`、原生Connection/Gateway | 客户端自动感知根路径 `/` 或 JupyterHub `/user/<username>/` 子路径发起同源请求；插件不另开独立端口 |
| 公共素材同源服务（Web 模式） | 一体包 `service/app.py` 经底座 `/services/platform/apps/audit/api/shared/*` 托管公共事项库模板与公共参考库，平台管理员在场景内指派审计管理员维护，实例侧经 `http://platform:8000/apps/audit/api/shared/*` 只读同步并冻结任务快照 |
| 原生文档预览与受控改稿组件 | 证据弹窗复用同版 `0.2.2-rc.2` 公开PDF/Excel绘制与原会话文件读取，传递页、表格区域或文本位置；页内受控版本锁 Word 改稿统一调用底座 `@dsh-web/ui` `mountOfficeBuffer`（桥接 `dsh-univer-office@0.6.2` `/univer-api/buffer-*` 瞬态缓冲接口）；Office转换复用审计既有离线转换链生成PDF，OFD复用随包跨平台 `ofdrw-renderer.jar` |
| 模型与compaction | 多模型环境展示模型选择，单逻辑模型网关环境（如 `dsh-default`）自动绑定默认模型；压缩使用目标官方实现 |

## 业务Fetch协议

以下是通过原生 Connection Fetch 注册的相对接口，不是插件另行提供的服务地址。

```text
GET /api/audit-desktop/data?action=list
GET /api/audit-desktop/data?action=get&session=...&allowEmpty=1
GET /api/audit-desktop/data?action=session&session=...
GET /api/audit-desktop/data?action=files&session=...&directory=...&offset=0&limit=300
GET /api/audit-desktop/data?action=references&kind=classification&q=...&offset=0&limit=12&session=...
GET /api/audit-desktop/data?action=referenceStatus
GET /api/audit-desktop/data?action=referenceExport&kind=policy
GET /api/audit-desktop/data?action=launchRecover
GET /api/audit-desktop/data?action=documentVersions&session=...&kind=record|workpaper
POST /api/audit-desktop/data {action:'createProject',name}
POST /api/audit-desktop/data {action:'launchBegin',requestId,title,target,workspacePath?,scopeSelection?,files:[{name,bytes,role:'items'|'materials',libraryPath?}]}
POST /api/audit-desktop/data {action:'launchRevise',requestId,revision,title,target,model,workspacePath?,scopeSelection?}
POST /api/audit-desktop/data {action:'launchSave',requestId,revision,workspaceId?,fileIndex?,receiptId?}
POST /api/audit-desktop/data {action:'launchAbandon',requestId,revision}
POST /api/audit-desktop/data {action:'import-library',dryRun?,sessionId?,requestId?,revision?,paths?,files?}
POST /api/audit-desktop/data {action:'prepareRun',session,projectName}
POST /api/audit-desktop/data {action:'deleteRun',sessionId,createdAt}
POST /api/audit-desktop/data {action:'referenceImport',kind,csv,digest}
POST /api/audit-desktop/data {action:'referenceUpsert',kind,entry,digest}
POST /api/audit-desktop/data {action:'referenceRemove',kind,id,digest}
POST /api/audit-desktop/data {action:'save',sessionId,revision,result}
POST /api/audit-desktop/data {action:'export',sessionId,revision}
POST /api/audit-desktop/data {action:'createWordVersion',sessionId,revision,kind,digest}
POST /api/audit-desktop/data {action:'previewOFD',sessionId,path,page:1}
POST /api/audit-desktop/data {action:'previewOffice',sessionId,path}
POST /api/audit-desktop/checklist-preview?name=<fileName>
GET /api/audit-desktop/evidence-file?session=...&path=...&mode=binary|text&offset=1&limit=200
POST /api/audit-desktop/supplement?session=...&name=<fileName>
GET /api/audit-desktop/download?kind=template
GET /api/audit-desktop/download?session=...&kind=ledger
GET /api/audit-desktop/download?session=...&kind=record|workpaper&version=<optional-version-id>
GET /api/audit-desktop/document?session=...&kind=record|workpaper&version=<optional-version-id>
POST /api/audit-desktop/document?session=...&kind=record|workpaper
    If-Match: <opened digest>; body: actual DOCX bytes
```

错误返回结构化code/message及状态码。事项人工save检查revision及冻结事项、核查点、证据回执，允许补建原事项记录和人工问题；参考维护检查digest，DOCX保存检查If-Match，409保留编辑并要求核对。document GET返回ETag及人工修订/来源分析信息；download读取同一DOCX字节。当前《审计记录》《审计底稿》（含已完成轮次）在页内通过 `Univer` 打开即进入可编辑态并支持版本锁保存（仅管理员跨实例巡检态 `inspectActive` 强制只读）；历史 `version` 由本任务元数据定位并校验摘要，始终只读；生成新版同时核对revision与当前DOCX摘要，先将当前人工稿原始字节归档至历史版本后再生成新稿。

## 事项登记与证据契约

`registrationItems`在有明确原Excel时调用`itemsFromChecklists`，按原行回填字段和程序核查点；无Excel时用`normalizeRegistrationItems`清洗外部输入，丢弃模型自带points。`AuditService.begin`只通过独立内部可信参数接受冻结定义，普通tool参数不能造点。工具返回`checkpointDefinitions`，每项包含itemId与checkpoints，既有数量概要保持。

`audit_record.checks`逐一给出checkpointId、status、evidenceLinks、gap与checkedScope。索引只指当前record.evidence，不能指finding、其他事项或数组中的任意历史版本；支持和反证标明直接关系。原文依然经receipt/位置/内容或原生视觉调用校验，来源真实不等于语义强相关。finding必须有自己的直接证据，不再回退整个事项。

新任务有pending/blocked时保留阶段记录但不finish全轮完成；missing可形成说明实际已查范围及有限命题的待补结论。旧无points记录保持旧读回，不猜映射。人工证据删除/换序/来源变更须同步调整关联，系统拒绝静默错位。完整字段见[数据模型](../docs/MAINTENANCE.md)。

## 文件、恢复与页面生命周期

原附件按摘要保存本轮副本，`sourcePaths`只作内部精确来源关联，工具只返回项目快照路径。请求别名先核对本轮输入及摘要；未知路径不通过文件名或缓存根放行。成功内容只恢复先前同原件/页/模式/查询/范围错误并保留回执；缺结构化身份的旧报错继续待核对，不从message猜参数清除。

Panel切换由原生插槽及业务导航协调。Word/参考编辑缓冲在普通导航切换时保留；业务切换和显式放弃复用dirty/busy保护，失败保持原页。历史时间只选中任务；页头原生图标分别打开既有会话或确认删除，悬浮及键盘聚焦显示解释。会话归档不隐藏审计任务，不提供移出／恢复历史。事项编辑中打开原文弹窗保留未保存输入，保存后标记人工修订并保护该事项。

单任务 `deleteRun` 同时核对session、固定开始时间与实际工作区；先通过原生归档停止活动并等待空闲，在 Web 容器单工作空间模式下将该轮成果与资料目录移入 `<workspace>/.trash/` 并写入 7 天回收站索引（无剩余任务时自动清理空 `项目审计专员/` 目录），在桌面多工作区模式下物理删除该轮快照、记录、成果和人工Word并清理该轮索引。外部原件、原生共享附件、工作区根目录及其他任务不在删除范围。失败保留重试身份，不能只隐藏条目后返回成功。

每轮目录固定开始时间，run保存输入/回执/异常，result保存分析/点关系/参考快照，两份实际DOCX及documents元数据独立跟踪人工文稿。分析更新不自动写入人工稿；政策/分类维护不改本轮快照。坏一份成果独立提示，不隐藏其他项目。

## 发行与验证

官方签名EXE与审计TGZ分别保留身份。安装工具只安装审计插件，不初始化模型；正常启动不回装、不改写用户设置。模型配置仍在标准llm-pi-ai，密钥仅在原生credentials及受控部署资源中。

对应源码位于交付根目录，保留业务集成源码、锁文件及第三方许可证声明（已清退 AGPL `SuperDoc`，统一复用底座 Apache-2.0 `dsh-univer-office`）。资源白名单、生成的客户端许可索引和实际成品须一致；T071原组件取得/制作链缺口不能用摘要或格式检查替代。项目资料、会话、金标、凭据和内部验证不属于公开源包输入。[历史失败和验收证据](../docs/MAINTENANCE.md)继续保留原身份。

业务实现位置见[源码地图](../docs/MAINTENANCE.md)，重建见[安装说明](INSTALL-OFFLINE.md)，用户操作见[手册](USER-GUIDE.md)。源码/夹具、Windows构建、实际GUI、安装、内网协议与内容质量分别报告，不能将静态接线说明当作任一层验收通过。
