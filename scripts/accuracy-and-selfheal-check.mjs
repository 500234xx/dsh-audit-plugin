/**
 * Verification for v0.7.5 intranet-model accuracy enhancements & Web/Desktop self-healing:
 * 1. `audit_compute` safe expression evaluator & Excel range numeric aggregator.
 * 2. Paginated Excel reads (`offset > 0`) retaining `headerCells`.
 * 3. Dynamic IDF + multi-granularity field-weighted `References.search()` (abbreviated CJK queries like "质保金" -> "质量保证金").
 * 4. NFKC/thousands-separator tolerant `quoteInSource` + `buildAuditProgress` + `buildRecordAdvisories`.
 * 5. `RunStore` Web `.trash/` Recycle Bin restore auto-recovery & stale orphan pointer auto-pruning.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateAuditExpression, aggregateWorkbookRange } from '../lib/core/compute.js';
import { buildMultiSheetXlsx } from '../lib/io/xlsx-writer.js';
import { DocumentReader } from '../lib/io/reader.js';
import { runtimePaths } from '../lib/io/process.js';
import { References } from '../lib/core/references.js';
import { AuditService, buildAuditProgress, buildRecordAdvisories } from '../lib/core/service.js';
import { RunStore } from '../lib/core/runs.js';

const root = await mkdtemp(join(tmpdir(), 'audit-accuracy-selfheal-'));
try {
  // 1. Safe deterministic arithmetic & tax/ratio formulas
  assert.equal(evaluateAuditExpression('sum(0.1, 0.2)').rounded2, 0.3);
  assert.equal(evaluateAuditExpression('585000 * 3%').rounded2, 17550);
  assert.equal(evaluateAuditExpression('tax_excl(585000, 9%)').rounded2, 536697.25);
  assert.equal(evaluateAuditExpression('tax_incl(500000, 9%)').rounded2, 545000);
  const deltaRes = evaluateAuditExpression('（585000 － 500000）', 500000);
  assert.equal(deltaRes.rounded2, 85000);
  assert.equal(evaluateAuditExpression('585000', 500000).deltaRatioPercent, '+17.00%');
  assert.throws(() => evaluateAuditExpression('100 / 0'), err => err.code === 'COMPUTE_DIV_ZERO');
  assert.throws(() => evaluateAuditExpression('('.repeat(70) + '1' + ')'.repeat(70)), err => err.code === 'COMPUTE_SYNTAX');

  // 2. Excel range aggregation + paginated Excel headerCells retention
  const wbBytes = await buildMultiSheetXlsx([
    {
      name: '结算明细',
      rows: [
        ['序号', '费用名称', '送审金额（元）', '预留比例', '签证日期'],
        ['1', '配电自动化终端安装', '320000.15', '3%', '2026-11-10'],
        ['2', '通信光缆敷设与熔接', '180000.25', '3%', '2026-11-18'],
        ['3', '隐蔽工程管沟开挖签证', '84999.60', '2.5%', '2026-12-01'],
      ],
    },
  ]);
  const agg = await aggregateWorkbookRange(wbBytes, { path: '结算表.xlsx', range: '结算明细!C1:E4' });
  assert.equal(agg.numericCount, 3);
  assert.equal(agg.sumRounded2, 585000);
  assert.equal(agg.percentCells.length, 3, 'percentages isolated from yuan sum');
  assert.equal(agg.dateCells.length, 3, 'dates isolated from yuan sum');
  assert.ok(agg.skippedNonNumericCells.some(c => c.display.includes('送审金额')));
  await assert.rejects(() => aggregateWorkbookRange(wbBytes, { path: '结算表.xlsx', range: '结算明细!A1:B2:C3' }), err => err.code === 'INVALID_POSITION');

  const ws = join(root, 'ws');
  await mkdir(ws, { recursive: true });
  const xlsxFile = join(ws, '结算表.xlsx');
  await writeFile(xlsxFile, wbBytes);
  const reader = new DocumentReader(runtimePaths(join(root, 'no-runtime')));
  const pagedRead = await reader.read(ws, '结算表.xlsx', { offset: 8, length: 6 });
  assert.ok(Array.isArray(pagedRead.headerCells) && pagedRead.headerCells.length >= 3, 'offset>0 still retains top headerCells');
  assert.ok(pagedRead.headerCells.some(c => String(c.display).includes('送审金额')));

  // 3. Dynamic IDF abbreviated Chinese reference retrieval ("质保金" -> "质量保证金")
  const refSeedDir = join(root, 'ref-seed');
  await mkdir(refSeedDir, { recursive: true });
  await writeFile(
    join(refSeedDir, 'policies.csv'),
    [
      'id,documentNumber,name,article,text',
      'pol_1,国网建〔2025〕10号,配网工程建设管理办法,第十二条,工程项目应当按里程碑计划推进实施。',
      'pol_2,国网财〔2025〕22号,工程竣工结算与质量保证金管理细则,第八条,发包人应按结算审定总额预留不低于3%的质量保证金。',
      'pol_3,国网审〔2025〕31号,隐蔽工程现场签证管理规定,第五条,现场签证单须经施工、监理及建设单位代表三方签字盖章确认。',
    ].join('\r\n') + '\r\n',
    'utf8',
  );
  await writeFile(
    join(refSeedDir, 'classifications.csv'),
    [
      'id,level1,level2,level3,examples',
      'cls_1,工程管理,进度控制,里程碑延期,"[]"',
      'cls_2,工程结算,价款结算管理,质量保证金预留不足,"[""结算未足额扣留质保金""]"',
      'cls_3,工程结算,变更签证管理,现场签证签字盖章手续不全,"[]"',
    ].join('\r\n') + '\r\n',
    'utf8',
  );
  const refs = new References(refSeedDir, join(root, 'ref-override'));
  await refs.load();
  const polHits = refs.search('policy', '质保金比例', 5);
  assert.ok(polHits.total >= 1 && polHits.results[0].id === 'pol_2', '质保金 ranks 质量保证金 policy #1');
  const signHits = refs.search('policy', '签章确认', 5);
  assert.ok(signHits.total >= 1 && signHits.results[0].id === 'pol_3', '签章 ranks 签字盖章 policy #1');

  // 4. NFKC / thousands-separator tolerant quoteInSource + advisories & progress
  const runs = new RunStore(join(root, 'data'));
  await runs.load();
  const ctx = { sessionId: 'acc-sess-1', workspace: ws };
  const contractFile = join(root, 'contract.txt');
  await writeFile(contractFile, '（合同编号：CQEP-2026-088）合同暂定上限金额为585000.00元。', 'utf8');
  const imported = await runs.importFile(ctx, contractFile, '施工合同.txt');
  await runs.recordRead(ctx.sessionId, {
    path: imported.path,
    stage: 'text_read',
    mode: 'text',
    text: '（合同编号：CQEP-2026-088）合同暂定上限金额为585000.00元。',
    length: 40,
  });
  const service = new AuditService(join(root, 'data'), refs, runs);
  await service.begin(ctx, {
    project: { name: '配网结算测试' },
    items: [
      { id: 'item-1', title: '合同上限核对', source: '事项表.xlsx#Sheet1!A2:B2' },
      { id: 'item-2', title: '签证手续核对', source: '事项表.xlsx#Sheet1!A3:B3' },
    ],
  });
  const rec = await service.writeRecord(ctx, {
    itemId: 'item-1',
    outcome: 'issue',
    body: '经核查存在金额差异。',
    evidence: [
      {
        path: imported.path,
        locator: '第1行',
        support: '合同上限金额记录',
        quote: '（合同编号：CQEP-2026-088）合同暂定上限金额为585,000.00元。',
      },
    ],
    findings: [
      {
        kind: 'confirmed',
        basis: 'documented_fact',
        summary: '超合同上限',
        body: '结算超出合同上限，具体审批尚无法确认。',
        evidence: [
          {
            path: imported.path,
            locator: '第1行',
            support: '合同上限金额记录',
            quote: '585,000.00元',
          },
        ],
      },
    ],
  });
  assert.equal(rec.outcome, 'issue');
  await assert.rejects(
    service.writeRecord(ctx, {
      itemId: 'item-2',
      outcome: 'no_issue',
      body: '无异常',
      evidence: [{ path: imported.path, locator: '第1行', support: '错误金额', quote: '585,001.00元' }],
      findings: [],
    }),
    err => err.code === 'EVIDENCE_SOURCE_MISMATCH',
  );
  const fullRes = await service.get(ctx.sessionId);
  const prog = buildAuditProgress(fullRes);
  assert.equal(prog.recordedCount, 1);
  assert.equal(prog.remainingCount, 1);
  assert.equal(prog.remainingItems[0].id, 'item-2');
  const adv = buildRecordAdvisories(rec, refs);
  assert.ok(adv.length >= 2, 'advisories flag unclosed phrasing in confirmed finding + missing classificationId/suggestion');

  // 5. Web single-workspace `.trash/` restore auto-recovery & stale orphan pointer auto-pruning
  const webWs = join(root, 'web-workspace');
  await mkdir(webWs, { recursive: true });
  const webRuns = new RunStore(join(root, 'web-data'));
  webRuns.setTrashWorkspaceRoot(webWs);
  await webRuns.load([webWs]);
  const webRun = await webRuns.ensure({ sessionId: 'web-trash-sess', workspace: webWs }, '配网恢复自愈测试');
  assert.equal((await webRuns.list()).length, 1);
  await webRuns.deleteRun(webRun.sessionId, webRun.createdAt);
  assert.equal((await webRuns.list()).length, 0);

  // Simulate `资料库 -> 回收站 -> 原位恢复`: move both directories back from `.trash/` to their original paths
  const trashIndex = JSON.parse(await (await import('node:fs/promises')).readFile(join(webWs, '.trash', 'index.json'), 'utf8'));
  for (const item of trashIndex.items) {
    const dest = join(webWs, item.origPath);
    await mkdir(join(dest, '..'), { recursive: true });
    await rename(join(webWs, '.trash', item.storedName), dest);
  }
  const restoredList = await webRuns.list();
  assert.equal(restoredList.length, 1, 'restored run from trash immediately self-heals pointer on list()');
  assert.equal(restoredList[0].sessionId, 'web-trash-sess');

  // Simulate external permanent deletion from workspace: stale pointer auto-prunes with 0 ENOENT warning banner
  await rm(join(webWs, '项目审计专员'), { recursive: true, force: true });
  const afterExternalDelete = await webRuns.list();
  assert.equal(afterExternalDelete.length, 0);
  assert.equal(webRuns.warnings.length, 0, 'stale orphan pointer auto-pruned cleanly without ENOENT banner');

  // Bad subfolder inside 项目审计专员 sanitizes absolute workspace path and clears once removed
  const badSubdir = join(webWs, '项目审计专员', '损坏子目录');
  await mkdir(badSubdir, { recursive: true });
  await webRuns.list();
  assert.equal(webRuns.warnings.length, 1);
  assert.ok(!webRuns.warnings[0].includes(webWs), 'warning strips absolute workspace root');
  await rm(badSubdir, { recursive: true, force: true });
  await webRuns.list();
  assert.equal(webRuns.warnings.length, 0, 'resolved bad subfolder warning clears on next scan');

  console.log('accuracy-and-selfheal-check: ALL PASSED');
} finally {
  await rm(root, { recursive: true, force: true });
}
