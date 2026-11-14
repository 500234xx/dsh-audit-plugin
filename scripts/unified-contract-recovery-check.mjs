import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, realpath } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, basename, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { References } from '../lib/core/references.js';
import { RunStore } from '../lib/core/runs.js';
import { AuditService, normalizeRegistrationItems } from '../lib/core/service.js';
import * as util from '../lib/core/util.js';
const root = await mkdtemp(join(tmpdir(), 'audit-record-recovery-'));
let passed = 0, failed = 0;
async function check(name, fn) { try { await fn(); passed++; console.log('PASS '+name); } catch (e) { failed++; console.error('FAIL '+name, e); } }
async function source(file) { return stripTypeScriptTypes(await readFile(new URL('../src/'+file, import.meta.url), 'utf8'), {mode:'transform'}).replace(/^import[^\n]*\n/gm, ''); }
try {
  // Only the native host registration is stubbed. Scope/runtime methods and persisted stores are real.
  class Service { static init = Symbol('init'); constructor(ctx) { this.ctx = ctx; } }
  const prompt = Function((await source('skill.ts')).replace('export const ', 'const ')+'\nreturn AUDIT_PROMPT;')();
  const plugin = (await source('plugin.ts')).replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;', '');
  const bindings = {Service, homedir, join, basename, extname, relative, resolve, fileURLToPath, mkdir, stat, realpath, AuditService, normalizeRegistrationItems, References, RunStore, ...util, moduleUrl:new URL('../src/plugin.ts',import.meta.url).href};
  const Runtime = Function(...Object.keys(bindings), plugin+'\nreturn AuditDesktop;')(...Object.values(bindings));
  const workspace = join(root,'workspace'); await mkdir(workspace);
  const ctx = {sessionId:'record-session',workspace};
  const runtime = new Runtime({}); runtime.runs = new RunStore(join(root,'state')); await runtime.runs.load();
  runtime.refs = new References(fileURLToPath(new URL('../assets/reference/',import.meta.url)),join(root,'refs')); await runtime.refs.load();
  runtime.service = new AuditService(join(root,'state'),runtime.refs,runtime.runs);
  await runtime.ensureRun(ctx);
  await runtime.service.begin(ctx,{project:{name:'恢复测试'},items:[{id:'i1',title:'一致性核查',source:'事项.xlsx Sheet1!A2'},{id:'i2',title:'其他事项',source:'事项.xlsx Sheet1!A3'}]});
  const original = join(workspace,'事实.txt'); await writeFile(original,'审批金额100元');
  const input = await runtime.runs.importFile(ctx,original,'事实.txt');
  const actualText = await readFile(original,'utf8');
  await runtime.runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',offset:0,length:actualText.length,totalChars:actualText.length,text:actualText});
  const tools = new Map();
  const Scope = Function('Service','defineTool','AuditError','int','text','AUDIT_PROMPT',(await source('scope.ts')).replace('export default class AuditScope','class AuditScope')+'\nreturn AuditScope;')(Service,v=>v,util.AuditError,util.int,util.text,prompt);
  new Scope({auditDesktop:runtime,tools:{register:v=>tools.set(v.name,v)},systemPrompt:{section(){}}})[Service.init]();
  const tool = tools.get('audit_record'), exec = {agent:{session:{id:ctx.sessionId,header:{cwd:workspace},snapshotEvents:()=>[]}}};
  const args = {itemId:'i1',outcome:'no_issue',body:'已核查审批金额',evidence:[{path:input.path,locator:'第1行',support:'审批金额事实',quote:'审批金额100元',position:{range:'第1页'}}],findings:[]};
  await check('record schema requires an explicit supported outcome',async()=>{
    assert.equal(tool.parameters.outcome?.required,true); assert.deepEqual(tool.parameters.outcome.enum,['no_issue','insufficient','issue']);
  });
  await check('actual registered execute records item target and resolves only its recovered error',async()=>{
    await assert.rejects(tool.execute(args,exec),e=>e.code==='INVALID_POSITION');
    const error=(await runtime.runs.read(ctx.sessionId)).errors.find(e=>e.code==='INVALID_POSITION');
    // Seed unrelated targets before retry, including a legacy error without item metadata.
    const others = await Promise.all([
      runtime.runs.recordError(ctx.sessionId,{operation:'audit_record',itemId:'i2',code:'INVALID_POSITION',message:'其他事项'}),
      runtime.runs.recordError(ctx.sessionId,{operation:'audit_list',itemId:'i1',code:'IO_ERROR',message:'其他操作'}),
      runtime.runs.recordError(ctx.sessionId,{operation:'audit_record',itemId:'i1',path:input.path,code:'IO_ERROR',message:'路径异常'}),
      runtime.runs.recordError(ctx.sessionId,{operation:'audit_record',code:'OLD_ERROR',message:'旧无目标异常'})
    ]);
    args.evidence[0].position={line:1};
    const saved=JSON.parse(await tool.execute(args,exec)); assert.equal(saved.outcome,'no_issue');
    const after=await runtime.runs.read(ctx.sessionId);
    assert.equal(error.itemId,'i1'); assert.equal(after.errors.find(e=>e.id===error.id).resolved,true);
    for(const other of others) assert.equal(after.errors.find(e=>e.id===other.id).resolved,false);
    const result=await runtime.service.get(ctx.sessionId); assert.equal(result.workpapers.length,0);
  });
  await check('explicit no_issue with confirmed finding is rejected without changing saved results',async()=>{
    const before=JSON.stringify(await runtime.service.get(ctx.sessionId));
    await assert.rejects(tool.execute({...args,findings:[{kind:'confirmed',basis:'documented_fact',summary:'异常事实',body:'异常事实',evidence:args.evidence}]},exec),e=>e.code==='INCONSISTENT_OUTCOME');
    assert.equal(JSON.stringify(await runtime.service.get(ctx.sessionId)),before);
  });
  await check('unlocated material cannot become a confirmed issue or mutate saved records',async()=>{
    const before=JSON.stringify(await runtime.service.get(ctx.sessionId));
    await assert.rejects(tool.execute({...args,outcome:'issue',findings:[{kind:'confirmed',basis:'material_not_located',summary:'未定位资料',body:'当前查阅范围未定位资料'}]},exec),e=>e.code==='UNCONFIRMED_MATERIAL_ABSENCE');
    assert.equal(JSON.stringify(await runtime.service.get(ctx.sessionId)),before);
  });
  await check('confirmed issue keeps optional classification and policy semantics',async()=>{
    const saved=JSON.parse(await tool.execute({...args,outcome:'issue',findings:[{kind:'confirmed',basis:'documented_fact',summary:'异常事实',body:'异常事实',evidence:args.evidence}]},exec));
    assert.equal(saved.outcome,'issue'); assert.equal(saved.findings[0].classificationId,null);
    assert.equal(saved.findings[0].evidence[0].quote,'审批金额100元');
    assert.deepEqual(saved.findings[0].policyIds,[]);
    assert.equal((await runtime.service.get(ctx.sessionId)).workpapers.length,1);
  });
} finally { await rm(root,{recursive:true,force:true}); }
console.log(`unified-contract-recovery-check: ${passed} passed, ${failed} failed`);
if(failed) process.exitCode=1;
