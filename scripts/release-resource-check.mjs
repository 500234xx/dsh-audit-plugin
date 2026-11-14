/** Synthetic resource selection, corresponding-source scope and cache ownership checks. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, access, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

const recipe = await import('./release-resources.mjs')
const installer = await import('../desktop/install-offline-plugin.mjs')
const scratch = await mkdtemp(join(tmpdir(), 'audit-release-resources-'))
const exists = async path => { try { await access(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error } }
const put = async (path, value = 'fixture') => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, value) }
try {
  await test('runtime recipe removes installer/help/spelling data and retains conversion, fonts and licenses', () => {
    for (const path of ['office/setup.msi', 'office/help/en-US/a.tree', 'office/share/extensions/dict-de/de.dic']) assert.equal(recipe.runtimeResourceDecision(path).include, false, path)
    for (const path of ['office/program/soffice.com', 'office/program/mergedlo.dll', 'office/share/registry/writer.xcd', 'office/share/filter/writer.xsl', 'office/Fonts/font.ttf', 'office/license.txt', 'java/legal/java.base/LICENSE', 'licenses/maven/license.txt', 'ofd/ofdrw-renderer.jar', '7zip/7z.dll']) assert.equal(recipe.runtimeResourceDecision(path).include, true, path)
    assert.throws(() => recipe.runtimeResourceDecision('personal-history/result.json'), /Unknown runtime root/)
  })
  await test('business source selection includes explicit build inputs and excludes arbitrary new roots and generated files', async () => {
    const source = join(scratch, 'source')
    for (const path of ['package.json', 'cordis.patch.yml', 'src/plugin.ts', 'scripts/build-client.mjs', 'desktop/BUILD-WINDOWS.ps1', 'patches/superdoc@1.46.3.patch', '.github/workflows/check.yml', '.specify/scripts/check.ps1', 'components/ofd/pom.xml', 'assets/template.docx']) await put(join(source, path))
    for (const path of ['private/answers.json', 'baseline-sha256.json', '.env.windows', 'lib/plugin.js', 'specs/a/evidence/run.json', 'components/ofd/target/ofd.jar', 'scripts/node_modules/a/index.js', 'docs/personal.zip']) await put(join(source, path))
    const selected = await recipe.listBusinessSourceFiles(source)
    assert.ok(selected.includes('patches/superdoc@1.46.3.patch'))
    assert.ok(selected.includes('cordis.patch.yml'))
    assert.ok(selected.includes('assets/template.docx'))
    assert.ok(selected.includes('.github/workflows/check.yml'))
    assert.ok(!selected.includes('.specify/scripts/check.ps1'))
    assert.deepEqual(selected.filter(path => /private|baseline|\.env|^lib\/|evidence|target|node_modules|personal\.zip/.test(path)), [])
  })
  await test('release source retains public instructions and build inputs without embedded audit answers or internal navigation', async () => {
    const source = join(scratch, 'release-documents')
    const publicDocs = ['docs/USER-GUIDE.md', 'docs/INSTALL-OFFLINE.md', 'docs/SOURCE-AND-INTERFACES.md']
    const internal = ['AGENTS.md', 'README.md', 'docs/README.md', 'docs/current/state.md', 'specs/a/verification.md', 'specs/a/acceptance.md', 'specs/a/tasks.md', 'specs/a/plan.md', '.specify/memory/constitution.md', 'scripts/real-input-compat-check.mjs', 'scripts/private.expected.json', 'scripts/example.private.expected.json']
    for (const path of [...publicDocs, ...internal, 'src/plugin.ts', 'scripts/build-client.mjs', 'assets/licenses/editor/LICENSE', 'pnpm-lock.yaml']) await put(join(source, path), 'synthetic fixture only')
    const selected = await recipe.listBusinessSourceFiles(source)
    for (const path of publicDocs) assert.ok(selected.includes(path), path)
    for (const path of internal) assert.ok(!selected.includes(path), 'Internal audit material was selected: ' + path)
    for (const path of ['src/plugin.ts', 'scripts/build-client.mjs', 'assets/licenses/editor/LICENSE', 'pnpm-lock.yaml']) assert.ok(selected.includes(path), path)
    assert.deepEqual(recipe.PUBLIC_RELEASE_DOCUMENTS, publicDocs)
    const stage = await readFile(new URL('./stage-offline.mjs', import.meta.url), 'utf8')
    assert.ok(stage.includes('for(const p of PUBLIC_RELEASE_DOCUMENTS)'))
    assert.ok(!/cp\(specs|join\(project,['"]specs['"]\)|['"]docs['"],['"]README\.md['"]/.test(stage), 'Staging must not recursively copy internal document roots')
  })
  await test('file digest preserves byte count and exact digest without requiring the entire tarball buffer', async () => {
    const bytes = Buffer.alloc(1024 * 1024 + 19, 0x69)
    const file = join(scratch, 'large.tgz')
    await put(file, bytes)
    assert.deepEqual(await installer.digestFile(file), { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  })
  await test('cache cleanup retains current, previous and manifest/lock references; leaves unrelated files untouched', async () => {
    const profile = join(scratch, 'profile'), cache = join(profile, '.audit-offline-packages')
    const hashes = ['a', 'b', 'c', 'd', 'e'].map(value => value.repeat(64))
    for (const hash of hashes) await put(join(cache, `${hash}.tgz`))
    await put(join(cache, 'other-plugin.tgz'))
    await put(join(profile, 'package.json'), JSON.stringify({ dependencies: { audit: `file:${join(cache, `${hashes[2]}.tgz`)}` } }))
    await put(join(profile, 'pnpm-lock.yaml'), `resolution: {tarball: file:${join(cache, `${hashes[3]}.tgz`)}}`)
    const result = await installer.pruneOfflinePackages({ profile, currentSha256: hashes[0], previousSha256: hashes[1] })
    assert.equal(result.removed, 1)
    for (const hash of hashes.slice(0, 4)) assert.equal(await exists(join(cache, `${hash}.tgz`)), true)
    assert.equal(await exists(join(cache, `${hashes[4]}.tgz`)), false)
    assert.equal(await exists(join(cache, 'other-plugin.tgz')), true)
  })
  await test('cache cleanup never follows a link to unrelated data', async () => {
    const profile = join(scratch, 'linked-profile'), victim = join(scratch, 'personal-data')
    await put(join(profile, 'package.json'), '{}')
    await put(join(victim, `${'f'.repeat(64)}.tgz`), 'keep')
    await symlink(victim, join(profile, '.audit-offline-packages'), process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(installer.pruneOfflinePackages({ profile, currentSha256: 'a'.repeat(64) }), /not a physical directory/)
    assert.equal(await readFile(join(victim, `${'f'.repeat(64)}.tgz`), 'utf8'), 'keep')
  })
  await test('successful official activation commits current/previous release, prunes stale cache and reports stages', async () => {
    const root = join(scratch, 'activation'), profile = join(root, 'profile'), bundle = join(root, 'bundle'), anchor = join(root, 'runtime/package.json')
    const old = '1'.repeat(64), stale = '2'.repeat(64)
    const bytes = Buffer.from('complete synthetic plugin archive'), sha256 = createHash('sha256').update(bytes).digest('hex')
    await put(join(bundle, 'dsh-audit-desktop-plugin.tgz'), bytes)
    await put(join(bundle, 'bundle.json'), JSON.stringify({ schemaVersion: 1, name: '@dsh-audit/desktop-plugin', version: '1.1.0', tarball: 'dsh-audit-desktop-plugin.tgz', bytes: bytes.length, sha256 }))
    await put(join(profile, '.audit-offline-release.json'), JSON.stringify({ schemaVersion: 1, version: '1.0.0', sha256: old }))
    await put(join(profile, 'package.json'), JSON.stringify({ dependencies: { '@dsh-audit/desktop-plugin': `file:${old}.tgz` }, dsh: { profile: { bundles: [] } } }))
    await put(join(profile, 'node_modules/@dsh-audit/desktop-plugin/package.json'), JSON.stringify({ version: '1.0.0' }))
    for (const digest of [old, stale]) await put(join(profile, '.audit-offline-packages', `${digest}.tgz`))
    await put(anchor, '{}')
    const operations = join(root, 'runtime/node_modules/@deepseek-ai/dsh-plugin-manager')
    await put(join(operations, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-plugin-manager', type: 'module', exports: { './operations': './operations.mjs' } }))
    await put(join(operations, 'operations.mjs'), `import{readFile,writeFile}from'node:fs/promises';import{join}from'node:path';export async function runPluginCommand(c,a){const m=JSON.parse(await readFile(join(c.dir,'package.json'),'utf8'));m.dependencies['@dsh-audit/desktop-plugin']='file:'+a[1];await writeFile(join(c.dir,'package.json'),JSON.stringify(m));await writeFile(join(c.dir,'pnpm-lock.yaml'),'tarball: file:'+a[1]);await writeFile(join(c.dir,'node_modules/@dsh-audit/desktop-plugin/package.json'),JSON.stringify({version:'1.1.0'}));return{exitCode:0,logPath:'synthetic-success'}}`)
    const stages = []
    const options = { profile, bundle, installAnchor: anchor, node: process.execPath, pnpm: join(root, 'pnpm.cjs'), onProgress: update => stages.push(update.phase) }
    const result = await installer.installOfflinePlugin(options)
    assert.equal(result.enabled, false, 'existing disabled choice stays disabled')
    assert.deepEqual(stages, ['verify', 'copy', 'install', 'activate', 'ready'])
    const state = JSON.parse(await readFile(join(profile, '.audit-offline-release.json'), 'utf8'))
    assert.equal(state.sha256, sha256)
    assert.equal(state.previousSha256, old)
    assert.equal(await exists(join(profile, '.audit-offline-packages', `${old}.tgz`)), true)
    assert.equal(await exists(join(profile, '.audit-offline-packages', `${stale}.tgz`)), false)
    assert.equal(result.cacheCleanup.removed, 1)
    stages.length = 0
    assert.equal((await installer.installOfflinePlugin(options)).status, 'current')
    assert.deepEqual(stages, ['verify', 'ready'])
  })
  await test('failed official transaction preserves committed state and every prior cache file', async () => {
    const root = join(scratch, 'failed-activation'), profile = join(root, 'profile'), bundle = join(root, 'bundle'), anchor = join(root, 'runtime/package.json')
    const old = '3'.repeat(64), stale = '4'.repeat(64), state = JSON.stringify({ schemaVersion: 1, sha256: old, version: '1.0.0' })
    const bytes = Buffer.from('failed synthetic plugin'), sha256 = createHash('sha256').update(bytes).digest('hex')
    await put(join(bundle, 'dsh-audit-desktop-plugin.tgz'), bytes)
    await put(join(bundle, 'bundle.json'), JSON.stringify({ schemaVersion: 1, name: '@dsh-audit/desktop-plugin', version: '1.1.0', tarball: 'dsh-audit-desktop-plugin.tgz', bytes: bytes.length, sha256 }))
    await put(join(profile, '.audit-offline-release.json'), state)
    await put(join(profile, 'package.json'), JSON.stringify({ dependencies: { '@dsh-audit/desktop-plugin': `file:${old}.tgz` }, dsh: { profile: { bundles: [] } } }))
    await put(join(profile, 'node_modules/@dsh-audit/desktop-plugin/package.json'), JSON.stringify({ version: '1.0.0' }))
    for (const digest of [old, stale]) await put(join(profile, '.audit-offline-packages', `${digest}.tgz`))
    await put(anchor, '{}')
    const operations = join(root, 'runtime/node_modules/@deepseek-ai/dsh-plugin-manager')
    await put(join(operations, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-plugin-manager', type: 'module', exports: { './operations': './operations.mjs' } }))
    await put(join(operations, 'operations.mjs'), `export async function runPluginCommand(){return{exitCode:1,logPath:'synthetic-failure'}}`)
    const stages = []
    await assert.rejects(installer.installOfflinePlugin({ profile, bundle, installAnchor: anchor, node: process.execPath, pnpm: join(root, 'pnpm.cjs'), onProgress: update => stages.push(update.phase) }), /Official offline audit install failed/)
    assert.equal(await readFile(join(profile, '.audit-offline-release.json'), 'utf8'), state)
    for (const digest of [old, stale]) assert.equal(await exists(join(profile, '.audit-offline-packages', `${digest}.tgz`)), true)
    assert.deepEqual(stages, ['verify', 'copy', 'install'])
  })
} finally { await rm(scratch, { recursive: true, force: true }) }
