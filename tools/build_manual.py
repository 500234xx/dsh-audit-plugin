"""同源生成《审计智能体操作手册》：
- 输出路径：docs/manual.md 与 docs/审计智能体操作手册.docx
- 同时覆盖 DSH 内网多用户平台（渝电光明 Web 工作台）与 DSH Desktop 桌面客户端全流程操作。
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.doc_builder_common import (
    add_bullets,
    add_h1,
    add_h2,
    add_paragraph,
    add_table,
    create_base_document,
    render_md_table,
    save_outputs,
)

OUT_MD = REPO_ROOT / "docs" / "manual.md"
OUT_DOCX = REPO_ROOT / "docs" / "审计智能体操作手册.docx"

TITLE = "审计智能体操作手册"
SUBTITLE = "适用环境：渝电光明内网多用户工作台（Web）及 DSH Desktop 客户端 · 版本 0.5.0"

SECTIONS: list[dict] = [
    {
        "h1": "一、功能定位与核心保障",
        "paragraphs": [
            "审计智能体面向内部审计与专项检查业务，贯通「标准事项库范围冻结、被审资料包字节快照、逐页可验证读取回执、正反证据链强校验、政策依据与三级问题分类快照匹配、证据原文精准定位预览、受控版本锁 Word 成果精修与导出」全闭环。",
            "审计结论、政策适用性判断及正式文书签发须由审计人员复核确认。系统将技术读取异常与业务资料缺失严格区分，杜绝无依据推测。",
        ],
        "table": {
            "headers": ["能力维度", "内网多用户工作台（Web）", "桌面客户端（Desktop）"],
            "rows": [
                [
                    "应用入口",
                    "组织获权后直接点击左侧一级导航「审计」（首次新授权按页面引导点击「立即重启工作台启用」）",
                    "安装离线插件包后点击左侧一级导航「审计」",
                ],
                [
                    "工作空间与隔离",
                    "一人一隔离容器自动绑定默认工作空间，审计成果与底层取证原件统一归档至个人「资料库 → 项目审计专员」（与平台其他数字员工目录完全对齐）",
                    "支持新建独立审计项目工作区或切换已有本机工作区，工作区内同样统一归档至「项目审计专员」目录",
                ],
                [
                    "模型选择",
                    "单逻辑模型环境自动绑定平台统一模型，免手动切换",
                    "支持从已配置的多个模型分组中下拉选择审计模型",
                ],
                [
                    "事项库与参考库",
                    "审计管理员集中维护公共标准事项库模板与政策/分类词库；普通审计员只读选用并支持上传本地事项库",
                    "本机独立维护政策依据库、问题三级分类库并选择本地事项库 Excel",
                ],
            ],
        },
    },
    {
        "h1": "二、角色分工与公共标准素材治理（Web 平台）",
        "paragraphs": [
            "在多用户内网工作台中，公共审计标准资产与个人被审项目资料严格分层隔离：公共服务仅托管全员共用的标准事项库模板、政策依据库与问题三级分类库；每位审计员上传的被审单位资料包与生成的审计记录、底稿 100% 留存在本人隔离工作空间内。",
        ],
        "subsections": [
            {
                "h2": "1. 平台管理员上架与指派审计管理员",
                "numbered": True,
                "bullets": [
                    "进入平台管理后台「运营管控 → 兼容性测试 / 导入标准包」，一键执行 7 项离线兼容性预检并上传 dsh-web-audit 标准一体包，勾选可见组织部门（随包「项目审计专员」将自动同步至统一数字员工目录）。",
                    "返回工作台点击左侧「审计 → 参考库 → 审计管理员」，从平台组织通讯录搜索或按用户名勾选专职维护人员，点击「保存管理员配置」。",
                ],
            },
            {
                "h2": "2. 审计管理员维护公共事项库与参考库",
                "numbered": True,
                "bullets": [
                    "维护公共标准事项库：进入「审计 → 参考库 → 公共事项库」，填写模板名称与适用说明（选填），点击「上传标准事项库」选择 .xlsx 或 .xls 模板。",
                    "维护政策依据与问题分类：进入「审计 → 参考库 → 政策依据 / 问题分类」，可执行检索、新增、单条修订、删除及 CSV 批量导入导出。",
                    "版本隔离保护：公共素材更新仅对后续新发起的审计任务生效；已启动的历史审计任务继续使用开审瞬间冻结的参考库快照，互不干扰。",
                ],
            },
        ],
    },
    {
        "h1": "三、准备事项库与发起审计任务",
        "paragraphs": [
            "发起审计前需准备两类输入材料：一份「事项库 Excel（.xlsx / .xls）」与一个或多个「项目资料包（.zip / .rar）」。事项库建议保留原业务编号、审计事项名称、核查标准、所需资料及具体核查要求；每一个有效数据行将冻结为一个独立核查事项。",
        ],
        "subsections": [
            {
                "h2": "1. 通过审计工作台页面发起（推荐）",
                "numbered": True,
                "bullets": [
                    "点击左侧「审计 → 发起审计」，填写项目名称（留空则默认采用首个资料包文件名）。",
                    "选择事项库：在 Web 平台可直接从「公共标准事项库」下拉框选用管理员发布的标准模板，也可点击「事项库 Excel → 选择文件」上传本地表格。",
                    "选择资料包：点击「资料包 → 选择文件」，选择一个或多个 ZIP / RAR 压缩资料包。",
                    "事项库与资料包选齐后系统自动冻结本轮范围、上传附件并启动核查；若网络中断，重新进入发起页可按提示补选未完成附件并点击「继续上传并开始」，不会重复建单。",
                ],
            },
            {
                "h2": "2. 通过「项目审计专员」数字员工对话发起",
                "numbered": False,
                "bullets": [
                    "在原生会话中选择「项目审计专员」数字员工预设，上传事项库 Excel 与项目资料包后发送核查指令，任务将同步进入「审计历史」统一管理。",
                    "若仅需核查事项库中的部分工作表或指定行号范围，须在首次发送指令时明确说明范围；任务一旦开始，原事项范围即行冻结。",
                ],
            },
        ],
    },
    {
        "h1": "四、核查审计过程与溯源查看证据原文",
        "paragraphs": [
            "在左侧「审计历史」中点击具体任务时间即可查看核查进展，不会强制跳转离开当前工作台。左侧每条任务旁均提供「打开会话」与「删除任务」快捷图标。",
        ],
        "bullets": [
            "按原表顺序核对：进入「审计过程」视图，系统严格按照原事项库 Excel 的工作表与行号顺序展示各事项核查状态、核查解读及关联证据。",
            "精准查看原文：点击核查点右侧「查看原文」，在弹窗中直接核对引用定位、文字摘录或签章视觉观察，并自动定位至对应 PDF 页码、Excel 单元格选区、Office 转版页或 OFD 版式页图。",
            "状态严格区分：「未见异常 / 发现问题」均须挂接真实读取回执证据；「证据不足」明确列出已核查范围及缺失材料；「读取受阻」代表密码保护、损坏扫描件等技术异常，可在底部异常栏展开查看并通过会话补查。",
        ],
    },
    {
        "h1": "五、受控版本锁 Word 成果编辑、保存与导出",
        "paragraphs": [
            "当首个事项记录生成后，即可切换至「审计成果」视图在线审阅、精修和导出标准排版的《审计记录.docx》与《审计底稿.docx》。",
        ],
        "numbered_bullets": [
            "在顶栏「文稿」下拉框切换「审计记录」或「审计底稿」，直接在页内真实 Word 编辑器中修订正文表述。",
            "修改完成后点击「保存Word」，系统通过版本摘要锁（ETag / If-Match）校验无并发冲突后落盘保存；在 Web 工作台中，保存结果实时同步至个人「资料库 → 项目审计专员」对应任务目录。",
            "点击「导出Word」可将当前已保存的正式 Word 文档下载至本地（历史只读版本亦可随时切换查看与导出）。",
            "人工稿防覆盖保护：若后台对话补充核查导致结构化事项记录更新，未经人工改动的初稿会自动刷新；已人工修改过的文稿将完整保留原稿并弹出提醒，点击「生成新版Word」可先将人工稿归档至「文稿版本」历史列表，再基于最新核查记录生成新稿。",
        ],
    },
    {
        "h1": "六、对话补查与审计历史清理",
        "bullets": [
            "补充核查：点击左侧任务旁的「打开会话」图标进入关联原生会话，可补充上传遗漏附件或要求针对特定事项深度复核，无需重建项目。",
            "安全删除任务：点击左侧任务旁的「删除任务」图标，核对项目名称与开始时间后确认删除。该操作将物理清除本轮资料副本、核查记录与各版本 Word 成果并归档关联会话，不影响其他审计任务与外部原始文件。",
        ],
    },
    {
        "h1": "七、常见异常与标准处置对照表",
        "table": {
            "headers": ["现象或提示", "原因说明", "标准处置步骤"],
            "rows": [
                [
                    "提示「审计智能体已启用，点击立即重启工作台启用」",
                    "在线期间管理员新开通应用授权，容器宿主侧核查工具集需重启一次实例完成装载",
                    "直接点击页面中央「立即重启工作台启用」按钮，等待数秒自动重连工作台即可",
                ],
                [
                    "参考库显示「只读 · 审计管理员统一维护」",
                    "当前账号为普通获权审计员，无公共标准资产写权限",
                    "可正常检索、导出 CSV 及在发起审计时选用公共事项库；如需修订公共词库请联系审计管理员或平台管理员",
                ],
                [
                    "参考库或 Word 保存提示版本已变化（409）",
                    "多人协同维护或跨标签页同时修改触发乐观锁保护",
                    "先复制保留当前新增文字，刷新读取最新版本核对后再保存，防止静默覆盖他人成果",
                ],
                [
                    "发起审计中断后提示「请补选原文件」",
                    "浏览器刷新或重启后，未上传完的附件需重新关联本地文件句柄",
                    "按文件名提示重新选择同一份本地原文件，点击「继续上传并开始」即可续传原任务",
                ],
                [
                    "底部提示「需要处理的异常 / 读取受阻」",
                    "个别压缩分卷、加密文档或模糊扫描件解析受阻",
                    "展开异常详情查看具体文件路径与页码，点击任务旁「打开会话」补充清晰件后继续核查",
                ],
            ],
        },
    },
]


def build() -> None:
    doc = create_base_document(TITLE, SUBTITLE)
    md_lines: list[str] = [f"# {TITLE}", "", f"> {SUBTITLE}", ""]

    for sec in SECTIONS:
        add_h1(doc, sec["h1"])
        md_lines.extend([f"## {sec['h1']}", ""])

        for para in sec.get("paragraphs", []):
            add_paragraph(doc, para)
            md_lines.extend([para, ""])

        if "bullets" in sec:
            add_bullets(doc, sec["bullets"], numbered=False)
            for item in sec["bullets"]:
                md_lines.append(f"- {item}")
            md_lines.append("")

        if "numbered_bullets" in sec:
            add_bullets(doc, sec["numbered_bullets"], numbered=True)
            for idx, item in enumerate(sec["numbered_bullets"], start=1):
                md_lines.append(f"{idx}. {item}")
            md_lines.append("")

        for sub in sec.get("subsections", []):
            add_h2(doc, sub["h2"])
            md_lines.extend([f"### {sub['h2']}", ""])
            numbered = bool(sub.get("numbered"))
            add_bullets(doc, sub["bullets"], numbered=numbered)
            for idx, item in enumerate(sub["bullets"], start=1):
                prefix = f"{idx}. " if numbered else "- "
                md_lines.append(f"{prefix}{item}")
            md_lines.append("")

        if "table" in sec:
            tbl = sec["table"]
            add_table(doc, tbl["headers"], tbl["rows"])
            md_lines.extend(render_md_table(tbl["headers"], tbl["rows"]))
            md_lines.append("")

    save_outputs(OUT_MD, OUT_DOCX, md_lines, doc)
    print(f"[build_manual] OK -> {OUT_MD.relative_to(REPO_ROOT)} & {OUT_DOCX.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    build()
