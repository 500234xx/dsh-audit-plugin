import assert from 'node:assert/strict';
import {readFile,access,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import JSZip from 'jszip';
import {runtimePaths} from '../lib/io/process.js';
import {createHash} from 'node:crypto';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {DocumentReader} from '../lib/io/reader.js';
if(!process.argv[2])throw new Error('usage: node scripts/ofd-search-check.mjs <actual-private-runtime-root>');
const runtime=runtimePaths(resolve(process.argv[2]));
const root=await mkdtemp(join(tmpdir(),'audit-ofd-search-')),path=join(root,'native-text-fixture.ofd');
const zip=new JSZip(),ns='http://www.ofdspec.org/2016';
zip.file('OFD.xml',`<ofd:OFD xmlns:ofd="${ns}" Version="1.0" DocType="OFD"><ofd:DocBody><ofd:DocInfo><ofd:DocID>generic-native-search-fixture</ofd:DocID></ofd:DocInfo><ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot></ofd:DocBody></ofd:OFD>`);
const pages=Array.from({length:4},(_,i)=>`<ofd:Page ID="${i+1}" BaseLoc="Pages/Page_${i+1}/Content.xml"/>`).join('');
zip.file('Doc_0/Document.xml',`<ofd:Document xmlns:ofd="${ns}"><ofd:CommonData><ofd:MaxUnitID>50</ofd:MaxUnitID><ofd:PageArea><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:PageArea></ofd:CommonData><ofd:Pages>${pages}</ofd:Pages></ofd:Document>`);
for(const [i,text] of ['intro ΟΣ','generic find-me first','\u00a0\ufeff','generic find- me second'].entries()){
 const page=i+1,obj=`<ofd:TextObject ID="${page+10}" Font="40" Size="4" Boundary="10 10 180 20"><ofd:TextCode X="0" Y="4">${text}</ofd:TextCode></ofd:TextObject>`;
 zip.file(`Doc_0/Pages/Page_${page}/Content.xml`,`<ofd:Page xmlns:ofd="${ns}"><ofd:Content><ofd:Layer ID="${page+20}">${obj}</ofd:Layer></ofd:Content></ofd:Page>`);
}
await writeFile(path,await zip.generateAsync({type:'nodebuffer'}));
const reader=new DocumentReader(runtime);
const hash=async()=>createHash('sha256').update(await readFile(path)).digest('hex'),before=await hash();
let passed=0,failed=0;
async function check(name,work){if(process.env.AUDIT_SEARCH_CHECK && name!==process.env.AUDIT_SEARCH_CHECK)return;try{await work();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.message);}}
try{
 await check('actual OFDRW uppercase and final-sigma query locate unchanged original',async()=>{for(const query of ['ΟΣ','ος']){const r=await reader.read(root,path,{query,length:1});assert.deepEqual(r.matches.map(x=>x.page),[1]);assert.ok(r.matches[0].snippet.includes('ΟΣ'));}});
 await check('actual OFDRW bounded first batch returns physical hit without evidence text',async()=>{const r=await reader.read(root,path,{query:'find-me',length:2});assert.equal(r.searchOnly,true);assert.deepEqual(r.matches.map(x=>x.page),[2]);assert.equal(r.nextOffset,2);assert.equal(r.text,undefined);assert.equal(r.imagePath,undefined);assert.deepEqual(r.scannedRange,{from:1,to:2});});
 await check('actual OFDRW later batch preserves original whitespace and empty page',async()=>{const r=await reader.read(root,path,{query:'find-me',offset:2,length:2});assert.deepEqual(r.matches.map(x=>x.page),[4]);assert.equal(r.matches[0].snippet,'generic find- me second');assert.deepEqual(r.emptyTextPages,[3]);assert.equal(r.nextOffset,null);assert.equal(r.rangeFinished,true);assert.equal(r.wholeFileSearched,false);});
 await check('actual OFDRW zero-match partial batch advances without absence claim',async()=>{const r=await reader.read(root,path,{query:'not-present',length:3});assert.deepEqual(r.matches,[]);assert.equal(r.nextOffset,3);assert.equal(r.rangeFinished,false);assert.ok(r.note.includes('不等于资料缺失'));});
 await check('actual OFD process path honours pre-aborted signal',async()=>{const controller=new AbortController();controller.abort();await assert.rejects(reader.read(root,path,{query:'find-me'},controller.signal),e=>e.name==='AbortError');});
 await check('actual SearchMain after-spawn cancellation ends Java and cleans scratch',async()=>{
  const original=childProcess.spawn,controller=new AbortController();let child,work,close,timer;
  childProcess.spawn=(binary,args,options)=>{const result=original(binary,args,options);if(args.includes('cn.dsh.audit.ofd.SearchMain')){child=result;work=options.cwd;close=new Promise(resolve=>result.once('close',(code,signal)=>resolve({code,signal})));result.once('spawn',()=>{timer=setTimeout(()=>controller.abort(),20);});}return result;};syncBuiltinESMExports();
  try{await assert.rejects(reader.read(root,path,{query:'find-me'},controller.signal),e=>e.code==='CANCELLED');assert.ok(child?.pid);const outcome=await Promise.race([close,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Java did not close within 2 seconds')),2000).unref())]);assert.notEqual(outcome.code,0);assert.throws(()=>process.kill(child.pid,0),e=>e.code==='ESRCH');await assert.rejects(access(work),e=>e.code==='ENOENT');console.log('inflight Java '+JSON.stringify({signal:outcome.signal,closed:true,scratchRemoved:true}));}finally{clearTimeout(timer);childProcess.spawn=original;syncBuiltinESMExports();}
 });
 await check('native OFD original fixture is unchanged',async()=>assert.equal(await hash(),before));
}finally{await reader.dispose();await rm(root,{recursive:true,force:true});}
console.log(`ofd-search-check: ${passed} passed, ${failed} failed`);if(failed)process.exitCode=1;
