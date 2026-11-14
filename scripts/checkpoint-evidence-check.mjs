import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Execute real source, storage and receipt validation without a model, Office or a second parser.
const root = fileURLToPath(new URL('..', import.meta.url));
registerHooks({ resolve(specifier, context, next) {
  if (specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
    const file = fileURLToPath(new URL(specifier, context.parentURL)).replace(/\.js$/, '.ts');
    if (existsSync(file)) return next(pathToFileURL(file).href, context);
  }
  return next(specifier, context);
} });
const util = await import(pathToFileURL(join(root, 'src/core/util.ts')).href);
const { References } = await import(pathToFileURL(join(root, 'src/core/references.ts')).href);
const { RunStore } = await import(pathToFileURL(join(root, 'src/core/runs.ts')).href);
async function source(file, bindings, names) {
  const raw = await readFile(join(root, 'src', file), 'utf8');
  const code = stripTypeScriptTypes(raw, { mode: 'transform' }).replace(/^import[^\n]*\n/gm, '').replace(/^export default class /gm, 'class ').replace(/^export /gm, '');
  return Function(...Object.keys(bindings), code + '\nreturn {' + names.join(',') + '};')(...Object.values(bindings));
}
const checklist = await source('core/checklist.ts', { readFile, basename, extname, ...util }, ['itemsFromChecklists', 'validateChecklistScope']);
const { AuditService, auditCoverageComplete, normalizeRegistrationItems } = await source('core/service.ts', { mkdir, readdir, readFile, basename, join, resolve, References, ...util, ...checklist }, ['AuditService', 'auditCoverageComplete', 'normalizeRegistrationItems']);
const snapshot = {
  schemaVersion: 1, path: '审计资料/test/items.xlsx', name: 'items.xlsx', digest: 'original-digest', converted: false,
  sheets: [{ name: '核查表', headerRow: 1, columns: [], merges: [], sourceCells: [], rows: [{
    key: 'original-row', sheet: '核查表', row: 2, range: 'A2:C2', sequence: '01', title: '验收手续', cells: [], fields: [
      { column: 'A', label: '序号', value: '01', sourceRef: 'A2' },
      { column: 'B', label: '审计事项', value: '验收手续', sourceRef: 'B2' },
      { column: 'C', label: '核查要求', value: '1. 核对验收日期\n2. 核对双方签字', sourceRef: 'C2' },
    ],
  }] }],
};
const identity = { id: 'item-1', source: snapshot.path + '#核查表!A2:C2' };
const trusted = () => checklist.itemsFromChecklists([identity], [snapshot]);
async function fixture(run) {
  const work = await mkdtemp(join(tmpdir(), 'audit-checkpoint-'));
  try {
    const workspace = join(work, 'project'); await mkdir(workspace);
    const ctx = { sessionId: 'synthetic-checkpoints', workspace };
    const refs = new References('', ''); const runs = new RunStore(join(work, 'metadata'));
    const service = new AuditService(join(work, 'metadata'), refs, runs);
    const items = trusted();
    // Independent trusted definitions let the service contract fail for its own missing behavior.
    items[0].checkpoints = ['核对验收日期', '核对双方签字'].map((requirement, i) => ({ id: 'frozen-check-' + (i + 1), requirement, source: { field: '核查要求', ref: '核查表!C2', fragment: (i + 1) + '. ' + requirement } }));
    await service.begin(ctx, { project: { name: '合成核查' }, items }, items);
    const original = join(work, 'original.txt'); await writeFile(original, '验收日期为2025年1月10日\n双方已签字\n乙方签字栏为空');
    const input = await runs.importFile(ctx, original, 'original.txt');
    const receipt = await runs.recordRead(ctx.sessionId, { path: input.path, mode: 'text', operation: 'audit_read', state: 'textread', locator: '原文', text: '验收日期为2025年1月10日\n双方已签字\n乙方签字栏为空', offset: 0 });
    const evidence = [
      { path: input.path, receiptId: receipt.id, origin: 'text', locator: '第1行', position: { line: 1 }, quote: '验收日期为2025年1月10日', support: '验收记录载明日期' },
      { path: input.path, receiptId: receipt.id, origin: 'text', locator: '第2行', position: { line: 2 }, quote: '双方已签字', support: '验收记录载明签字情况' },
    ];
    const points = items[0].checkpoints;
    const checks = points?.map((point, i) => ({ checkpointId: point.id, status: 'supported', evidenceLinks: [{ evidenceIndex: i, relation: 'support', reason: point.requirement }], gap: '', checkedScope: '已读验收记录对应原文' }));
    const record = { itemId: identity.id, outcome: 'no_issue', body: '已核对所提供验收记录的日期及签字记载。', evidence, findings: [], checks };
    const counterEvidence = { ...evidence[1], locator: '第3行', position: { line: 3 }, quote: '乙方签字栏为空', support: '签字栏的记载与双方已签字的说明存在矛盾' };
    await run({ ctx, service, runs, items, points, record, work, counterEvidence });
  } finally { await rm(work, { recursive: true, force: true }); }
}

test('program freezes stable checkpoint identities and original fragments without adding Excel items', () => {
  const items = trusted(); assert.equal(items.length, 1); assert.equal(items[0].title, '验收手续');
  assert.equal(items[0].checkpoints?.length, 2);
  assert.deepEqual(items[0].checkpoints.map(p => p.source.fragment), ['1. 核对验收日期', '2. 核对双方签字']);
  assert.deepEqual(items[0].checkpoints, checklist.itemsFromChecklists([{ ...identity, title: '模型改写' }], [snapshot])[0].checkpoints);
  const unnumbered = structuredClone(snapshot); unnumbered.sheets[0].rows[0].fields[2].value = '核对范围、金额及双方签章';
  assert.equal(checklist.itemsFromChecklists([identity], [unnumbered])[0].checkpoints.length, 1, 'ordinary punctuation must not invent more audit points');
  const versions = structuredClone(snapshot); versions.sheets[0].rows[0].fields[2].value = '1.2版本检测范围\n1.3版本部署范围';
  assert.equal(checklist.itemsFromChecklists([identity], [versions])[0].checkpoints.length, 1, 'version numbers must not be mistaken for numbered requirements');
});
test('untrusted begin parameters cannot create checkpoints; trusted source definitions persist and repeat safely', () => fixture(async f => {
  assert.equal((await f.service.get(f.ctx.sessionId)).items[0].checkpoints.length, 2);
  const repeated = await f.service.begin(f.ctx, { project: { name: '合成核查' }, items: f.items }, f.items);
  assert.equal(repeated.revision, 1);
  const legacy = { ...f.ctx, sessionId: 'legacy-no-definitions' };
  const old = await f.service.begin(legacy, { project: { name: '合成核查' }, items: f.items });
  assert.equal(old.items[0].checkpoints, undefined);
  const preserved = await f.service.begin(legacy, { project: { name: '合成核查' }, items: f.items }, f.items);
  assert.equal(preserved.items[0].checkpoints, undefined, 'repeat begin must not migrate historical definitions');
  const cleaned = normalizeRegistrationItems(f.items);
  assert.equal(cleaned[0].checkpoints, undefined, 'no-Excel adapter must strip model-supplied checkpoint definitions before the trusted boundary');
  const noExcel = await f.service.begin({ ...f.ctx, sessionId: 'no-excel-normalized' }, { project: {}, items: cleaned }, cleaned.some(item => item.checkpoints !== undefined) ? cleaned : undefined);
  assert.equal(noExcel.items[0].checkpoints, undefined);
}));
test('a saved point links only its own verified original evidence', () => fixture(async f => {
  const record = await f.service.writeRecord(f.ctx, f.record);
  assert.equal(record.checks.length, 2); assert.equal(record.checks[0].evidenceLinks[0].evidenceIndex, 0);
  assert.equal(record.checks[1].evidenceLinks[0].evidenceIndex, 1);
  assert.equal(record.evidence[1].quote, '双方已签字'); assert.equal(auditCoverageComplete(await f.service.get(f.ctx.sessionId)), true);
}));
test('unknown, duplicated or omitted checkpoint identities are rejected atomically', () => fixture(async f => {
  for (const checks of [f.record.checks?.slice(0, 1), [...(f.record.checks || []), f.record.checks?.[0]], [{ ...f.record.checks?.[0], checkpointId: 'model-invented' }, f.record.checks?.[1]]]) {
    await assert.rejects(f.service.writeRecord(f.ctx, { ...f.record, checks }), e => /^CHECKPOINT_/.test(e.code));
  }
  assert.equal((await f.service.get(f.ctx.sessionId)).records.length, 0);
}));
test('support and counterevidence links require valid indexes and matching relationship', () => fixture(async f => {
  for (const link of [{ evidenceIndex: 9, relation: 'support', reason: 'unknown' }, { evidenceIndex: 0, relation: 'contradict', reason: 'opposite' }]) {
    await assert.rejects(f.service.writeRecord(f.ctx, { ...f.record, checks: [{ ...f.record.checks[0], evidenceLinks: [link] }, f.record.checks[1]] }), e => /^CHECKPOINT_/.test(e.code));
  }
}));
test('counterevidence remains attached to one frozen requirement and can coexist with its governing source', () => fixture(async f => {
  const ownEvidence = [...f.record.evidence, f.counterEvidence];
  const contradicted = { ...f.record.checks[1], status: 'contradicted', evidenceLinks: [
    { evidenceIndex: 1, relation: 'support', reason: '验收说明写明双方已签字' },
    { evidenceIndex: 2, relation: 'contradict', reason: '签字栏记载乙方为空，与已签字说明不一致' },
  ] };
  const record = await f.service.writeRecord(f.ctx, { ...f.record, evidence: ownEvidence, outcome: 'issue', checks: [f.record.checks[0], contradicted], findings: [{
    kind: 'confirmed', basis: 'documented_fact', summary: '合成资料签字记载相互矛盾', body: '说明写明双方已签字，但同一资料的乙方签字栏记载为空；仅确认记载矛盾，实际签署情况待核实。', evidence: [ownEvidence[1], ownEvidence[2]],
  }] });
  assert.equal(record.checks[0].evidenceLinks.length, 1);
  assert.equal(record.checks[1].evidenceLinks[1].relation, 'contradict');
  assert.deepEqual(record.findings[0].evidence.map(e => e.quote), [ownEvidence[1].quote, ownEvidence[2].quote]);
}));
test('an unquoted source still fails the original provenance validator', () => fixture(async f => {
  await assert.rejects(f.service.writeRecord(f.ctx, { ...f.record, evidence: [{ ...f.record.evidence[0], quote: '模型自编日期' }, f.record.evidence[1]] }), e => e.code === 'EVIDENCE_SOURCE_MISMATCH');
}));
test('confirmed findings cannot inherit unrelated item-wide evidence', () => fixture(async f => {
  const record = { ...f.record, outcome: 'issue', findings: [{ kind: 'confirmed', basis: 'documented_fact', summary: '待核差异', body: '具体差异', evidence: [] }] };
  await assert.rejects(f.service.writeRecord(f.ctx, record), e => e.code === 'MISSING_EVIDENCE');
}));
test('missing evidence needs a bounded gap and checked scope and cannot produce no_issue', () => fixture(async f => {
  const missing = { ...f.record.checks[1], status: 'missing', evidenceLinks: [], gap: '已查验收记录未找到双方签字页，签字手续尚不能确认。', checkedScope: '本轮验收记录原文' };
  await assert.rejects(f.service.writeRecord(f.ctx, { ...f.record, checks: [f.record.checks[0], missing] }), e => e.code === 'CHECKPOINT_OUTCOME_CONFLICT');
  const findings = [{ kind: 'insufficient', basis: 'material_not_located', summary: '签字手续待核', body: missing.gap, evidence: [], missingEvidence: [missing.gap] }];
  const saved = await f.service.writeRecord(f.ctx, { ...f.record, outcome: 'insufficient', checks: [f.record.checks[0], missing], findings });
  assert.equal(saved.checks[1].status, 'missing');
  await assert.rejects(f.service.writeRecord(f.ctx, { ...f.record, outcome: 'insufficient', checks: [f.record.checks[0], { ...missing, checkedScope: '' }], findings }), e => /^CHECKPOINT_/.test(e.code));
}));
test('technical blocked and pending checkpoints keep task completion open', () => fixture(async f => {
  const blocked = { ...f.record.checks[1], status: 'blocked', evidenceLinks: [], gap: '签字页读取失败，尚不能核实。', checkedScope: '验收记录第2页读取失败' };
  const record = await f.service.writeRecord(f.ctx, { ...f.record, outcome: 'insufficient', checks: [f.record.checks[0], blocked] });
  assert.equal(record.outcome, 'insufficient'); assert.equal(auditCoverageComplete(await f.service.get(f.ctx.sessionId)), false);
  await assert.rejects(f.service.finish(f.ctx), e => e.code === 'CHECKPOINT_REVIEW_INCOMPLETE');
  const pending = { ...blocked, status: 'pending', gap: '此点尚未核查', checkedScope: '' };
  await f.service.writeRecord(f.ctx, { ...f.record, outcome: 'insufficient', checks: [f.record.checks[0], pending] });
  await assert.rejects(f.service.finish(f.ctx), e => e.code === 'CHECKPOINT_REVIEW_INCOMPLETE');
}));
test('human evidence reorder cannot silently relink old checkpoints; explicit updated links can be saved', () => fixture(async f => {
  await f.service.writeRecord(f.ctx, f.record);
  const result = await f.service.get(f.ctx.sessionId), moved = structuredClone(result);
  moved.records[0].evidence.reverse();
  await assert.rejects(f.service.save(f.ctx.sessionId, result.revision, moved), e => e.code === 'CHECKPOINT_LINK_CHANGED');
  moved.records[0].checks[0].evidenceLinks[0].evidenceIndex = 1;
  moved.records[0].checks[1].evidenceLinks[0].evidenceIndex = 0;
  const saved = await f.service.save(f.ctx.sessionId, result.revision, moved);
  assert.deepEqual(saved.humanEditedItemIds, [identity.id]);
  assert.equal(saved.records[0].checks[0].evidenceLinks[0].evidenceIndex, 1);
}));
test('human point edits recompute outcome and completion even when findings are omitted', () => fixture(async f => {
  await f.service.writeRecord(f.ctx, f.record); await f.service.finish(f.ctx);
  const result = await f.service.get(f.ctx.sessionId), edited = structuredClone(result);
  delete edited.records[0].findings;
  edited.records[0].checks[1] = { ...edited.records[0].checks[1], status: 'pending', evidenceLinks: [], gap: '人工要求补查此点', checkedScope: '' };
  const saved = await f.service.save(f.ctx.sessionId, result.revision, edited);
  assert.equal(saved.records[0].outcome, 'insufficient'); assert.equal(saved.completedAt, null);
  assert.equal(auditCoverageComplete(saved), false);
}));
test('frozen checkpoint pages survive the actual native pruner and recover every long requirement without rewriting IDs', async () => {
  class Service { static init = Symbol('init'); constructor(ctx) { this.ctx = ctx; } }
  const { AuditScope } = await source('scope.ts', { Service, defineTool: value => value, AUDIT_PROMPT: '', auditCoverageComplete, ...util }, ['AuditScope']);
  const definitions = Array.from({length:30}, (_,index) => ({id:'check-stable-'+index,requirement:(index===15 ? '\u0001"\\\n原始要求😀' : '核查签章及金额').repeat(index===15?4000:20),source:{field:'核查要求',ref:'原表!C'+(index+2),fragment:'不得重复回传的原表字段全文'}}));
  const result = {sessionId:'paging',revision:1,items:[{id:'item-long',title:'原事项',checkpoints:definitions}],records:[],workpapers:[],referenceDigest:'refs'};
  const tools = new Map(), runtime={ensureRun:async()=>{},runs:{update:async()=>{}},registrationItems:async()=>result.items,service:{get:async()=>structuredClone(result),begin:async()=>structuredClone(result)}};
  new AuditScope({auditDesktop:runtime,tools:{register:value=>tools.set(value.name,value)},systemPrompt:{section(){}}})[Service.init]();
  const exec={agent:{session:{id:'paging',header:{cwd:'/synthetic'},snapshotEvents:()=>[]}}};
  const prunerPath=resolve(process.env.DSH_CARRIER_ROOT||resolve(root,'../dsh-audit-desktop-harness'),'packages/compaction/compaction-tool-result-pruner/src/index.ts');
  assert.ok(prunerPath,'use the actual pinned official pruner source');
  const native=await readFile(prunerPath,'utf8'), methods=native.slice(native.indexOf('  measureContent('),native.indexOf('  pruneSession('));
  const Pruner=Function('codePointLength','PRUNE_MARKER',stripTypeScriptTypes('class Pruner{'+methods+'}',{mode:'transform'})+';return Pruner;')(text=>Array.from(text).length,'\n\n[... tool result middle pruned ...]\n\n');
  const pruner=new Pruner();pruner.config={thresholdChars:8192,headChars:4096,tailChars:1024};
  // The previous whole-definition response is demonstrably unsafe after native pressure pruning.
  const oldText=JSON.stringify({checkpointDefinitions:result.items});
  const cut=pruner.pruneContent([{type:'text',text:oldText}]);assert.ok(cut);assert.throws(()=>JSON.parse(cut[0].text));
  assert.ok(definitions.some(point=>!cut[0].text.includes(point.id)));
  const begin=JSON.parse(await tools.get('audit_begin').execute({project:{},items:[]},exec));
  assert.equal(begin.checkpointDefinitions,undefined);assert.deepEqual(begin.checkpointItems,[{itemId:'item-long',title:'原事项',checkpointCount:30}]);
  const tool=tools.get('audit_checkpoints');assert.ok(tool,'frozen definitions have a recoverable read-only page tool');assert.equal(tool.isConcurrencySafe(),true);
  const recovered=new Map();let offset=0,fragmentOffset=0,pages=0;
  do {
    const text=await tool.execute({itemId:'item-long',offset,fragmentOffset,limit:5},exec);assert.ok(text.length<6000,'serialized output including escapes is bounded');assert.equal(pruner.pruneContent([{type:'text',text}]),null);
    const page=JSON.parse(text);assert.ok(page.points.length);pages++;
    for(const point of page.points){assert.equal(point.source.fragment,undefined);const prior=recovered.get(point.id)||'';assert.equal(Array.from(prior).length,point.fragmentOffset);recovered.set(point.id,prior+point.requirement);}
    offset=page.nextOffset;fragmentOffset=page.nextFragmentOffset;
    assert.ok(pages<1000,'cursor makes progress');
  } while(offset!==null);
  assert.deepEqual([...recovered],definitions.map(point=>[point.id,point.requirement]));
  await assert.rejects(tool.execute({itemId:'unknown'},exec),error=>error.code==='UNKNOWN_ITEM');
  await assert.rejects(tool.execute({itemId:'item-long',offset:30,fragmentOffset:1},exec),error=>error.code==='INVALID_CHECKPOINT_CURSOR');
});
test('audit native skill shares the preset prompt and stays optional in minimal hosts', async () => {
  class Service { static init = Symbol('init'); constructor(ctx) { this.ctx = ctx; } }
  const { AUDIT_PROMPT } = await source('skill.ts', {}, ['AUDIT_PROMPT']);
  const { AuditScope } = await source('scope.ts', { Service, defineTool: value => value, AUDIT_PROMPT, auditCoverageComplete, ...util }, ['AuditScope']);
  for (const withSkills of [false, true]) {
    const registered = [], sections = [];
    const ctx = { auditDesktop: {}, tools: { register() {} }, systemPrompt: { section: value => sections.push(value) },
      ...(withSkills ? { get: name => name === 'skills' ? { register: value => registered.push(value) } : undefined } : {}),
    };
    const scope = new AuditScope(ctx); scope[Service.init]();
    assert.equal(sections[0].text, AUDIT_PROMPT);
    assert.equal(registered.length, withSkills ? 1 : 0);
    if (withSkills) { assert.equal(registered[0].name, 'audit-project'); assert.equal(registered[0].content, AUDIT_PROMPT); }
  }
});
test('human explicit confirmed-evidence removal is rejected while unchanged historical evidence remains editable', () => fixture(async f => {
  const evidence = [...f.record.evidence, f.counterEvidence];
  const checks = [f.record.checks[0], { ...f.record.checks[1], status: 'contradicted', evidenceLinks: [{ evidenceIndex: 2, relation: 'contradict', reason: '签字栏为空，与已签字说明矛盾' }] }];
  await f.service.writeRecord(f.ctx, { ...f.record, outcome: 'issue', evidence, checks, findings: [{ kind: 'confirmed', basis: 'documented_fact', summary: '合成签字记载矛盾', body: '双方已签字的说明与乙方空签字栏记载不一致，实际签署待核实。', evidence: [evidence[1], evidence[2]] }] });
  const original = await f.service.get(f.ctx.sessionId), edited = structuredClone(original);
  edited.records[0].findings[0].evidence = [];
  const before = await readFile(f.service.resultPath(f.ctx.sessionId), 'utf8');
  await assert.rejects(f.service.save(f.ctx.sessionId, original.revision, edited), e => e.code === 'MISSING_EVIDENCE');
  assert.equal(await readFile(f.service.resultPath(f.ctx.sessionId), 'utf8'), before);
  // Preserve an already-existing historical empty list when the user edits unrelated visible text.
  const historical = structuredClone(original); historical.records[0].findings[0].evidence = [];
  await writeFile(f.service.resultPath(f.ctx.sessionId), JSON.stringify(historical));
  historical.records[0].body = '人工补充原有记录的受限说明。';
  const saved = await f.service.save(f.ctx.sessionId, historical.revision, historical);
  assert.equal(saved.records[0].body, historical.records[0].body);
  assert.deepEqual(saved.records[0].findings[0].evidence, []);
}));
