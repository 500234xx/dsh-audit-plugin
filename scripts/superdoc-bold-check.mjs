// Real browser/editor regression; synthetic DOCX only, no audit API or model.
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import JSZip from 'jszip';
import {DOMParser,XMLSerializer} from '@xmldom/xmldom';
const root=fileURLToPath(new URL('..',import.meta.url));
const harness=process.env.AUDIT_BROWSER_HARNESS;
if(!harness)throw Error('Set AUDIT_BROWSER_HARNESS to an existing @playwright/test installation root');
const {chromium}=createRequire(join(resolve(harness),'package.json'))('@playwright/test');
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const parse=s=>new DOMParser().parseFromString(s,'application/xml');
const elems=(n,name)=>Array.from(n.childNodes).filter(x=>x.namespaceURI===ns&&x.localName===name);
const txt=d=>Array.from(d.getElementsByTagNameNS(ns,'t')).map(x=>x.textContent).join('');
const marker=' QA-B-1005',original='原始事项';
async function fixture(inherited){
 const z=await JSZip.loadAsync(await readFile(join(root,'assets/templates/record.docx')));
 const d=parse(await z.file('word/document.xml').async('string'));
 const table=d.getElementsByTagNameNS(ns,'tbl')[0],row=elems(table,'tr')[2],cell=elems(row,'tc')[1];
 for(const n of [...elems(cell,'p')])cell.removeChild(n);
 const p=d.createElementNS(ns,'w:p'),pr=d.createElementNS(ns,'w:pPr'),ps=d.createElementNS(ns,'w:pStyle');
 ps.setAttributeNS(ns,'w:val',inherited?'QAInheritedBold':'QANormal');pr.appendChild(ps);p.appendChild(pr);
 const r=d.createElementNS(ns,'w:r'),rp=d.createElementNS(ns,'w:rPr'),b=d.createElementNS(ns,'w:b'),t=d.createElementNS(ns,'w:t');
 b.setAttributeNS(ns,'w:val','0');rp.appendChild(b);r.appendChild(rp);t.textContent=original+marker;r.appendChild(t);p.appendChild(r);cell.appendChild(p);
 z.file('word/document.xml',new XMLSerializer().serializeToString(d));
 const styles=parse(await z.file('word/styles.xml').async('string'));
 for(const [id,bold]of [['QANormal',false],['QAInheritedBold',true]]){
  const s=styles.createElementNS(ns,'w:style');s.setAttributeNS(ns,'w:type','paragraph');s.setAttributeNS(ns,'w:styleId',id);
  const props=styles.createElementNS(ns,'w:rPr'),boldNode=styles.createElementNS(ns,'w:b');boldNode.setAttributeNS(ns,'w:val',bold?'1':'0');props.appendChild(boldNode);s.appendChild(props);styles.documentElement.appendChild(s);
 }
 z.file('word/styles.xml',new XMLSerializer().serializeToString(styles));
 return {bytes:await z.generateAsync({type:'uint8array'}),text:txt(d),tables:d.getElementsByTagNameNS(ns,'tbl').length};
}
async function exported(bytes,inherited){
 const z=await JSZip.loadAsync(bytes),d=parse(await z.file('word/document.xml').async('string'));
 const row=elems(d.getElementsByTagNameNS(ns,'tbl')[0],'tr')[2],cell=elems(row,'tc')[1];
 const chars=[];
 for(const r of Array.from(cell.getElementsByTagNameNS(ns,'r'))){
  const b=r.getElementsByTagNameNS(ns,'b')[0],active=b?!['0','false','off'].includes(b.getAttributeNS(ns,'val')):inherited;
  for(const c of txt(r))chars.push({c,bold:active});
 }
 return {text:txt(d),tables:d.getElementsByTagNameNS(ns,'tbl').length,originalNonBold:chars.slice(0,original.length).every(c=>!c.bold),markerBold:chars.slice(original.length).every(c=>c.bold),markerNonBold:chars.slice(original.length).every(c=>!c.bold),cellText:chars.map(c=>c.c).join('')};
}
const temp=await mkdtemp(join(tmpdir(),'audit-superdoc-bold-'));
const bundle=await build({absWorkingDir:root,stdin:{contents:"import {SuperDoc} from 'superdoc'; import 'superdoc/style.css'; window.SuperDoc=SuperDoc;",resolveDir:root,sourcefile:'bold-probe.js'},bundle:true,write:false,outfile:join(temp,'probe.js'),format:'iife',platform:'browser',target:'chrome120',loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl','.svg':'dataurl','.png':'dataurl'},define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch({headless:true,...(process.env.AUDIT_CHROME?{executablePath:process.env.AUDIT_CHROME}:{})});
const cases=[];let failed=0;
try{
 for(const inherited of [false,true]){
  const f=await fixture(inherited),page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error('browser error:',e.message);});
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.hostname!=='audit-bold.invalid')return route.abort();
   const asset=bundle.outputFiles.find(x=>x.path.endsWith(u.pathname));
   if(asset)return route.fulfill({body:Buffer.from(asset.contents),contentType:u.pathname.endsWith('.css')?'text/css':'application/javascript'});
   if(u.pathname!=='/')return route.abort();
   return route.fulfill({contentType:'text/html',body:'<html><head><link rel="stylesheet" href="/probe.css"></head><body><div id="toolbar"></div><div id="editor"></div><script src="/probe.js"></script></body></html>'});
  });
  await page.goto('https://audit-bold.invalid/');
  console.error('mount synthetic case',inherited?'inherited bold':'normal style');
  await page.evaluate(async bytes=>{
   await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Synthetic editor ready timeout')),30000);window.sd=new window.SuperDoc({selector:'#editor',toolbar:'#toolbar',document:new File([new Uint8Array(bytes)],'synthetic.docx',{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),documentMode:'editing',telemetry:{enabled:false},onReady:()=>{clearTimeout(timeout);resolve();},onException:reject});});
  },Array.from(f.bytes));
  await page.locator('[contenteditable="true"]').first().focus();
  await page.waitForFunction(()=>window.sd.activeEditor?.state.doc.textContent.includes('原始事项 QA-B-1005')).catch(async error=>{console.error(await page.evaluate(()=>({activeText:window.sd.activeEditor?.state.doc.textContent?.slice(0,100),editable:Array.from(document.querySelectorAll('[contenteditable="true"]')).map(n=>n.textContent?.slice(0,100))})));throw error;});
  await page.evaluate(()=>{
   const ed=window.sd.activeEditor;let pos;
   ed.state.doc.descendants((n,p)=>{if(n.isText&&n.text.includes('原始事项 QA-B-1005'))pos=p+n.text.indexOf('原始事项 QA-B-1005');});
   if(pos==null)throw Error('Synthetic target missing: '+ed.state.doc.textContent.slice(0,200));
   ed.commands.setTextSelection({from:pos+'原始事项'.length,to:pos+'原始事项 QA-B-1005'.length});
   if(ed.state.doc.textBetween(ed.state.selection.from,ed.state.selection.to)!==' QA-B-1005')throw Error('Synthetic marker selection mismatch '+JSON.stringify({pos,from:ed.state.selection.from,to:ed.state.selection.to,text:ed.state.doc.textBetween(ed.state.selection.from,ed.state.selection.to),expected:ed.state.doc.textBetween(pos+'原始事项'.length,pos+'原始事项 QA-B-1005'.length)}));
  });
  await page.waitForTimeout(100);
  const state=()=>page.evaluate(()=>Boolean(window.sd.toolbar.snapshot.commands.bold.active));
  const before=await state();
  const toggle=()=>page.evaluate(()=>window.sd.activeEditor.commands.toggleBold());
  const capture=()=>page.evaluate(async()=>Array.from(new Uint8Array(await (await window.sd.export({exportType:['docx'],triggerDownload:false,isFinalDoc:false,commentsType:'external'})).arrayBuffer())));
  const firstCommand=await toggle();await page.waitForTimeout(100);const afterFirst=await state(),first=await exported(new Uint8Array(await capture()),inherited);
  const secondCommand=await toggle();await page.waitForTimeout(100);const afterSecond=await state(),second=await exported(new Uint8Array(await capture()),inherited);
  const result={inherited,before,afterFirst,afterSecond,firstCommand,secondCommand,first,second,pageErrors:errors.length};
  try{
   assert.equal(before,false,'explicit negation must not activate toolbar');
   assert.equal(firstCommand,true);assert.equal(afterFirst,true,'one toggle activates toolbar');assert.equal(first.markerBold,true,'one toggle exports effective bold');
   assert.equal(secondCommand,true);assert.equal(afterSecond,false);assert.equal(second.markerNonBold,true,'second toggle removes effective bold');
   for(const d of [first,second]){assert.equal(d.originalNonBold,true);assert.equal(d.cellText,original+marker);assert.equal(d.text,f.text,'all existing text retained');assert.equal(d.tables,f.tables,'tables retained');}
   assert.deepEqual(errors,[]);result.pass=true;
  }catch(e){failed++;result.pass=false;result.error=e.message;}
  delete result.first.text;delete result.second.text;delete result.first.cellText;delete result.second.cellText;
  cases.push(result);await page.close();
 }
}finally{await browser.close();await rm(temp,{recursive:true,force:true});}
console.log(JSON.stringify({pass:failed===0,cases,failed},null,2));process.exitCode=failed?1:0;
