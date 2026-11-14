#!/usr/bin/env python3
"""Build the user manual from its single Markdown source and real screenshots.

Run only after the caller has completed the Documents authoring marker.
Use the bundled Python runtime. Rendering and inspection remain a separate gate.

screenshots.json accepts {"screenshots": [{"id": "word", "file": "word.png",
"caption": "编辑并保存文稿", "max_height_inches": 2.4}]} or an id-keyed object.
Files must already exist beneath screens/. This script does not capture, crop,
draw, or manufacture screenshots. All required figures are validated before save.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from PIL import Image

# Keep the ordinary manual short: optional navigation/secondary-operation
# figures are included only when the actual screenshot helps the reader.
REQUIRED_IMAGES = frozenset({"model-config", "page-launch", "process", "evidence", "word", "task-delete"})
CAPTIONS = {
    "startup-ready": "原生 DSH 中的审计入口", "model-config": "内网模型与原生设置",
    "page-launch": "选择项目和审计资料",
    "launch-recovery": "补选原文件并继续准备", "chat-launch": "聊天入口与审计方法选择",
    "process": "按原表浏览事项和执行状态", "evidence": "核对直接支撑的证据原文",
    "word": "编辑保存并导出 Word", "continuation": "在原会话继续核查",
    "reference": "维护政策依据和问题分类", "history": "选择任务及直接操作",
    "task-delete": "核对单次审计的删除范围",
}


def manifest_images(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    records = raw.get("screenshots", raw) if isinstance(raw, dict) else raw
    if isinstance(records, dict):
        records = [dict(value, id=key) if isinstance(value, dict)
                   else {"id": key, "file": value} for key, value in records.items()]
    if not isinstance(records, list):
        raise ValueError("screenshots.json must contain screenshot records")
    result = {}
    image_root = (path.parent / "screens").resolve()
    for record in records:
        if not isinstance(record, dict) or record.get("id") not in CAPTIONS:
            raise ValueError("Unknown or malformed screenshot record")
        key = record["id"]
        if key in result:
            raise ValueError(f"Duplicate screenshot id: {key}")
        name = record.get("file", record.get("path"))
        if not isinstance(name, str) or not name:
            raise ValueError(f"Missing screenshot filename: {key}")
        file = Path(name)
        if not file.is_absolute():
            file = path.parent / file if file.parts[0] == "screens" else image_root / file
        file = file.resolve(strict=True)
        if not file.is_relative_to(image_root) or file.suffix.lower() != ".png":
            raise ValueError(f"Screenshot must be a PNG inside screens/: {key}")
        with Image.open(file) as picture:
            picture.verify()
        with Image.open(file) as picture:
            width, height = picture.size
        if width < 300 or height < 120:
            raise ValueError(f"Screenshot is too small to read: {key}")
        max_height = float(record.get("max_height_inches", 2.25))
        if not 1.0 <= max_height <= 4.0:
            raise ValueError(f"Invalid max_height_inches: {key}")
        result[key] = {"file": file, "pixels": (width, height), "max_height": max_height,
                       "caption": record.get("caption") or CAPTIONS[key],
                       "sha256": hashlib.sha256(file.read_bytes()).hexdigest()}
    missing = REQUIRED_IMAGES - result.keys()
    if missing:
        raise ValueError("Missing required real screenshots: " + ", ".join(sorted(missing)))
    return result


def set_font(style, size: float, bold=False):
    style.font.name = "Arial Unicode MS"
    style.font.size = Pt(size)
    style.font.bold = bold
    style.font.color.rgb = RGBColor(0, 0, 0)
    fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
    fonts.set(qn("w:eastAsia"), "Arial Unicode MS")
    for border in style.element.findall(".//" + qn("w:pBdr")):
        border.getparent().remove(border)


def field(paragraph, instruction: str):
    run = paragraph.add_run()
    for kind, text in (("begin", None), (None, instruction), ("end", None)):
        element = OxmlElement("w:fldChar" if kind else "w:instrText")
        if kind:
            element.set(qn("w:fldCharType"), kind)
        else:
            element.set(qn("xml:space"), "preserve")
            element.text = " " + text + " "
        run._r.append(element)


def inline(paragraph, text):
    text = re.sub(r"\[([^]]+)\]\(#[^)]+\)", r"\1", text)
    for chunk in re.split(r"(\*\*.*?\*\*|`[^`]+`)", text):
        run = paragraph.add_run(chunk[2:-2] if chunk.startswith("**") else
                                chunk[1:-1] if chunk.startswith("`") else chunk)
        if chunk.startswith("**"):
            run.bold = True


def table(document, rows):
    content = [row for row in rows if not all(re.fullmatch(r":?-+:?", cell.strip()) for cell in row)]
    if not content or len({len(row) for row in content}) != 1:
        raise ValueError("Malformed Markdown table")
    columns = len(content[0])
    result = document.add_table(rows=0, cols=columns)
    result.autofit = False
    widths = [1.45, 5.25] if columns == 2 else [1.7, 1.8, 3.2]
    if columns not in (2, 3):
        widths = [6.7 / columns] * columns
    for column, width in zip(result.columns, widths):
        column.width = Inches(width)
    properties = result._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        border = OxmlElement("w:" + edge)
        for key, value in (("val", "single"), ("sz", "4"), ("color", "D9D9D9")):
            border.set(qn("w:" + key), value)
        borders.append(border)
    properties.append(borders)
    for index, values in enumerate(content):
        row = result.add_row()
        row_properties = row._tr.get_or_add_trPr()
        row_properties.append(OxmlElement("w:cantSplit"))
        if index == 0:
            row_properties.append(OxmlElement("w:tblHeader"))
        for col, value in enumerate(values):
            cell = row.cells[col]
            cell.width = Inches(widths[col])
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            padding = OxmlElement("w:tcMar")
            for edge in ("top", "bottom", "left", "right"):
                item = OxmlElement("w:" + edge)
                item.set(qn("w:w"), "90")
                item.set(qn("w:type"), "dxa")
                padding.append(item)
            cell._tc.get_or_add_tcPr().append(padding)
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(2)
            paragraph.paragraph_format.space_before = Pt(2)
            paragraph.paragraph_format.line_spacing = 1.12
            inline(paragraph, value)
            if index == 0:
                shading = OxmlElement("w:shd")
                shading.set(qn("w:fill"), "E8EEF2")
                cell._tc.get_or_add_tcPr().append(shading)
                for run in paragraph.runs:
                    run.bold = True
    document.add_paragraph().paragraph_format.space_after = Pt(2)


class Renderer:
    def __init__(self, document, images):
        self.document, self.images, self.figure_count = document, images, 0
        self.number_id = None

    def start_steps(self):
        numbering = self.document.part.numbering_part.element
        abstract_ids = [int(item.get(qn("w:abstractNumId"))) for item in numbering.findall(qn("w:abstractNum"))]
        number_ids = [int(item.get(qn("w:numId"))) for item in numbering.findall(qn("w:num"))]
        abstract_id = max(abstract_ids, default=-1) + 1
        self.number_id = max(number_ids, default=0) + 1
        abstract = OxmlElement("w:abstractNum")
        abstract.set(qn("w:abstractNumId"), str(abstract_id))
        level = OxmlElement("w:lvl")
        level.set(qn("w:ilvl"), "0")
        for tag, value in (("start", "1"), ("numFmt", "decimal"), ("lvlText", "%1."), ("lvlJc", "left")):
            element = OxmlElement("w:" + tag)
            element.set(qn("w:val"), value)
            level.append(element)
        paragraph_properties = OxmlElement("w:pPr")
        indent = OxmlElement("w:ind")
        indent.set(qn("w:left"), "360")
        indent.set(qn("w:hanging"), "360")
        paragraph_properties.append(indent)
        level.append(paragraph_properties)
        abstract.append(level)
        numbering.append(abstract)
        instance = OxmlElement("w:num")
        instance.set(qn("w:numId"), str(self.number_id))
        reference = OxmlElement("w:abstractNumId")
        reference.set(qn("w:val"), str(abstract_id))
        instance.append(reference)
        numbering.append(instance)

    def figure(self, key):
        if key not in self.images:
            return  # Optional figures are omitted, never replaced with synthetic UI.
        image = self.images[key]
        pixels_w, pixels_h = image["pixels"]
        width = min(6.7, image["max_height"] * pixels_w / pixels_h)
        paragraph = self.document.add_paragraph()
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        paragraph.paragraph_format.keep_with_next = True
        shape = paragraph.add_run().add_picture(str(image["file"]), width=Inches(width))
        shape._inline.docPr.set("descr", image["caption"])
        self.figure_count += 1
        caption = self.document.add_paragraph(style="Caption")
        caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
        caption.add_run(f"图 {self.figure_count}  {image['caption']}")

    def markdown(self, body):
        lines, index = body.splitlines(), 0
        while index < len(lines):
            line = lines[index].strip()
            index += 1
            if not line:
                continue
            marker = re.fullmatch(r"<!-- SCREENSHOT ([\w-]+) -->", line)
            if marker:
                self.figure(marker.group(1))
                continue
            if line.startswith("<!--"):
                continue
            if line.startswith("|"):
                rows = [[part.strip() for part in line.strip("|").split("|")]]
                while index < len(lines) and lines[index].strip().startswith("|"):
                    rows.append([part.strip() for part in lines[index].strip().strip("|").split("|")])
                    index += 1
                table(self.document, rows)
                continue
            if line.startswith("```"):
                code = []
                while index < len(lines) and not lines[index].strip().startswith("```"):
                    code.append(lines[index])
                    index += 1
                index += 1
                paragraph = self.document.add_paragraph()
                inline(paragraph, "\n".join(code))
                continue
            heading = re.match(r"^(#{2,3})\s+(.+)$", line)
            if heading:
                self.document.add_heading(heading.group(2), level=len(heading.group(1)) - 1)
                continue
            numbered = re.match(r"^(\d+)\.\s+(.*)$", line)
            bullet = line.startswith("- ")
            paragraph = self.document.add_paragraph(style="List Number" if numbered else
                                                      "List Bullet" if bullet else "Normal")
            if numbered:
                if numbered.group(1) == "1" or self.number_id is None:
                    self.start_steps()
                num_properties = paragraph._p.get_or_add_pPr().get_or_add_numPr()
                num_properties.get_or_add_ilvl().val = 0
                num_properties.get_or_add_numId().val = self.number_id
            inline(paragraph, numbered.group(2) if numbered else line[2:] if bullet else
                   line[2:] if line.startswith("> ") else line)


def sections(source):
    matches = list(re.finditer(r"^## (.+)$", source, flags=re.M))
    result = {}
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(source)
        if match.group(1) in result:
            raise ValueError(f"Duplicate guide section: {match.group(1)}")
        result[match.group(1)] = source[match.start():end].strip()
    return result


def page_plan(source):
    """Group complete Markdown sections without duplicating their text."""
    pieces = sections(source)
    groups = [
        ["安装和首次启动", "内网模型与原生设置"],
        ["准备事项库和项目资料", "用模拟项目完成第一次审计"],
        ["通过聊天发起审计"],
        ["查看审计过程和证据"],
        ["直接人工修订事项"],
        ["编辑保存和导出 Word"],
        ["完成后继续核查", "维护政策依据和问题分类"],
        ["整理审计历史"],
        ["常见问题和恢复操作"],
    ]
    planned = [name for group in groups for name in group]
    if set(pieces) != {"目录", *planned}:
        raise ValueError("Guide section names changed; update the task groups before authoring")
    title = re.search(r"^# (.+)$", source, flags=re.M)
    if title is None:
        raise ValueError("Guide must define its title in Markdown")
    markers = re.findall(r"<!-- SCREENSHOT ([\w-]+) -->", source)
    unknown = set(markers) - CAPTIONS.keys()
    if unknown or len(markers) != len(set(markers)):
        raise ValueError("Unknown or duplicate screenshot markers in the guide")
    if not REQUIRED_IMAGES.issubset(markers):
        raise ValueError("Guide is missing required screenshot markers")
    return title.group(1), groups, [[pieces[name] for name in group] for group in groups]


def build(args):
    # Validate all inputs before instantiating or saving the output artifact.
    source = args.source.read_text(encoding="utf-8")
    title, groups, pages = page_plan(source)
    if args.check_plan:
        print(json.dumps({"title": title, "task_groups": groups,
                          "screenshot_markers": re.findall(r"<!-- SCREENSHOT ([\w-]+) -->", source),
                          "required_screenshots": sorted(REQUIRED_IMAGES),
                          "optional_screenshots": sorted(set(re.findall(r"<!-- SCREENSHOT ([\w-]+) -->", source)) - REQUIRED_IMAGES),
                          "source_sha256": hashlib.sha256(source.encode()).hexdigest(),
                          "images_validated": False, "document_generated": False}, ensure_ascii=False))
        return
    images = manifest_images(args.manifest)
    document = Document()
    section = document.sections[0]
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    section.top_margin = section.bottom_margin = Inches(.7)
    section.left_margin = section.right_margin = Inches(.9)
    section.header_distance = section.footer_distance = Inches(.3)
    for name, size, bold in (("Normal", 11, False), ("Title", 23, False),
                             ("Heading 1", 16, True), ("Heading 2", 12, True),
                             ("Caption", 10, False), ("List Number", 11, False),
                             ("List Bullet", 11, False)):
        set_font(document.styles[name], size, bold)
    normal = document.styles["Normal"].paragraph_format
    normal.space_after, normal.line_spacing = Pt(6), 1.18
    for name in ("Heading 1", "Heading 2"):
        document.styles[name].paragraph_format.space_before = Pt(10)
        document.styles[name].paragraph_format.space_after = Pt(6)
        document.styles[name].paragraph_format.keep_with_next = True
    document.styles["Caption"].paragraph_format.space_after = Pt(8)
    header = section.header.paragraphs[0]
    header.add_run(title).font.size = Pt(9)
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    field(footer, "PAGE")
    document.core_properties.title = title
    document.core_properties.subject = "安装配置和审计操作"
    document.core_properties.author = ""
    document.core_properties.last_modified_by = ""
    document.add_paragraph(title, style="Title")
    renderer = Renderer(document, images)
    intro = source[source.index("\n") + 1:source.index("## 目录")].strip()
    renderer.markdown(intro)
    navigation = document.add_paragraph()
    inline(navigation, "**阅读顺序**  安装和模型配置 → 准备资料 → 页面或聊天发起 → 查看过程和证据 → 编辑保存与导出 Word。继续核查、参考库维护、历史整理及故障恢复见对应标题。")

    # Complete task groups, with normal flow inside each group. Large authentic
    # screenshots may add pages; font size is never shrunk to force a page count.
    for bodies in pages:
        for body in bodies:
            renderer.markdown(body)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    document.save(args.output)
    print(json.dumps({"output": str(args.output), "figures": renderer.figure_count,
                      "planned_task_groups": len(pages),
                      "source_sha256": hashlib.sha256(source.encode()).hexdigest(),
                      "screenshots": {key: value["sha256"] for key, value in images.items()},
                      "render_review_required": True}, ensure_ascii=False))


if __name__ == "__main__":
    repository = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=repository / "docs/USER-GUIDE.md")
    parser.add_argument("--manifest", type=Path, default=repository / "docs/user-guide/screenshots.json")
    parser.add_argument("--output", type=Path, default=repository / "dist/user-guide/DSH审计功能操作手册.docx")
    parser.add_argument("--check-plan", action="store_true", help="Validate section and screenshot-marker schema without reading images or generating Word")
    build(parser.parse_args())
