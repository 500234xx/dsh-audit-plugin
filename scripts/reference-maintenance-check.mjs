import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { References } from '../lib/core/references.js';

const root = await mkdtemp(join(tmpdir(), 'audit-reference-maintenance-'));
const bundled = fileURLToPath(new URL('../assets/reference/', import.meta.url));
let checks = 0;
async function check(name, work) { await work(); checks++; console.log('PASS ' + name); }
const refs = new References(bundled, join(root, 'override'));
try {
  await refs.load();
  await check('legacy CSV counts and immutable snapshot survive maintenance', async () => {
    assert.equal(refs.policies.length, 63); assert.equal(refs.classifications.length, 884);
    assert.equal(refs.status().policy.valid, true);
    const snapshot = refs.snapshot(); snapshot.policies[0].text = 'caller mutation';
    assert.notEqual(refs.policies[0].text, 'caller mutation');
    const search = refs.search('policy', '', 2, 2);
    assert.equal(search.results.length, 2); assert.equal(search.nextOffset, 4);
    search.results[0].text = 'search mutation'; assert.notEqual(refs.policies[2].text, 'search mutation');
    assert.throws(() => refs.search('policy', '', 0, 0), e => e.code === 'INVALID_REFERENCE');
  });
  const originalSnapshot = refs.snapshot();
  let added;
  await check('add edit export and reload preserve stable IDs and quoted fields', async () => {
    const value = { documentNumber: '测试〔2026〕1号', name: '测试政策', article: '第一条', text: '含逗号,引号"及\n换行' };
    const created = await refs.upsert('policy', value, refs.digest);
    added = created.entry;
    assert.ok(added.id); assert.equal(refs.policy(added.id).text, value.text);
    await refs.upsert('policy', { ...added, text: '修改后政策正文' }, refs.digest);
    assert.equal(refs.policy(added.id).text, '修改后政策正文');
    assert.deepEqual(refs.exportCsv('policy').split('\r\n')[0], 'id,documentNumber,name,article,text');
    const copy = new References(bundled, join(root, 'reload')); await copy.load();
    await copy.importCsv('policy', refs.exportCsv('policy'), copy.digest);
    assert.deepEqual(copy.policies, refs.policies);
    assert.deepEqual(originalSnapshot.policies.length, 63);
    assert.notEqual(originalSnapshot.digest, refs.digest);
  });
  await check('classification edit keeps identity and examples through CSV roundtrip', async () => {
    const entry = refs.classification(refs.classifications[0].id);
    const examples = ['说明,一', '说明"二\n续行'];
    const edited = await refs.upsert('classification', { ...entry, levels: [...entry.levels.slice(0, 2), '测试三级名称'], examples }, refs.digest);
    assert.equal(edited.entry.id, entry.id);
    const copy = new References(bundled, join(root, 'classes')); await copy.load();
    await copy.importCsv('classification', refs.exportCsv('classification'), copy.digest);
    assert.deepEqual(copy.classification(entry.id).examples, examples);
  });
  await check('stale concurrent update rejected and old reference snapshot unchanged', async () => {
    const version = refs.digest;
    const jobs = await Promise.allSettled([
      refs.upsert('policy', { ...added, text: '并发第一稿' }, version),
      refs.upsert('policy', { ...added, text: '并发第二稿' }, version),
    ]);
    assert.equal(jobs.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(jobs.find(x => x.status === 'rejected').reason.code, 'REVISION_CONFLICT');
    assert.equal(originalSnapshot.policies.length, 63);
  });
  await check('invalid imports leave active file and memory untouched', async () => {
    const path = join(root, 'override', 'policies.csv');
    const before = await readFile(path, 'utf8'); const digest = refs.digest;
    await assert.rejects(refs.importCsv('policy', '编号,切片\n1,坏内容', digest), e => e.code === 'INVALID_POLICY_CSV');
    await assert.rejects(refs.importCsv('policy', '', digest), e => e.code === 'EMPTY_REFERENCES');
    await assert.rejects(refs.importCsv('policy', 'id,documentNumber,name,article,text\nx,n,N,a,t\nx,n,N,b,t', digest), e => e.code === 'DUPLICATE_REFERENCE');
    assert.equal(await readFile(path, 'utf8'), before); assert.equal(refs.digest, digest);
    assert.ok(!(await readdir(join(root, 'override'))).some(x => x.endsWith('.tmp')));
  });
  await check('delete is versioned and unknown entries never silently insert or disappear', async () => {
    await refs.remove('policy', added.id, refs.digest);
    assert.throws(() => refs.policy(added.id), e => e.code === 'UNKNOWN_POLICY');
    await assert.rejects(refs.remove('policy', added.id, refs.digest), e => e.code === 'UNKNOWN_REFERENCE');
    await assert.rejects(refs.upsert('policy', { ...added, id: 'missing-id' }, refs.digest), e => e.code === 'UNKNOWN_REFERENCE');
    await assert.rejects(refs.upsert('policy', { name: '未填全' }, refs.digest), e => e.code === 'INVALID_REFERENCE');
  });
  await check('broken optional policy reports state without disabling classifications and can be repaired', async () => {
    const override = join(root, 'broken'); await mkdir(override);
    await writeFile(join(override, 'policies.csv'), '切片\n不可解析政策');
    const broken = new References(bundled, override); await broken.load();
    assert.equal(broken.policies.length, 0); assert.equal(broken.classifications.length, 884);
    assert.equal(broken.status().policy.valid, false); assert.ok(broken.status().policy.error);
    await broken.importCsv('policy', refs.exportCsv('policy'), broken.digest);
    assert.equal(broken.status().policy.valid, true);
  });
  await check('legacy file update remains compatible and validates before replacing', async () => {
    const legacy = join(root, 'legacy.csv'); await writeFile(legacy, await readFile(join(bundled, 'policies.csv')));
    await refs.update('policy', legacy, refs.digest); assert.equal(refs.policies.length, 63);
    const expected = refs.digest; await writeFile(legacy, '切片\n损坏');
    await assert.rejects(refs.update('policy', legacy, expected), e => e.code === 'INVALID_POLICY_CSV');
    assert.equal(refs.digest, expected);
  });
  await check('intentional empty policy is valid while deleting the only classification cannot break the audit', async () => {
    const copy = new References(bundled, join(root, 'empty')); await copy.load();
    await copy.importCsv('policy', 'id,documentNumber,name,article,text\r\n', copy.digest);
    assert.equal(copy.status().policy.valid, true); assert.equal(copy.policies.length, 0);
    await copy.importCsv('classification', 'id,level1,level2,level3,examples\r\nonly,一级,二级,三级,[]\r\n', copy.digest);
    await assert.rejects(copy.remove('classification', 'only', copy.digest), e => e.code === 'EMPTY_REFERENCES');
    assert.equal(copy.classifications.length, 1);
  });
  console.log(JSON.stringify({ checks, failures: 0 }));
} finally { await rm(root, { recursive: true, force: true }); }
