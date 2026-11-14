/** Real current-run persistence with synthetic facts; no model, Office or audit input. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { References } from '../lib/core/references.js';
import { RunStore } from '../lib/core/runs.js';
import * as util from '../lib/core/util.js';
// Use the actual service source, as runtime-flow does for the plugin boundary.
// This also runs before host dependencies have been built on this local machine.
const raw = await readFile(process.env.AUDIT_SERVICE_SOURCE || new URL('../src/core/service.ts', import.meta.url), 'utf8');
const code = stripTypeScriptTypes(raw, { mode: 'transform' }).replace(/^import[^\n]*\n/gm, '').replaceAll('export class ', 'class ').replaceAll('export function ', 'function ');
const bindings = { mkdir, readdir, readFile, basename, join, resolve, References, ...util };
const AuditService = Function(...Object.keys(bindings), code + '\nreturn AuditService;')(...Object.values(bindings));
const root = await mkdtemp(join(tmpdir(), 'audit-material-absence-'));
let passed = 0, failed = 0;
async function check(name, work) { try { await work(); passed++; console.log('PASS ' + name); } catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message); } }
try {
  const workspace = join(root, 'workspace'); await mkdir(workspace);
  const references = new References(resolve('assets/reference'), join(root, 'refs')); await references.load();
  const runs = new RunStore(join(root, 'data')); await runs.load();
  const ctx = { sessionId: 'synthetic-material-absence', workspace };
  const source = join(root, 'source.txt'); await writeFile(source, '合成原文：要求交付报告。另有实际金额差异。');
  const input = await runs.importFile(ctx, source, '合同.txt');
  await runs.recordRead(ctx.sessionId, { path: input.path, stage: 'text_read', mode: 'text', text: await readFile(source,'utf8'), length: 30 });
  const service = new AuditService(join(root, 'data'), references, runs);
  await service.begin(ctx, { project: { name: '合成项目' }, items: [{ id: 'one', title: '交付核查', source: '合成事项表第1行' }] });
  class Service { static init = Symbol('init'); constructor(ctx) { this.ctx = ctx; } }
  const scopeCode = stripTypeScriptTypes(await readFile(new URL('../src/scope.ts', import.meta.url), 'utf8'), { mode: 'transform' }).replace(/^import[^\n]*\n/gm, '').replace('export default class ', 'class ');
  const Scope = Function('Service', 'defineTool', 'AuditError', 'int', 'text', 'AUDIT_PROMPT', scopeCode + '\nreturn AuditScope;')(Service, value => value, util.AuditError, util.int, util.text, '合成核查规则');
  const tools = new Map();
  const runtime = { service, runs, ensureRun: c => runs.ensure(c, '', references.snapshot()), reportError: (c, operation, error, path, itemId) => runs.recordError(c.sessionId, { operation, code: error.code || 'IO_ERROR', message: error.message, ...(path ? { path } : {}), ...(itemId ? { itemId } : {}) }) };
  const scope = new Scope({ auditDesktop: runtime, tools: { register: spec => tools.set(spec.name, spec) }, systemPrompt: { section: () => {} } });
  scope[Service.init]();
  const exec = { agent: { session: { id: ctx.sessionId, header: { cwd: workspace }, snapshotEvents:()=>[] } }, signal: new AbortController().signal };
  const save = value => tools.get('audit_record').execute(value, exec).then(JSON.parse);
  const evidence = [{ path: input.path, locator: '第1行', support: '合同要求交付，不能证明另一文件缺失', quote: '要求交付报告。' }];
  const anomalyEvidence = [{ path: input.path, locator: '第1行', support: '原文记录实际金额差异', quote: '另有实际金额差异。' }];
  const finding = { summary: '合成判断', body: '合成核查事实', missingEvidence: ['需继续核对交付材料'] };
  const record = findings => ({ itemId: 'one', body: '合成核查记录', evidence, findings });
  await check('current Agent findings require explicit basis before saving', async () => {
    const before = await service.get(ctx.sessionId);
    await assert.rejects(save(record([{ ...finding, kind: 'confirmed' }])), error => error.code === 'FINDING_BASIS_REQUIRED');
    assert.equal((await service.get(ctx.sessionId)).revision, before.revision);
  });
  await check('a read contract cannot turn not-located material into a confirmed finding', async () => {
    const before = await service.get(ctx.sessionId);
    await assert.rejects(save(record([{ ...finding, kind: 'confirmed', basis: 'material_not_located' }])), error => error.code === 'UNCONFIRMED_MATERIAL_ABSENCE');
    assert.equal((await service.get(ctx.sessionId)).revision, before.revision);
    assert.equal((await service.get(ctx.sessionId)).workpapers.length, 0);
  });
  await check('not-located material can save insufficient without attaching unread candidates', async () => {
    const saved = await save({ ...record([{ ...finding, kind: 'insufficient', basis: 'material_not_located' }]), evidence: [] });
    assert.equal(saved.outcome, 'insufficient'); assert.equal(saved.findings[0].basis, 'material_not_located');
    assert.equal(saved.evidence.length, 0); assert.equal((await service.get(ctx.sessionId)).workpapers.length, 0);
  });
  await check('documented factual anomalies retain the original confirmed workpaper path', async () => {
    const saved = await save({ ...record([{ ...finding, kind: 'confirmed', basis: 'documented_fact', missingEvidence: [], evidence: anomalyEvidence }]), evidence: anomalyEvidence });
    assert.equal(saved.outcome, 'issue'); assert.equal(saved.findings[0].basis, 'documented_fact');
    assert.equal(saved.findings[0].evidence[0].quote, '另有实际金额差异。');
    assert.equal((await service.get(ctx.sessionId)).workpapers.length, 1);
    const persisted = JSON.parse(await readFile(service.resultPath(ctx.sessionId), 'utf8'));
    assert.equal(persisted.records[0].findings[0].basis, 'documented_fact');
  });
  await check('unknown basis and an unspecified insufficiency gap fail explicitly', async () => {
    await assert.rejects(save(record([{ ...finding, kind: 'insufficient', basis: 'invented' }])), error => error.code === 'INVALID_FINDING_BASIS');
    await assert.rejects(save(record([{ ...finding, kind: 'insufficient', basis: 'material_not_located', missingEvidence: [] }])), error => error.code === 'MISSING_GAP');
  });
  await check('mixed factual anomaly and not-located material save one paper containing only the confirmed fact', async () => {
    const saved = await save({ ...record([
      { ...finding, kind: 'confirmed', basis: 'documented_fact', summary: '确认金额差异', body: '原文记录实际金额差异', missingEvidence: [], evidence: anomalyEvidence },
      { ...finding, kind: 'insufficient', basis: 'material_not_located', summary: '合成待定位资料', body: '仅待进一步查找报告' },
    ]), outcome: 'issue', evidence: anomalyEvidence });
    assert.equal(saved.outcome, 'issue'); assert.equal(saved.findings.length, 2);
    assert.equal(saved.findings[0].evidence[0].quote, '另有实际金额差异。');
    assert.equal(saved.findings[1].evidence.length, 0, '待定位问题不能继承事项或其他问题的证据');
    const result = await service.get(ctx.sessionId);
    assert.equal(result.workpapers.length, 1);
    const paper = result.workpapers[0];
    assert.ok(paper.body.includes('原文记录实际金额差异'));
    assert.ok(!JSON.stringify(paper).includes('合成待定位资料'));
    assert.ok(!JSON.stringify(paper).includes('仅待进一步查找报告'));
  });
  await check('saving an insufficient record preserves unrelated technical failures', async () => {
    const failure = await runs.recordError(ctx.sessionId, { operation: 'audit_read', path: input.path, code: 'SYNTHETIC_READ_FAILED', message: '合成技术错误' });
    await save({ ...record([{ ...finding, kind: 'insufficient', basis: 'material_not_located' }]), evidence: [] });
    assert.equal((await runs.read(ctx.sessionId)).errors.find(error => error.id === failure.id).resolved, false);
  });
} finally { await rm(root, { recursive: true, force: true }); }
console.log(`material-absence-check: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
