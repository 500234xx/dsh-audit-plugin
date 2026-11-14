import assert from 'node:assert/strict';
import {stripTypeScriptTypes} from 'node:module';
import {readFile,mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {RunStore} from '../lib/core/runs.js';
import * as util from '../lib/core/util.js';

export async function checkNativeLifecycle() {
const base=fileURLToPath(new URL('..',import.meta.url));
const source=join(base,'src');
const root=await mkdtemp(join(tmpdir(),'audit-v-lifecycle-scope-'));
let passed=0,failed=0;
async function check(name,fn){try{await fn();passed++;console.log('PASS '+name);}catch(error){failed++;console.error('FAIL '+name+': '+error.message);}}
try {
  // Same actual-source extraction and real RunStore as stop-state-check.mjs.
  class Service {static init=Symbol('init');constructor(ctx){this.ctx=ctx;}}
  function decode(raw){return stripTypeScriptTypes(raw,{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export default class ','class ').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');}
  // Keep the actual shared registration boundary in this import-stripped Host
  // fixture; loading its declaration does not require the OOXML reader stack.
  const registrationCode=decode(await readFile(source+'/core/service.ts','utf8')).replaceAll('export function ','function ');
  const normalizeRegistrationItems=Function(...Object.keys(util),registrationCode+'\nreturn normalizeRegistrationItems;')(...Object.values(util));
  const bindings={Service,...util,normalizeRegistrationItems,moduleUrl:new URL('file://'+base+'/src/plugin.ts').href};
  const Runtime=Function(...Object.keys(bindings),decode(await readFile(source+'/plugin.ts','utf8'))+'\nreturn AuditDesktop;')(...Object.values(bindings));
  const listeners=new Map(),sessions=new Map(),events=[],tools=new Map();
  const context={on:(n,fn)=>listeners.set(n,fn),sessions:{get:id=>sessions.get(id)},logger:{warn(){}},tools:{register:tool=>tools.set(tool.name,tool)},systemPrompt:{section(){}}};
  const runtime=new Runtime(context);runtime.refs={snapshot:()=>undefined};runtime.runs=new RunStore(root);await runtime.runs.load();context.auditDesktop=runtime;
  const workspace=join(root,'workspace');await mkdir(workspace);
  const session={id:'qa',header:{cwd:workspace},snapshotEvents:()=>events};sessions.set(session.id,session);
  await runtime.runs.ensure({sessionId:session.id,workspace});runtime.registerRunLifecycle();
  let seq=0,turn=0;
  function start(){const e={seq:++seq,type:'turn/start',data:{turn:++turn}};events.push(e);return e;}
  function end(kind='error'){const e={seq:++seq,type:'turn/end',data:{turn,reason:kind==='error'?{kind,error:{code:'TIMEOUT',message:'QA timeout'}}:{kind}}};events.push(e);return e;}
  const emit=e=>listeners.get('session/event')(session,e);
  await check('persistent error becomes failed',async()=>{await runtime.runs.update(session.id,{status:'running'});start();await emit(end());assert.equal((await runtime.runs.read(session.id)).status,'failed');});
  await check('failed and cancelled start running before tool',async()=>{for(const status of ['failed','cancelled']){await runtime.runs.update(session.id,{status});await emit(start());assert.equal((await runtime.runs.read(session.id)).status,'running');}});
  await check('completed survives native activity while paused resumes only on a real new turn',async()=>{
    await runtime.runs.update(session.id,{status:'completed'});await emit(start());await emit(end());
    assert.equal((await runtime.runs.read(session.id)).status,'completed');
    await runtime.runs.update(session.id,{status:'paused'});await emit(end());
    assert.equal((await runtime.runs.read(session.id)).status,'paused');
    await emit(start());assert.equal((await runtime.runs.read(session.id)).status,'running');
    await emit(end());assert.equal((await runtime.runs.read(session.id)).status,'failed');
  });
  await check('old error after new start cannot fail new turn',async()=>{await runtime.runs.update(session.id,{status:'running'});start();const old=end();start();await emit(old);assert.equal((await runtime.runs.read(session.id)).status,'running');});
  async function queued(event,appendLatest,initial,expected){
    await runtime.runs.update(session.id,{status:initial});
    const original=runtime.runs.read.bind(runtime.runs);let release,entered,hold=true;
    const gate=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
    runtime.runs.read=async id=>{const run=await original(id);if(hold){hold=false;entered();await wait;}return run;};
    const blocker=runtime.runs.update(session.id,{name:'QA queued write'});await gate;
    const waiting=emit(event);appendLatest();release();await blocker;await waiting;
    runtime.runs.read=original;assert.equal((await runtime.runs.read(session.id)).status,expected);
  }
  await check('queued error guard sees new start inside lock',async()=>{start();const old=end();await queued(old,start,'running','running');});
  await check('queued start guard sees newer error inside lock',async()=>{const old=start();await queued(old,end,'failed','failed');});
  await check('completed finish wins queued native error',async()=>{start();const e=end();await runtime.runs.update(session.id,{status:'running'});const finish=runtime.runs.update(session.id,{status:'completed'});const fail=emit(e);await finish;await fail;assert.equal((await runtime.runs.read(session.id)).status,'completed');});
  await check('ordinary native session does not create run',async()=>{const ordinary={id:'ordinary',snapshotEvents:()=>[]};sessions.set(ordinary.id,ordinary);const event={seq:1,type:'turn/start',data:{turn:1}};ordinary.snapshotEvents=()=>[event];await listeners.get('session/event')(ordinary,event);await assert.rejects(runtime.runs.read(ordinary.id),e=>e.code==='RUN_NOT_FOUND');});
  const scopeBindings={Service,...util,defineTool:x=>x,AUDIT_PROMPT:''};
  const Scope=Function(...Object.keys(scopeBindings),decode(await readFile(source+'/scope.ts','utf8'))+'\nreturn AuditScope;')(...Object.values(scopeBindings));
  const scope=new Scope(context);scope[Service.init]();
  let listImpl=async()=>({items:[]}),recordImpl=async()=>({id:'qa-record'}),finishImpl=async()=>{throw new Error('QA export failure');};
  runtime.list=(...args)=>listImpl(...args);
  runtime.service={get:async()=>({sessionId:session.id,items:[]}),writeRecord:(...a)=>recordImpl(...a),finish:(...a)=>finishImpl(...a)};
  const execute=(name,args={},signal)=>tools.get(name).execute(args,{agent:{session},signal});
  await check('completed readonly list preserves status',async()=>{start();await runtime.runs.update(session.id,{status:'completed'});await execute('audit_list');assert.equal((await runtime.runs.read(session.id)).status,'completed');});
  await check('paused readonly task genuinely continues running',async()=>{start();await runtime.runs.update(session.id,{status:'paused'});await execute('audit_list');assert.equal((await runtime.runs.read(session.id)).status,'running');});
  await check('tool entry after same turn terminal error cannot restart failed run',async()=>{start();end();await runtime.runs.update(session.id,{status:'failed'});await execute('audit_list');assert.equal((await runtime.runs.read(session.id)).status,'failed');});
  await check('completed readonly cancellation cannot overwrite completed',async()=>{start();await runtime.runs.update(session.id,{status:'completed'});const c=new AbortController();listImpl=async()=>{c.abort();throw new Error('QA aborted');};await assert.rejects(execute('audit_list',{},c.signal));assert.equal((await runtime.runs.read(session.id)).status,'completed');listImpl=async()=>({items:[]});});
  await check('current turn finish failure marks the completed round failed',async()=>{start();await runtime.runs.update(session.id,{status:'completed'});await assert.rejects(execute('audit_finish'));assert.equal((await runtime.runs.read(session.id)).status,'failed');});
  await check('older turn finish failure cannot overwrite newer completed state',async()=>{
    start();await runtime.runs.update(session.id,{status:'running'});
    const original=finishImpl;
    finishImpl=async()=>{start();await runtime.runs.update(session.id,{status:'completed'});throw new Error('older turn failure');};
    try{await assert.rejects(execute('audit_finish'));}finally{finishImpl=original;}
    assert.equal((await runtime.runs.read(session.id)).status,'completed');
  });
  await check('failed completed record cannot reopen saved result',async()=>{start();await runtime.runs.update(session.id,{status:'completed'});recordImpl=async()=>{throw new Error('QA invalid record');};await assert.rejects(execute('audit_record',{itemId:'qa'}));assert.equal((await runtime.runs.read(session.id)).status,'completed');});
  await check('successful completed record reopens after work',async()=>{start();await runtime.runs.update(session.id,{status:'completed'});let during;recordImpl=async()=>{during=(await runtime.runs.read(session.id)).status;return {id:'qa-record'};};await execute('audit_record',{itemId:'qa'});assert.equal(during,'completed');assert.equal((await runtime.runs.read(session.id)).status,'running');});
  for(const [kind,expected] of [['error','failed'],['user','cancelled'],['completed','paused']]){
    await check('record commit concurrent '+kind+' end maps '+expected,async()=>{
      start();await runtime.runs.update(session.id,{status:'completed'});
      recordImpl=async()=>{const event=end(kind==='user'?'aborted':kind);if(kind==='user')event.data.reason.reason={kind:'user'};return {id:'qa-record'};};
      await execute('audit_record',{itemId:'qa'});assert.equal((await runtime.runs.read(session.id)).status,expected);
    });
  }
  await check('record commit from older turn cannot change newer failed turn',async()=>{
    start();await runtime.runs.update(session.id,{status:'completed'});
    recordImpl=async()=>{start();await runtime.runs.update(session.id,{status:'failed'});return {id:'qa-record'};};
    await execute('audit_record',{itemId:'qa'});assert.equal((await runtime.runs.read(session.id)).status,'failed');
  });
  await check('old tool cancellation cannot overwrite newer running turn',async()=>{start();await runtime.runs.update(session.id,{status:'running'});const c=new AbortController();listImpl=async()=>{start();c.abort();throw new Error('QA old abort');};await assert.rejects(execute('audit_list',{},c.signal));assert.equal((await runtime.runs.read(session.id)).status,'running');});
  await check('callback patches stay inside name/status and guard runs before callback',async()=>{
    let called=false;await runtime.runs.update(session.id,()=>{called=true;return {status:'failed'};},()=>false);assert.equal(called,false);
    for(const bad of [null,[],{directory:'bad'},{status:'unknown'}])await assert.rejects(runtime.runs.update(session.id,()=>bad),e=>e.code==='INVALID_RUN_PATCH');
  });
  await check('patch callback runs after pending store read inside lock',async()=>{
    await runtime.runs.update(session.id,{status:'completed'});
    const original=runtime.runs.read.bind(runtime.runs);let release,entered,hold=true,choice='running';
    const gate=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
    runtime.runs.read=async id=>{const run=await original(id);if(hold){hold=false;entered();await wait;}return run;};
    const write=runtime.runs.update(session.id,()=>({status:choice}));await gate;choice='failed';release();await write;runtime.runs.read=original;
    assert.equal((await runtime.runs.read(session.id)).status,'failed');
  });
  await check('repeated completed begin does not reopen result',async()=>{
    start();await runtime.runs.update(session.id,{status:'completed'});
    const items=[{id:'saved-item',title:'原已登记事项',source:'事项库.xlsx#事项!A2:B2'}];
    const saved={sessionId:session.id,revision:1,items:normalizeRegistrationItems(items),records:[],workpapers:[],referenceSnapshot:{policies:[],classifications:[]}};
    runtime.service.get=async()=>saved;
    runtime.service.begin=async(_ctx,value)=>{assert.deepEqual(value.items,saved.items);return saved;};
    await execute('audit_begin',{project:{},items});assert.equal((await runtime.runs.read(session.id)).status,'completed');
  });
  await check('no start fixture needs no sessions access',async()=>{
    events.length=0;const saved=context.sessions;context.sessions=undefined;listImpl=async()=>({items:[]});
    try{await execute('audit_list');}finally{context.sessions=saved;}
  });
} finally {await rm(root,{recursive:true,force:true});}
return {passed,failed};

}
