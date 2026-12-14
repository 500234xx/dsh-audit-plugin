import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { References } from '../lib/core/references.js'
import { AuditService } from '../lib/core/service.js'
import { WordExporter } from '../lib/core/exporter.js'

const root = await mkdtemp(join(tmpdir(), 'audit-thin-smoke-'))
const workspace = join(root, 'workspace')
await mkdir(workspace, { recursive: true })
await writeFile(join(workspace, 'evidence.txt'), '合同金额100万元；结算金额100万元。', 'utf8')
const refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'refs'))
await refs.load()
const service = new AuditService(join(root, 'data'), refs)
const exporter = new WordExporter(fileURLToPath(new URL('../assets/templates/', import.meta.url)), service)
const ctx = { sessionId: 'thin-smoke', workspace }
const cls = refs.classifications[0]
const items = [
  { id: 'i1', title: '金额核对', source: '事项.xlsx/Sheet1/2' },
  { id: 'i2', title: '合同履行', source: '事项.xlsx/Sheet1/3' },
  { id: 'i3', title: '验收核对', source: '事项.xlsx/Sheet1/4' },
]
await service.begin(ctx, { project: { name: '' }, items })
const ev = [{ path: 'evidence.txt', locator: '全文' }]
await service.writeRecord(ctx, { itemId: 'i1', body: '已核对合同金额与结算金额，均为100万元。', evidence: ev, findings: [] })
await service.writeRecord(ctx, { itemId: 'i2', body: '核对发现合同履行资料存在差异。', evidence: ev, findings: [{
  kind: 'confirmed', summary: '合同履行资料存在差异', body: '合同履行资料存在差异。', classificationId: cls.id,
  policyIds: [], applicability: '', suggestion: '', evidence: ev
}] })
let current = await service.get(ctx.sessionId)
if (current.records.length !== 2 || current.workpapers.length !== 1) throw new Error('partial results not visible')
let exported = await exporter.export(ctx.sessionId, current.revision)
for (const file of exported.files) if ((await readFile(file)).length < 1000) throw new Error('bad partial docx: ' + file)
const recordZip = await JSZip.loadAsync(await readFile(exported.files[0]))
const xml = await recordZip.file('word/document.xml').async('string')
if (xml.includes('<w:highlight')) throw new Error('formal Word export must not inject jarring yellow highlight')
if (/\{\{[a-zA-Z]+\}\}/.test(xml) || !xml.includes('\u3000')) throw new Error('blank fields must render clean full-width space without raw template tokens')
await service.writeRecord(ctx, { itemId: 'i3', body: '核对发现验收资料存在差异。', evidence: ev, findings: [{
  kind: 'confirmed', summary: '验收资料存在差异', body: '验收资料存在差异。', classificationId: cls.id,
  policyIds: [], applicability: '', suggestion: '', evidence: ev
}] })
const finished = await service.finish(ctx)
if (finished.result.records.length !== 3 || finished.result.workpapers.length !== 2) throw new Error('same classification was merged across items')
if (finished.result.workpapers.some(w => w.recordIds.length !== 1)) throw new Error('workpaper must belong to one item')
const payload = structuredClone(finished.result)
payload.records.find(r => r.itemId === 'i2').findings = []
const saved = await service.save(ctx.sessionId, finished.result.revision, payload)
if (saved.records.find(r => r.itemId === 'i2').outcome !== 'no_issue') throw new Error('removed finding did not update outcome')
if (saved.workpapers.length !== 1 || saved.workpapers[0].recordIds[0] !== 'record-3') throw new Error('removed finding did not remove its workpaper')
console.log(JSON.stringify({ partialRecords: 2, finalRecords: 3, sameClassSeparateWorkpapers: 2, afterRemovingMistake: saved.workpapers.length, cleanPlaceholderWithoutYellowHighlight: true }))
await rm(root, { recursive: true, force: true })
