/** Synthetic packaging/delegation regression; does not install dependencies or start Host. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, access, chmod, stat } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { installOfflinePlugin } from './install-offline-plugin.mjs'
const root = await mkdtemp(join(tmpdir(), 'audit-offline-check-'))
const payload = join(root, 'payload'), bundle = join(root, 'bundle'), profile = join(root, 'profile'), anchor = join(root, 'runtime/package.json')
async function put(path, value) { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, value) }
try {
  await put(join(payload, 'package.json'), JSON.stringify({ name: '@dsh-audit/desktop-plugin', version: '0.2.0-dev.1', dependencies: { jszip: '3.10.1' }, dsh: { bundle: { patch: ['./cordis.patch.yml', './presets/audit-desktop/cordis.patch.yml'] } } }))
  for (const file of ['lib/plugin.js', 'runtime/win32-x64/office/program/soffice.com', 'node_modules/jszip/package.json', 'presets/audit-desktop/cordis.patch.yml']) await put(join(payload, file), file)
  await put(join(payload, 'offline-payload.json'), JSON.stringify({ files: [{ path: 'package.json', bytes: 0, sha256: '' }] }))
  await chmod(join(payload, 'lib/plugin.js'), 0o444)
  await chmod(join(payload, 'runtime/win32-x64/office/program/soffice.com'), 0o555)
  const sourceOffice = await stat(join(payload, 'runtime/win32-x64/office/program/soffice.com'))
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/pack-plugin-tarball.mjs', import.meta.url)), payload, bundle], { stdio: 'pipe' })
  const tar = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar'
  const entries = execFileSync(tar, ['-tzf', join(bundle, 'dsh-audit-desktop-plugin.tgz')], { encoding: 'utf8' })
  for (const file of ['package/node_modules/jszip/package.json', 'package/runtime/win32-x64/office/program/soffice.com', 'package/presets/audit-desktop/cordis.patch.yml']) assert.ok(entries.includes(file), file)
  const packed = execFileSync(tar, ['-xOzf', join(bundle, 'dsh-audit-desktop-plugin.tgz'), 'package/package.json'])
  assert.deepEqual(JSON.parse(packed).bundledDependencies, ['jszip'])
  const extracted = join(root, 'extracted')
  await mkdir(extracted)
  execFileSync(tar, ['-xzf', join(bundle, 'dsh-audit-desktop-plugin.tgz'), '-C', extracted])
  const packedPlugin = await stat(join(extracted, 'package/lib/plugin.js'))
  const packedOffice = await stat(join(extracted, 'package/runtime/win32-x64/office/program/soffice.com'))
  assert.equal(await readFile(join(extracted, 'package/lib/plugin.js'), 'utf8'), 'lib/plugin.js', 'tarball content must be preserved')
  assert.ok(packedPlugin.mode & 0o200, 'tarball regular files must be owner-writable')
  assert.ok(packedOffice.mode & 0o200, 'tarball executable files must be owner-writable')
  assert.equal(packedOffice.mode & 0o111, sourceOffice.mode & 0o111, 'tarball executable bits must be preserved')
  const inventory = JSON.parse(await readFile(join(bundle, 'offline-payload.json'), 'utf8'))
  assert.equal(inventory.files[0].sha256, createHash('sha256').update(packed).digest('hex'))
  const before = { dependencies: { 'existing-plugin': '1.2.3' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } } }
  await put(join(profile, 'package.json'), JSON.stringify(before))
  await put(join(profile, 'cordis.patch.yml'), '# preserve configured models\n[]\n')
  const installedDirectory = join(profile, 'node_modules/@dsh-audit/desktop-plugin')
  const temporaryDirectory = join(profile, 'node_modules/@dsh-audit/desktop-plugin_tmp_19876_2')
  await put(join(installedDirectory, 'package.json'), JSON.stringify({ name: '@dsh-audit/desktop-plugin', version: '0.1.0' }))
  await put(join(installedDirectory, 'lib/readonly.js'), 'old package')
  await put(join(temporaryDirectory, 'package.json'), JSON.stringify({ name: '@dsh-audit/desktop-plugin', version: '0.2.0-dev.1' }))
  await put(join(temporaryDirectory, 'lib/readonly.js'), 'staged package')
  await chmod(join(profile, 'cordis.patch.yml'), 0o444)
  await chmod(installedDirectory, 0o555)
  await chmod(join(installedDirectory, 'package.json'), 0o444)
  await chmod(join(installedDirectory, 'lib'), 0o555)
  await chmod(join(installedDirectory, 'lib/readonly.js'), 0o444)
  await chmod(temporaryDirectory, 0o555)
  await chmod(join(temporaryDirectory, 'package.json'), 0o444)
  await chmod(join(temporaryDirectory, 'lib'), 0o555)
  await chmod(join(temporaryDirectory, 'lib/readonly.js'), 0o444)
  await put(anchor, '{}')
  const operation = join(root, 'runtime/node_modules/@deepseek-ai/dsh-plugin-manager')
  await put(join(operation, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-plugin-manager', type: 'module', exports: { './operations': './operations.mjs' } }))
  await put(join(operation, 'operations.mjs'), `import assert from 'node:assert/strict';import{readFile,writeFile,mkdir,stat}from'node:fs/promises';import{join}from'node:path';export async function runPluginCommand(c,a,o){assert.equal(c.profile,'desktop');assert.equal(a[0],'add');assert(a.includes('--offline'));assert(a.includes('--ignore-scripts'));assert.equal(o.env.npm_config_offline,'true');assert.equal(o.execution,'service');for(const p of ['node_modules/@dsh-audit/desktop-plugin','node_modules/@dsh-audit/desktop-plugin/package.json','node_modules/@dsh-audit/desktop-plugin/lib/readonly.js','node_modules/@dsh-audit/desktop-plugin_tmp_19876_2','node_modules/@dsh-audit/desktop-plugin_tmp_19876_2/package.json','node_modules/@dsh-audit/desktop-plugin_tmp_19876_2/lib/readonly.js'])assert((await stat(join(c.dir,p))).mode&0o200,p+' must be owner-writable before official transaction');const m=JSON.parse(await readFile(join(c.dir,'package.json'),'utf8'));m.dependencies['@dsh-audit/desktop-plugin']='file:'+a[1];m.dsh.profile.bundles.push('@dsh-audit/desktop-plugin');await writeFile(join(c.dir,'package.json'),JSON.stringify(m));const p=join(c.dir,'node_modules/@dsh-audit/desktop-plugin');await mkdir(p,{recursive:true});await writeFile(join(p,'package.json'),JSON.stringify({version:'0.2.0-dev.1'}));return{exitCode:0,logPath:'synthetic-operation'};}`)
  const options = { profile, bundle, installAnchor: anchor, node: process.execPath, pnpm: join(root, 'pnpm.mjs') }
  assert.equal((await installOfflinePlugin(options)).status, 'installed')
  assert.equal((await installOfflinePlugin(options)).status, 'current')
  const after = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  assert.equal(after.dependencies['existing-plugin'], '1.2.3')
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), '# preserve configured models\n[]\n')
  assert.equal((await stat(join(profile, 'cordis.patch.yml'))).mode & 0o200, 0, 'unrelated profile files must stay untouched')
  after.dsh.profile.bundles.pop(); await writeFile(join(profile, 'package.json'), JSON.stringify(after))
  assert.equal((await installOfflinePlugin(options)).enabled, false)
  await writeFile(join(bundle, 'dsh-audit-desktop-plugin.tgz'), 'corrupt')
  await assert.rejects(installOfflinePlugin(options), /digest mismatch/)
  await access(join(profile, 'pnpm-lock.yaml')).then(() => assert.fail('Synthetic helper must not invent a lockfile'), e => assert.equal(e.code, 'ENOENT'))
  console.log('PASS: full tgz resources/dependencies; inventory; official transaction delegation; retry; disabled choice; model patch preservation; corrupt resource refusal')
} finally { await rm(root, { recursive: true, force: true }) }
