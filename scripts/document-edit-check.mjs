/** Synthetic DOCX round-trip, revision conflict and legacy-file preservation; no model calls. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { References } from '../lib/core/references.js'
import { AuditService } from '../lib/core/service.js'
import { WordExporter } from '../lib/core/exporter.js'
import { buildAuditLedgerXlsx } from '../lib/core/ledger.js'

const root = await mkdtemp(join(tmpdir(), 'audit-documents-check-'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'refs'))
await refs.load()
const service = new AuditService(join(root, 'data'), refs)
const exporter = new WordExporter(fileURLToPath(new URL('../assets/templates/', import.meta.url)), service)
const evidence = [{ path: 'evidence.txt', locator: '全文' }]
async function project(id) {
  const workspace = join(root, id)
  await mkdir(workspace)
  await writeFile(join(workspace, 'evidence.txt'), '合同与结算金额一致。')
  const ctx = { sessionId: id, workspace }
  await service.begin(ctx, { project: { name: 'Word文稿验证' }, items: [{ id: 'i1', title: '金额核对', source: '事项.xlsx/Sheet1/2' }] })
  await service.writeRecord(ctx, { itemId: 'i1', body: '初次分析事实。', evidence, findings: [] })
  return ctx
}
async function updated(ctx) {
  await service.writeRecord(ctx, { itemId: 'i1', body: '后来保存的审计分析。', evidence, findings: [] })
  return service.get(ctx.sessionId)
}
async function changed(bytes, marker) {
  const zip = await JSZip.loadAsync(bytes)
  const source = await zip.file('word/document.xml').async('string')
  zip.file('word/document.xml', source.replace('</w:body>', `<w:p><w:r><w:t>${marker}</w:t></w:r></w:p></w:body>`))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
const conflict = error => error.code === 'DOCUMENT_CONFLICT' && error.status === 409
const badDocx = error => error.code === 'BAD_DOCX'
const attachmentChecks = []
async function attachmentCase(id, sources, supplement, expected) {
  const ctx = await project(id)
  const result = await service.get(ctx.sessionId)
  // Seed display-only evidence fixtures; source verification is covered by service tests.
  result.records[0].evidence = sources
  result.records[0].attachments = supplement
  await writeFile(service.resultPath(ctx.sessionId), JSON.stringify(result))
  const exported = await exporter.export(ctx.sessionId, result.revision)
  const zip = await JSZip.loadAsync(await readFile(exported.files[0]))
  const xml = await zip.file('word/document.xml').async('string')
  const paragraphs = [...xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map(([p]) =>
    [...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:br\s*\/>/g)]
      .map(m => m[1] ?? '\n').join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
  const text = paragraphs.join('\n')
  try { expected(text); attachmentChecks.push({ id, passed: true }) }
  catch (error) { attachmentChecks.push({ id, passed: false, message: error.message }) }
}
try {
  await attachmentCase('attachment-fallback', [
    { path: 'C:\\synthetic\\资料\\合同.pdf', locator: '工具描述的页名', position: { page: 2 } },
    { path: '/synthetic/资料/核对.xlsx', locator: '已核对单元格', position: { sheet: '结算表', range: 'B2:D4' } },
    { path: '/synthetic/资料/说明.txt', locator: '已读行', position: { line: 7 } },
    { path: '/synthetic/资料/附录.ofd', locator: '附表金额栏' },
  ], '', text => {
    assert.ok(text.includes('1. 合同.pdf（第2页）'), 'DOCX fallback must use short name and verified page')
    assert.ok(text.includes('2. 核对.xlsx（结算表!B2:D4）'))
    assert.ok(text.includes('3. 说明.txt（第7行）'))
    assert.ok(text.includes('4. 附录.ofd（附表金额栏）'))
    assert.ok(!text.includes('C:\\synthetic') && !text.includes('/synthetic/'))
    assert.ok(!text.includes('工具描述的页名'), 'structured position takes precedence')
    assert.ok(!text.includes('共4页'), 'unknown total pages must not be invented')
  })
  await attachmentCase('attachment-supplement', [
    { path: '/synthetic/资料/合同.pdf', locator: '不同读取描述', position: { page: 2 } },
    { path: '/synthetic/资料/合同.pdf', locator: '第2页', position: { page: 2 } },
    { path: '/synthetic/资料/合同.pdf', locator: '第5页', position: { page: 5 } },
  ], '人工补充：纸质签章待核。', text => {
    assert.ok(text.includes('1. 合同.pdf（第2页）'), 'supplement must not suppress automatic evidence list')
    assert.ok(text.includes('2. 合同.pdf（第5页）'))
    assert.equal(text.split('合同.pdf（第2页）').length - 1, 1, 'same original location appears once')
    assert.ok(text.includes('补充说明：\n人工补充：纸质签章待核。'))
  })
  await attachmentCase('attachment-same-name', [
    { path: '/synthetic/原稿/一组/合同.pdf', locator: '第1页', position: { page: 1 } },
    { path: 'C:\\synthetic\\复核\\二组\\合同.pdf', locator: '第1页', position: { page: 1 } },
    { path: '/synthetic/另稿/一组/合同.pdf', locator: '第1页', position: { page: 1 } },
  ], '', text => {
    assert.ok(text.includes('原稿/一组/合同.pdf（第1页）'))
    assert.ok(text.includes('二组/合同.pdf（第1页）'))
    assert.ok(text.includes('另稿/一组/合同.pdf（第1页）'))
    assert.ok(!text.includes('/synthetic/') && !text.includes('C:\\synthetic'))
  })
  await attachmentCase('attachment-snapshot-hash-strip', [
    { path: '项目审计专员/审计资料/配网审计-20261215-083000-001-a1b2c3d4e5f6/9f8e7d6c5b4a3210_竣工结算审定单.pdf', locator: '第2页', position: { page: 2 } },
    { path: '项目审计专员/审计资料/配网审计-20261215-083000-001-a1b2c3d4e5f6/解压/送审包-112233445566/工程量签证单.xlsx', locator: '签证汇总!C5', position: { sheet: '签证汇总', range: 'C5' } },
  ], '', text => {
    assert.ok(text.includes('1. 竣工结算审定单.pdf（第2页）'), '16-char snapshot hex hash must be stripped in exported Word')
    assert.ok(text.includes('2. 工程量签证单.xlsx（签证汇总!C5）'))
    assert.ok(!text.includes('9f8e7d6c5b4a3210_'))
    assert.ok(!text.includes('112233445566'))
  })
  const ctx = await project('edited')
  const initial = await service.get(ctx.sessionId)
  const firstExport = await exporter.export(ctx.sessionId, initial.revision)
  const record = await exporter.openDocument(ctx.sessionId, 'record')
  assert.equal(record.edited, false)
  assert.equal(record.sourceRevision, initial.revision)
  assert.equal(record.analysisChanged, false)
  assert.deepEqual(record.bytes, await readFile(firstExport.files[0]))
  assert.equal(record.digest, digest(record.bytes))
  const customRecord = await changed(record.bytes, '人工保留的记录版式及内容')
  const saved = await exporter.saveDocument(ctx.sessionId, 'record', record.digest, customRecord)
  assert.deepEqual(saved.bytes, customRecord)
  assert.equal(saved.edited, true)
  const workpaper = await exporter.openDocument(ctx.sessionId, 'workpaper')
  const customWorkpaper = await changed(workpaper.bytes, '人工保留的底稿版式及内容')
  await exporter.saveDocument(ctx.sessionId, 'workpaper', workpaper.digest, customWorkpaper)
  const current = await updated(ctx)
  const exportEdited = await exporter.export(ctx.sessionId, current.revision)
  assert.deepEqual(await readFile(exportEdited.files[0]), customRecord)
  assert.deepEqual(await readFile(exportEdited.files[1]), customWorkpaper)
  const readEdited = await exporter.openDocument(ctx.sessionId, 'record')
  assert.equal(readEdited.analysisChanged, true)
  assert.equal(readEdited.sourceRevision, initial.revision)
  assert.ok(exportEdited.warnings.some(w => w.includes('人工')))
  assert.equal((await service.get(ctx.sessionId)).records[0].body, '后来保存的审计分析。')
  await assert.rejects(() => exporter.saveDocument(ctx.sessionId, 'record', record.digest, customRecord), conflict)
  await assert.rejects(() => exporter.saveDocument(ctx.sessionId, 'record', saved.digest, Buffer.from('not a ZIP')), badDocx)
  const unrelated = new JSZip(); unrelated.file('file.txt', 'unrelated')
  const unrelatedBytes = await unrelated.generateAsync({ type: 'nodebuffer' })
  await assert.rejects(() => exporter.saveDocument(ctx.sessionId, 'record', saved.digest, unrelatedBytes), badDocx)
  const malformed = await JSZip.loadAsync(customRecord)
  malformed.file('word/document.xml', '<w:document>broken')
  const malformedBytes = await malformed.generateAsync({ type: 'nodebuffer' })
  await assert.rejects(() => exporter.saveDocument(ctx.sessionId, 'record', saved.digest, malformedBytes), badDocx)
  assert.deepEqual((await exporter.openDocument(ctx.sessionId, 'record')).bytes, customRecord)

  const concurrentBytes = await changed(customRecord, '并发保存中的唯一提交')
  const concurrent = await Promise.allSettled([
    exporter.saveDocument(ctx.sessionId, 'record', saved.digest, concurrentBytes),
    exporter.saveDocument(ctx.sessionId, 'record', saved.digest, customRecord),
  ])
  assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1)
  assert.ok(concurrent.some(r => r.status === 'rejected' && conflict(r.reason)))

  const draftCtx = await project('draft')
  const draft = await exporter.openDocument(draftCtx.sessionId, 'record')
  const draftUpdated = await updated(draftCtx)
  await exporter.export(draftCtx.sessionId, draftUpdated.revision)
  const renewed = await exporter.openDocument(draftCtx.sessionId, 'record')
  assert.notEqual(renewed.digest, draft.digest)
  assert.equal(renewed.edited, false)
  assert.equal(renewed.sourceRevision, draftUpdated.revision)
  const renewedZip = await JSZip.loadAsync(renewed.bytes)
  const renewedXml = await renewedZip.file('word/document.xml').async('string')
  assert.ok(renewedXml.includes('后来保存的审计分析。'))
  assert.ok(!renewedXml.includes('w:val="yellow"'), 'Empty fields must not emit jarring yellow highlights')
  const ledgerExport = await buildAuditLedgerXlsx(await service.get(draftCtx.sessionId), null)
  assert.ok(ledgerExport.fileName.endsWith('-审计核查与待补资料台账.xlsx'))
  const ledgerZip = await JSZip.loadAsync(ledgerExport.bytes)
  assert.ok(ledgerZip.file('xl/worksheets/sheet1.xml') && ledgerZip.file('xl/worksheets/sheet2.xml') && ledgerZip.file('xl/worksheets/sheet3.xml'))
  await assert.rejects(() => exporter.export(draftCtx.sessionId, draftUpdated.revision - 1), e => e.code === 'REVISION_CONFLICT')

  const legacyCtx = await project('legacy')
  const legacy = await exporter.openDocument(legacyCtx.sessionId, 'record')
  const legacyBytes = await changed(legacy.bytes, '无元数据的历史人工文稿')
  const legacyPath = join(service.directory(legacyCtx.sessionId), '审计记录.docx')
  await writeFile(legacyPath, legacyBytes)
  await rm(join(service.directory(legacyCtx.sessionId), 'documents.json'))
  const legacyUpdated = await updated(legacyCtx)
  await exporter.export(legacyCtx.sessionId, legacyUpdated.revision)
  assert.deepEqual(await readFile(legacyPath), legacyBytes)
  const protectedLegacy = await exporter.openDocument(legacyCtx.sessionId, 'record')
  assert.equal(protectedLegacy.edited, true)
  assert.equal(protectedLegacy.sourceRevision, null)

  const externalCtx = await project('external')
  const external = await exporter.openDocument(externalCtx.sessionId, 'record')
  const externalBytes = await changed(external.bytes, '原生Word外部编辑')
  await writeFile(join(service.directory(externalCtx.sessionId), '审计记录.docx'), externalBytes)
  const externalUpdated = await updated(externalCtx)
  await exporter.export(externalCtx.sessionId, externalUpdated.revision)
  assert.deepEqual((await exporter.openDocument(externalCtx.sessionId, 'record')).bytes, externalBytes)
  assert.equal((await exporter.openDocument(externalCtx.sessionId, 'record')).edited, true)

  const mixedCtx = await project('mixed')
  const mixed = await exporter.openDocument(mixedCtx.sessionId, 'record')
  const mixedBytes = await changed(mixed.bytes, '仅记录有人修订')
  await exporter.saveDocument(mixedCtx.sessionId, 'record', mixed.digest, mixedBytes)
  const mixedUpdated = await updated(mixedCtx)
  await exporter.export(mixedCtx.sessionId, mixedUpdated.revision)
  assert.deepEqual((await exporter.openDocument(mixedCtx.sessionId, 'record')).bytes, mixedBytes)
  const mixedPaper = await exporter.openDocument(mixedCtx.sessionId, 'workpaper')
  assert.equal(mixedPaper.edited, false)
  assert.equal(mixedPaper.sourceRevision, mixedUpdated.revision)

  const metadataPath = join(service.directory(externalCtx.sessionId), 'documents.json')
  const validMetadata = await readFile(metadataPath)
  await writeFile(metadataPath, '{broken')
  await assert.rejects(() => exporter.openDocument(externalCtx.sessionId, 'record'), e => e.code === 'BAD_DOCUMENT_METADATA')
  assert.deepEqual(await readFile(join(service.directory(externalCtx.sessionId), '审计记录.docx')), externalBytes)
  await writeFile(metadataPath, validMetadata)

  const metadata = JSON.parse(await readFile(join(service.directory(ctx.sessionId), 'documents.json'), 'utf8'))
  assert.equal(metadata.version, 1)
  assert.equal(metadata.documents.record.edited, true)
  await rm(join(service.directory(ctx.sessionId), '审计记录.docx'))
  await assert.rejects(() => exporter.export(ctx.sessionId, current.revision), e => e.code === 'DOCUMENT_MISSING')
  console.log(JSON.stringify({ synthetic: true, modelCalls: 0, exactBytes: true, twoDocuments: true, editedProtected: true, conflict: true, invalidDocx: true, draftsRefresh: true, legacyProtected: true, externalEditsProtected: true, independentDocumentEdits: true, badMetadataPreservesBytes: true, analysisUnchangedByWordSave: true, attachmentChecks, attachmentFailures: attachmentChecks.filter(c => !c.passed).length }))
  assert.equal(attachmentChecks.filter(c => !c.passed).length, 0, 'all actual DOCX attachment checks must pass')
} finally {
  await rm(root, { recursive: true, force: true })
}
