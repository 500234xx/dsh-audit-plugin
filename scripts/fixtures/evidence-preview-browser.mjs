/** Build a keyless browser fixture using the real official document renderers. */
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import JSZip from 'jszip';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const nativeRoot=resolve(process.env.DSH_CARRIER_ROOT||join(root,'../dsh-audit-desktop-harness'));
const output=process.argv[2]?resolve(process.argv[2]):await mkdtemp(join(tmpdir(),'audit-evidence-browser-'));
const require=createRequire(join(root,'package.json'));
const client=await readFile(join(root,'lib/client.js'),'utf8');
const registration=client.split('\n').find(line=>line.startsWith("window.__ModuleLoader__.load({id:'@dsh-audit/evidence-renderers'"));
if(!registration)throw new Error('Build the migrated production client before the browser fixture');
const cssDeclaration=client.split('\n')[0].replace(/^\(\(\)=>\{/, '');
if(!cssDeclaration.startsWith('const __AUDIT_WORD_CSS__='))throw new Error('Cannot locate the built document styles');

function pdfFixture(){
  const objects=[null,'<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>'];
  for(let page=1;page<=3;page++)objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 6 0 R >> >> /Contents '+(page+6)+' 0 R >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for(let page=1;page<=3;page++){
    const stream='BT /F1 18 Tf 35 440 Td (Audit evidence fixture page '+page+') Tj ET';
    objects.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream');
  }
  let file='%PDF-1.4\n',offsets=[0];
  for(let i=1;i<objects.length;i++){offsets.push(Buffer.byteLength(file));file+=i+' 0 obj\n'+objects[i]+'\nendobj\n';}
  const xref=Buffer.byteLength(file);file+='xref\n0 '+objects.length+'\n0000000000 65535 f \n';
  for(const offset of offsets.slice(1))file+=String(offset).padStart(10,'0')+' 00000 n \n';
  return Buffer.from(file+'trailer\n<< /Size '+objects.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
}
const zip=new JSZip();
zip.file('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
zip.file('_rels/.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
zip.file('xl/workbook.xml','<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="首页" sheetId="1" r:id="rId1"/><sheet name="明细表" sheetId="2" r:id="rId2"/></sheets></workbook>');
zip.file('xl/_rels/workbook.xml.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>');
zip.file('xl/worksheets/sheet1.xml','<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:B1"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>虚构演示</t></is></c><c r="B1"><v>1</v></c></row></sheetData></worksheet>');
zip.file('xl/worksheets/sheet2.xml','<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C9"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>审计原文定位演示</t></is></c></row><row r="7"><c r="B7"><v>123.45</v></c></row><row r="8"><c r="B8"><v>67.89</v></c></row><row r="9"><c r="B9"><v>191.34</v></c></row></sheetData></worksheet>');
// Match ordinary Excel-generated sheets, including explicit default row metrics.
for(const file of ['xl/worksheets/sheet1.xml','xl/worksheets/sheet2.xml'])zip.file(file,(await zip.file(file).async('string')).replace('<sheetData>','<sheetFormatPr defaultRowHeight="15" defaultColWidth="10"/><sheetData>'));
const bytes={pdf:pdfFixture().toString('base64'),excel:(await zip.generateAsync({type:'nodebuffer'})).toString('base64'),image:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4b6z0HwAF3QJU8U6h1gAAAABJRU5ErkJggg=='};
const nativePrimitives=JSON.stringify(join(nativeRoot,'packages/client/ui-primitives/src/index.ts').replace(/\\/g,'/'));
const entry=`import React from 'react';import * as ReactDOM from 'react-dom';import {createRoot} from 'react-dom/client';
import {Modal,Button,ZoomControls,DOCUMENT_ZOOM} from ${nativePrimitives};
import {createEvidencePreview} from ${JSON.stringify(join(root,'src/client/evidence-preview.js').replace(/\\/g,'/'))};
const primitives={Modal,Button,ZoomControls,DOCUMENT_ZOOM},modules=new Map();
window.__ModuleLoader__={load:definition=>modules.set(definition.id,definition.factory)};
${registration}
${cssDeclaration}
const styles=document.createElement('style');styles.textContent=__AUDIT_WORD_CSS__;document.head.append(styles);
const native=modules.get('@dsh-audit/evidence-renderers')(name=>name==='react'?React:name==='react-dom'?ReactDOM:primitives);
const h=React.createElement,fixtures=${JSON.stringify(bytes)},reads=[],conversions=[],references=[],errors=[],workers=new Set(),urls=new Set();
const BrowserWorker=window.Worker;window.Worker=class extends BrowserWorker{constructor(...args){super(...args);workers.add(this);}terminate(){workers.delete(this);return super.terminate();}};
const makeURL=URL.createObjectURL.bind(URL),revokeURL=URL.revokeObjectURL.bind(URL);URL.createObjectURL=value=>{const url=makeURL(value);urls.add(url);return url;};URL.revokeObjectURL=url=>{urls.delete(url);revokeURL(url);};
window.addEventListener('error',event=>errors.push(event.message));window.addEventListener('unhandledrejection',event=>errors.push(String(event.reason)));
const decode=type=>Uint8Array.from(atob(fixtures[type]),character=>character.charCodeAt(0));
const registered=new Map(),disposers=[];
const ctx={remote:{workspaceFiles:{readBytes:async(session,path,options,signal)=>{reads.push({session,path});signal.throwIfAborted();return {ok:true,value:{data:decode(/xlsx$/.test(path)?'excel':/png$/.test(path)?'image':'pdf'),version:'fixture-v1',absolutePath:path}};},read:async(session,path,options,signal)=>{signal.throwIfAborted();return {ok:true,value:{text:'真实组件使用虚构文本进行展示测试',offset:options.offset,lines:1,eof:true}};}},officeToPdf:{render:async(session,path,priority,signal)=>{conversions.push({session,path,priority});signal.throwIfAborted();return {ok:true,value:{data:decode('pdf'),version:'fixture-v1',missingFonts:[]}};}}},sessions:{retain(id){const reference={id,ready:Promise.resolve(),released:false,release(){this.released=true;}};references.push(reference);return reference;}},slots:{inject(_name,work){return work();},register(spec,component){registered.set(spec.name,component);return()=>registered.delete(spec.name);}},effect(work){const dispose=work();if(dispose)disposers.push(dispose);}};
const kit=createEvidencePreview(React,{ctx,Modal,nativeRequire:()=>native,api:async(action,payload,signal)=>{conversions.push({action,...payload});signal.throwIfAborted();return {path:'converted.png',page:payload.page,pageCount:5};}});kit.register();
const SessionProvider=({children})=>children,root=createRoot(document.getElementById('root'));
const renderSlot=(name,owner)=>h(registered.get(name),owner);
const choices={pdf:{path:'source.pdf',position:{page:3},locator:'第3页'},excel:{path:'book.xlsx',position:{sheet:'明细表',range:'B7:B9'},locator:'明细表 B7:B9'},ofd:{path:'original.ofd',position:{page:4},locator:'第4页'},word:{path:'contract.docx',position:{page:2},locator:'原件第2页'}};
function close(){root.render(null);}
function open(kind){root.render(h(kit.EvidencePreviewModal,{evidence:choices[kind],sessionId:'synthetic-session',itemTitle:'虚构资料 · 官方组件验证',SessionProvider,renderSlot,onClose:close}));}
window.auditEvidenceFixture={open,close,state:()=>({reads,conversions,liveWorkers:workers.size,liveUrls:urls.size,releasedReferences:references.filter(reference=>reference.released).length,errors})};
for(const button of document.querySelectorAll('[data-case]'))button.addEventListener('click',()=>open(button.dataset.case));
open(new URLSearchParams(location.search).get('case')||'pdf');
window.addEventListener('beforeunload',()=>{root.unmount();for(const dispose of disposers.reverse())dispose();});`;
await mkdir(output,{recursive:true});
const result=await build({absWorkingDir:root,stdin:{contents:entry,resolveDir:root,sourcefile:'audit-evidence-browser-fixture.js',loader:'js'},outfile:join(output,'fixture.js'),bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},loader:{'.svg':'dataurl','.png':'dataurl','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'},plugins:[{name:'fixture-react',setup(builder){builder.onResolve({filter:/^(?:react|react-dom)(?:\/.*)?$/},args=>({path:require.resolve(args.path)}));}}]});
for(const file of result.outputFiles)await writeFile(file.path,file.contents);
await writeFile(join(output,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>审计原文预览组件验证</title><link rel="stylesheet" href="fixture.css"><style>html,body{height:100%;margin:0;font-family:system-ui;background:#eee;--dsw-alias-bg-layer-2:#fff;--dsw-alias-label-primary:#111;--dsw-alias-label-secondary:#555;--dsw-alias-label-tertiary:#777;--dsw-alias-border-l3:#ddd;--dsw-alias-border-l2:#ddd;--dsw-alias-settings-card-fill:#fff;--dsw-alias-state-error-primary:#b22}nav{padding:12px;display:flex;gap:8px}</style><nav><button data-case="pdf">PDF</button><button data-case="excel">Excel</button><button data-case="ofd">OFD页图</button><button data-case="word">Word转换结果</button></nav><div id="root"></div><script src="fixture.js"></script></html>');
const report={output,entry:join(output,'index.html'),clientSha256:createHash('sha256').update(client).digest('hex'),actualOfficial:['Modal','PdfBody','ZoomViewport','parseExcel','Workbook'],doubles:['Session references','workspaceFiles Remote','Office Remote','OFD conversion'],modelRequests:0};
await writeFile(join(output,'fixture.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
