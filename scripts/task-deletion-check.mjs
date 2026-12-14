/** Physical audit-task cleanup over temporary data only; native history and originals are fixtures to preserve. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RunStore } from '../lib/core/runs.js';
import { LaunchStore } from '../lib/core/launches.js';
import { AuditDesktop } from '../lib/plugin.js';
import { AuditService } from '../lib/core/service.js';
import { WordExporter } from '../lib/core/exporter.js';
import { hash } from '../lib/core/util.js';
const exists = path => access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
async function fixture(work) {
  const root = await mkdtemp(join(tmpdir(), 'audit-task-deletion-'));
  try {
    const workspace = join(root, 'workspace'), app = join(root, 'app');
    await mkdir(workspace);
    const original = join(root, 'original.zip');
    await writeFile(original, 'external original');
    const store = new RunStore(app);
    const run = await store.ensure({ workspace, sessionId: 'delete-one' });
    const other = await store.ensure({ workspace, sessionId: 'keep-two' });
    await store.importFile({ workspace, sessionId: run.sessionId }, original, 'original.zip', 'materials');
    await writeFile(join(run.directory, '审计记录.docx'), 'human edited word');
    const shared = join(root, 'shared-attachment'), native = join(root, 'native-session.jsonl');
    await writeFile(shared, 'shared bytes'); await writeFile(native, 'native history');
    await work({ root, app, workspace, original, store, run, other, shared, native });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('deletes only the selected task copies, records and human Word without resurrection', () => fixture(async f => {
  assert.equal(typeof f.store.deleteRun, 'function', 'Task deletion must be implemented by the owning RunStore');
  await f.store.deleteRun(f.run.sessionId, f.run.createdAt);
  assert.equal(await exists(f.run.inputDirectory), false);
  assert.equal(await exists(f.run.directory), false);
  const restarted = new RunStore(f.app); await restarted.load([f.workspace]);
  assert.deepEqual((await restarted.list()).map(run => run.sessionId), [f.other.sessionId]);
  for (const path of [f.workspace, f.other.directory, f.other.inputDirectory, f.original, f.shared, f.native]) assert.equal(await exists(path), true);
}));

test('workspace recovery queued behind deletion cannot restore its scanned task pointer', () => fixture(async f => {
  const removing = Promise.withResolvers(), resumeRemoval = Promise.withResolvers();
  const store = new RunStore(f.app, async (path, options) => {
    if (path === f.run.inputDirectory) {
      removing.resolve();
      await resumeRemoval.promise;
    }
    return rm(path, options);
  });
  const deletion = store.deleteRun(f.run.sessionId, f.run.createdAt);
  await removing.promise;
  // Observe the existing keyed-writer boundary, without changing lock ordering:
  // recovery has finished scanning the old run.json when it queues this write.
  const queued = Promise.withResolvers();
  const runWrite = store.writes.run.bind(store.writes);
  store.writes.run = (sessionId, work) => {
    const pending = runWrite(sessionId, work);
    if (sessionId === f.run.sessionId) queued.resolve();
    return pending;
  };
  const recovery = store.recoverWorkspace(f.workspace);
  void recovery.then(() => queued.reject(new Error('Recovery finished before queuing the selected task')), queued.reject);
  try { await queued.promise; }
  finally { resumeRemoval.resolve(); }
  await Promise.all([deletion, recovery]);
  assert.equal(await exists(join(f.app, 'runs', hash(f.run.sessionId) + '.json')), false,
    'A recovery snapshot must not recreate the pointer after deletion settled');
  assert.equal(store.directory(f.run.sessionId), undefined);
  assert.equal(await exists(f.run.directory), false);
  const restarted = new RunStore(f.app); await restarted.load([f.workspace]);
  assert.deepEqual((await restarted.list()).map(run => run.sessionId), [f.other.sessionId]);
}));

test('rejects a stale task identity before deleting any file', () => fixture(async f => {
  await assert.rejects(f.store.deleteRun(f.run.sessionId, 'different-created-at'), error => error.code === 'RUN_DELETE_CONFLICT');
  assert.equal(await exists(join(f.run.directory, '审计记录.docx')), true);
  assert.equal(await exists(f.run.inputDirectory), true);
}));

test('a failed filesystem operation is reported and remains retryable after restart', () => fixture(async f => {
  const blocked = new RunStore(f.app, async (path, options) => {
    if (path === f.run.directory) throw Object.assign(new Error('Word is locked'), { code: 'EPERM' });
    return rm(path, options);
  });
  await assert.rejects(blocked.deleteRun(f.run.sessionId, f.run.createdAt), error => error.code === 'EPERM');
  const restarted = new RunStore(f.app); await restarted.load();
  assert.ok((await restarted.list()).some(run => run.sessionId === f.run.sessionId));
  await assert.rejects(restarted.ensure({ workspace: f.workspace, sessionId: f.run.sessionId }), error => error.code === 'RUN_DELETE_PENDING');
  await restarted.deleteRun(f.run.sessionId, f.run.createdAt);
  assert.equal(await exists(f.run.directory), false);
  assert.equal(await exists(f.other.directory), true);
}));

test('launch metadata cleanup preserves a different pending launch', () => fixture(async f => {
  const launches = new LaunchStore(f.app);
  const launch = await launches.begin({ requestId: 'pending-other', title: 'Other', target: 'existing',
    files: [{ name: 'items.xlsx', bytes: 1, role: 'items' }, { name: 'materials.zip', bytes: 1, role: 'materials' }] });
  await launches.deleteSession(f.run.sessionId);
  assert.equal((await launches.read()).requestId, launch.requestId);
  await launches.deleteSession(launch.sessionId);
  assert.equal(await launches.read(), null);
  assert.equal(await launches.forSession(launch.sessionId), null);
  assert.equal(await readFile(f.original, 'utf8'), 'external original');
}));

test('partial metadata cleanup keeps a restartable deletion target after result files are gone', () => fixture(async f => {
  await assert.rejects(f.store.deleteRun(f.run.sessionId, f.run.createdAt, async () => {
    throw Object.assign(new Error('metadata is locked'), { code: 'EPERM' });
  }), error => error.code === 'EPERM');
  assert.equal(await exists(f.run.directory), false);
  const restarted = new RunStore(f.app); await restarted.load([f.workspace]);
  assert.ok((await restarted.list()).some(run => run.sessionId === f.run.sessionId));
  await restarted.deleteRun(f.run.sessionId, f.run.createdAt);
  assert.ok(!(await restarted.list()).some(run => run.sessionId === f.run.sessionId));
}));

test('a task cannot delete a different round by changing its saved input path', () => fixture(async f => {
  await writeFile(join(f.run.directory, 'run.json'), JSON.stringify({ ...f.run, inputDirectory: f.other.inputDirectory }));
  await assert.rejects(f.store.deleteRun(f.run.sessionId, f.run.createdAt), error => error.code === 'RUN_DELETE_PATH');
  assert.equal(await exists(f.other.inputDirectory), true);
  assert.equal(await exists(join(f.run.directory, '审计记录.docx')), true);
}));

test('the Host waits for native stop settlement and archives before physical deletion', () => fixture(async f => {
  const order = [];
  let settle;
  const idle = new Promise(resolve => { settle = resolve; });
  const waiting = Promise.withResolvers();
  const live = { cancel: () => order.push('cancel'), whenIdle: () => { order.push('wait'); waiting.resolve(); return idle; } };
  const host = {
    runs: f.store,
    launches: new LaunchStore(f.app),
    exporter: new WordExporter('unused-in-this-ordering-fixture', {}),
    checklistCache: new Map(),
    nativeHeader: AuditDesktop.prototype.nativeHeader,
    sessionState: AuditDesktop.prototype.sessionState,
    sessions: { get: () => undefined },
    nativeContext: async () => ({ sessionId: f.run.sessionId, workspace: f.workspace }),
    ctx: { sessions: { get: () => undefined },
      get: name => name === 'workspaceRegistry' ? { archiveSession: async () => { order.push('archive'); } }
      : name === 'sessionPersistence' ? { stat: async () => ({ header: { cwd: f.workspace } }) }
      : name === 'agents' ? { get: () => live } : undefined },
    service: { deleteRun: async (sessionId, createdAt, cleanup) => {
      order.push('delete'); await f.store.deleteRun(sessionId, createdAt, cleanup);
    } },
  };
  const deletion = AuditDesktop.prototype.deleteRun.call(host, f.run.sessionId, f.run.createdAt);
  void deletion.then(() => waiting.reject(new Error('Deletion finished without waiting for native work')), waiting.reject);
  await waiting.promise;
  assert.deepEqual(order, ['archive', 'cancel', 'wait']);
  assert.equal(await exists(f.run.directory), true);
  settle();
  assert.deepEqual(await deletion, { deleted: true, sessionId: f.run.sessionId, archived: true, sessionPresent: true });
  assert.deepEqual(order, ['archive', 'cancel', 'wait', 'delete']);
  assert.equal(await exists(f.run.directory), false);
}));

test('deletion still removes audit-owned files when the native conversation is already gone', () => fixture(async f => {
  const order = [];
  const host = {
    runs: f.store,
    launches: new LaunchStore(f.app),
    exporter: new WordExporter('unused-in-this-missing-session-fixture', {}),
    checklistCache: new Map(),
    nativeHeader: AuditDesktop.prototype.nativeHeader,
    sessionState: AuditDesktop.prototype.sessionState,
    ctx: { sessions: { get: () => undefined },
      get: name => name === 'sessionPersistence' ? { stat: async () => undefined }
        : name === 'workspaceRegistry' ? { archiveSession: async () => { order.push('archive'); } } : undefined },
    service: { deleteRun: async (sessionId, createdAt, cleanup) => {
      order.push('delete'); await f.store.deleteRun(sessionId, createdAt, cleanup);
    } },
  };
  assert.deepEqual(await AuditDesktop.prototype.deleteRun.call(host, f.run.sessionId, f.run.createdAt),
    { deleted: true, sessionId: f.run.sessionId, archived: false, sessionPresent: false });
  assert.deepEqual(order, ['delete'], 'A missing Session must not require or attempt native archiving');
  assert.equal(await exists(f.run.directory), false);
  assert.equal(await exists(f.run.inputDirectory), false);
}));

test('deletion proceeds without the native workspace registry instead of reporting a false native outage', () => fixture(async f => {
  const order = [];
  const host = {
    runs: f.store,
    launches: new LaunchStore(f.app),
    exporter: new WordExporter('unused-in-this-no-registry-fixture', {}),
    checklistCache: new Map(),
    nativeHeader: AuditDesktop.prototype.nativeHeader,
    sessionState: AuditDesktop.prototype.sessionState,
    ctx: { sessions: { get: () => undefined },
      get: name => name === 'sessionPersistence' ? { stat: async () => ({ header: { cwd: f.workspace } }) } : undefined },
    service: { deleteRun: async (sessionId, createdAt, cleanup) => {
      order.push('delete'); await f.store.deleteRun(sessionId, createdAt, cleanup);
    } },
  };
  assert.deepEqual(await AuditDesktop.prototype.deleteRun.call(host, f.run.sessionId, f.run.createdAt),
    { deleted: true, sessionId: f.run.sessionId, archived: false, sessionPresent: true });
  assert.deepEqual(order, ['delete']);
  assert.equal(await exists(f.run.directory), false);
  assert.equal(await exists(f.run.inputDirectory), false);
}));

test('successful deletion clears only the owner writer recovery siblings and cannot restore its pointer', () => fixture(async f => {
  const pointer = join(f.app, 'runs', hash(f.run.sessionId) + '.json');
  const before = await readFile(pointer);
  const backup = pointer + '.11111111-1111-1111-1111-111111111111.bak';
  const temporary = pointer + '.22222222-2222-2222-2222-222222222222.tmp';
  const unrelated = pointer + '.manual-notes.bak';
  await writeFile(backup, before); await writeFile(temporary, before); await writeFile(unrelated, 'keep');
  await f.store.deleteRun(f.run.sessionId, f.run.createdAt);
  for (const path of [pointer, backup, temporary]) assert.equal(await exists(path), false);
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  await assert.rejects(new RunStore(f.app).read(f.run.sessionId), error => error.code === 'RUN_NOT_FOUND');
}));

test('business cleanup removes verified same-task legacy Word without changing another legacy result', () => fixture(async f => {
  const legacy = join(f.app, '成果', hash(f.run.sessionId).slice(0, 32));
  const otherLegacy = join(f.app, '成果', hash(f.other.sessionId).slice(0, 32));
  for (const [directory, sessionId] of [[legacy, f.run.sessionId], [otherLegacy, f.other.sessionId]]) {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'result.json'), JSON.stringify({ schemaVersion: 1, sessionId, workspace: f.workspace }));
    await writeFile(join(directory, '审计记录.docx'), 'human legacy word');
  }
  const service = new AuditService(f.app, {}, f.store);
  await service.deleteRun(f.run.sessionId, f.run.createdAt);
  assert.equal(await exists(legacy), false);
  assert.equal(await exists(otherLegacy), true);
  assert.equal(await exists(f.other.directory), true);
}));

test('container single-workspace deletion moves readable project folders into .trash 7-day recycle bin and prunes empty root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audit-container-trash-'));
  try {
    const workspace = join(root, '工作空间'), app = join(root, 'app');
    await mkdir(workspace);
    const original = join(root, '结算审定单.pdf');
    await writeFile(original, 'real settlement bytes');
    const store = new RunStore(app);
    store.setTrashWorkspaceRoot(workspace);
    const run = await store.ensure({ workspace, sessionId: 'web-trash-session' }, '2026年配网改造工程结算审计');
    assert.ok(run.directory.includes('2026年配网改造工程结算审计-'), 'Task directory must include human-readable Chinese project prefix');
    await store.importFile({ workspace, sessionId: run.sessionId }, original, '结算审定单.pdf', 'materials');
    await writeFile(join(run.directory, '审计记录.docx'), 'formal record docx');

    await store.deleteRun(run.sessionId, run.createdAt);
    assert.equal(await exists(run.directory), false);
    assert.equal(await exists(run.inputDirectory), false);
    assert.equal(await exists(join(workspace, '项目审计专员')), false, 'Empty employee folder is pruned when last task moves to trash');

    const trashIndex = JSON.parse(await readFile(join(workspace, '.trash', 'index.json'), 'utf8'));
    assert.equal(trashIndex.version, 1);
    assert.equal(trashIndex.items.length, 2);
    for (const item of trashIndex.items) {
      assert.equal(item.is_folder, true);
      assert.ok(item.origPath.startsWith('项目审计专员/'));
      assert.ok(await exists(join(workspace, '.trash', item.storedName)));
      assert.ok(Date.parse(item.expiresAt) > Date.parse(item.deletedAt));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
