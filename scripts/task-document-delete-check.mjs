/** Real Word/Service/RunStore deletion ordering; disposable synthetic directories, zero model requests. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import JSZip from 'jszip';
import { References } from '../lib/core/references.js';
import { RunStore } from '../lib/core/runs.js';
import { LaunchStore } from '../lib/core/launches.js';
import { AuditService } from '../lib/core/service.js';
import { WordExporter } from '../lib/core/exporter.js';
import { AuditDesktop } from '../lib/plugin.js';
const exists = path => access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
const settled = promise => promise.then(value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }));

async function fixture(operation, work) {
  const root = await mkdtemp(join(tmpdir(), 'audit-document-delete-'));
  try {
    const workspace = join(root, 'workspace'), app = join(root, 'app');
    await mkdir(workspace);
    const original = join(workspace, 'original.txt');
    await writeFile(original, 'Synthetic approved project.');
    const refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'refs'));
    await refs.load();
    const runs = new RunStore(app), sc = { workspace, sessionId: 'QATemp-document-' + operation };
    const service = new AuditService(app, refs, runs);
    await service.begin(sc, { project: { name: 'Synthetic Word deletion fixture' },
      items: [{ id: 'one', title: 'Synthetic approval check', source: 'synthetic-checklist#Sheet1!A2:B2' }] });
    const input = await runs.importFile(sc, original, 'original.txt', 'materials');
    const content = await readFile(join(workspace, input.path), 'utf8');
    const receipt = await runs.recordRead(sc.sessionId, { path: input.path, operation: 'audit_read', mode: 'text', locator: '全文', offset: 0, length: content.length });
    await runs.captureReadResult(sc.sessionId, { path: input.path, locator: '全文', text: content }, { receiptId: receipt.id });
    await service.writeRecord(sc, { itemId: 'one', body: 'Synthetic project approval was checked.', findings: [],
      evidence: [{ path: input.path, locator: '全文', receiptId: receipt.id, origin: 'text', quote: content, support: 'The synthetic original states approval.' }] });
    const run = await runs.read(sc.sessionId), other = await runs.ensure({ workspace, sessionId: 'QATemp-keep-other' });
    const exporter = new WordExporter(fileURLToPath(new URL('../assets/templates/', import.meta.url)), service);
    const launches = new LaunchStore(app), archived = [];
    // Only native archive admission is a boundary fixture; all audit writes/deletion/Word methods are real.
    const registry = { archiveSession: async id => { archived.push(id); } };
    const host = { runs, launches, service, exporter, checklistCache: new Map(),
      nativeHeader: AuditDesktop.prototype.nativeHeader,
      sessionState: AuditDesktop.prototype.sessionState,
      nativeContext: async () => sc,
      ctx: { get: name => name === 'workspaceRegistry' || name === 'workspaces' ? registry : undefined } };
    await work({ root, workspace, original, runs, service, exporter, host, sc, run, other, archived });
  } finally { await rm(root, { recursive: true, force: true }); }
}

for (const operation of ['open', 'export', 'save', 'new-version']) {
  test(`task deletion waits for an in-flight real Word ${operation} and rejects later document writes`, { timeout: 20000 }, () => fixture(operation, async f => {
    let revision = (await f.service.get(f.sc.sessionId)).revision;
    let savedDocument, editedBytes;
    if (operation === 'save' || operation === 'new-version') {
      savedDocument = await f.exporter.openDocument(f.sc.sessionId, 'record');
      const zip = await JSZip.loadAsync(savedDocument.bytes);
      const xml = await zip.file('word/document.xml').async('string');
      zip.file('word/document.xml', xml.replace('</w:body>', '<w:p><w:r><w:t>QATemp human edit retained until deletion</w:t></w:r></w:p></w:body>'));
      editedBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      if(operation==='new-version'){
        savedDocument=await f.exporter.saveDocument(f.sc.sessionId,'record',savedDocument.digest,editedBytes);
        const reviewed=await f.service.get(f.sc.sessionId);reviewed.records[0].body='Synthetic newly reviewed conclusion.';
        revision=(await f.service.save(f.sc.sessionId,reviewed.revision,reviewed)).revision;
      }
    }
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const realWrite = f.exporter.writeDocument.bind(f.exporter);
    let paused = false;
    f.exporter.writeDocument = async (...args) => {
      if (!paused) { paused = true; entered.resolve(); await release.promise; }
      return realWrite(...args);
    };
    const word = settled(operation === 'open' ? f.exporter.openDocument(f.sc.sessionId, 'record')
      : operation === 'export' ? f.exporter.export(f.sc.sessionId, revision)
        : operation==='new-version'?f.exporter.createNewDocument(f.sc.sessionId,'record',revision,savedDocument.digest)
          : f.exporter.saveDocument(f.sc.sessionId, 'record', savedDocument.digest, editedBytes));
    void word.then(result => { if (!paused) entered.reject(result.reason || new Error('Word finished without reaching its actual writer')); });
    await entered.promise;
    // Observe the existing writer's admission without changing execution or lock ordering.
    const queued = Promise.withResolvers(), realRun = f.exporter.writes.run.bind(f.exporter.writes);
    f.exporter.writes.run = (sessionId, action) => {
      const pending = realRun(sessionId, action);
      if (sessionId === f.sc.sessionId) queued.resolve('word-writer-queued');
      return pending;
    };
    const deletion = settled(AuditDesktop.prototype.deleteRun.call(f.host, f.sc.sessionId, f.run.createdAt));
    let first;
    try {
      first = await Promise.race([queued.promise, deletion.then(() => 'deletion-settled-first')]);
    } finally { release.resolve(); }
    const [wordResult, deleteResult] = await Promise.all([word, deletion]);
    assert.equal(first, 'word-writer-queued', 'Deletion must join the owner Word writer before claiming physical deletion completed');
    assert.equal(wordResult.status, 'fulfilled', `The admitted ${operation} must finish before physical cleanup: ${wordResult.reason?.message || ''}`);
    assert.equal(deleteResult.status, 'fulfilled', deleteResult.reason?.message);
    assert.deepEqual(deleteResult.value, { deleted: true, sessionId: f.sc.sessionId, archived: true, sessionPresent: true });
    assert.deepEqual(f.archived, [f.sc.sessionId]);
    assert.equal(await exists(f.run.directory), false);
    assert.equal(await exists(join(f.run.directory,'文稿历史')),false,'Retained historical DOCX belongs to the deleted task');
    assert.equal(await exists(f.run.inputDirectory), false);
    await assert.rejects(f.exporter.openDocument(f.sc.sessionId, 'record'));
    await assert.rejects(f.exporter.export(f.sc.sessionId, revision));
    await assert.rejects(f.exporter.createNewDocument(f.sc.sessionId,'record',revision,savedDocument?.digest||'stale-digest'));
    const lateBytes = operation === 'save' ? editedBytes : wordResult.value.bytes;
    if (lateBytes) await assert.rejects(f.exporter.saveDocument(f.sc.sessionId, 'record', savedDocument?.digest || 'stale-digest', lateBytes));
    assert.equal(await exists(f.run.directory), false, 'Late document operations must not recreate deleted output');
    assert.equal(await exists(f.run.inputDirectory), false);
    assert.equal(await readFile(f.original, 'utf8'), 'Synthetic approved project.');
    assert.equal(await exists(f.other.directory), true);
    assert.equal(await exists(f.other.inputDirectory), true);
  }));
}
