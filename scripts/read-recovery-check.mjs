import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, realpath, stat, symlink } from 'node:fs/promises';
import { join, relative, basename, extname, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sourceRoot = process.env.AUDIT_QA_SOURCE_ROOT || fileURLToPath(new URL('..', import.meta.url));
registerHooks({ resolve(specifier, context, next) {
  if (specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
    const path = fileURLToPath(new URL(specifier, context.parentURL)).replace(/\.js$/, '.ts');
    if (existsSync(path)) return next(pathToFileURL(path).href, context);
  }
  return next(specifier, context);
} });
const { RunStore } = await import(pathToFileURL(join(sourceRoot, 'src/core/runs.ts')).href);
const { declaredChecklistPaths } = await import(pathToFileURL(join(sourceRoot, 'src/core/launches.ts')).href);
const util = await import(pathToFileURL(join(sourceRoot, 'src/core/util.ts')).href);
const waitTick = () => new Promise(resolve => setTimeout(resolve, 5));
async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'audit-read-recovery-qa-'));
  try {
    const workspace = join(root, 'project'); await mkdir(workspace);
    const store = new RunStore(join(root, 'metadata'));
    const ctx = { sessionId: 'qa-synthetic-run', workspace };
    const run = await store.ensure(ctx);
    const path = join(run.inputDirectory, 'branch-a', 'report.pdf');
    const other = join(run.inputDirectory, 'branch-b', 'report.pdf');
    await mkdir(resolve(path, '..'), { recursive: true });
    await mkdir(resolve(other, '..'), { recursive: true });
    await writeFile(path, 'synthetic A'); await writeFile(other, 'synthetic B');
    await fn({ store, ctx, run, path: relative(run.workspace, path), other: relative(run.workspace, other) });
  } finally { await rm(root, { recursive: true, force: true }); }
}
const failRead = (f, options = {}) => f.store.recordError(f.ctx.sessionId, {
  operation: 'audit_read', path: options.path || f.path, code: 'IO_ERROR', message: 'synthetic read failed',
  request: { path: options.path || f.path, mode: 'text', page: options.page ?? 1, offset: 0, ...options.request },
});
const receipt = (f, { path = f.path, page = 1, locator = 'physical-page-' + page } = {}) => ({
  path, operation: 'audit_read', mode: 'text', page, locator, offset: 0, length: 11, stage: 'text_read', state: 'textread',
});
const capture = (f, r) => f.store.captureReadResult(f.ctx.sessionId, {
  path: r.path, page: r.page, locator: r.locator, receiptId:r.id, text: 'synthetic actual content',
}, { mode: r.mode, offset: r.offset });
const record = async (f, r) => Object.assign(r,await f.store.recordRead(f.ctx.sessionId,r));
const getError = async (f, e) => (await f.store.read(f.ctx.sessionId)).errors.find(value => value.id === e.id);

test('failed page 2 is not recovered by successful page 1 of the same original', () => fixture(async f => {
  const e = await failRead(f, { page: 2 }); await waitTick();
  const r = receipt(f, { page: 1 }); await record(f,r); await capture(f, r);
  assert.equal((await getError(f, e)).resolved, false);
}));
test('same-target recovery waits for actual content capture', () => fixture(async f => {
  const e = await failRead(f); await waitTick(); const r = receipt(f);
  await record(f,r);
  assert.equal((await getError(f, e)).resolved, false, 'pre-capture receipt must not establish successful result');
  await capture(f, r); assert.equal((await getError(f, e)).resolved, true);
}));
test('a result without returned content cannot recover a failure', () => fixture(async f => {
  const e = await failRead(f); const r = receipt(f); await record(f,r);
  await assert.rejects(f.store.captureReadResult(f.ctx.sessionId,{path:r.path,page:r.page,locator:r.locator,receiptId:r.id}), error => error.code === 'READ_RESULT_INCOMPLETE');
  assert.equal((await getError(f,e)).resolved,false);
}));
test('first recovery timestamp remains stable after further reads and capture replay', () => fixture(async f => {
  const e = await failRead(f); await waitTick(); const r = receipt(f);
  await record(f,r); await capture(f, r);
  const first = await getError(f, e); assert.equal(first.resolved, true);
  await waitTick(); const later = receipt(f, { locator: 'physical-page-1-later' });
  await record(f,later); await capture(f, later); await capture(f, later);
  assert.equal((await getError(f, e)).resolvedAt, first.resolvedAt);
}));
test('older receipt capture cannot recover a newer failure', () => fixture(async f => {
  const r = receipt(f); await record(f,r); await waitTick();
  const e = await failRead(f); await waitTick(); await capture(f, r);
  assert.equal((await getError(f, e)).resolved, false);
}));
test('same filename in another directory cannot recover the failed original', () => fixture(async f => {
  const e = await failRead(f); await waitTick(); const r = receipt(f, { path: f.other });
  await record(f,r); await capture(f, r);
  assert.equal((await getError(f, e)).resolved, false);
}));
test('a different read mode or requested text range cannot recover the failed request', () => fixture(async f => {
  for(const request of [{mode:'image'},{offset:2},{length:20},{sheet:'Other'},{query:'other'}]){
    const e=await failRead(f,{request}),r=receipt(f);
    await record(f,r);await capture(f,r);
    assert.equal((await getError(f,e)).resolved,false,JSON.stringify(request));
  }
}));
test('old attempt content cannot use a newer same-request receipt to clear an intervening failure', () => fixture(async f => {
  const a=receipt(f);await record(f,a);await waitTick();const e=await failRead(f);await waitTick();
  const b=receipt(f);await record(f,b);await capture(f,a);
  const afterA=await f.store.read(f.ctx.sessionId);
  assert.equal((await getError(f,e)).resolved,false);assert.notEqual(a.id,b.id);
  assert.equal(afterA.reads.find(r=>r.id===a.id).contentCaptured,true);
  assert.equal(afterA.reads.find(r=>r.id===b.id).contentCaptured,undefined);
  await capture(f,b);assert.equal((await getError(f,e)).recovery.receiptId,b.id);
}));
test('a completed attempt keeps its original content and an identical capture replay does not write', () => fixture(async f => {
  const a=receipt(f);await record(f,a);const first=await capture(f,a);
  const before=await readFile(join(f.run.directory,'run.json'),'utf8');await waitTick();await capture(f,a);
  assert.equal(await readFile(join(f.run.directory,'run.json'),'utf8'),before);
  await assert.rejects(f.store.captureReadResult(f.ctx.sessionId,{path:a.path,page:a.page,locator:a.locator,receiptId:a.id,text:'changed later content'},{mode:a.mode,offset:a.offset}),e=>e.code==='READ_RESULT_CONFLICT');
  const saved=(await f.store.read(f.ctx.sessionId)).reads.find(r=>r.id===a.id);
  assert.equal(saved.text,first.text);assert.equal(saved.contentDigest,first.contentDigest);
}));
test('successful listing resolves only the same query and page and preserves its first recovery', () => fixture(async f => {
  const request={directory:relative(f.run.workspace,f.run.inputDirectory),query:'source',offset:0,limit:10};
  const e=await f.store.recordError(f.ctx.sessionId,{operation:'audit_list',path:request.directory,code:'IO_ERROR',message:'synthetic listing failure',request});
  for(const change of [{query:'other'},{offset:10},{limit:20},{directory:relative(f.run.workspace,resolve(f.run.inputDirectory,'branch-b'))}]){
    await f.store.resolveListErrors(f.ctx.sessionId,{...request,...change},[e]);
    assert.equal((await getError(f,e)).resolved,false);
  }
  await f.store.resolveListErrors(f.ctx.sessionId,request,[e]);
  const first=await getError(f,e);assert.equal(first.resolved,true);assert.equal(first.recovery.kind,'same_request');
  await waitTick();await f.store.resolveListErrors(f.ctx.sessionId,request,[first]);
  assert.equal((await getError(f,e)).resolvedAt,first.resolvedAt);
  const newer=await f.store.recordError(f.ctx.sessionId,{operation:'audit_list',path:request.directory,code:'IO_ERROR',message:'new listing failure',request});
  await f.store.resolveListErrors(f.ctx.sessionId,request,[e]);
  assert.equal((await getError(f,newer)).resolved,false);
}));

class CarrierService { static init = Symbol('service-init'); constructor(ctx) { this.ctx = ctx; } }
async function loadCarrierClass(file, className, extra = {}) {
  const raw = await readFile(join(sourceRoot, 'src', file), 'utf8');
  const code = stripTypeScriptTypes(raw, { mode: 'transform' })
    .replace(/^import[^\n]*\n/gm, '')
    .replaceAll('import.meta.url', 'moduleUrl')
    .replaceAll('export default class ', 'class ')
    .replaceAll('export class ', 'class ')
    .replaceAll('export const ', 'const ')
    .replace(/export default [A-Za-z]+;/g, '');
  const bindings = { Service: CarrierService, homedir, join, basename, extname, relative, resolve, fileURLToPath,
    mkdir, readFile, realpath, stat, ...util, RunStore, moduleUrl: pathToFileURL(join(sourceRoot, 'src', file)).href,
    declaredChecklistPaths, defineTool: value => value, AUDIT_PROMPT: 'synthetic QA prompt', ...extra };
  return Function(...Object.keys(bindings), code + '\nreturn ' + className + ';')(...Object.values(bindings));
}
test('real audit_list registration stores the failed directory as a structured target', () => fixture(async f => {
  const AuditDesktop = await loadCarrierClass('plugin.ts', 'AuditDesktop');
  const AuditScope = await loadCarrierClass('scope.ts', 'AuditScope');
  const registered = new Map();
  const ctx = { tools: { register: tool => registered.set(tool.name, tool) }, systemPrompt: { section() {} } };
  const runtime = new AuditDesktop(ctx); runtime.runs = f.store; runtime.refs = { snapshot: () => undefined };
  // The listing failure is a real filesystem ENOENT; RunStore and reportError are the actual source implementation.
  runtime.reader = { list: async (workspace, directory) => ({ items: await readdir(resolve(workspace, directory)) }) };
  ctx.auditDesktop = runtime; const scope = new AuditScope(ctx); scope[CarrierService.init]();
  const directory = relative(f.run.workspace, join(f.run.inputDirectory, 'missing-directory'));
  await assert.rejects(registered.get('audit_list').execute({ directory, query: 'source', offset: 0, limit: 10 }, {
    agent: { session: { id: f.ctx.sessionId, header: { cwd: f.run.workspace }, snapshotEvents: () => [] } },
  }), error => error.code === 'ENOENT');
  const e = (await f.store.read(f.ctx.sessionId)).errors.find(value => value.operation === 'audit_list');
  assert.ok(e, 'listing failure must be recorded');
  assert.equal(e.request?.directory ?? e.path, directory, 'structured target must retain actual directory argument');
}));

async function uploadFixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'audit-upload-path-qa-'));
  try {
    const workspace = join(root, 'project'), cache = join(root, 'attachment-cache');
    await mkdir(workspace); await mkdir(cache);
    const source = join(cache, 'source.txt'); await writeFile(source, 'original uploaded bytes');
    const store = new RunStore(join(root, 'metadata')), ctx = {sessionId:'upload-path-qa',workspace:await realpath(workspace)};
    const input = await store.importFile(ctx,source,'source.txt','materials');
    const extracted=[];
    let extractor=async()=>[];
    const AuditDesktop = await loadCarrierClass('plugin.ts','AuditDesktop',{extractArchive:async(original,destination)=>{extracted.push({original,destination});return extractor(original,destination);}});
    const runtime = new AuditDesktop({attachments:{fileHostPath:()=>source}});
    runtime.runs = store; runtime.refs = {snapshot:()=>undefined};
    runtime.launches = {forSession:async()=>null};
    runtime.checklistsForRun = async()=>({checklists:[],warnings:[]});
    runtime.service = {get:async()=>{throw new util.AuditError('NOT_FOUND','synthetic no result');}};
    const reads=[];
    runtime.reader={read:async(workspace,path,options)=>{
      reads.push({path,options});
      return {text:await readFile(resolve(workspace,path),'utf8'),locator:`page-${options.page??1}`,page:options.page??1};
    }};
    await fn({root,workspace:ctx.workspace,cache,source,store,ctx,input,runtime,reads,extracted,setExtractor:value=>{extractor=value;}});
  } finally {await rm(root,{recursive:true,force:true});}
}

test('native attachment import returns only the project snapshot, keeping source aliases internal',()=>uploadFixture(async f=>{
  const result=await f.runtime.prepareUploads({snapshotEvents:()=>[{type:'user/message',data:{source:{kind:'user'},content:[{type:'file',attachment:{attachmentId:'upload-source',name:'source.txt',bytes:23}}]}}]},f.ctx);
  assert.equal(result.files[0].path,f.input.path);
  assert.equal(Object.hasOwn(result.files[0],'sourcePaths'),false,'source cache aliases must never become model-readable file choices');
  assert.ok((await f.store.read(f.ctx.sessionId)).inputs[0].sourcePaths.includes(f.source),'metadata retains exact association for recovery');
}));
test('reading the exact attachment alias uses its immutable snapshot even after the cache changes or disappears',()=>uploadFixture(async f=>{
  await writeFile(f.source,'changed cache bytes');
  const first=await f.runtime.read(f.ctx,f.source);
  assert.equal(first.path,f.input.path); assert.equal(first.text,'original uploaded bytes');
  await rm(f.source);
  const second=await f.runtime.read(f.ctx,f.source);
  assert.equal(second.path,f.input.path); assert.equal(second.text,'original uploaded bytes');
  assert.ok(f.reads.every(read=>read.path===f.input.path));
}));
test('unpack passes the exact uploaded snapshot to the archive extractor after its cache disappears',()=>uploadFixture(async f=>{
  await rm(f.source);
  const result=await f.runtime.unpack(f.ctx,f.source);
  assert.equal(f.extracted.length,1);assert.equal(f.extracted[0].original,resolve(f.workspace,f.input.path));
  assert.equal(result.fileCount,0);assert.ok(result.directory.startsWith(relative(f.workspace,(await f.store.read(f.ctx.sessionId)).inputDirectory)));
}));
test('unknown same-name cache paths and another session remain outside the readable project boundary',()=>uploadFixture(async f=>{
  const otherCache=join(f.root,'other-cache');await mkdir(otherCache);
  const unknown=join(otherCache,'source.txt');await writeFile(unknown,'original uploaded bytes');
  await assert.rejects(f.runtime.read(f.ctx,unknown),error=>error.code==='INVALID_PATH');
  await assert.rejects(f.runtime.read({...f.ctx,sessionId:'another-upload-run'},f.source),error=>error.code==='INVALID_PATH');
  assert.equal(f.reads.length,0);
}));
test('a modified registered snapshot cannot be read through either its project path or source alias',()=>uploadFixture(async f=>{
  await writeFile(resolve(f.workspace,f.input.path),'changed snapshot');
  for(const path of [f.input.path,f.source])await assert.rejects(f.runtime.read(f.ctx,path),error=>error.code==='INPUT_SNAPSHOT_CHANGED');
  assert.equal(f.reads.length,0);
}));
test('a registered snapshot redirected outside its run is rejected before reading',()=>uploadFixture(async f=>{
  const snapshot=resolve(f.workspace,f.input.path),outside=join(f.cache,'outside.txt');await writeFile(outside,'original uploaded bytes');
  await rm(snapshot);
  try {await symlink(outside,snapshot,'file');}
  catch(error){if(process.platform==='win32'&&['EPERM','EACCES'].includes(error.code))return;throw error;}
  await assert.rejects(f.runtime.read(f.ctx,f.source),error=>error.code==='INVALID_PATH');
  assert.equal(f.reads.length,0);
}));
test('cache-alias failures retain a canonical structured target and recover only after matching content',()=>uploadFixture(async f=>{
  await f.runtime.reportError(f.ctx,'audit_read',new util.AuditError('INVALID_PATH','synthetic prior cache-path rejection'),f.source,undefined,{path:f.source,mode:'text',page:2,offset:0});
  const failure=(await f.store.read(f.ctx.sessionId)).errors.at(-1);
  assert.equal(failure.path,f.input.path);assert.equal(failure.request.path,f.input.path);
  await f.runtime.read(f.ctx,f.input.path,{page:1});
  assert.equal((await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id).resolved,false);
  const other=join((await f.store.read(f.ctx.sessionId)).inputDirectory,'other','source.txt');await mkdir(resolve(other,'..'),{recursive:true});await writeFile(other,'other file');
  await f.runtime.read(f.ctx,relative(f.workspace,other),{page:2});
  assert.equal((await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id).resolved,false);
  const success=await f.runtime.read(f.ctx,f.source,{page:2});
  const saved=(await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id);
  assert.equal(saved.resolved,true);assert.equal(saved.recovery.receiptId,success.receiptId);
  assert.equal(saved.recovery.request.path,f.input.path);assert.equal(saved.message,failure.message);
}));
test('structured cache-alias error storage uses the same exact snapshot identity as subsequent reads',()=>uploadFixture(async f=>{
  const e=await f.store.recordError(f.ctx.sessionId,{operation:'audit_read',code:'IO_ERROR',message:'synthetic cache-alias failure',path:f.source,request:{path:f.source,mode:'text',page:1,offset:0}});
  assert.equal(e.path,f.input.path);assert.equal(e.request.path,f.input.path);
  await f.runtime.read(f.ctx,f.input.path);
  assert.equal((await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===e.id).resolved,true);
}));

test('unpack failures preserve the requested destination and a different successful destination cannot recover them',()=>uploadFixture(async f=>{
  const run=await f.store.read(f.ctx.sessionId),a=relative(f.workspace,join(run.inputDirectory,'extract-a')),b=relative(f.workspace,join(run.inputDirectory,'extract-b'));
  f.setExtractor(async()=>{throw new Error('synthetic extraction failure');});
  await assert.rejects(f.runtime.unpack(f.ctx,f.source,a),/synthetic extraction failure/);
  const failure=(await f.store.read(f.ctx.sessionId)).errors.at(-1);
  assert.equal(failure.path,f.input.path);assert.equal(failure.request?.path,f.input.path);assert.equal(failure.request?.directory,a);
  f.setExtractor(async()=>[]);await f.runtime.unpack(f.ctx,f.source,b);
  assert.equal((await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id).resolved,false);
  await f.runtime.unpack(f.ctx,f.source,a);
  const recovered=(await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id);
  assert.equal(recovered.resolved,true);assert.equal(recovered.recovery.kind,'same_request');assert.equal(recovered.recovery.request.directory,a);
}));
test('default unpack directory is recorded once computed and matches an explicit retry to that exact directory',()=>uploadFixture(async f=>{
  f.setExtractor(async()=>{throw new Error('synthetic default extraction failure');});
  await assert.rejects(f.runtime.unpack(f.ctx,f.source),/synthetic default extraction failure/);
  const failure=(await f.store.read(f.ctx.sessionId)).errors.at(-1),directory=relative(f.workspace,f.extracted.at(-1).destination);
  assert.equal(failure.request?.directory,directory);
  f.setExtractor(async()=>[]);await f.runtime.unpack(f.ctx,f.source,directory);
  const recovered=(await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id);
  assert.equal(recovered.resolved,true);assert.equal(recovered.recovery.request.directory,directory);
  const first=recovered.resolvedAt;await f.runtime.unpack(f.ctx,f.source);
  assert.equal((await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===failure.id).resolvedAt,first);
}));
test('unpack success preserves old failures without a structured destination identity',()=>uploadFixture(async f=>{
  const old=await f.store.recordError(f.ctx.sessionId,{operation:'audit_unpack',path:f.input.path,code:'IO_ERROR',message:'historical extraction failed without request identity'});
  await f.runtime.unpack(f.ctx,f.source);
  assert.equal((await f.store.read(f.ctx.sessionId)).errors.find(error=>error.id===old.id).resolved,false);
}));
test('unpack success recovers only errors observed before that exact attempt, retaining concurrent new failures',()=>uploadFixture(async f=>{
  const directory=relative(f.workspace,join((await f.store.read(f.ctx.sessionId)).inputDirectory,'extract-concurrent'));
  const request={path:f.input.path,directory};
  const before=await f.store.recordError(f.ctx.sessionId,{operation:'audit_unpack',path:f.input.path,code:'IO_ERROR',message:'earlier extraction failure',request});
  let concurrent;
  f.setExtractor(async()=>{concurrent=await f.store.recordError(f.ctx.sessionId,{operation:'audit_unpack',path:f.input.path,code:'IO_ERROR',message:'new failure while extraction is in flight',request});return [];});
  await f.runtime.unpack(f.ctx,f.source,directory);
  const errors=(await f.store.read(f.ctx.sessionId)).errors;
  assert.equal(errors.find(error=>error.id===before.id).resolved,true);
  assert.equal(errors.find(error=>error.id===concurrent.id).resolved,false);
}));
