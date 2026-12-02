"""同源生成 Markdown 与可打印 Word（.docx）文档的共享排版与合规校验底座。

严格遵循平台交付门禁：
- 零明文口令、零内测账号名、零内测剧本词汇、零规格章节号前缀、零 Emoji 装饰符；
- Markdown 与 Word 从同一结构化数据模型同步生成，杜绝双份手写漂移。
"""

from __future__ import annotations

from pathlib import Path
import re

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

BRAND = RGBColor(0x0F, 0x6B, 0x58)
BRAND_HEX = "0F6B58"
SUBTLE_FILL_HEX = "F2F7F5"
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
DARK = RGBColor(0x14, 0x1A, 0x19)
GREY = RGBColor(0x56, 0x61, 0x60)

FORBIDDEN_MARKERS = (
    "Cqep." + "1234",
    "waibuce",
    "yikedeng",
    "lidehui",
    "liwenxin",
    "heyingchun",
    "第 1 站",
    "第1站",
    "测试点 1",
    "测试负责人",
    "/Users/",
    "~/.codex",
    "C:\\Users\\",
)

EMOJI_RE = re.compile(
    r"[\U0001F300-\U0001FAFF\U00002700-\U000027BF\U0001F900-\U0001F9FF\U00002600-\U000026FF]"
)


def assert_clean_content(text: str, label: str) -> None:
    for marker in FORBIDDEN_MARKERS:
        if marker in text:
            raise ValueError(f"{label} 命中禁用词或敏感标记: {marker}")
    match = EMOJI_RE.search(text)
    if match:
        raise ValueError(f"{label} 含禁用 Emoji 字符: U+{ord(match.group(0)):04X}")


def set_zh_font(
    run,
    *,
    size: float | None = None,
    bold: bool | None = None,
    color: RGBColor | None = None,
) -> None:
    run.font.name = "PingFang SC"
    r_pr = run._element.get_or_add_rPr()
    r_fonts = r_pr.get_or_add_rFonts()
    r_fonts.set(qn("w:eastAsia"), "PingFang SC")
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color


def shade_cell(cell, hex_color: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tc_pr.append(shd)


def set_cell_margins(cell, top: int = 100, bottom: int = 100, left: int = 140, right: int = 140) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = OxmlElement("w:tcMar")
    for side, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tc_mar.append(node)
    tc_pr.append(tc_mar)


def create_base_document(title: str, subtitle: str) -> Document:
    doc = Document()
    for section in doc.sections:
        section.top_margin = Cm(2.2)
        section.bottom_margin = Cm(2.2)
        section.left_margin = Cm(2.2)
        section.right_margin = Cm(2.2)

    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_title.paragraph_format.space_after = Pt(6)
    set_zh_font(p_title.add_run(title), size=18, bold=True, color=BRAND)

    p_sub = doc.add_paragraph()
    p_sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_sub.paragraph_format.space_after = Pt(14)
    set_zh_font(p_sub.add_run(subtitle), size=10.5, color=GREY)
    return doc


def add_h1(doc: Document, text: str) -> None:
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(14)
    p.paragraph_format.space_after = Pt(6)
    set_zh_font(p.add_run(text), size=14, bold=True, color=BRAND)


def add_h2(doc: Document, text: str) -> None:
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(4)
    set_zh_font(p.add_run(text), size=11.5, bold=True, color=DARK)


def add_paragraph(doc: Document, text: str, *, muted: bool = False) -> None:
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(5)
    p.paragraph_format.line_spacing = 1.35
    set_zh_font(p.add_run(text), size=10.5, color=GREY if muted else DARK)


def add_bullets(doc: Document, items: list[str], *, numbered: bool = False) -> None:
    for idx, item in enumerate(items, start=1):
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Cm(0.5)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.line_spacing = 1.3
        prefix = f"{idx}. " if numbered else "• "
        set_zh_font(p.add_run(prefix), size=10.5, bold=True, color=BRAND)
        set_zh_font(p.add_run(item), size=10.5, color=DARK)


def add_table(doc: Document, headers: list[str], rows: list[list[str]]) -> None:
    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    table.style = "Table Grid"
    for col_idx, header in enumerate(headers):
        cell = table.cell(0, col_idx)
        shade_cell(cell, BRAND_HEX)
        set_cell_margins(cell)
        p = cell.paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        set_zh_font(p.add_run(header), size=10, bold=True, color=WHITE)

    for row_idx, row in enumerate(rows, start=1):
        fill = SUBTLE_FILL_HEX if row_idx % 2 == 0 else None
        for col_idx, val in enumerate(row):
            cell = table.cell(row_idx, col_idx)
            if fill:
                shade_cell(cell, fill)
            set_cell_margins(cell)
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.25
            set_zh_font(p.add_run(val), size=9.8, bold=(col_idx == 0), color=DARK)


def render_md_table(headers: list[str], rows: list[list[str]]) -> list[str]:
    lines = [
        "| " + " | ".join(headers) + " |",
        "| " + " | ".join("---" for _ in headers) + " |",
    ]
    for row in rows:
        escaped = [cell.replace("\n", " ").replace("|", "\\|") for cell in row]
        lines.append("| " + " | ".join(escaped) + " |")
    return lines


def save_outputs(md_path: Path, docx_path: Path, md_lines: list[str], doc: Document) -> None:
    md_text = "\n".join(md_lines).rstrip() + "\n"
    assert_clean_content(md_text, md_path.name)
    md_path.parent.mkdir(parents=True, exist_ok=True)
    md_path.write_text(md_text, encoding="utf-8")
    doc.save(str(docx_path))
