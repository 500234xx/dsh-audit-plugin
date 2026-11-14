from pathlib import Path
from docx import Document
from docx.shared import Cm, Pt
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
import zipfile,io,hashlib,json
# Developer-only template generation. The running plugin uses the already-generated DOCX files.
import argparse
parser=argparse.ArgumentParser()
parser.add_argument('--output',type=Path,default=Path(__file__).resolve().parents[1]/'assets'/'templates')
parser.add_argument('--header-reference',type=Path)
args=parser.parse_args()
root=args.output; root.mkdir(parents=True,exist_ok=True)
reference=args.header_reference or root/'workpaper.docx'
logo=zipfile.ZipFile(reference).read('word/media/image1.png')

def setfont(run,size=11,bold=False,font='宋体'):
 run.font.name=font;run.font.size=Pt(size);run.font.bold=bold;run._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'),font)

def ptext(p,txt,bold=False,size=11):
 p.paragraph_format.space_after=Pt(4);p.paragraph_format.line_spacing=1.35
 setfont(p.add_run(txt),size,bold)
 return p

def base(title):
 d=Document();s=d.sections[0];s.page_width=Cm(21);s.page_height=Cm(29.7);s.top_margin=Cm(2.5);s.bottom_margin=Cm(2.1);s.left_margin=Cm(2.2);s.right_margin=Cm(2.2)
 s.header_distance=Cm(0.8);s.footer_distance=Cm(1)
 style=d.styles['Normal'];style.font.name='宋体';style.font.size=Pt(11);style._element.rPr.rFonts.set(qn('w:eastAsia'),'宋体')
 hp=s.header.paragraphs[0];hp.alignment=WD_ALIGN_PARAGRAPH.RIGHT;hp.add_run().add_picture(io.BytesIO(logo),width=Cm(6.1))
 borders=OxmlElement('w:pBdr');bt=OxmlElement('w:bottom');bt.set(qn('w:val'),'single');bt.set(qn('w:sz'),'6');borders.append(bt);hp._p.get_or_add_pPr().append(borders)
 foot=s.footer.paragraphs[0];foot.alignment=WD_ALIGN_PARAGRAPH.CENTER
 fld=OxmlElement('w:fldSimple');fld.set(qn('w:instr'),'PAGE');foot._p.append(fld)
 h=d.add_paragraph();h.alignment=WD_ALIGN_PARAGRAPH.CENTER;ptext(h,title,True,19)
 ptext(d.add_paragraph(),'日期：{{date}}                       索引号：{{index}}')
 return d

def table(d):
 t=d.add_table(rows=0,cols=2);t.style='Table Grid';t.alignment=WD_TABLE_ALIGNMENT.CENTER;t.autofit=False;t.columns[0].width=Cm(2.3);t.columns[1].width=Cm(14.3)
 return t

def row(t,label,value,minh=None):
 cells=t.add_row().cells;cells[0].width=Cm(2.3);cells[1].width=Cm(14.3)
 for c in cells:
  c.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
  tcPr=c._tc.get_or_add_tcPr();m=OxmlElement('w:tcMar')
  for k,n in [('top','80'),('bottom','80'),('left','100'),('right','100')]:e=OxmlElement('w:'+k);e.set(qn('w:w'),n);e.set(qn('w:type'),'dxa');m.append(e)
  tcPr.append(m)
 ptext(cells[0].paragraphs[0], '\n'.join(label) if minh and len(label)>4 else label,True);cells[0].paragraphs[0].alignment=WD_ALIGN_PARAGRAPH.CENTER
 ptext(cells[1].paragraphs[0],value)
 if minh: cells[1].vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.TOP
 if minh:
  h=OxmlElement('w:trHeight');h.set(qn('w:val'),str(int(minh*567)));h.set(qn('w:hRule'),'atLeast');t.rows[-1]._tr.get_or_add_trPr().append(h)
 return cells

def signature(d):
 ptext(d.add_paragraph(),'编制人：{{preparer}}                 审核人：{{reviewer}}')

for kind,title in [('record','审 计 记 录'),('workpaper','审 计 底 稿')]:
 d=base(title);t=table(d)
 row(t,'审计项目','{{projectName}}');row(t,'被审计单位','{{auditee}}');row(t,'审计事项','{{title}}')
 row(t,'审计事项记录' if kind=='record' else '审计内容','{{body}}',9.2 if kind=='record' else 8.2)
 row(t,'附件','{{attachments}}',1.3)
 if kind=='workpaper':row(t,'问题分类','{{classification}}');row(t,'整改分类','{{remediation}}')
 d.add_page_break()
 t=table(d)
 if kind=='record':
  row(t,'核实情况及反馈意见','{{feedback}}',12.5)
  row(t,'确认','单位公章：\n经办人：\n日期：',2.0)
 else:
  row(t,'政策依据','{{policyBasis}}',4.0)
  row(t,'审计意见或建议','{{suggestion}}',2.5)
  row(t,'被审计单位意见','{{auditeeOpinion}}',6.0)
  row(t,'确认','被审计单位盖章：\n负责人或者其确定的人员签名：\n日期：',2.1)
 signature(d)
 d.core_properties.title=title.replace(' ','');d.core_properties.author='';d.core_properties.subject='审计固定字段模板';d.core_properties.comments=''
 d.save(root/(kind+'.docx'))
metadata={'version':1,'source':'用户提供的审计记录和审计底稿样式；已整理为标准DOCX，去除样例事实、日期与人员','files':{k:{'filename':k+'.docx','sha256':hashlib.sha256((root/(k+'.docx')).read_bytes()).hexdigest()} for k in ['record','workpaper']}}
(root/'manifest.json').write_text(json.dumps(metadata,ensure_ascii=False,indent=2)+'\n')
