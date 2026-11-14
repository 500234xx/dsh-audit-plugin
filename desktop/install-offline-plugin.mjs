/** Explicit plugin installation through the unchanged official package transaction. */
import { readFile, mkdir, copyFile, writeFile, access, readdir, lstat, chmod, unlink, rename } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
const packages = new Map([
  ['@dsh-audit/desktop-plugin', { file: 'dsh-audit-desktop-plugin.tgz', directory: 'desktop-plugin', state: '.audit-offline-release.json' }],
])
const managedTarball = /^([a-f0-9]{64})\.tgz$/

/** Calculate a file's digest without retaining the complete runtime tarball in memory. */
export async function digestFile(path) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(path)) { hash.update(chunk); bytes += chunk.length }
  return { bytes, sha256: hash.digest('hex') }
}

/** Remove only owned tarballs unreferenced by the committed and previous release or profile inputs. */
export async function pruneOfflinePackages({ profile, currentSha256, previousSha256 }) {
  if (!/^[a-f0-9]{64}$/.test(currentSha256)) throw new Error('Invalid current offline release digest')
  const sources = join(profile, '.audit-offline-packages')
  let current
  try { current = await lstat(sources) } catch (error) { if (error.code === 'ENOENT') return { removed: 0, retained: 0 }; throw error }
  if (!current.isDirectory() || current.isSymbolicLink()) throw new Error('Offline package cache is not a physical directory')
  const retained = new Set([currentSha256])
  if (typeof previousSha256 === 'string' && /^[a-f0-9]{64}$/.test(previousSha256)) retained.add(previousSha256)
  for (const name of ['package.json', 'pnpm-lock.yaml']) {
    let text
    try { text = await readFile(join(profile, name), 'utf8') } catch (error) { if (error.code === 'ENOENT' && name === 'pnpm-lock.yaml') continue; throw error }
    for (const match of text.matchAll(/([a-f0-9]{64})\.tgz/g)) retained.add(match[1])
  }
  let removed = 0, kept = 0
  for (const entry of await readdir(sources, { withFileTypes: true })) {
    const match = managedTarball.exec(entry.name)
    if (!entry.isFile() || !match) continue
    if (retained.has(match[1])) { kept++; continue }
    const path = join(sources, entry.name)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink()) continue
    await unlink(path)
    removed++
  }
  return { removed, retained: kept }
}

async function clearReadOnlyTree(root) {
  let current
  try { current = await lstat(root) } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  // Do not follow links from a managed package into an unrelated user path.
  if (current.isSymbolicLink()) return
  if (!current.isDirectory() && !current.isFile()) return
  await chmod(root, (current.mode & 0o777) | 0o200)
  if (!current.isDirectory()) return
  for (const entry of await readdir(root, { withFileTypes: true })) {
    await clearReadOnlyTree(join(root, entry.name))
  }
}

async function preparePackageReplacement(profile, directory) {
  const scope = join(profile, 'node_modules', '@dsh-audit')
  let scopeStat
  try { scopeStat = await lstat(scope) } catch (error) {
    if (error?.code === 'ENOENT') return
    throw error
  }
  if (!scopeStat.isDirectory() || scopeStat.isSymbolicLink()) return
  const entries = await readdir(scope, { withFileTypes: true })
  const temporary = new RegExp('^' + directory + '_tmp_[0-9]+_[0-9]+$')
  const candidates = [directory, ...entries
    .filter(entry => entry.isDirectory() && temporary.test(entry.name))
    .map(entry => entry.name)]
  for (const name of candidates) await clearReadOnlyTree(join(scope, name))
}

export async function installOfflinePlugin({ profile, bundle, installAnchor, node, pnpm, onProgress }) {
  for (const path of [profile, bundle, installAnchor, node, pnpm]) if (typeof path !== 'string' || !path) throw new Error('Offline install requires profile, bundle, installAnchor, node and pnpm paths')
  const info = JSON.parse(await readFile(join(bundle, 'bundle.json'), 'utf8'))
  const owned = packages.get(info.name)
  if (info.schemaVersion !== 1 || !owned || info.tarball !== owned.file) throw new Error('Invalid audit install resource declaration')
  const progress = phase => { onProgress?.({ phase, version: info.version }) }
  progress('verify')
  const digest = await digestFile(join(bundle, info.tarball))
  if (digest.sha256 !== info.sha256 || digest.bytes !== info.bytes) throw new Error('Audit install tarball digest mismatch')
  await access(join(profile, 'package.json'))
  const statePath = join(profile, owned.state)
  let state
  try { state = JSON.parse(await readFile(statePath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const manifest = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  const installedPath = join(profile, 'node_modules', '@dsh-audit', owned.directory, 'package.json')
  let installed
  try { installed = JSON.parse(await readFile(installedPath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const previouslyInstalled = Boolean(manifest.dependencies?.[info.name]);
  if (state?.sha256 === info.sha256 && installed?.version === info.version) {
    progress('ready')
    return { status: 'current', version: info.version, enabled: manifest.dsh?.profile?.bundles?.includes(info.name) === true }
  }
  const sources = join(profile, '.audit-offline-packages')
  await mkdir(sources, { recursive: true })
  const sourceDirectory = await lstat(sources)
  if (!sourceDirectory.isDirectory() || sourceDirectory.isSymbolicLink()) throw new Error('Offline package cache is not a physical directory')
  const tarball = join(sources, `${info.sha256}.tgz`)
  progress('copy')
  await copyFile(join(bundle, info.tarball), tarball)
  // pnpm 11's Windows sync rename cleanup cannot remove ReadOnly files. Limit
  // the repair to this profile's physical audit package and its generated temp
  // siblings; unrelated profile/user files are never traversed.
  await preparePackageReplacement(profile, owned.directory)
  const require = createRequire(resolve(installAnchor))
  const { runPluginCommand } = require('@deepseek-ai/dsh-plugin-manager/operations')
  progress('install')
  const result = await runPluginCommand({ profile: 'desktop', dir: profile, cwd: profile, installAnchor }, [
    'add', tarball, '--offline', '--ignore-scripts', '--config.auto-install-peers=false', '--config.package-import-method=copy',
  ], {
    command: node, args: ['--expose-internals', pnpm], execution: 'service', outputBytes: 16384,
    // The packaged executable is Electron: select its Node mode explicitly,
    // matching the official Desktop package-manager launch contract.
    env: { ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: node,
      npm_config_offline: 'true', npm_config_auto_install_peers: 'false' },
    // The complete local tarball includes Office/Java resources; extracting it
    // can precede pnpm's first progress line on a fresh Windows installation.
    lockWaitMs: 120000, idleTimeoutMs: 600000,
  })
  if (result.exitCode !== 0) throw new Error(`Official offline audit install failed (${result.exitCode}); diagnostics: ${result.logPath}`)
  progress('activate')
  const after = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  const actual = JSON.parse(await readFile(installedPath, 'utf8'))
  const enabled = after.dsh?.profile?.bundles?.includes(info.name) === true;
  if (actual.version !== info.version || (!previouslyInstalled && !enabled)) throw new Error('Official transaction did not activate the expected audit bundle')
  const previousSha256 = state?.sha256 !== info.sha256 ? state?.sha256 : state?.previousSha256
  const stateTemp = `${statePath}.${randomUUID()}.tmp`
  try {
    await writeFile(stateTemp, JSON.stringify({ schemaVersion: 1, version: info.version, sha256: info.sha256,
      ...(typeof previousSha256 === 'string' && /^[a-f0-9]{64}$/.test(previousSha256) ? { previousSha256 } : {}),
    }, null, 2) + '\n', { flag: 'wx' })
    await rename(stateTemp, statePath)
  } finally {
    try { await unlink(stateTemp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  let cacheCleanup
  try { cacheCleanup = await pruneOfflinePackages({ profile, currentSha256: info.sha256, previousSha256 }) }
  catch (error) { cacheCleanup = { skipped: true, reason: String(error?.message ?? error).slice(0, 1024) } }
  progress('ready')
  return { status: 'installed', version: info.version, enabled, logPath: result.logPath, cacheCleanup }
}
