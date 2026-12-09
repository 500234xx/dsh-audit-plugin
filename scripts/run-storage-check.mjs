import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { RunStore, auditWorkspaceRoots } from '../lib/core/runs.js';
import { extractArchive } from '../lib/io/archives.js';
const root = await mkdtemp(join(tmpdir(), 'audit-run-storage-'));
let checks = 0;
async function check(name, fn) { await fn(); checks++; console.log('PASS ' + name); }
try {
  const workspace = join(root, 'project'); await mkdir(workspace);
  const source = join(root, '资料.txt'); await writeFile(source, '原件一');
  const store = new RunStore(join(root, 'app')); await store.load();
  const ctx = { sessionId: 'session-one', workspace }; const other = { sessionId: 'session-two', workspace };
  let first, second, original;
  await check('one workspace has independent stable session runs and frozen reference snapshots', async () => {
    const refs = { digest: 'old', policies: [{ id: 'p1', text: '原政策' }], classifications: [] };
    first = await store.ensure(ctx, '同项目', refs); refs.policies[0].text = '外部改动';
    assert.equal(first.referenceSnapshot.policies[0].text, '原政策');
    const retry = await store.ensure(ctx, '其他名字', { digest: 'new' });
    assert.equal(retry.directory, first.directory); assert.equal(retry.createdAt, first.createdAt);
    assert.equal(retry.referenceSnapshot.digest, 'old');
    second = await store.ensure(other, '同项目', refs);
    assert.notEqual(first.directory, second.directory); assert.notEqual(first.inputDirectory, second.inputDirectory);
    await assert.rejects(store.ensure({ ...ctx, workspace: root }), e => e.code === 'RUN_WORKSPACE_CONFLICT');
  });
  await check('content snapshots are immutable and same name with new bytes stays separate', async () => {
    original = await store.importFile(ctx, source, '资料.txt', 'materials');
    assert.deepEqual(await store.importFile(ctx, source, '资料.txt', 'materials'), original);
    await writeFile(source, '原件二');
    const changed = await store.importFile(ctx, source, '资料.txt', 'materials');
    assert.notEqual(changed.path, original.path); assert.notEqual(changed.digest, original.digest);
    assert.equal(await readFile(join(workspace, original.path), 'utf8'), '原件一');
    assert.equal(await readFile(source, 'utf8'), '原件二');
    const otherInput = await store.importFile(other, source, '资料.txt', 'materials');
    assert.notEqual(otherInput.path, changed.path);
  });
  await check('persistent discovery reads fresh run files and no DSH session payload is copied', async () => {
    const loaded = new RunStore(join(root, 'app')); await loaded.load();
    assert.equal(loaded.directory(ctx.sessionId), first.directory);
    assert.equal((await loaded.list()).length, 2);
    await store.update(ctx.sessionId, { status: 'running' });
    assert.equal((await loaded.read(ctx.sessionId)).status, 'running');
    assert.equal((await loaded.read(ctx.sessionId)).inputs.length, 2);
    await assert.rejects(store.update(ctx.sessionId, { workspace: root }), e => e.code === 'INVALID_RUN_PATCH');
  });
  await check('long original display names retain the format extension in the snapshot path', async () => {
    const long = await store.importFile(ctx, source, '很长的原始资料名称'.repeat(18) + '.docx');
    assert.ok(long.path.endsWith('.docx'), '读取器必须仍能按原始文件格式分派');
    assert.ok(Buffer.byteLength(basename(long.path), 'utf8') + 42 <= 255, '快照文件名及原子临时后缀须满足 Linux 255 字节上限');
  });
  await check('captured successful same-target retries resolve errors within this run', async () => {
    const e = await store.recordError(ctx.sessionId, { operation: 'read', path: original.path, code: 'READ_FAILED', message: '第一次失败', request: {path:original.path,page:1,mode:'text',offset:0} });
    assert.equal(e.resolved, false);
    const receipt = await store.recordRead(ctx.sessionId, { path: original.path, page: 1, pageCount: 2, mode: 'text', offset:0 });
    assert.equal((await store.read(ctx.sessionId)).errors[0].resolved, false);
    await store.captureReadResult(ctx.sessionId,{path:original.path,page:1,text:'原件一'}, {receiptId:receipt.id});
    const run = await store.read(ctx.sessionId); assert.equal(run.reads.length, 1); assert.equal(run.errors[0].resolved, true);
    const foreign = await store.importFile(other, source, '资料.txt');
    await assert.rejects(store.recordRead(ctx.sessionId, { path: foreign.path, page: 1 }), e => e.code === 'INVALID_PATH');
    await assert.rejects(store.recordError(ctx.sessionId, { operation: 'read', path: foreign.path, code: 'FAILED', message: '错误轮次' }), e => e.code === 'INVALID_PATH');
  });
  await check('parallel receipt and status writes do not drop updates', async () => {
    await Promise.all([store.update(ctx.sessionId, { status: 'paused' }), store.recordRead(ctx.sessionId, { path: original.path, page: 2, pageCount: 2, mode: 'image' })]);
    const run = await store.read(ctx.sessionId); assert.equal(run.status, 'paused'); assert.equal(run.reads.length, 2);
  });
  await check('same archive retry works and changed or unmarked targets cannot return stale data', async () => {
    const archive = join(root, '同名.zip'), destination = join(workspace, 'extract');
    const zip = new JSZip(); zip.file('原文.txt', '旧包'); await writeFile(archive, await zip.generateAsync({ type: 'nodebuffer' }));
    const files = await extractArchive(archive, destination, {});
    assert.equal(files.length, 1); assert.deepEqual(await extractArchive(archive, destination, {}), files);
    zip.file('原文.txt', '新包'); await writeFile(archive, await zip.generateAsync({ type: 'nodebuffer' }));
    await assert.rejects(extractArchive(archive, destination, {}), e => e.code === 'ARCHIVE_DESTINATION_MISMATCH');
    assert.equal(await readFile(files[0], 'utf8'), '旧包');
    const unmarked = join(workspace, 'legacy'); await mkdir(unmarked); await writeFile(join(unmarked, '原件.txt'), '不可删除');
    await assert.rejects(extractArchive(archive, unmarked, {}), e => e.code === 'ARCHIVE_DESTINATION_MISMATCH');
    assert.equal(await readFile(join(unmarked, '原件.txt'), 'utf8'), '不可删除');
    assert.ok((await stat(archive)).size > 0);
  });
  await check('startup workspace discovery returns only immediate project directories and tolerates a missing root', async () => {
    const base = join(root, 'projects'); await mkdir(join(base, '项目甲'), { recursive: true }); await writeFile(join(base, '说明.txt'), 'x');
    assert.deepEqual(await auditWorkspaceRoots(base), [join(base, '项目甲')]);
    assert.deepEqual(await auditWorkspaceRoots(join(root, 'missing-root')), []);
  });
  await check('list() uses mtime-keyed summary cache and detects run.json updates without double-reading', async () => {
    const cachedStore = new RunStore(join(root, 'app'));
    const firstList = await cachedStore.list();
    assert.equal(firstList.length, 2);
    const firstItem = firstList.find(r => r.sessionId === ctx.sessionId);
    assert.ok(firstItem && typeof firstItem.errorCount === 'number');
    assert.equal('reads' in firstItem, false, 'list() returns compact RunSummary without multi-MB reads');
    assert.equal('referenceSnapshot' in firstItem, false, 'list() returns compact RunSummary without referenceSnapshot');
    let readAtCalls = 0;
    const origReadAt = cachedStore.readAt.bind(cachedStore);
    cachedStore.readAt = async (...args) => { readAtCalls++; return origReadAt(...args); };
    const secondList = await cachedStore.list();
    assert.equal(secondList.length, 2);
    assert.equal(readAtCalls, 0, 'Unchanged historical run.json files must hit mtime summary cache with zero disk reads');
    await store.update(ctx.sessionId, { name: '更新后项目名' });
    const thirdList = await cachedStore.list();
    assert.equal(readAtCalls, 1, 'Changed run.json is read exactly once (never double-read)');
    assert.equal(thirdList.find(r => r.sessionId === ctx.sessionId).name, '更新后项目名');
  });
  console.log(JSON.stringify({ checks, failures: 0 }));
} finally { await rm(root, { recursive: true, force: true }); }
