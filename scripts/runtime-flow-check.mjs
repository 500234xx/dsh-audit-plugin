import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, stat, lstat, realpath, copyFile, symlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, basename, extname, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { References } from '../lib/core/references.js';
import { RunStore } from '../lib/core/runs.js';
import { AuditService, auditCoverageComplete, normalizeRegistrationItems } from '../lib/core/service.js';
import { WordExporter } from '../lib/core/exporter.js';
import JSZip from 'jszip';
import * as util from '../lib/core/util.js';
import { extractArchive } from '../lib/io/archives.js';
import * as checklist from '../lib/core/checklist.js';
const encoded = value => 'data:text/javascript;base64,' + Buffer.from(value).toString('base64');
const utilModule = encoded(stripTypeScriptTypes(await readFile(new URL('../src/core/util.ts', import.meta.url), 'utf8'), { mode: 'transform' }));
const launches = await import(encoded(stripTypeScriptTypes((await readFile(new URL('../src/core/launches.ts', import.meta.url), 'utf8')).replace("'./util.js'", JSON.stringify(utilModule)), { mode: 'transform' })));
const root = await mkdtemp(join(tmpdir(), 'audit-runtime-flow-'));
let checks = 0;
async function check(name, fn) { await fn(); checks++; console.log('PASS ' + name); }
try {
  // The native host is a boundary stub; real files, CSV references and RunStore persist.
  class Service { static init = Symbol('init'); constructor(ctx) { this.ctx = ctx; } }
  const raw = await readFile(process.env.AUDIT_RUNTIME_SOURCE || new URL('../src/plugin.ts', import.meta.url), 'utf8');
  const code = stripTypeScriptTypes(raw, { mode: 'transform' }).replace(/^import[^\n]*\n/gm, '').replaceAll('import.meta.url', 'moduleUrl').replaceAll('export class ', 'class ').replaceAll('export const ', 'const ').replace('export default AuditDesktop;', '');
  const bindings = { Service, homedir, join, basename, extname, relative, resolve, isAbsolute, fileURLToPath, mkdir, stat, lstat, readFile, realpath, readdir, copyFile, constants,
    References, RunStore, AuditService, normalizeRegistrationItems, WordExporter, extractArchive, ...util, ...checklist, ...launches, moduleUrl: new URL('../src/plugin.ts', import.meta.url).href };
  const AuditDesktop = Function(...Object.keys(bindings), code + '\nreturn AuditDesktop;')(...Object.values(bindings));
  const rawWorkspace = join(root, 'workspace'); await mkdir(rawWorkspace); const workspace = await realpath(rawWorkspace);
  const file = join(workspace, '用户报告.txt'); await writeFile(file, '用户报告原文');
  const native = { header: { cwd: workspace }, snapshotEvents: () => [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '@"' + file + '"' }] } }] };
  const nativeSessions = new Map([['one', native]]);
  const ctx = { sessions: { get: id => nativeSessions.get(id) }, attachments: {}, get: () => undefined };
  const runtime = new AuditDesktop(ctx); runtime.runs = new RunStore(join(root, 'app')); await runtime.runs.load();
  runtime.launches = new launches.LaunchStore(join(root, 'app'));
  runtime.refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'refs')); await runtime.refs.load();
  runtime.service = { get: async () => { throw new util.AuditError('NOT_FOUND', '尚无成果'); }, referencesFor: async id => { const run = await runtime.runs.read(id); return { search: () => ({ digest: run.referenceSnapshot.digest }) }; } };
  runtime.reader = {
    runtime: {},
    read: async (_workspace, path, options) => {
      if (options.fail) throw new util.AuditError('READ_FAILED', '读取失败示例');
      return { path, format: 'txt', locator: '文本字符0', text: await readFile(join(workspace, path), 'utf8'), totalChars: 6, nextOffset: null };
    },
    list: async (_workspace, directory, offset, limit, options = {}) => {
      const all = (await readdir(join(workspace, directory), { withFileTypes: true })).filter(entry => entry.isDirectory() || /\.(txt|pdf)$/i.test(entry.name)).map(entry => ({ name: entry.name, path: join(directory, entry.name), kind: entry.isDirectory() ? 'directory' : 'file', supported: true })).filter(item => !options.query || item.name.includes(options.query));
      return { items: all.slice(offset, offset + limit), total: all.length, nextOffset: offset + limit < all.length ? offset + limit : null };
    },
  };
  const context = { sessionId: 'one', workspace };
  await check('native uploaded Excel freezes whole original library before direct model registration', async () => {
    const book = new JSZip(), cell=(ref,value)=>`<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
    book.file('xl/workbook.xml','<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="事项" r:id="r1"/></sheets></workbook>');
    book.file('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>');
    book.file('xl/worksheets/sheet1.xml','<worksheet><sheetData><row r="1">'+cell('A1','审计事项')+cell('B1','核查要求')+'</row><row r="2">'+cell('A2','合同核查')+cell('B2','核对签章')+'</row><row r="3">'+cell('A3','验收核查')+cell('B3','核对范围')+'</row></sheetData></worksheet>');
    const library=join(workspace,'本轮事项库.xlsx'); await writeFile(library,await book.generateAsync({type:'nodebuffer'}));
    const sessionFor=text=>({header:{cwd:workspace},snapshotEvents:()=>[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text}]}}]});
    nativeSessions.set('excel-direct',sessionFor('@"'+library+'"\n本轮事项库：本轮事项库.xlsx'));
    const excelContext={...context,sessionId:'excel-direct'}; await runtime.ensureRun(excelContext);
    assert.equal((await runtime.runs.read(excelContext.sessionId)).inputs.length,0);
    await assert.rejects(runtime.registrationItems(excelContext,[{id:'only-one',source:'本轮事项库.xlsx#事项!A2:B2'}]),error=>['CHECKLIST_SCOPE_INCOMPLETE','CHECKLIST_SCOPE_CONFLICT'].includes(error.code));
    const run=await runtime.runs.read(excelContext.sessionId); assert.equal(run.scope.rows.length,2); assert.ok(run.inputs.length);
    await assert.rejects(runtime.registrationItems(excelContext,[{id:'only-one',source:run.scope.rows[0].source}]),error=>error.code==='CHECKLIST_SCOPE_INCOMPLETE');
    const all=await runtime.registrationItems(excelContext,run.scope.rows.map((row,index)=>({id:'i'+index,source:row.source})));
    assert.deepEqual(all.map(item=>item.title),['合同核查','验收核查']);
    const finance=join(workspace,'财务.xlsx'); await copyFile(library,finance);
    nativeSessions.set('finance',sessionFor('@"'+finance+'"\n事项库稍后上传，现在先看财务表。'));
    const financeContext={...context,sessionId:'finance'}; await runtime.ensureRun(financeContext);
    await assert.rejects(runtime.registrationItems(financeContext,[{id:'fake',source:'财务.xlsx#事项!A2:B2'}]),error=>error.code==='CHECKLIST_SCOPE_REQUIRED');
    assert.equal((await runtime.runs.read('finance')).scope,undefined);
    const manual=[{id:'manual',title:'手工事项',source:'用户文字'}];
    await runtime.ensureRun(context);
    assert.deepEqual(await runtime.registrationItems(context,manual),normalizeRegistrationItems(manual));
    assert.deepEqual(await runtime.registrationItems(context,manual.map(item=>({...item,checkpoints:[{id:'forged',requirement:'模型伪造要求'}]}))),normalizeRegistrationItems(manual),'无原Excel时不得信任模型提供的核查点');
    const legacyContext={...context,sessionId:'legacy'};
    await runtime.runs.importFile(legacyContext,library,'本轮事项库.xlsx','items');
    const originalService=runtime.service; runtime.service={get:async()=>({items:[]})};
    try { const restored=await runtime.registrationItems(legacyContext,[{id:'old',source:'本轮事项库.xlsx#事项!A2:B2'}]); assert.equal(restored[0].title,'合同核查'); assert.equal((await runtime.runs.read('legacy')).scope,undefined); }
    finally {runtime.service=originalService;}
  });
  let prepared;
  await check('chat upload snapshots workspace files rather than reusing mutable originals', async () => {
    prepared = await runtime.prepareUploads(native, context);
    assert.equal(prepared.files.length, 1); assert.notEqual(prepared.files[0].path, relative(workspace, file));
    assert.equal((await runtime.runs.read('one')).referenceSnapshot.policies.length, 63);
    assert.equal(await readFile(join(workspace, prepared.files[0].path), 'utf8'), '用户报告原文');
  });
  await check('reader registers successful actual ranges and preserves failures in this run', async () => {
    const value = await runtime.read(context, prepared.files[0].path, {});
    assert.equal(value.path, prepared.files[0].path);
    assert.equal((await runtime.runs.read('one')).reads.length, 1);
    await assert.rejects(runtime.read(context, prepared.files[0].path, { fail: true }), e => e.code === 'READ_FAILED');
    assert.equal((await runtime.runs.read('one')).errors.at(-1).resolved, false);
    await runtime.read(context, prepared.files[0].path, {});
    assert.equal((await runtime.runs.read('one')).errors.at(-1).resolved, true);
  });
  await check('candidate check reports unread files and never guesses missing reports', async () => {
    await writeFile(join(workspace, '未读报告.txt'), '未读原文');
    await runtime.sourceSnapshot(context, '未读报告.txt');
    const value = await runtime.checkMaterials(context, {});
    assert.equal(value.completeListing, true); assert.equal(value.files.length, 2);
    assert.ok(value.files.some(f => !f.readCount)); assert.equal(value.missingCertified, false);
    assert.ok(value.files.every(file => !('reads' in file)));
  });
  await check('routes resolve workspace from native session and return independent run/maintenance metadata', async () => {
    const response = await runtime.route(new Request('http://native/api/audit-desktop/data', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'prepareRun', session: 'one', workspace: root }) }));
    assert.equal(response.status, 200); assert.equal((await response.json()).run.workspace, await realpath(workspace));
    const refs = await runtime.route(new Request('http://native/api/audit-desktop/data?action=references&kind=policy&limit=2&offset=1'));
    const data = await refs.json(); assert.equal(data.results.length, 2); assert.equal(data.offset, 1); assert.ok(data.status.digest);
    const bad = await runtime.route(new Request('http://native/api/audit-desktop/data', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'prepareRun', session: 'absent', workspace }) }));
    assert.equal(bad.status, 400);
    const files = await runtime.route(new Request('http://native/api/audit-desktop/data?action=files&session=one'));
    assert.equal((await files.json()).items.length, 2);
    const forbidden = await runtime.route(new Request('http://native/api/audit-desktop/data?action=files&session=one&directory=' + encodeURIComponent('..')));
    assert.equal(forbidden.status, 400);
  });
  await check('session polling returns slim UI projection by default and full payload only when full=1', async () => {
    const runObj = await runtime.runs.read('one');
    const receipt = await runtime.runs.recordRead('one', { path: prepared.files[0].path, operation: 'audit_read', mode: 'text', offset: 0, locator: '第1页', page: 1, stage: 'text_read' });
    await runtime.runs.captureReadResult('one', {
      path: prepared.files[0].path,
      locator: '第1页',
      page: 1,
      text: '超大正文内容'.repeat(500),
      cells: [{ sheet: 'S1', ref: 'A1', value: 'v1' }],
      rows: [{ row: 1, cells: ['a', 'b'] }],
      matches: [{ page: 1, snippet: 'hit' }],
      headerCells: [{ sheet: 'S1', ref: 'A1', value: 'h1' }],
    }, { receiptId: receipt.id });
    runtime.checklistsForRun = async () => ({ checklists: [], warnings: [] });
    const slimRes = await runtime.route(new Request('http://native/api/audit-desktop/data?action=session&session=one'));
    assert.equal(slimRes.status, 200);
    const slimBody = await slimRes.json();
    const slimRead = slimBody.run.reads.find(r => r.id === receipt.id);
    assert.ok(slimRead, 'Slim projection retains read summary entry');
    assert.equal(slimRead.path, prepared.files[0].path);
    assert.equal(slimRead.page, 1);
    assert.equal(slimRead.locator, '第1页');
    assert.equal(slimRead.stage, 'text_read');
    assert.equal('text' in slimRead, false, 'Slim projection strips reads[].text');
    assert.equal('cells' in slimRead, false, 'Slim projection strips reads[].cells');
    assert.equal('rows' in slimRead, false, 'Slim projection strips reads[].rows');
    assert.equal('matches' in slimRead, false, 'Slim projection strips reads[].matches');
    assert.equal('headerCells' in slimRead, false, 'Slim projection strips reads[].headerCells');
    assert.equal(slimBody.run.referenceSnapshot.digest, runObj.referenceSnapshot.digest);
    assert.equal(slimBody.run.referenceSnapshot.policyCount, runObj.referenceSnapshot.policies.length);
    assert.equal(slimBody.run.referenceSnapshot.classificationCount, runObj.referenceSnapshot.classifications.length);
    assert.equal('policies' in slimBody.run.referenceSnapshot, false, 'Slim projection omits referenceSnapshot.policies');
    assert.equal('classifications' in slimBody.run.referenceSnapshot, false, 'Slim projection omits referenceSnapshot.classifications');

    const fullRes = await runtime.route(new Request('http://native/api/audit-desktop/data?action=session&session=one&full=1'));
    assert.equal(fullRes.status, 200);
    const fullBody = await fullRes.json();
    const fullRead = fullBody.run.reads.find(r => r.id === receipt.id);
    assert.ok(fullRead.text.startsWith('超大正文内容'), 'full=1 preserves reads[].text');
    assert.equal(fullBody.run.referenceSnapshot.policies.length, runObj.referenceSnapshot.policies.length);
  });
  await check('import-library validates workspace boundaries rejects traversal/symlinks and imports locally on disk', async () => {
    const libRoot = join(root, 'personal-library');
    await mkdir(join(libRoot, '2026竣工资料'), { recursive: true });
    await mkdir(join(libRoot, '.trash'), { recursive: true });
    const outsideSecret = join(root, 'outside-secret.txt');
    await writeFile(outsideSecret, 'forbidden');
    await writeFile(join(libRoot, '.trash', 'deleted.zip'), 'trash');
    await symlink(outsideSecret, join(libRoot, '2026竣工资料', 'escape-link.txt'));
    const book = new JSZip(), cell = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
    book.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="事项" r:id="r1"/></sheets></workbook>');
    book.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>');
    book.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1">' + cell('A1', '审计事项') + cell('B1', '核查要求') + '</row><row r="2">' + cell('A2', '本地导入核查') + cell('B2', '核对签章') + '</row></sheetData></worksheet>');
    await writeFile(join(libRoot, '2026竣工资料', '事项库.xlsx'), await book.generateAsync({ type: 'nodebuffer' }));
    await writeFile(join(libRoot, '2026竣工资料', '大型资料包.zip'), 'synthetic large archive bytes');
    runtime.config = { libraryRoot: libRoot };
    const dryRes = await runtime.route(new Request('http://native/api/audit-desktop/data?action=import-library', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: true, paths: ['2026竣工资料/事项库.xlsx', '2026竣工资料/大型资料包.zip'] }),
    }));
    assert.equal(dryRes.status, 200);
    const dryBody = await dryRes.json();
    assert.equal(dryBody.mode, 'local');
    assert.equal(dryBody.files.length, 2);

    for (const badPath of ['../outside-secret.txt', '/etc/passwd', '.trash/deleted.zip', '2026竣工资料/escape-link.txt']) {
      const badRes = await runtime.route(new Request('http://native/api/audit-desktop/data?action=import-library', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dryRun: true, paths: [badPath] }),
      }));
      assert.equal(badRes.status, 403, `path must be rejected with 403: ${badPath}`);
    }

    const launch = await runtime.launches.begin({
      requestId: 'req-local-lib', title: '本地资料库测试', target: 'new',
      files: [
        { name: '事项库.xlsx', bytes: 1, role: 'items', libraryPath: '2026竣工资料/事项库.xlsx' },
        { name: '大型资料包.zip', bytes: 29, role: 'materials', libraryPath: '2026竣工资料/大型资料包.zip' },
      ],
    });
    const localSession = { header: { cwd: workspace }, snapshotEvents: () => [] };
    nativeSessions.set(launch.sessionId, localSession);
    let rev = launch.revision;
    for (let i = 0; i < launch.files.length; i++) {
      const impRes = await runtime.route(new Request('http://native/api/audit-desktop/data?action=import-library', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: launch.sessionId, requestId: launch.requestId, revision: rev, fileIndex: i, path: launch.files[i].libraryPath, name: launch.files[i].name, role: launch.files[i].role }),
      }));
      assert.equal(impRes.status, 200);
      const impBody = await impRes.json();
      assert.ok(impBody.launch.files[i].importedPath, 'Local import records importedPath on launch');
      rev = impBody.launch.revision;
    }
    const recovered = await runtime.launchRecovery();
    assert.deepEqual(recovered.missingFiles, [], 'Locally imported files are verified present without native upload receipts');
    const origChecklists = runtime.checklistsForRun;
    runtime.checklistsForRun = AuditDesktop.prototype.checklistsForRun;
    runtime.checklistCache = new Map();
    try {
      const prep = await runtime.prepareUploads(localSession, { sessionId: launch.sessionId, workspace });
      assert.equal(prep.files.length, 2, 'prepareUploads exposes both locally imported library files');
      assert.equal(prep.scope.rows.length, 1, 'Locally imported checklist automatically freezes trusted audit scope');
    } finally {
      runtime.checklistsForRun = origChecklists;
    }
  });
  await check('zero filename matches retain all truncated and unread candidates with explicit pagination', async () => {
    const run = await runtime.runs.read('one'), directory = join(run.inputDirectory, '合成候选');
    await mkdir(directory);
    await writeFile(join(directory, '运营实施项(4).pdf'), '合成内容：用户报告');
    await writeFile(join(directory, '确认记录.txt'), '合成其他内容');
    const options = { directory: relative(workspace, directory), query: '用户报告', limit: 1 };
    const first = await runtime.checkMaterials(context, options);
    assert.equal(first.completeListing, true); assert.equal(first.total, 2); assert.equal(first.matchCount, 0);
    assert.equal(first.files.length, 1); assert.equal(first.unreadTotal, 2); assert.equal(first.unreadCandidates.length, 1);
    assert.equal(first.files[0].matchesQuery, false); assert.equal(first.nextOffset, 1);
    assert.equal(first.scope.recursive, true); assert.equal(first.scope.queryFiltersCandidates, false);
    const last = await runtime.checkMaterials(context, { ...options, offset: first.nextOffset });
    assert.equal(last.nextOffset, null); assert.equal(last.files.length, 1);
    const paths = [...first.files, ...last.files].map(file => file.path);
    assert.equal(new Set(paths).size, 2); assert.ok(paths.some(path => path.endsWith('运营实施项(4).pdf')));
    assert.equal(first.missingCertified, false); assert.equal(first.readingCertified, false);
    const matched = await runtime.checkMaterials(context, { ...options, query: '运营实施', limit: 10 });
    assert.equal(matched.matchCount, 1); assert.equal(matched.total, 2);
    assert.equal(matched.files[0].name, '运营实施项(4).pdf'); assert.equal(matched.files[0].matchesQuery, true);
  });
  await check('document GET POST and download preserve authoritative saved Word bytes', async () => {
    runtime.service = new AuditService(join(root, 'app'), runtime.refs, runtime.runs);
    runtime.exporter = new WordExporter(fileURLToPath(new URL('../assets/templates/', import.meta.url)), runtime.service);
    await runtime.service.begin(context, { project: { name: '测试项目' }, items: [{ id: 'i1', title: '报告核对', source: '合成事项表第1行' }] });
    await runtime.service.writeRecord(context, { itemId: 'i1', body: '初始报告记录', evidence: [{ path: prepared.files[0].path, locator: '全文', support: '支撑报告正文', quote: '用户报告原文', position: { line: 1 } }], findings: [] });
    const url = 'http://native/api/audit-desktop/document?session=one&kind=record';
    const first = await runtime.route(new Request(url)); assert.equal(first.status, 200);
    const digest = first.headers.get('etag'); const archive = await JSZip.loadAsync(await first.arrayBuffer());
    archive.file('word/document.xml', (await archive.file('word/document.xml').async('string')).replace('初始报告记录', '人工保存原始Word'));
    const bytes = await archive.generateAsync({ type: 'nodebuffer' });
    const saved = await runtime.route(new Request(url, { method: 'POST', headers: { 'If-Match': digest }, body: bytes }));
    assert.equal(saved.status, 200); assert.equal((await saved.json()).edited, true);
    const actual = await runtime.route(new Request('http://native/api/audit-desktop/download?session=one&kind=record'));
    assert.deepEqual(Buffer.from(await actual.arrayBuffer()), bytes);
    const stale = await runtime.route(new Request(url, { method: 'POST', headers: { 'If-Match': digest }, body: bytes })); assert.equal(stale.status, 409);
  });
  await check('audit scope freezes reference lookup and finish saves Word without overwriting human edits', async () => {
    const code = stripTypeScriptTypes(await readFile(new URL('../src/scope.ts', import.meta.url), 'utf8'), { mode: 'transform' }).replace(/^import[^\n]*\n/gm, '').replace('export default class ', 'class ');
    const Scope = Function('Service', 'defineTool', 'AuditError', 'int', 'text', 'AUDIT_PROMPT', 'auditCoverageComplete', code + '\nreturn AuditScope;')(Service, value => value, util.AuditError, util.int, util.text, '审计专用规则', auditCoverageComplete);
    const tools = new Map();
    const scope = new Scope({ auditDesktop: runtime, sessions:ctx.sessions, tools: { register: spec => tools.set(spec.name, spec) }, systemPrompt: { section: () => {} } });
    scope[Service.init](); assert.equal(tools.size, 11); assert.ok(tools.has('audit_check_material')); assert.ok(tools.has('audit_checkpoints')); assert.ok(tools.has('audit_compute'));
    assert.equal(tools.get('audit_record').parameters.findings.items.properties.basis.required, true);
    assert.deepEqual(tools.get('audit_record').parameters.findings.items.properties.basis.enum, ['documented_fact', 'material_not_located']);
    const originalEvents=native.snapshotEvents,turnEvents=[...originalEvents(),{type:'turn/start',seq:10,data:{}}]; native.id='one'; native.snapshotEvents=()=>turnEvents;
    const exec = { agent: { session: native }, signal: new AbortController().signal };
    const old = runtime.refs.policies[0]; await runtime.refs.upsert('policy', { ...old, text: '维护后的新政策' }, runtime.refs.digest);
    const frozen = JSON.parse(await tools.get('audit_reference').execute({ kind: 'policy', id: old.id }, exec)); assert.equal(frozen.text, old.text);
    const before = await runtime.exporter.openDocument('one', 'record');
    const finish = JSON.parse(await tools.get('audit_finish').execute({}, exec)); assert.equal(finish.records, 1);
    assert.equal((await runtime.runs.read('one')).status, 'completed');
    assert.deepEqual((await runtime.exporter.openDocument('one', 'record')).bytes, before.bytes);
    const exportWord=runtime.exporter.export.bind(runtime.exporter);
    runtime.exporter.export=async()=>{throw new util.AuditError('WORD_WRITE_FAILED','合成Word失败');};
    try{await assert.rejects(tools.get('audit_finish').execute({},exec),e=>e.code==='WORD_WRITE_FAILED');}
    finally{runtime.exporter.export=exportWord;}
    assert.equal((await runtime.runs.read('one')).status,'failed','Word failure must not display audit completed');
    assert.ok((await runtime.runs.read('one')).errors.some(e=>e.operation==='audit_finish'&&!e.resolved));
    await runtime.runs.recordError('one',{operation:'other-operation',code:'UNRELATED_FAILURE',message:'其他异常不能被finish解决'});
    await tools.get('audit_finish').execute({},exec);
    const recovered=await runtime.runs.read('one');assert.equal(recovered.status,'completed');
    assert.ok(recovered.errors.filter(e=>e.operation==='audit_finish').every(e=>e.resolved));
    assert.ok(recovered.errors.some(e=>e.operation==='other-operation'&&!e.resolved));
    assert.deepEqual((await runtime.exporter.openDocument('one','record')).bytes,before.bytes,'retry preserves human Word');
    let entered, rejectLate;
    const inExport=new Promise(resolve=>{entered=resolve;});
    runtime.exporter.export=async()=>{entered();return new Promise((_resolve,reject)=>{rejectLate=reject;});};
    const lateFinish=tools.get('audit_finish').execute({},exec);
    await inExport;
    turnEvents.push({type:'turn/start',seq:11,data:{}});
    await runtime.runs.update('one',{status:'running'});
    rejectLate(new util.AuditError('WORD_WRITE_FAILED','上轮晚到Word失败'));
    try{await assert.rejects(lateFinish,e=>e.code==='WORD_WRITE_FAILED');}
    finally{runtime.exporter.export=exportWord;}
    assert.equal((await runtime.runs.read('one')).status,'running','late failure cannot change the next native turn');
    let enteredSuccess, resolveLate;
    const inSuccessfulExport=new Promise(resolve=>{enteredSuccess=resolve;});
    runtime.exporter.export=async()=>{enteredSuccess();return new Promise(resolve=>{resolveLate=resolve;});};
    const lateSuccess=tools.get('audit_finish').execute({},exec);
    await inSuccessfulExport;
    turnEvents.push({type:'turn/start',seq:12,data:{}});
    await runtime.runs.update('one',{status:'running'});
    resolveLate({warnings:[]});
    try{await lateSuccess;}finally{runtime.exporter.export=exportWord;}
    assert.equal((await runtime.runs.read('one')).status,'running','late success cannot complete the next native turn');
    const partialContext = { ...context, sessionId: 'partial' };
    const input = await runtime.runs.importFile(partialContext, file, '用户报告.txt');
    await runtime.read(partialContext, input.path, {});
    await runtime.service.begin(partialContext, { project: { name: '阶段项目' }, items: [{ id: 'a', title: '已核查', source: '事项第1行' }, { id: 'b', title: '待核查', source: '事项第2行' }] });
    await runtime.service.writeRecord(partialContext, { itemId: 'a', body: '阶段记录', evidence: [{ path: input.path, locator: '全文', support: '报告正文', quote: '用户报告原文' }], findings: [] });
    const partialNative={id:'partial',header:{cwd:workspace},snapshotEvents:()=>[{type:'turn/start',seq:20,data:{}}]}; nativeSessions.set('partial',partialNative);
    const partialExec={...exec,agent:{session:partialNative}};
    runtime.exporter.export=async()=>{throw new util.AuditError('WORD_WRITE_FAILED','阶段Word失败');};
    try{await assert.rejects(tools.get('audit_finish').execute({},partialExec),e=>e.code==='WORD_WRITE_FAILED');}
    finally{runtime.exporter.export=exportWord;}
    assert.equal((await runtime.runs.read('partial')).status,'failed');
    await tools.get('audit_finish').execute({},partialExec);
    assert.equal((await runtime.runs.read('partial')).status, 'paused');
    assert.ok((await runtime.exporter.openDocument('partial', 'record')).bytes.length > 1000);
    const cancel = new AbortController(); cancel.abort();
    await assert.rejects(tools.get('audit_read').execute({ path: prepared.files[0].path }, { ...exec, signal: cancel.signal }));
    assert.equal((await runtime.runs.read('one')).status, 'cancelled');
  });
  console.log(JSON.stringify({ checks, failures: 0 }));
} finally { await rm(root, { recursive: true, force: true }); }
