import {createAuditTaskActions} from '../src/client/audit-task-actions.js';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../lib/core/runs.js';
import * as util from '../lib/core/util.js';
import {registerAuditEntry} from '../src/client/audit-entry.js';
import {auditExecutionState,buildAuditNavigation,currentManuscriptReadOnly} from '../src/client/audit-navigation.js';
import {createAuditSidebar} from '../src/client/audit-sidebar.js';
import {createAuditProcess} from '../src/client/audit-process.js';
import {createAuditTaskDelete} from '../src/client/audit-task-delete.js';
import {workspaceDisplayTitle} from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';
import {EVIDENCE_PREVIEW_INJECT} from '../src/client/evidence-preview.js';
import * as stateModule from '../src/client/state.js';
import * as errorModule from '../src/client/errors.js';
import {checkNativeLifecycle} from './native-lifecycle-fixture.mjs';
const root=await mkdtemp(join(tmpdir(),'audit-stop-state-'));
let passed=0,failed=0;
async function check(name,work){try{await work();passed++;console.log('PASS '+name);}catch(error){failed++;console.error('FAIL '+name,error);}}
try {
  class Service { constructor(ctx){this.ctx=ctx;} }
  const raw=await readFile(new URL('../src/plugin.ts',import.meta.url),'utf8');
  const code=stripTypeScriptTypes(raw,{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');
  const bindings={Service,...util,moduleUrl:new URL('../src/plugin.ts',import.meta.url).href};
  const Runtime=Function(...Object.keys(bindings),code+'\nreturn AuditDesktop;')(...Object.values(bindings));
  const listeners=new Map(), nativeSessions=new Map(), runtime=new Runtime({on:(name,fn)=>listeners.set(name,fn),sessions:{get:id=>nativeSessions.get(id)},logger:{warn(){}}});
  runtime.runs=new RunStore(root);await runtime.runs.load();
  const workspace=join(root,'workspace');await mkdir(workspace);
  const events=[],session={id:'audit',snapshotEvents:()=>events};
  nativeSessions.set(session.id,session);
  await runtime.runs.ensure({sessionId:session.id,workspace});await runtime.runs.update(session.id,{status:'running'});
  const ended=(turn,kind='aborted')=>({seq:turn*2,type:'turn/end',data:{turn,reason:kind==='aborted'?{kind,reason:{kind:'user'}}:{kind}}});
  await check('native user cancel ends existing audit without a throwing tool',async()=>{
    runtime.registerRunLifecycle();
    const event=ended(1);events.push(event);await listeners.get('session/event')(session,event);
    assert.equal((await runtime.runs.read(session.id)).status,'cancelled');
  });
  await check('natural end and non-audit session never synthesize completed or a run',async()=>{
    await runtime.runs.update(session.id,{status:'running'});const event=ended(2,'completed');events.push(event);
    await listeners.get('session/event')(session,event);assert.equal((await runtime.runs.read(session.id)).status,'running');
    const other={id:'ordinary-chat',snapshotEvents:()=>[ended(1)]};nativeSessions.set(other.id,other);await listeners.get('session/event')(other,other.snapshotEvents()[0]);
    await assert.rejects(runtime.runs.read(other.id),e=>e.code==='RUN_NOT_FOUND');
  });
  await check('stale turn and completed or paused audit are preserved',async()=>{
    const old=ended(3);events.push(old,{seq:7,type:'turn/start',data:{turn:4}});
    await listeners.get('session/event')(session,old);assert.equal((await runtime.runs.read(session.id)).status,'running');
    for(const status of ['completed','paused']){await runtime.runs.update(session.id,{status});const event=ended(5);events.push(event);await listeners.get('session/event')(session,event);assert.equal((await runtime.runs.read(session.id)).status,status);}
  });
  await check('queued guard checks latest turn inside the store write lock',async()=>{
    await runtime.runs.update(session.id,{status:'running'});const event=ended(6);events.push(event);
    const original=runtime.runs.read.bind(runtime.runs);let release,entered;
    const gate=new Promise(resolve=>{entered=resolve;}), wait=new Promise(resolve=>{release=resolve;});let hold=true;
    runtime.runs.read=async id=>{const run=await original(id);if(hold){hold=false;entered();await wait;}return run;};
    const blocker=runtime.runs.update(session.id,{name:'write in flight'});await gate;
    const recovering=listeners.get('session/event')(session,event);
    events.push({seq:13,type:'turn/start',data:{turn:7}});release();await blocker;await recovering;
    runtime.runs.read=original;assert.equal((await runtime.runs.read(session.id)).status,'running');
  });
  await check('queued cancellation cannot overwrite finish and parent cancellation is not a user stop',async()=>{
    const event=ended(8);events.push(event);
    const finished=runtime.runs.update(session.id,{status:'completed'});
    const cancelled=listeners.get('session/event')(session,event);await finished;await cancelled;
    assert.equal((await runtime.runs.read(session.id)).status,'completed');
    await runtime.runs.update(session.id,{status:'running'});
    const parent=ended(9);parent.data.reason.reason.kind='parent';events.push(parent);
    await listeners.get('session/event')(session,parent);assert.equal((await runtime.runs.read(session.id)).status,'running');
  });
  await check('native max-tokens pauses only unfinished running or preparing audits',async()=>{
    for(const [i,status] of ['running','preparing'].entries()){
      await runtime.runs.update(session.id,{status});const event=ended(20+i,'max-tokens');events.push(event);
      await listeners.get('session/event')(session,event);
      assert.equal((await runtime.runs.read(session.id)).status,'paused');
    }
  });
  await check('max-tokens preserves completed or already paused metadata and saved manual document bytes',async()=>{
    const run=await runtime.runs.read(session.id),manual=join(run.directory,'人工文稿.docx');
    await writeFile(manual,'synthetic saved manual document');
    for(const [i,status] of ['completed','paused','failed','cancelled'].entries()){
      await runtime.runs.update(session.id,{status});const before=await readFile(join(run.directory,'run.json'),'utf8');
      const event=ended(30+i,'max-tokens');events.push(event);await listeners.get('session/event')(session,event);
      assert.equal((await runtime.runs.read(session.id)).status,status);
      assert.equal(await readFile(join(run.directory,'run.json'),'utf8'),before);
      assert.equal(await readFile(manual,'utf8'),'synthetic saved manual document');
    }
  });
  await check('a stale max-tokens event cannot pause a newer real turn',async()=>{
    await runtime.runs.update(session.id,{status:'running'});const old=ended(40,'max-tokens');
    events.push(old,{seq:old.seq+1,type:'turn/start',data:{turn:41}});
    await listeners.get('session/event')(session,old);assert.equal((await runtime.runs.read(session.id)).status,'running');
  });
  await check('queued max-tokens guard rechecks the latest turn under the store write lock',async()=>{
    await runtime.runs.update(session.id,{status:'running'});const event=ended(50,'max-tokens');events.push(event);
    const original=runtime.runs.read.bind(runtime.runs);let release,entered,hold=true;
    const gate=new Promise(resolve=>entered=resolve),wait=new Promise(resolve=>release=resolve);
    runtime.runs.read=async id=>{const run=await original(id);if(hold){hold=false;entered();await wait;}return run;};
    try{
      const blocker=runtime.runs.update(session.id,{name:'queued truncation check'});await gate;
      const pending=listeners.get('session/event')(session,event);
      events.push({seq:event.seq+1,type:'turn/start',data:{turn:51}});release();await blocker;await pending;
    }finally{runtime.runs.read=original;release?.();}
    assert.equal((await runtime.runs.read(session.id)).status,'running');
  });
  await check('a completed audit wins against a queued max-tokens lifecycle event',async()=>{
    await runtime.runs.update(session.id,{status:'running'});const event=ended(60,'max-tokens');events.push(event);
    const finished=runtime.runs.update(session.id,{status:'completed'});
    const pending=listeners.get('session/event')(session,event);await finished;await pending;
    assert.equal((await runtime.runs.read(session.id)).status,'completed');
  });
  await check('a genuine new turn resumes a paused audit while ordinary chats never gain an audit run',async()=>{
    await runtime.runs.update(session.id,{status:'paused'});
    const event={seq:141,type:'turn/start',data:{turn:71}};events.push(event);await listeners.get('session/event')(session,event);
    assert.equal((await runtime.runs.read(session.id)).status,'running');
    const otherEvents=[{seq:1,type:'turn/start',data:{turn:1}}],other={id:'ordinary-truncated-chat',snapshotEvents:()=>otherEvents};nativeSessions.set(other.id,other);
    await listeners.get('session/event')(other,otherEvents[0]);
    const ending={seq:2,type:'turn/end',data:{turn:1,reason:{kind:'max-tokens'}}};otherEvents.push(ending);
    await listeners.get('session/event')(other,ending);
    await assert.rejects(runtime.runs.read(other.id),error=>error.code==='RUN_NOT_FOUND');
  });
  await check('client cancel acknowledges request without claiming stop and hides idle cancel',async()=>{
    // Reuse the existing native client fixture; substitute only its cancellation acknowledgement behavior.
    let fixture=await readFile(new URL('./client-check.mjs',import.meta.url),'utf8');
    fixture=fixture.slice(0,fixture.indexOf('let checks=0;')).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl');
    fixture=fixture.replace("cancel:async()=>{live={...live,running:false};nativeSubscriber?.();return ok({});}","cancel:async()=>ok({accepted:true})");
    fixture=fixture.replace('session:{getSnapshot:()=>live}',"session:{getSnapshot:()=>live,projections:{faceOf:()=>({getSnapshot:()=>live.pendingInbox,subscribe:()=>()=>{}})}}");
    const factory=new (Object.getPrototypeOf(async function(){}).constructor)('assert','readFile','vm','randomUUID','moduleUrl','registerAuditEntry','auditExecutionState','buildAuditNavigation','currentManuscriptReadOnly','createAuditSidebar','createAuditProcess','createAuditTaskDelete','createAuditTaskActions','workspaceDisplayTitle','EVIDENCE_PREVIEW_INJECT','stateModule','errorModule',fixture+'\nreturn {harness,nodes,text};');
    const api=await factory(assert,readFile,vm,randomUUID,new URL('./client-check.mjs',import.meta.url).href,registerAuditEntry,auditExecutionState,buildAuditNavigation,currentManuscriptReadOnly,createAuditSidebar,createAuditProcess,createAuditTaskDelete,createAuditTaskActions,workspaceDisplayTitle,EVIDENCE_PREVIEW_INJECT,stateModule,errorModule), h=await api.harness();
    try {await h.open();assert.equal(api.nodes(h.tree(),n=>n.type==='button'&&api.text(n)==='停止执行').length,0);
      h.set({live:{running:true,pendingSubmissions:[],awaitingFirstTurn:false}});await h.click('停止执行');
      assert.ok(api.text(h.tree()).includes('正在停止执行'));assert.equal(h.run.status,'running');
      h.run.status='cancelled';h.set({live:{running:false,pendingSubmissions:[],awaitingFirstTurn:false}});await h.poll();
      assert.ok(api.text(h.tree()).includes('已结束'));assert.equal(api.nodes(h.tree(),n=>n.type==='button'&&api.text(n)==='停止执行').length,0);
      h.set({live:{running:false,pendingSubmissions:[],pendingInbox:{'next-turn':[{id:'kept'}],'next-step':[]},awaitingFirstTurn:false}});assert.ok(api.text(h.tree()).includes('等待执行 · 1 条待执行消息'));
    } finally {h.cleanup();}
  });
} finally {await rm(root,{recursive:true,force:true});}
const lifecycle=await checkNativeLifecycle();passed+=lifecycle.passed;failed+=lifecycle.failed;
console.log(`stop-state-check: ${passed} passed, ${failed} failed`);if(failed)process.exitCode=1;
