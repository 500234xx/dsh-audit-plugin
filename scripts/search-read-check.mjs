import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runtimePaths} from '../lib/io/process.js';
import {loadCompiledAuditDesktop} from './compiled-plugin-fixture.mjs';
import {DocumentReader} from '../lib/io/reader.js';
const {AuditDesktop}=await loadCompiledAuditDesktop();
import {RunStore} from '../lib/core/runs.js';
import {References} from '../lib/core/references.js';
import {AuditService} from '../lib/core/service.js';
function pdfFixture(pages){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 const refs=[];for(const text of pages){const page=objects.length+1,stream=page+1;refs.push(`${page} 0 R`);objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 3 0 R >> >> /Contents ${stream} 0 R >>`);const content=`BT /F1 12 Tf 20 350 Td (${text.replaceAll('\\','\\\\').replaceAll('(','\\(').replaceAll(')','\\)')}) Tj ET`;objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);}
 objects[1]=`<< /Type /Pages /Count ${refs.length} /Kids [${refs.join(' ')}] >>`;
 let out='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
 const xref=Buffer.byteLength(out);out+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(x=>`${String(x).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;return Buffer.from(out);
}
function greekPdfFixture(){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>','<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Neutral /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>'];
 const cmap='/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Neutral def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <039F> <42> <03A3> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end';
 const content='BT /F1 12 Tf 20 350 Td <4142> Tj ET';
 objects.push(`<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`,`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
 let out='%PDF-1.4\n';const offsets=[];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${o}\nendobj\n`;});const at=Buffer.byteLength(out);out+=`xref\n0 8\n0000000000 65535 f \n`+offsets.map(x=>`${String(x).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;return Buffer.from(out);
}
if(!process.argv[2])throw new Error('usage: node scripts/search-read-check.mjs <actual-private-runtime-root>');
const bundledRuntime=runtimePaths(resolve(process.argv[2]));
const root=await mkdtemp(join(tmpdir(),'audit-search-check-'));let passed=0,failed=0;
async function check(name,work){if(process.env.AUDIT_SEARCH_CHECK && name!==process.env.AUDIT_SEARCH_CHECK)return;try{await work();passed++;console.log('PASS '+name);}catch(error){failed++;console.error('FAIL '+name+': '+error.message);}}
try{
 const path=join(root,'neutral.pdf');await writeFile(path,pdfFixture(['introductory page','find-me first statement','','find- me second statement']));
 const reader=new DocumentReader(bundledRuntime);
 await check('actual Greek PDF query and raw use the same character normalization',async()=>{const p=join(root,'neutral-greek.pdf');await writeFile(p,greekPdfFixture());const original=await reader.read(root,p);assert.ok(original.text.replace(/\s/gu,'').includes('ΟΣ'),JSON.stringify(original.text));for(const query of ['ΟΣ','ος']){const located=await reader.read(root,p,{query});assert.equal(located.matches.length,1);assert.ok(located.matches[0].snippet.replace(/\s/gu,'').includes('ΟΣ'));}});
 await check('query searches a bounded first page range, not default first-page read',async()=>{const r=await reader.read(root,path,{query:'find-me',length:2});assert.equal(r.searchOnly,true);assert.deepEqual(r.matches.map(m=>m.page),[2]);assert.equal(r.nextOffset,2);assert.deepEqual(r.scannedRange,{from:1,to:2});assert.equal(r.rangeFinished,false);assert.equal(r.text,undefined);});
 await check('nextOffset searches only later pages and reports empty native text separately',async()=>{const r=await reader.read(root,path,{query:'find-me',offset:2,length:2});assert.deepEqual(r.matches.map(m=>m.page),[4]);assert.ok(r.matches[0].snippet.includes('find- me'),'定位忽略空白，片段不得改造成统一字串');assert.deepEqual(r.emptyTextPages,[3]);assert.deepEqual(r.scannedRange,{from:3,to:4});assert.equal(r.nextOffset,null);assert.equal(r.rangeFinished,true);assert.equal(r.wholeFileSearched,false);});
 await check('zero match is only a query result, never a material absence',async()=>{const r=await reader.read(root,path,{query:'no-such-token',length:4});assert.deepEqual(r.matches,[]);assert.equal(r.wholeFileSearched,true);assert.ok(r.note.includes('不等于资料缺失'));});
 await check('zero-match partial range advances nextOffset through a short final batch without gaps',async()=>{let offset=0;const ranges=[];do{const r=await reader.read(root,path,{query:'no-such-token',offset,length:3});assert.deepEqual(r.matches,[]);ranges.push(r.scannedRange);if(r.nextOffset!==null)assert.ok(r.nextOffset>offset);offset=r.nextOffset;}while(offset!==null);assert.deepEqual(ranges,[{from:1,to:3},{from:4,to:4}]);});
 await check('page selects the starting physical page for a query range',async()=>{const r=await reader.read(root,path,{query:'find-me',page:4,length:1});assert.deepEqual(r.matches.map(m=>m.page),[4]);assert.deepEqual(r.searchRange,{from:4,to:4});assert.equal(r.wholeFileSearched,false);});
 await check('normal page read still returns strict original text, without search markers',async()=>{const r=await reader.read(root,path,{page:2});assert.ok(r.text.includes('find-me first statement'));assert.equal(r.searchOnly,undefined);assert.equal(r.page,2);});
 await check('image mode ignores query and keeps the normal page renderer',async()=>{const r=await reader.read(root,path,{query:'find-me',mode:'image',page:2});assert.equal(r.page,2);assert.equal(r.searchOnly,undefined);assert.ok(r.imagePath.endsWith('.png'));});
 await check('already aborted search stops before reading',async()=>{const controller=new AbortController();controller.abort();await assert.rejects(reader.read(root,path,{query:'find-me'},controller.signal),e=>e.name==='AbortError');});
 await check('abort during actual PDF loading cancels query rather than returning partial matches',async()=>{const controller=new AbortController(),add=controller.signal.addEventListener.bind(controller.signal);let subscribed=false;controller.signal.addEventListener=(...args)=>{add(...args);subscribed=true;queueMicrotask(()=>controller.abort());};await assert.rejects(reader.read(root,path,{query:'find-me'},controller.signal),e=>e.name==='AbortError');assert.equal(subscribed,true);});
 const workspace=join(root,'workspace');await mkdir(workspace);
 const refs=new References(fileURLToPath(new URL('../assets/reference/',import.meta.url)),join(root,'refs'));await refs.load();
 const runs=new RunStore(root);await runs.load();const ctx={sessionId:'search-receipt',workspace};await runs.ensure(ctx,'通用定位测试',refs.snapshot());
 const input=await runs.importFile(ctx,path,'neutral.pdf');const service=new AuditService(root,refs,runs);
 await service.begin(ctx,{project:{name:'通用定位测试'},items:[{id:'1',title:'原件核查',source:'测试表!A2'}]});
 const auditRuntime={runs,reader,sourceSnapshot:async()=>input.path,reportError:async()=>{},ensureRun:()=>runs.read(ctx.sessionId)};
 auditRuntime.list=AuditDesktop.prototype.list;
 auditRuntime.read=AuditDesktop.prototype.read;auditRuntime.checkMaterials=AuditDesktop.prototype.checkMaterials;
 const located=await auditRuntime.read(ctx,input.path,{query:'find-me',length:2});
 await check('actual search capture stores scanned range and actual batch pages including default length',async()=>{const r=(await runs.read(ctx.sessionId)).reads.find(r=>r.id===located.receiptId);assert.deepEqual(r.scannedRange,{from:1,to:2});assert.deepEqual(r.searchRange,{from:1,to:4});assert.deepEqual(r.emptyTextPages,[]);assert.equal(r.rangeFinished,false);assert.equal(r.wholeFileSearched,false);assert.equal(r.length,2);const d=await auditRuntime.read(ctx,input.path,{query:'find-me'});const dr=(await runs.read(ctx.sessionId)).reads.find(r=>r.id===d.receiptId);assert.equal(dr.length,4);assert.deepEqual(dr.scannedRange,{from:1,to:4});assert.equal(dr.rangeFinished,true);assert.equal(dr.wholeFileSearched,true);assert.deepEqual(dr.emptyTextPages,[3]);});
 const evidence=e=>({path:input.path,locator:'物理第2页',position:{page:2},support:'通用原文事实',...e});
 const record=e=>({itemId:'1',outcome:'no_issue',body:'通用核查',evidence:[evidence(e)],findings:[]});
 await check('actual capture preserves located matches but cannot admit them as text evidence',async()=>{const receipt=(await runs.read(ctx.sessionId)).reads.find(r=>r.id===located.receiptId);assert.equal(receipt.searchOnly,true);assert.equal(receipt.state,'located');assert.equal(receipt.contentCaptured,true);assert.deepEqual(receipt.matches,located.matches);await assert.rejects(service.writeRecord(ctx,record({receiptId:receipt.id,origin:'text',quote:located.matches[0].snippet})),e=>e.code==='EVIDENCE_SOURCE_MISMATCH');assert.equal((await service.get(ctx.sessionId)).records.length,0);});
 await check('located receipt cannot admit fabricated visual observation',async()=>{await assert.rejects(service.writeRecord(ctx,record({receiptId:located.receiptId,origin:'visual',observation:'未实际视觉读取'})),e=>e.code==='EVIDENCE_VISUAL_NOT_READ');});
 await check('checkMaterials keeps search-only files as unread candidates',async()=>{const summary=await auditRuntime.checkMaterials(ctx);assert.equal(summary.unreadTotal,1);assert.equal(summary.unreadCandidates.length,1);assert.equal(summary.files[0].readCount,0);});
 await check('ordinary read after locating supplies a strict source receipt',async()=>{const r=await auditRuntime.read(ctx,input.path,{page:2});const saved=await service.writeRecord(ctx,record({receiptId:r.receiptId,origin:'text',quote:r.text.trim()}));assert.equal(saved.evidence[0].receiptId,r.receiptId);const summary=await auditRuntime.checkMaterials(ctx);assert.equal(summary.unreadTotal,0);});
 await reader.dispose();
}finally{await rm(root,{recursive:true,force:true});}
console.log(`search-read-check: ${passed} passed, ${failed} failed`);if(failed)process.exitCode=1;
