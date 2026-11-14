import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { References } from '../lib/core/references.js'
import { AuditService } from '../lib/core/service.js'

// All workspace files and results in this check are synthetic and removed afterward.
const root = await mkdtemp(join(tmpdir(), 'audit-begin-reentry-'))
const failures = []
let checkedChanges = 0
try {
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  await writeFile(join(workspace, 'source.txt'), '合成核查资料。', 'utf8')
  const refs = new References(fileURLToPath(new URL('../assets/reference/', import.meta.url)), join(root, 'references'))
  await refs.load()
  const service = new AuditService(join(root, 'results'), refs)
  const ctx = { sessionId: 'synthetic-begin-reentry', workspace }
  const input = {
    project: { name: '合成项目', auditee: '合成单位', date: '2026-10-03', indexPrefix: 'TEST' },
    items: [{ id: 'item-1', title: '金额核对', question: '金额是否一致', standard: '合同约定',
      materials: ['合同', '结算表'], checks: ['金额', '日期'], risks: ['差额', '口径'], source: '事项.xlsx/事项/2' }],
  }
  await service.begin(ctx, input)
  const equivalent = structuredClone(input)
  for (const key of Object.keys(equivalent.project)) equivalent.project[key] = `  ${equivalent.project[key]}  `
  for (const key of ['id', 'title', 'question', 'standard', 'source']) equivalent.items[0][key] = ` ${equivalent.items[0][key]} `
  for (const key of ['materials', 'checks', 'risks']) equivalent.items[0][key] = input.items[0][key].join('；')

  async function retryUnchanged(payload, label) {
    const before = await service.get(ctx.sessionId)
    const returned = await service.begin(ctx, payload)
    assert.deepEqual(returned, before, `${label}: retry changed the returned result`)
    assert.deepEqual(await service.get(ctx.sessionId), before, `${label}: retry changed persisted state`)
  }
  async function rejectChanges(stage) {
    const before = await service.get(ctx.sessionId)
    for (const [group, keys] of [
      ['project', ['name', 'auditee', 'date', 'indexPrefix']],
      ['item', ['id', 'title', 'question', 'standard', 'materials', 'checks', 'risks', 'source']],
    ]) {
      for (const key of keys) {
        const changed = structuredClone(input)
        const target = group === 'project' ? changed.project : changed.items[0]
        target[key] = Array.isArray(target[key]) ? [...target[key], '新登记值'] : `${target[key]}（变更）`
        let code
        try { await service.begin(ctx, changed) } catch (error) { code = error.code }
        if (code !== 'ALREADY_BEGUN') failures.push(`${stage} ${group}.${key}: expected ALREADY_BEGUN, got ${code ?? 'silent success'}`)
        assert.deepEqual(await service.get(ctx.sessionId), before, `${stage} ${group}.${key}: existing state was overwritten`)
        checkedChanges++
      }
    }
  }
  await retryUnchanged(input, 'exact input')
  await retryUnchanged(equivalent, 'normalized input')
  await rejectChanges('registered')
  await service.writeRecord(ctx, { itemId: 'item-1', body: '合成模型初稿。',
    evidence: [{ path: 'source.txt', locator: '全文' }], findings: [] })
  const draft = await service.get(ctx.sessionId)
  const edited = structuredClone(draft)
  edited.records[0].body = '合成人工正文，必须保留。'
  await service.save(ctx.sessionId, draft.revision, edited)
  await retryUnchanged(input, 'exact input after human edit')
  await retryUnchanged(equivalent, 'normalized input after human edit')
  await rejectChanges('human-edited')
  assert.equal((await service.get(ctx.sessionId)).records[0].body, edited.records[0].body)
  assert.deepEqual((await service.get(ctx.sessionId)).humanEditedItemIds, ['item-1'])
  assert.deepEqual(failures, [], 'begin must reject changed definitions instead of silently returning the old registration')
  console.log(JSON.stringify({ exactRetry: true, normalizedRetry: true, checkedChanges, humanDraftPreserved: true }))
} finally {
  await rm(root, { recursive: true, force: true })
}
