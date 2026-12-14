import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { AuditDesktop } from '../lib/plugin.js';
import { existingInside, AuditError } from '../lib/core/util.js';

// Exercise the actual shipped Fetch handler with synthetic files and session headers.
// The existing renderer's real Java/PNG work remains the format-matrix gate.
const root = await realpath(await mkdtemp(join(tmpdir(), 'audit-ofd-preview-')));
const workspace = join(root, '工作目录'), outside = join(root, 'outside');
await mkdir(workspace); await mkdir(outside);
const original = join(workspace, '原件.ofd');
await writeFile(original, 'synthetic immutable OFD');
await writeFile(join(outside, 'outside.ofd'), 'outside');
const sha = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const before = await sha(original), calls = [], stats = [];
const signalController = new AbortController();
const plugin = Object.create(AuditDesktop.prototype);
plugin.ctx = {
  sessions: { get: id => id === 'live' ? { header: { cwd: workspace } } : undefined },
  get: name => name === 'sessionPersistence' ? { stat: async (id, options) => {
    stats.push({ id, signal: options?.signal });
    return id === 'stored' ? { header: { cwd: workspace } } : undefined;
  } } : undefined,
};
plugin.sessionRequests = { run: (_id, fn) => fn() };
plugin.reader = { read: async (cwd, path, options, signal) => {
  signal?.throwIfAborted();
  const source = await existingInside(cwd, path);
  if (options.page > 3) throw new AuditError('PAGE_RANGE', 'OFD共3页');
  calls.push({ cwd, source, options, signal });
  const dir = join(cwd, '.audit-temp-test'); await mkdir(dir, { recursive: true });
  const imagePath = join(dir, 'page.png');
  await writeFile(imagePath, Buffer.from('89504e470d0a1a0a', 'hex'));
  return { imagePath, locator: `OFD第${options.page}页`, page: options.page, pageCount: 3 };
} };
const request = (sessionId, path = '原件.ofd', page = 2, signal) => plugin.route(new Request('http://synthetic/api/audit-desktop/data', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'previewOFD', sessionId, path, page, workspace: outside }), signal,
}));
let checks = 0;
async function check(name, run) { await run(); checks++; console.log('PASS ' + name); }
try {
  await check('live session uses authoritative cwd and returns workspace PNG only', async () => {
    const response = await request('live', '原件.ofd', 2, signalController.signal);
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    const value = await response.json();
    assert.equal(value.path, relative(workspace, join(workspace, '.audit-temp-test', 'page.png')));
    assert.equal(value.originalPath, '原件.ofd');
    assert.equal(value.page, 2); assert.equal(value.pageCount, 3);
    assert.equal(calls.at(-1).cwd, workspace);
    assert.deepEqual(calls.at(-1).options, { mode: 'image', page: 2 });
    assert.ok(calls.at(-1).signal instanceof AbortSignal);
    assert.equal(stats.length, 0);
    assert.equal(await sha(original), before);
  });
  await check('historical nonlive session uses persisted header without reopening writer', async () => {
    assert.equal((await request('stored')).status, 200);
    assert.equal(stats.at(-1).id, 'stored');
    assert.ok(stats.at(-1).signal instanceof AbortSignal);
  });
  await check('unknown session cannot borrow supplied client workspace', async () => {
    const count = calls.length;
    assert.ok((await request('unknown')).status >= 400);
    assert.equal(calls.length, count);
  });
  await check('workspace traversal and external symlink are rejected by existing read boundary', async () => {
    assert.ok((await request('live', '../outside/outside.ofd')).status >= 400);
    await symlink(outside, join(workspace, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.ok((await request('live', 'external/outside.ofd')).status >= 400);
    assert.equal(await sha(original), before);
  });
  await check('page errors and cancellation do not change original', async () => {
    assert.ok((await request('live', '原件.ofd', 4)).status >= 400);
    const canceled = new AbortController(); canceled.abort();
    assert.ok((await request('live', '原件.ofd', 1, canceled.signal)).status >= 400);
    assert.equal(await sha(original), before);
  });
  console.log(`ofd-preview-check: ${checks} passed`);
} finally { await rm(root, { recursive: true, force: true }); }
