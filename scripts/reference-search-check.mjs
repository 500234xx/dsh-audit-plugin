import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { References } from '../lib/core/references.js';
import * as util from '../lib/core/util.js';
const root = await mkdtemp(join(tmpdir(),'audit-reference-search-'));
try {
  const refs = new References(fileURLToPath(new URL('../assets/reference/',import.meta.url)),root); await refs.load();
  const query='QA-20261005';
  const rankedBefore=refs.search('policy',query,1000);
  const baseline=refs.search('policy','',1000);
  assert.equal(refs.search('policy',query,12,0,'all').total,0,'连续编号不能拆成常见数字片段');
  const created=await refs.upsert('policy',{documentNumber:query,name:'唯一检索测试',article:'第一条',text:'检索原文'},refs.digest);
  assert.equal(refs.search('policy',query,12,0,'all').total,1);
  assert.equal(refs.search('policy',query,12,0,'all').results[0].id,created.entry.id);
  assert.equal(refs.search('policy','  QA-20261005   唯一检索  ',12,0,'all').total,1,'各词完整匹配且忽略首尾空白');
  assert.equal(refs.search('policy','QA-20261005 不存在词',12,0,'all').total,0,'多个词必须全部命中');
  assert.equal(refs.search('policy','qa-20261005',12,0,'all').total,1,'大小写不敏感');
  await refs.remove('policy',created.entry.id,refs.digest);
  assert.equal(refs.search('policy',query,12,0,'all').total,0);
  assert.deepEqual(refs.search('policy','  ',1000,0,'all').results,baseline.results,'空查询列全量，保持原顺序');
  assert.deepEqual(refs.search('policy',query,1000).results,rankedBefore.results,'Agent默认相关候选排序保持不变');
  assert.equal(refs.search('policy','',2,2,'all').nextOffset,4,'维护检索保留分页');
  // Run the real route with only native host construction stubbed, proving API selects maintenance matching.
  class Service { constructor(ctx) { this.ctx=ctx; } }
  const raw=await readFile(new URL('../src/plugin.ts',import.meta.url),'utf8');
  const code=stripTypeScriptTypes(raw,{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');
  const bindings={Service,...util,moduleUrl:new URL('../src/plugin.ts',import.meta.url).href};
  const Runtime=Function(...Object.keys(bindings),code+'\nreturn AuditDesktop;')(...Object.values(bindings));
  const runtime=new Runtime({}); runtime.refs=refs;
  const response=await runtime.route(new Request('http://native/api/audit-desktop/data?'+new URLSearchParams({action:'references',kind:'policy',q:query})));
  assert.equal(response.status,200); assert.equal((await response.json()).total,0,'维护API明确选择完整词匹配');
  console.log('reference-search-check: 11 passed, 0 failed');
} finally { await rm(root,{recursive:true,force:true}); }
