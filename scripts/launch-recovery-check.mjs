import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { Context, Service } from '@deepseek-ai/cordis';
const encoded = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
const util = encoded(stripTypeScriptTypes(await readFile(new URL('../src/core/util.ts', import.meta.url), 'utf8'), { mode:'transform' }));
const module = await import(encoded(stripTypeScriptTypes((await readFile(new URL('../src/core/launches.ts', import.meta.url), 'utf8')).replace("'./util.js'",JSON.stringify(util)),{mode:'transform'})));
const utilities = await import(util);
const { LaunchStore, recoverLaunch, requestWasAccepted, declaredChecklistPaths } = module;
const root = await mkdtemp(join(tmpdir(),'audit-launch-check-'));
let passed=0;
async function check(name,run){await run();passed++;console.log('PASS '+name);}
try {
 await check('uncreated launch can revise project and model while preserving request identity and input metadata',async()=>{
  const store=new LaunchStore(join(root,'editable-draft'));
  const first=await store.begin({requestId:'editable',title:'同名项目',target:'new',model:{provider:'a',model:'one'},files:[{name:'事项.xlsx',bytes:1,role:'items'},{name:'资料.zip',bytes:2,role:'materials'}]});
  const updated=await store.revise(first.requestId,first.revision,{title:'另一个名称',target:'new',model:{provider:'b',model:'two',apiKey:'must-not-persist'}});
  assert.equal(updated.title,'另一个名称');assert.equal(updated.requestId,first.requestId);assert.equal(updated.sessionId,first.sessionId);assert.deepEqual(updated.files,first.files);assert.equal(updated.revision,first.revision+1);assert.deepEqual(updated.model,{provider:'b',model:'two'});
  await assert.rejects(store.revise(first.requestId,first.revision,{title:'过期修改',target:'new',model:first.model}),/已更新/);
  const existing=await store.revise(updated.requestId,updated.revision,{title:'已有项目',target:'existing-workspace',workspacePath:join(root,'existing'),model:updated.model});
  assert.equal(existing.target,'existing-workspace');assert.equal(existing.workspacePath,join(root,'existing'));
  await assert.rejects(store.revise(existing.requestId,existing.revision,{title:'不能迁移',target:'new',model:first.model}),/已绑定/);
  assert.deepEqual(await new LaunchStore(join(root,'editable-draft')).read(),existing);
 });
 await check('prepared uploaded or accepted launches reject reassignment without changing stored state',async()=>{
  for(const patch of [{prepared:true},{workspaceId:'native-ws'},{sent:true},{files:[{name:'事项.xlsx',bytes:1,role:'items',receiptId:'native-receipt'},{name:'资料.zip',bytes:2,role:'materials'}]}]){
   const store=new LaunchStore(join(root,'locked-'+Object.keys(patch)[0]));
   const draft=await store.begin({requestId:'locked',title:'原任务',target:'new',files:[{name:'事项.xlsx',bytes:1,role:'items'},{name:'资料.zip',bytes:2,role:'materials'}]});
   const locked=await store.update(draft.requestId,draft.revision,patch);
   await assert.rejects(store.revise(locked.requestId,locked.revision,{title:'另一项目',target:'new',model:{provider:'a',model:'one'}}),/已绑定/);
   assert.deepEqual(await store.read(),locked);
  }
 });
 await check('catalog changes may replace a staged model until native admission, then the Session owns it',async()=>{
  const store=new LaunchStore(join(root,'model-selection')),model={provider:'volces',model:'ark-code-latest',reasoningEffort:'high'};
  const first=await store.begin({requestId:'model-1',title:'模型选择',target:'new',model:{...model,apiKey:'must-not-persist'},files:[{name:'事项.xlsx',bytes:1,role:'items'},{name:'资料.zip',bytes:2,role:'materials'}]});
  assert.deepEqual(first.model,model);
  assert.deepEqual((await new LaunchStore(join(root,'model-selection')).read()).model,model);
  assert.ok(!JSON.stringify(first).includes('must-not-persist'));
  const switched=await store.update(first.requestId,first.revision,{model:{provider:'deepseek-official',model:'other'}});
  assert.deepEqual(switched.model,{provider:'deepseek-official',model:'other'});
  const admitted=await store.update(switched.requestId,switched.revision,{sent:true});
  await assert.rejects(store.update(admitted.requestId,admitted.revision,{model}),/已提交/);
  assert.deepEqual((await store.read()).model,{provider:'deepseek-official',model:'other'});
  const legacy=new LaunchStore(join(root,'legacy-model'));
  const pending=await legacy.begin({requestId:'legacy-model',title:'旧准备任务',target:'new',files:[{name:'事项.xlsx',bytes:1,role:'items'},{name:'资料.zip',bytes:2,role:'materials'}]});
  assert.deepEqual((await legacy.update(pending.requestId,pending.revision,{model})).model,model);
 });
 await check('native host upload acknowledgements and restart recovery preserve strict Cordis Agent scope',async()=>{
  const raw=await readFile(new URL('../src/plugin.ts',import.meta.url),'utf8');
  const code=stripTypeScriptTypes(raw,{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');
  const bindings={Service,recoverLaunch,requestWasAccepted,...utilities,moduleUrl:new URL('../src/plugin.ts',import.meta.url).href};
  const AuditDesktop=Function(...Object.keys(bindings),code+'\nreturn AuditDesktop;')(...Object.values(bindings));
  const host=new Context(),scope=Symbol('fixture-agent-scope'),fibers=[],agents=new Map(),receipts=new Map();
  class NativeUploads extends Service {
   constructor(ctx){super(ctx,'fileUploads');}
   resolve(agent,id){assert.equal(this.ctx[scope],agent,'receipt resolution must retain the receiving Agent scope');return receipts.get(agent)?.get(id);}
  }
  try {
   fibers.push(host.plugin({apply(ctx){new NativeUploads(ctx);ctx.provide('connection',{});ctx.provide('attachments',{});ctx.provide('sessions',{get:()=>undefined});ctx.provide('agents',{get:id=>agents.get(id)});}}));
   await new Promise(setImmediate);
   let agentContext,auditContext;
   fibers.push(host.plugin({apply(ctx){agentContext=ctx;}}));
   fibers.push(host.plugin({inject:AuditDesktop.inject,apply(ctx){auditContext=ctx;}}));
   await new Promise(setImmediate);
   const store=new LaunchStore(join(root,'cordis'));
   let launch=await store.begin({requestId:'strict-native',title:'原生上传',target:'new',files:[{name:'事项库.xlsx',bytes:10,role:'items'},{name:'资料.zip',bytes:20,role:'materials'}]});
   const agent={};agent.ctx=agentContext.extend({[scope]:agent});agents.set(launch.sessionId,agent);
   assert.throws(()=>agent.ctx.fileUploads,/without inject/,'bare native Agent does not inherit audit plugin dependencies');
   assert.ok(agent.ctx.get('fileUploads'),'explicit lookup keeps the original native scope');
   receipts.set(agent,new Map([['excel',{type:'file',attachment:{attachmentId:'native-excel',name:'事项库.xlsx',bytes:10}}],['zip',{type:'file',attachment:{attachmentId:'native-zip',name:'资料.zip',bytes:20}}]]));
   const runtime=Object.create(AuditDesktop.prototype);runtime.ctx=auditContext;runtime.launches=store;
   runtime.nativeContext=async()=>({sessionId:launch.sessionId,workspace:root});runtime.ensureRun=async()=>({});runtime.launchEvents=async()=>[];
   for(const [fileIndex,receiptId] of [[0,'excel'],[1,'zip']]) {
    const response=await runtime.route(new Request('http://native/api/audit-desktop/data',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'launchSave',requestId:launch.requestId,revision:launch.revision,fileIndex,receiptId})}));
    const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));launch=body.launch;
   }
   assert.deepEqual((await runtime.launchRecovery()).missingFiles,[]);
   const foreign={};foreign.ctx=agentContext.extend({[scope]:foreign});agents.set(launch.sessionId,foreign);
   assert.deepEqual((await runtime.launchRecovery()).missingFiles,[0,1],'foreign Agent cannot reuse staged receipts');
   // A staging-only edit/abandon must not depend on the native event log.
   runtime.launchEvents=async()=>{throw new utilities.AuditError('NATIVE_UNAVAILABLE','native storage unavailable');};
   const abandoned=await runtime.route(new Request('http://native/api/audit-desktop/data',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'launchAbandon',requestId:launch.requestId,revision:launch.revision})}));
   assert.equal(abandoned.status,200,await abandoned.text());
   assert.equal(await store.read(),null,'unsubmitted staging can be abandoned while persistence is unreadable');
   assert.ok(AuditDesktop.inject.includes('fileUploads'),'host declares the native upload service lifecycle dependency');
  } finally {for(const fiber of fibers.reverse())await fiber.dispose();}
 });
 await check('restart adopts durable request and session identity without file bytes',async()=>{
  const store=new LaunchStore(root);
  const first=await store.begin({requestId:'req-1',title:'测试项目',target:'new',files:[{name:'事项库.xlsx',bytes:10,role:'items',data:'never-persist'},{name:'资料.zip',bytes:20,role:'materials'}]});
  const recovered=await new LaunchStore(root).read();
  assert.equal(recovered.requestId,first.requestId);assert.equal(recovered.sessionId,first.sessionId);
  assert.equal(recovered.files[0].data,undefined);assert.ok(!JSON.stringify(recovered).includes('never-persist'));
  await assert.rejects(store.begin({requestId:'other',title:'另一项目',target:'new',files:[]}),/待继续/);
 });
 await check('receipt reconciliation never trusts persisted sent or upload counters',async()=>{
  const launch=await new LaunchStore(root).read();launch.sent=true;launch.files[0].receiptId='stale';
  const recovered=await recoverLaunch(launch,{events:[],resolveReceipt:()=>undefined});
  assert.equal(recovered.sent,false);assert.deepEqual(recovered.missingFiles,[0,1]);
 });
 await check('live receipts reused only after native resolver confirms same receiving session',async()=>{
  const launch=await new LaunchStore(root).read();launch.files[0].receiptId='valid';
  const recovered=await recoverLaunch(launch,{events:[],resolveReceipt:id=>id==='valid'?{type:'file',attachment:{attachmentId:'native',name:'事项库.xlsx',bytes:10}}:undefined});
  assert.deepEqual(recovered.missingFiles,[1]);assert.equal(recovered.files[0].receiptId,'valid');
 });
 await check('durable native inbox admission avoids duplicate prompt despite lost client acknowledgement',async()=>{
  const launch=await new LaunchStore(root).read();
  const events=[{type:'agent/inbox/spliced',data:{inserted:[{source:{kind:'user',rpcId:launch.requestId},content:[]}]}}];
  const recovered=await recoverLaunch(launch,{events,resolveReceipt:()=>undefined});
  assert.equal(recovered.sent,true);assert.deepEqual(recovered.missingFiles,[]);
 });
 await check('tool text and unrelated human requests cannot masquerade as native admission',async()=>{
  assert.equal(requestWasAccepted('req-1',[{type:'tool/result',data:{source:{kind:'user',rpcId:'req-1'}}},{type:'user/message',data:{source:{kind:'user',rpcId:'other'}}}]),false);
  assert.equal(requestWasAccepted('req-1',[{type:'user/message',data:{source:{kind:'user',rpcId:'req-1'}}}]),true);
 });
 await check('persisted metadata revision protects receipts from stale concurrent page writes',async()=>{
  const store=new LaunchStore(root), first=await store.read();
  const updated=await store.update(first.requestId,first.revision,{workspacePath:join(root,'project')});
  assert.equal(updated.revision,first.revision+1);
  await assert.rejects(store.update(first.requestId,first.revision,{workspacePath:'wrong'}),/已更新/);
 });
 await check('business Excel and a promised future checklist cannot implicitly define audit scope',async()=>{
  const files=[{name:'财务.xlsx',path:'snap/财务.xlsx'}];
  assert.deepEqual(declaredChecklistPaths(['事项库稍后上传，现在先看财务表'],files),[]);
  assert.deepEqual(declaredChecklistPaths(['不要将财务.xlsx作为事项库'],files),[]);
  assert.deepEqual(declaredChecklistPaths(['本轮事项库：财务.xlsx'],files),['snap/财务.xlsx']);
  assert.deepEqual(declaredChecklistPaths(['请将“财务.xlsx”作为本轮事项库，按全部有效事项执行。'],files),['snap/财务.xlsx']);
 });
 await check('explicit selection rejects ambiguous filenames instead of silently freezing both files',async()=>{
  assert.throws(()=>declaredChecklistPaths(['本轮事项库：重复.xlsx'],[{name:'重复.xlsx',path:'a/重复.xlsx'},{name:'重复.xlsx',path:'b/重复.xlsx'}]),/不明确/);
 });
 console.log(JSON.stringify({passed,failed:0}));
} finally {await rm(root,{recursive:true,force:true});}
