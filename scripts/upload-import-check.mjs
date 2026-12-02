import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import * as util from '../lib/core/util.js';
import { RunStore } from '../lib/core/runs.js';
import { References } from '../lib/core/references.js';
import { fileURLToPath } from 'node:url';

// Real rc2 Desktop nonimage chips are human text @path references, not attachments.
// Exercise shipped prepareUploads with synthetic bytes, without a model or user data.
const root = await mkdtemp(join(tmpdir(), 'audit-upload-import-'));
// Only native Cordis registration is stubbed; execute the actual plugin methods.
class Service { static init=Symbol('init'); }
const source=stripTypeScriptTypes(await readFile(new URL('../src/plugin.ts',import.meta.url),'utf8'),{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');
const bindings={Service,RunStore,References,join,relative,resolve,basename,stat,realpath,...util,moduleUrl:new URL('../src/plugin.ts',import.meta.url).href};
const AuditDesktop=Function(...Object.keys(bindings),source+'\nreturn AuditDesktop;')(...Object.values(bindings));
const workspace = join(root, 'workspace'), outside = join(root, 'e2e-real-model-20261003');
await mkdir(workspace); await mkdir(outside);
const xlsx = join(outside, '事项表.xlsx'), zip = join(outside, '测试资料包.zip');
const quoted = join(outside, '中文 有空格.xlsx'), local = join(workspace, '本地资料.xlsx');
const attachment = join(outside, '附件.xlsx'), derived = join(outside, '工具派生.png');
for (const [path, value] of [[xlsx, 'synthetic xlsx original'], [zip, 'synthetic zip original'],
  [quoted, 'synthetic spaced xlsx'], [local, 'workspace original'],
  [attachment, 'attachment original'], [derived, 'tool derived image']]) await writeFile(path, value);
const sha = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const originals = new Map(await Promise.all([xlsx, zip, quoted, local, attachment, derived].map(async path => [path, await sha(path)])));
const plugin = Object.create(AuditDesktop.prototype);
plugin.runs = new RunStore(join(root, 'app')); await plugin.runs.load();
plugin.refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'reference-overrides')); await plugin.refs.load();
// These synthetic payloads exercise transport/snapshot identity, not Excel parsing.
// Model an already registered run; original checklist parsing/scope has its own checks.
plugin.launches = { forSession: async () => null };
plugin.checklistsForRun = async () => ({ checklists: [], warnings: [] });
plugin.service = { get: async () => ({ records: [] }) };
const attachmentCalls = [];
plugin.ctx = { attachments: {
  fileHostPath: ref => { attachmentCalls.push(ref.attachmentId); return ref.attachmentId === 'human-file' ? attachment : derived; },
  imageHostPath: ref => { attachmentCalls.push(ref.attachmentId); return derived; },
} };
const human = content => ({ type: 'user/message', data: {
  id: 'synthetic-human', role: 'user', source: { kind: 'user', rpcId: 'synthetic-rpc', clientTimeZone: 'Asia/Shanghai' },
  content, surfaceOp: 'append',
} });
const mention = path => /\s/u.test(path) ? `@"${path}"` : `@${path}`;
const invoke = events => plugin.prepareUploads({ snapshotEvents: () => events }, { sessionId: 'synthetic-upload', workspace });
const absoluteResult = file => resolve(workspace, file.path);
let passed = 0, failed = 0;
async function check(name, run) {
  try { await run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message); }
}
try {
  await check('actual rc2 human payload imports both external Excel and ZIP byte unchanged', async () => {
    const result = await invoke([human([{ type: 'text', text: `${mention(xlsx)} ${mention(zip)} 请按审计预设审阅上传的事项Excel和资料ZIP，完整覆盖事项表全部事项，生成各事项审计记录与每事项独立底稿。涉及签章等视觉信息请实际查看原始扫描页，区分已确认问题与证据不足，分类选定一个。` }])]);
    assert.equal(result.files.length, 2, 'real Desktop @path references must become readable imports');
    for (const [name, source] of [['事项表.xlsx', xlsx], ['测试资料包.zip', zip]]) {
      const file = result.files.find(value => value.name === name); assert.ok(file, name);
      assert.equal(file.kind, 'file'); assert.ok(file.path.startsWith('项目审计专员/审计资料'));
      assert.equal(Object.hasOwn(file,'sourcePaths'),false,'tool response exposes project snapshots only');
      assert.ok(file.digest); assert.equal(file.bytes, (await stat(source)).size);
      assert.equal(await sha(absoluteResult(file)), originals.get(source));
    }
  });
  await check('quoted Chinese spaces, relative path, duplicates, and existing workspace reference', async () => {
    const rel = relative(workspace, xlsx);
    const result = await invoke([human([{ type: 'text', text: `${mention(quoted)} ${mention(rel)} ${mention(xlsx)} @本地资料.xlsx` }])]);
    assert.equal(result.files.length, 3, 'one result per canonical original');
    const existing = result.files.find(file => file.name === '本地资料.xlsx'); assert.ok(existing);
    assert.notEqual(absoluteResult(existing), local, 'workspace original receives the same immutable run snapshot');
    assert.equal(await sha(absoluteResult(existing)), originals.get(local));
    assert.equal(await sha(absoluteResult(result.files.find(file => file.name === '中文 有空格.xlsx'))), originals.get(quoted));
  });
  await check('tampered snapshot rejects retry without overwriting either snapshot or original', async () => {
    const events = [human([{ type: 'text', text: mention(xlsx) }])];
    const first = await invoke(events); assert.equal(first.files.length, 1);
    const target = absoluteResult(first.files[0]); await writeFile(target, 'human edited import');
    await assert.rejects(invoke(events), error => error?.code === 'INPUT_SNAPSHOT_CHANGED');
    assert.equal(await readFile(target, 'utf8'), 'human edited import');
    assert.equal(await sha(xlsx), originals.get(xlsx));
    await writeFile(target, await readFile(xlsx));
    const retry = await invoke(events); assert.equal(retry.files[0].path, first.files[0].path);
  });
  await check('actual attachment block remains supported; assistant, tool, runtime context excluded', async () => {
    attachmentCalls.length = 0;
    const ref = { attachmentId: 'human-file', name: '附件.xlsx', bytes: 19 };
    const image = { attachmentId: 'derived-image', mediaType: 'image/png', bytes: 18 };
    const result = await invoke([
      human([{ type: 'file', attachment: ref }]),
      { type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: mention(derived) }, { type: 'image', attachment: image }] } },
      { type: 'assistant/message', data: { content: [{ type: 'text', text: mention(derived) }] } },
      { type: 'tool/result', data: { content: [{ type: 'image', attachment: image }, { type: 'text', text: mention(derived) }] } },
    ]);
    assert.equal(result.files.length, 1); assert.equal(result.files[0].name, '附件.xlsx');
    assert.deepEqual(attachmentCalls, ['human-file']);
    assert.equal(await sha(absoluteResult(result.files[0])), originals.get(attachment));
  });
  await check('embedded email or nonreference text is not scanned as a file mention', async () => {
    const result = await invoke([human([{ type: 'text', text: `mail@example.com prefix${mention(xlsx)} 普通说明` }])]);
    assert.deepEqual(result.files, []);
  });
  await check('original human image attachment is imported while tool image is excluded', async () => {
    attachmentCalls.length = 0;
    const image = { attachmentId: 'human-image', mediaType: 'image/png', bytes: 18 };
    const result = await invoke([human([{ type: 'image', attachment: image }]),
      { type: 'tool/result', data: { content: [{ type: 'image', attachment: { ...image, attachmentId: 'tool-image' } }] } }]);
    assert.equal(result.files.length, 1); assert.equal(result.files[0].kind, 'image');
    assert.deepEqual(attachmentCalls, ['human-image']);
    assert.equal(await sha(absoluteResult(result.files[0])), originals.get(derived));
  });
  await check('explicit missing file reference returns a read failure', async () => {
    await assert.rejects(invoke([human([{ type: 'text', text: mention(join(outside, '不存在.xlsx')) }])]),
      error => error?.code === 'ENOENT');
  });
  await check('directory reference does not recursively import contents', async () => {
    let result;
    try {
      result = await invoke([human([{ type: 'text', text: mention(outside + '/') }])]);
    } catch (error) {
      // Explicit unsupported-directory rejection also preserves the existing file-only boundary.
      assert.ok(error instanceof Error);
    }
    if (result) assert.deepEqual(result.files, []);
    assert.ok((await stat(outside)).isDirectory());
  });
  await check('two sessions in one workspace keep independent input snapshots and long extensions', async () => {
    const name = 'long-project-'.repeat(12) + '.xlsx', source = join(outside, name);
    await writeFile(source, 'synthetic long-name workbook'); const before = await sha(source);
    const session = { snapshotEvents: () => [human([{ type: 'text', text: mention(source) }])] };
    const first = await plugin.prepareUploads(session, { sessionId: 'synthetic-long-one', workspace });
    const second = await plugin.prepareUploads(session, { sessionId: 'synthetic-long-two', workspace });
    assert.notEqual(first.files[0].path, second.files[0].path);
    assert.ok(first.files[0].path.endsWith('.xlsx'));
    assert.equal(await sha(absoluteResult(first.files[0])), before);
    assert.equal(await sha(absoluteResult(second.files[0])), before);
    assert.equal(await sha(source), before);
  });
  await check('all original synthetic sources retain their SHA', async () => {
    for (const [path, expected] of originals) assert.equal(await sha(path), expected, path);
  });
  await check('moved historical originals reuse verified snapshots and new attachments still import', async () => {
    const oldPath=join(outside,'历史文件.xlsx'), moved=join(outside,'历史文件-moved.xlsx'), added=join(outside,'新增资料.zip');
    await writeFile(oldPath,'first original');await writeFile(added,'new archive');
    const history=[human([{type:'text',text:mention(oldPath)}])];
    const initial=await invoke(history);await rm(oldPath);
    const result=await invoke([...history,human([{type:'text',text:mention(added)}])]);
    assert.equal(result.files.length,2);assert.equal(result.files[0].path,initial.files[0].path);
    assert.equal(await readFile(absoluteResult(result.files[0]),'utf8'),'first original');
    assert.equal(await readFile(absoluteResult(result.files[1]),'utf8'),'new archive');
    await writeFile(moved,'unrelated moved file');
    await assert.rejects(invoke([human([{type:'text',text:mention(join(root,'unknown','历史文件.xlsx'))}])]),e=>e.code==='ENOENT');
    await writeFile(absoluteResult(initial.files[0]),'tampered historical snapshot');
    await assert.rejects(invoke(history),e=>e.code==='INPUT_SNAPSHOT_CHANGED');
  });
  await check('existing changed original creates a new content snapshot and recovery chooses its last verified source version', async () => {
    const source=join(outside,'版本资料.xlsx'),history=[human([{type:'text',text:mention(source)}])];
    await writeFile(source,'version one');const first=await invoke(history);
    await writeFile(source,'version two');const second=await invoke(history);
    assert.notEqual(first.files[0].path,second.files[0].path);
    assert.equal(await readFile(absoluteResult(first.files[0]),'utf8'),'version one');
    await rm(source);const restored=await invoke(history);
    assert.equal(restored.files[0].path,second.files[0].path);
    await writeFile(source,'version one');const reverted=await invoke(history);
    assert.equal(reverted.files[0].path,first.files[0].path);
    await rm(source);assert.equal((await invoke(history)).files[0].path,first.files[0].path);
  });
  await check('legacy unassociated input fails when original is missing and can acquire verified association when present', async () => {
    const source=join(outside,'旧格式.xlsx'),history=[human([{type:'text',text:mention(source)}])];
    await writeFile(source,'legacy bytes');const first=await invoke(history);
    const run=await plugin.runs.read('synthetic-upload');delete run.inputs.find(i=>i.id===first.files[0].id).sourcePaths;
    await writeFile(join(run.directory,'run.json'),JSON.stringify(run));await rm(source);
    await assert.rejects(invoke(history),e=>e.code==='ENOENT');
    await writeFile(source,'legacy bytes');assert.equal((await invoke(history)).files[0].path,first.files[0].path);
    await rm(source);assert.equal((await invoke(history)).files[0].path,first.files[0].path);
  });
  await check('native image host path recovery uses the same verified source and never imports tool images', async () => {
    const bytes=await readFile(derived),ref={attachmentId:'human-image-recovery',mediaType:'image/png',bytes:bytes.length};
    const history=[human([{type:'image',attachment:ref}]),{type:'tool/result',data:{content:[{type:'image',attachment:{...ref,attachmentId:'tool-image'}}]}}];
    const first=await invoke(history);await rm(derived);
    try{const next=await invoke(history);assert.equal(next.files.length,1);assert.equal(next.files[0].kind,'image');assert.equal(next.files[0].path,first.files[0].path);}
    finally{await writeFile(derived,bytes);}
  });
  await check('untyped direct snapshots can gain a role but explicit conflicting roles do not silently change', async () => {
    const source=join(outside,'角色.xlsx');await writeFile(source,'role bytes');
    const ctx={sessionId:'roles',workspace};await plugin.runs.importFile(ctx,source,'角色.xlsx');
    const identified=await plugin.runs.importFile(ctx,source,'角色.xlsx','items');assert.equal(identified.role,'items');
    assert.equal((await plugin.runs.importFile(ctx,source,'角色.xlsx')).role,'items');
    await assert.rejects(plugin.runs.importFile(ctx,source,'角色.xlsx','materials'),e=>e.code==='INPUT_ROLE_CONFLICT');
    await rm(source);await assert.rejects(plugin.runs.importFile(ctx,source,'角色.xlsx','materials'),e=>e.code==='INPUT_ROLE_CONFLICT');
  });
  console.log(`upload-import-check: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
} finally { await rm(root, { recursive: true, force: true }); }
