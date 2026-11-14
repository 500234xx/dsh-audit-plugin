import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,extname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const sourceRoot=process.env.AUDIT_QA_SOURCE_ROOT||fileURLToPath(new URL('..',import.meta.url));
registerHooks({resolve(specifier,context,next){
 if(specifier.endsWith('.js')&&context.parentURL?.includes('/src/')){
  const path=fileURLToPath(new URL(specifier,context.parentURL)).replace(/\.js$/,'.ts');
  if(existsSync(path))return next(pathToFileURL(path).href,context);
 }
 return next(specifier,context);
}});
const {RunStore}=await import(pathToFileURL(join(sourceRoot,'src/core/runs.ts')).href);
const util=await import(pathToFileURL(join(sourceRoot,'src/core/util.ts')).href);
const time=n=>new Date(Date.UTC(2026,9,6,0,0,n)).toISOString();
const call=(seq,id,path)=>({type:'tool/call',seq,time:time(seq),data:{callId:id,name:'read_image',arguments:JSON.stringify({file_path:path})}});
const result=(seq,id,isError=false,error)=>({type:'tool/result',seq,time:time(seq),data:{message:{source:{kind:'tool',callId:id},isError,content:[{type:'image',attachment:{id:'fixture-image'}}]},...(error===undefined?{}:{error})}});
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),'audit-native-visual-'));
 try{
  const workspace=join(root,'project');await mkdir(workspace);const store=new RunStore(join(root,'data'));
  const ctx={sessionId:'visual-test',workspace};const run=await store.ensure(ctx);
  const source=join(run.inputDirectory,'report.pdf');await writeFile(source,'fixture source');
  const p=relative(run.workspace,source),image1=join(root,'old-page1.png'),image2=join(root,'page2.png'),newImage1=join(root,'new-page1.png');
  await store.recordRead(ctx.sessionId,{path:p,page:1,imagePath:image1,operation:'audit_read',state:'rendered'});
  await store.recordRead(ctx.sessionId,{path:p,page:2,imagePath:image2,operation:'audit_read',state:'rendered'});
  await store.recordRead(ctx.sessionId,{path:p,page:1,imagePath:newImage1,operation:'audit_read',state:'rendered'});
  const old=await store.recordError(ctx.sessionId,{operation:'audit_record',code:'SOURCE_MISMATCH',itemId:'1',message:'existing error'});
  await fn({store,ctx,run,p,image1,image2,newImage1,old,root});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('native failure is recorded against original source/page with call provenance, preserving legacy errors',()=>fixture(async f=>{
 assert.equal(typeof f.store.reconcileVisualErrors,'function','RunStore must reconcile native visual failures');
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'bad',f.image1),result(2,'bad',true)]);
 assert.deepEqual(r.errors.find(e=>e.id===f.old.id),f.old);
 const e=r.errors.find(e=>e.operation==='read_image');assert.equal(e.path,f.p);assert.equal(e.page,1);assert.equal(e.native.callId,'bad');assert.equal(e.native.resultSeq,2);assert.equal(e.createdAt,time(2));assert.equal(e.resolved,false);assert.match(e.message,/临时页图读取失败/);assert.doesNotMatch(e.message,/损坏|缺失|未提供/);
}));
test('same source/page success with regenerated cache resolves, repeated replay changes no bytes or timestamps',()=>fixture(async f=>{
 const events=[call(1,'bad',f.image1),result(2,'bad',true),call(3,'good',f.newImage1),result(4,'good')];
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,events);const e=r.errors.find(e=>e.operation==='read_image');
 assert.equal(e.resolved,true);assert.equal(e.resolvedAt,time(4));assert.equal(e.updatedAt,time(4));assert.equal(e.native.recoveredCallId,'good');
 const path=join(f.run.directory,'run.json'),before=await readFile(path);await f.store.reconcileVisualErrors(f.ctx.sessionId,events);assert.deepEqual(await readFile(path),before);
 const later=await f.store.reconcileVisualErrors(f.ctx.sessionId,[...events,call(5,'later-good',f.newImage1),result(6,'later-good')]);
 assert.equal(later.errors.find(e=>e.operation==='read_image').resolvedAt,time(4),'first successful recovery remains the historical resolution');
 assert.deepEqual(await readFile(path),before);
}));
test('another page, text receipt and generated page do not resolve a visual failure',()=>fixture(async f=>{
 await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'bad',f.image1),result(2,'bad',true)]);
 await f.store.recordRead(f.ctx.sessionId,{path:f.p,page:1,operation:'audit_read',state:'textread'});
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'bad',f.image1),result(2,'bad',true),call(3,'other-page',f.image2),result(4,'other-page')]);
 assert.equal(r.errors.find(e=>e.operation==='read_image').resolved,false);
}));
test('workspace-relative image arguments record and recover the exact source/page',()=>fixture(async f=>{
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'relative-bad',relative(f.run.workspace,f.image1)),result(2,'relative-bad',true),call(3,'relative-good',relative(f.run.workspace,f.newImage1)),result(4,'relative-good')]);
 const e=r.errors.find(e=>e.native?.callId==='relative-bad');assert.ok(e);assert.equal(e.path,f.p);assert.equal(e.page,1);assert.equal(e.resolved,true);
}));
test('successful result requires an actual native image content block to recover',()=>fixture(async f=>{
 const events=[call(1,'bad',f.image1),result(2,'bad',true)];
 for(const [index,content] of [undefined,{},[],[{type:'text',text:'not an image'}]].entries()){
  const id='malformed-'+index,seq=3+index*2,success=result(seq+1,id);success.data.message.content=content;
  events.push(call(seq,id,f.newImage1),success);
 }
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,events);assert.equal(r.errors.find(e=>e.native?.callId==='bad').resolved,false);
}));
test('Windows source casing differs across image cache receipts but same-page recovery succeeds',{skip:process.platform!=='win32'},()=>fixture(async f=>{
 await f.store.recordRead(f.ctx.sessionId,{path:f.p.toUpperCase(),page:1,imagePath:f.newImage1.toUpperCase(),operation:'audit_read',state:'rendered'});
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'case-bad',f.image1),result(2,'case-bad',true),call(3,'case-good',f.newImage1.toUpperCase()),result(4,'case-good')]);
 assert.equal(r.errors.find(e=>e.native?.callId==='case-bad').resolved,true);
}));
test('seq order controls recovery; older success cannot resolve later failure and calls remain independent',()=>fixture(async f=>{
 const events=[call(1,'first',f.image1),result(2,'first',true),call(3,'ok',f.newImage1),result(4,'ok'),call(5,'later',f.image1),result(6,'later',true),call(7,'page2',f.image2),result(8,'page2',true)];
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,events.reverse());const errors=r.errors.filter(e=>e.operation==='read_image');
 assert.equal(errors.length,3);assert.equal(errors.find(e=>e.native.callId==='first').resolved,true);assert.equal(errors.find(e=>e.native.callId==='later').resolved,false);assert.equal(errors.find(e=>e.native.callId==='page2').page,2);
 const before=await readFile(join(f.run.directory,'run.json'));await f.store.reconcileVisualErrors(f.ctx.sessionId,events);assert.deepEqual(await readFile(join(f.run.directory,'run.json')),before);
}));
test('malformed and unrelated calls do not mutate audit data or create absent runs',()=>fixture(async f=>{
 const malformed=call(1,'malformed',f.image1);malformed.data.arguments='{bad';
 const events=[malformed,result(2,'malformed',true),call(3,'outside',join(f.root,'unrelated.png')),result(4,'outside',true),result(5,'missing',true),{...call(6,'wrong-tool',f.image1),data:{name:'audit_read',callId:'wrong-tool'}},result(7,'wrong-tool',true)];
 const before=await readFile(join(f.run.directory,'run.json'));await f.store.reconcileVisualErrors(f.ctx.sessionId,events);assert.deepEqual(await readFile(join(f.run.directory,'run.json')),before);
 assert.equal(await f.store.reconcileVisualErrors('no-audit',events),null);assert.equal(f.store.directory('no-audit'),undefined);
}));
test('structured native error wins over isError false; unknown result shape never establishes recovery',()=>fixture(async f=>{
 const r=await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'bad',f.image1),result(2,'bad',false,{code:'ENOENT',message:'private temporary path'}),call(3,'unknown',f.newImage1),{type:'tool/result',seq:4,time:time(4),data:{callId:'unknown'}}]);
 const e=r.errors.find(e=>e.operation==='read_image');assert.equal(e.resolved,false);assert.equal(e.code,'NATIVE_IMAGE_READ_FAILED');assert.ok(!JSON.stringify(e).includes('private temporary path'));
}));
test('invalid result time/seq/isError and ambiguous image-to-page receipts establish no failure',()=>fixture(async f=>{
 const events=[call(1,'bad-shape',f.image1),{...result(2,'bad-shape',true),time:'invalid'},result(-1,'bad-shape',true),{...result(3,'bad-shape'),data:{message:{source:{kind:'tool',callId:'bad-shape'},isError:'false'}}}];
 const path=join(f.run.directory,'run.json'),before=await readFile(path);
 await f.store.reconcileVisualErrors(f.ctx.sessionId,events);assert.deepEqual(await readFile(path),before);
 await f.store.recordRead(f.ctx.sessionId,{path:f.p,page:2,imagePath:f.image1,operation:'audit_read',state:'rendered'});
 const ambiguous=await readFile(path);await f.store.reconcileVisualErrors(f.ctx.sessionId,[call(1,'ambiguous',f.image1),result(2,'ambiguous',true)]);assert.deepEqual(await readFile(path),ambiguous);
}));
test('existing session/event and GET run reconcile loaded history without activating or creating sessions',()=>fixture(async f=>{
 class Service{constructor(ctx){this.ctx=ctx;}}
 const raw=await readFile(join(sourceRoot,'src/plugin.ts'),'utf8');
 const code=stripTypeScriptTypes(raw,{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');
 const bindings={Service,homedir,join,basename,extname,relative,resolve,fileURLToPath,mkdir,readFile,...util,moduleUrl:pathToFileURL(join(sourceRoot,'src/plugin.ts')).href};
 const AuditDesktop=Function(...Object.keys(bindings),code+'\nreturn AuditDesktop;')(...Object.values(bindings));
 let listener;const events=[call(1,'historical',f.image1),result(2,'historical',true)],session={id:f.ctx.sessionId,header:{cwd:f.run.workspace},snapshotEvents:()=>events};
 const ctx={sessions:{get:id=>id===session.id?session:undefined},on:(name,fn)=>{assert.equal(name,'session/event');listener=fn;},logger:{warn:message=>assert.fail(message)}};
 const runtime=new AuditDesktop(ctx);runtime.runs=f.store;runtime.service={get:async()=>({items:[]})};runtime.checklistsForRun=async()=>({checklists:[],warnings:[]});runtime.registerRunLifecycle();
 const response=await runtime.route(new Request('http://native/api/audit-desktop/data?action=session&session='+session.id));
 assert.equal(response.status,200);assert.equal((await response.json()).run.errors.find(e=>e.operation==='read_image').resolved,false);
 events.push(call(3,'live-success',f.newImage1),result(4,'live-success'));await listener(session,events.at(-1));
 assert.equal((await f.store.read(session.id)).errors.find(e=>e.operation==='read_image').resolved,true);
 const noRun={id:'no-audit',snapshotEvents:()=>events};await listener(noRun,events.at(-1));assert.equal(f.store.directory('no-audit'),undefined);
}));
