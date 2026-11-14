/** Existing stored human records stay protected; current process UI is read only. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { References } from '../lib/core/references.js';
import { RunStore } from '../lib/core/runs.js';
import { AuditService } from '../lib/core/service.js';
import { WordExporter } from '../lib/core/exporter.js';
import { buildAuditNavigation } from '../src/client/audit-navigation.js';

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'audit-human-review-'));
  try {
    const workspace = join(root, 'project'); await mkdir(workspace);
    const ctx = { sessionId: 'human-review', workspace };
    const refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'refs'));
    await refs.load();
    const runs = new RunStore(join(root, 'data'));
    const service = new AuditService(join(root, 'data'), refs, runs);
    const items = ['验收签章', '交付日期'].map((title, i) => ({ id: 'i' + (i + 1), title, question:'', standard:'', materials:'', checks:'', risks:'', source:'items.xlsx#事项!A' + (i + 2),
      checkpoints:[{id:'p'+(i+1),requirement:title,source:{field:'核查要求',ref:'事项!C'+(i+2),fragment:title}}] }));
    await service.begin(ctx, {project:{name:'人工复核测试'},items}, items);
    const original = join(root, 'original.txt');
    const source = '双方签字栏为空。\n合同载明应于六月交付。';
    await writeFile(original, source);
    const input = await runs.importFile(ctx, original, 'original.txt');
    const receipt = await runs.recordRead(ctx.sessionId, {path:input.path,mode:'text',operation:'audit_read',state:'textread',locator:'正文',text:source,offset:0});
    const evidence = {path:input.path,locator:'第1行',position:{line:1},quote:'双方签字栏为空。',origin:'text',receiptId:receipt.id,support:'签字栏为空，与应签字要求不符'};
    await service.writeRecord(ctx,{itemId:'i1',body:'待补充签章情况。',evidence:[],checks:[{checkpointId:'p1',status:'missing',gap:'未确认签章情况',checkedScope:'已阅登记资料',evidenceLinks:[]}],findings:[]});
    const exporter = new WordExporter(fileURLToPath(new URL('../assets/templates/', import.meta.url)), service);
    await run({root,ctx,refs,runs,service,exporter,evidence,items});
  } finally { await rm(root,{recursive:true,force:true}); }
}
const point = evidenceIndex => ({checkpointId:'p1',status:'contradicted',gap:'',checkedScope:'核对验收记录签字栏',evidenceLinks:[{evidenceIndex,relation:'contradict',reason:'验收要求双方签字，而原文记载签字栏为空。'}]});
const finding = evidence => ({id:'i1-human-problem',kind:'confirmed',basis:'documented_fact',summary:'验收记录缺少双方签字',body:'验收记录载明双方签字栏为空。',classificationId:null,evidence:[evidence],missingEvidence:[],policyIds:[],applicability:'',suggestion:'补齐验收确认手续。'});

test('审计历史保留所有未删除任务，不随原生会话归档而隐藏', () => {
  const projects=buildAuditNavigation({workspaces:{items:[],archivedSessionIds:['s']},runs:[{sessionId:'s',workspace:'C:/project',createdAt:'2026-01-01'}]});
  assert.equal(projects.flatMap(p=>p.runs).length,1);
});
test('人工可直接新增已确认问题并更新分类政策、核查点和对应底稿', () => fixture(async f => {
  const r=await f.service.get(f.ctx.sessionId);
  r.records[0].body='人工核对验收记录，双方签字栏为空。';
  r.records[0].evidence=[f.evidence];r.records[0].checks=[point(0)];
  r.records[0].findings=[finding(f.evidence)];
  const saved=await f.service.save(f.ctx.sessionId,r.revision,r);
  assert.equal(saved.records[0].outcome,'issue');
  assert.equal(saved.workpapers.length,1);
  assert.ok(saved.workpapers[0].body.includes('双方签字栏为空'));
  assert.ok(saved.humanEditedItemIds.includes('i1'));
  await assert.rejects(f.service.writeRecord(f.ctx,{itemId:'i1',body:'覆盖人工判断',evidence:[f.evidence],findings:[]}),e=>e.code==='DRAFT_PROTECTED');
  const second=structuredClone(saved);
  const changed=second.records[0].findings[0];
  changed.body='人工补充：双方尚未完成验收签字。';changed.policyIds=[f.refs.search('policy','',1).results[0].id];
  const classification=f.refs.search('classification','',1).results[0];changed.classificationId=classification.id;
  const revised=await f.service.save(f.ctx.sessionId,second.revision,second);
  assert.ok(revised.workpapers[0].body.includes('双方尚未完成验收签字'),'旧底稿表单不得覆盖依据最新事项生成的内容');
  assert.deepEqual(revised.workpapers[0].policies.map(p=>p.id),changed.policyIds);
  assert.equal(revised.workpapers[0].classificationId,changed.classificationId);
}));
test('尚无模型记录的原事项也可人工核查，保持原事项身份', () => fixture(async f => {
  const r=await f.service.get(f.ctx.sessionId);
  r.records.push({id:'record-2',itemId:'i2',index:'JL-CW-04-02',title:'交付日期',outcome:'insufficient',body:'缺少实际交付登记，因此无法确认是否按期交付。',attachments:'',feedback:'',evidence:[],findings:[],checks:[{checkpointId:'p2',status:'missing',gap:'缺少交付登记，无法证明按期交付。',checkedScope:'已阅合同及资料目录',evidenceLinks:[]}]});
  const saved=await f.service.save(f.ctx.sessionId,r.revision,r);
  assert.equal(saved.records.length,2);assert.deepEqual(saved.items,r.items);
  const forged=structuredClone(saved);forged.records.push({...forged.records[0],id:'foreign',itemId:'not-an-original-item'});
  await assert.rejects(f.service.save(f.ctx.sessionId,saved.revision,forged),e=>['STRUCTURE_CHANGED','UNKNOWN_ITEM','UNKNOWN_RECORD'].includes(e.code));
  assert.equal((await f.service.get(f.ctx.sessionId)).revision,saved.revision);
}));
test('人工新增证据仍验证原文和核查点关联，失败不写入', () => fixture(async f => {
  const before=await readFile(f.service.resultPath(f.ctx.sessionId));
  const r=await f.service.get(f.ctx.sessionId);r.records[0].evidence=[{...f.evidence,quote:'双方已签字'}];r.records[0].checks=[point(0)];r.records[0].findings=[finding(r.records[0].evidence[0])];
  await assert.rejects(f.service.save(f.ctx.sessionId,r.revision,r),e=>/EVIDENCE/.test(e.code));
  assert.deepEqual(await readFile(f.service.resultPath(f.ctx.sessionId)),before);
}));
test('生成新版Word保留人工原稿且可读取导出旧版本，冲突不覆盖', () => fixture(async f => {
  const draft=await f.exporter.openDocument(f.ctx.sessionId,'record');
  const zip=await JSZip.loadAsync(draft.bytes);zip.file('word/document.xml',(await zip.file('word/document.xml').async('string')).replace('</w:body>','<w:p><w:r><w:t>人工稿唯一内容</w:t></w:r></w:p></w:body>'));
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  const manual=await f.exporter.saveDocument(f.ctx.sessionId,'record',draft.digest,bytes);
  const r=await f.service.get(f.ctx.sessionId);r.records[0].body='人工核查后的新结论，签章待补。';const saved=await f.service.save(f.ctx.sessionId,r.revision,r);
  await assert.rejects(f.exporter.createNewDocument(f.ctx.sessionId,'record',saved.revision,'0'.repeat(64)),e=>e.code==='DOCUMENT_CONFLICT');
  assert.deepEqual((await f.exporter.openDocument(f.ctx.sessionId,'record')).bytes,bytes);
  const fresh=await f.exporter.createNewDocument(f.ctx.sessionId,'record',saved.revision,manual.digest);
  assert.equal(fresh.edited,false);assert.equal(fresh.analysisChanged,false);
  assert.ok((await (await JSZip.loadAsync(fresh.bytes)).file('word/document.xml').async('string')).includes('人工核查后的新结论'));
  const versions=await f.exporter.listDocumentVersions(f.ctx.sessionId,'record');assert.equal(versions.length,1);
  assert.deepEqual((await f.exporter.openDocument(f.ctx.sessionId,'record',versions[0].id)).bytes,bytes);
  const current=await f.exporter.openDocument(f.ctx.sessionId,'record');assert.equal(current.digest,fresh.digest);
  const latest=await f.service.get(f.ctx.sessionId);latest.records[0].body='并发期间核查的新结论';const final=await f.service.save(f.ctx.sessionId,latest.revision,latest);
  // Preserve the opened file for the compare-and-swap race rather than auto-refreshing it.
  const calls=await Promise.allSettled([f.exporter.createNewDocument(f.ctx.sessionId,'record',final.revision,current.digest),f.exporter.saveDocument(f.ctx.sessionId,'record',current.digest,bytes)]);
  assert.equal(calls.filter(c=>c.status==='fulfilled').length,1);
  assert.ok(calls.some(c=>c.status==='rejected'&&c.reason.code==='DOCUMENT_CONFLICT'));
}));
