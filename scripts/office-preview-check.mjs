/** Shared audit Office conversion at the real Host boundary and with the existing offline runtime. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, access, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AuditDesktop } from '../lib/plugin.js';
import { DocumentReader } from '../lib/io/reader.js';
import { runtimePaths } from '../lib/io/process.js';
import { RunStore } from '../lib/core/runs.js';
const exists = path => access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(work) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'audit-office-preview-')));
  try { const workspace = join(root, 'workspace'); await mkdir(workspace); await work({ root, workspace }); }
  finally { await rm(root, { recursive: true, force: true }); }
}
async function request(host, body) {
  return AuditDesktop.prototype.handleRequest.call(host, new Request('http://127.0.0.1/api/audit-desktop/data', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
}
test('Office evidence preview uses the original native Session header and shared reader result', () => fixture(async ({ workspace }) => {
  const inputDirectory = join(workspace, 'task-input'); await mkdir(inputDirectory);
  await writeFile(join(inputDirectory, 'converted.pdf'), '%PDF-1.4\n');
  const calls = [];
  const host = { ctx: { sessions: { get: () => undefined }, get: name => name === 'sessionPersistence'
    ? { stat: async id => { assert.equal(id, 'cold-original-session'); return { header: { cwd: workspace } }; } } : undefined },
    runs: { withRun: async (_id, work) => work({ workspace, inputDirectory }) },
    reader: { previewOffice: async (...args) => { calls.push(args); return { path: 'task-input/converted.pdf', originalPath: 'original.docx' }; } } };
  const response = await request(host, { action: 'previewOffice', sessionId: 'cold-original-session', path: 'original.docx' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).path.replaceAll('\\', '/'), 'task-input/converted.pdf');
  assert.deepEqual(calls[0].slice(0, 2), [workspace, 'original.docx']);
  assert.ok(calls[0][2] instanceof AbortSignal);
  assert.equal(calls[0][3], inputDirectory, 'Only the server-selected task input tree may own conversion output');
}));
test('Office preview refuses a session without a native workspace before conversion', async () => {
  let called = false;
  const host = { ctx: { sessions: { get: () => undefined }, get: () => undefined },
    reader: { previewOffice: async () => { called = true; } } };
  const response = await request(host, { action: 'previewOffice', sessionId: 'missing-session', path: 'original.docx' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'NO_WORKSPACE');
  assert.equal(called, false);
});
test('task deletion waits for an admitted Office preview and late previews cannot recreate task copies', () => fixture(async ({ root, workspace }) => {
  const runs = new RunStore(join(root, 'audit-data'));
  const run = await runs.ensure({ sessionId: 'office-preview-delete-race', workspace });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let previewEntered = false, previewAdmitted = false;
  const actualWrite = runs.writes.run.bind(runs.writes);
  runs.writes.run = (id, work) => {
    if (id === run.sessionId && !previewEntered) previewAdmitted = true;
    return actualWrite(id, work);
  };
  const host = { runs, ctx: { sessions: { get: () => ({ header: { cwd: workspace } }) } },
    reader: { previewOffice: async (_workspace, _path, _signal, owner) => {
      previewEntered = true; entered.resolve(); await release.promise;
      const output = join(owner, '.audit-temp-controlled'); await mkdir(output, { recursive: true });
      await writeFile(join(output, 'preview.pdf'), '%PDF-1.4\n');
      return { path: join(output, 'preview.pdf'), originalPath: 'synthetic.docx' };
    } } };
  const preview = request(host, { action: 'previewOffice', sessionId: run.sessionId, path: 'synthetic.docx' });
  void preview.then(() => { if (!previewEntered) entered.reject(new Error('The preview did not reach its real conversion boundary')); }, entered.reject);
  await entered.promise;
  const deletion = runs.deleteRun(run.sessionId, run.createdAt);
  // When the old preview never joined the writer, finish deletion while its
  // conversion is paused: that is the concrete resurrection window to guard.
  try { if (!previewAdmitted) await deletion; }
  finally { release.resolve(); }
  const [response] = await Promise.all([preview, deletion]);
  assert.equal(response.status, 200);
  assert.equal(previewAdmitted, true, 'The conversion must hold the existing RunStore writer through its output write');
  assert.equal(await exists(run.inputDirectory), false);
  assert.equal(await exists(run.directory), false);
  const late = await request(host, { action: 'previewOffice', sessionId: run.sessionId, path: 'synthetic.docx' });
  assert.equal(late.status, 404);
  assert.equal(await exists(run.inputDirectory), false);
}));
test('Office preview reuses the packaged converter and its PDF disappears with the owning task', {
  skip: process.env.DSH_AUDIT_RUNTIME ? false : 'Set DSH_AUDIT_RUNTIME explicitly to exercise the actual packaged Office converter',
}, () => fixture(async ({ root, workspace }) => {
  const reader = new DocumentReader(runtimePaths(process.env.DSH_AUDIT_RUNTIME));
  const source = join(workspace, 'synthetic.docx');
  await copyFile(fileURLToPath(new URL('../assets/templates/record.docx', import.meta.url)), source);
  const before = hash(await readFile(source));
  const runs = new RunStore(join(root, 'audit-data'));
  const run = await runs.ensure({ sessionId: 'office-preview-owner', workspace });
  let target;
  try {
    const preview = await reader.previewOffice(workspace, 'synthetic.docx', undefined, run.inputDirectory);
    target = join(workspace, preview.path);
    assert.equal((await readFile(target)).subarray(0, 5).toString('ascii'), '%PDF-');
    const page = await reader.read(workspace, preview.path, { mode: 'text', page: 1 });
    assert.ok(page.pageCount >= 1 && page.text.length > 0);
    assert.equal(hash(await readFile(source)), before);
    await assert.rejects(reader.previewOffice(workspace, '../outside.docx'));
    const aborted = new AbortController(); aborted.abort();
    await assert.rejects(reader.previewOffice(workspace, 'synthetic.docx', aborted.signal));
    await runs.deleteRun(run.sessionId, run.createdAt);
    assert.equal(await exists(target), false, 'Physical task deletion must also remove its generated Office PDF');
  } finally { await reader.dispose(); }
  assert.equal(await exists(target), false);
  assert.equal(hash(await readFile(source)), before);
}));
