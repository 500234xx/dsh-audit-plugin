/** Package the complete materialized Windows plugin for an offline pnpm transaction. */
import { mkdtemp, readFile, writeFile, access, cp, mkdir, rm, readdir, lstat, chmod } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
const [payloadArg, outArg] = process.argv.slice(2)
if (!payloadArg || !outArg) throw new Error('usage: node scripts/pack-plugin-tarball.mjs <complete-payload> <output-dir>')
const payload = resolve(payloadArg), out = resolve(outArg)
const manifest = JSON.parse(await readFile(join(payload, 'package.json'), 'utf8'))
for (const file of ['lib/plugin.js', 'node_modules', 'runtime/win32-x64/office/program/soffice.com', 'offline-payload.json']) await access(join(payload, file))
if (manifest.name !== '@dsh-audit/desktop-plugin') throw new Error('Not the audit plugin payload')
const stage = await mkdtemp(join(tmpdir(), 'audit-plugin-pack-'))
async function makeTreeOwnerWritable(root) {
  const current = await lstat(root)
  if (current.isSymbolicLink()) throw new Error('Offline package staging must not contain symbolic links: ' + root)
  if (!current.isDirectory() && !current.isFile()) throw new Error('Offline package staging contains an unsupported entry: ' + root)
  await chmod(root, (current.mode & 0o777) | 0o200)
  if (!current.isDirectory()) return
  for (const entry of await readdir(root, { withFileTypes: true })) {
    await makeTreeOwnerWritable(join(root, entry.name))
  }
}
try {
  await mkdir(out, { recursive: true })
  await cp(payload, join(stage, 'package'), { recursive: true, dereference: true })
  // Windows can preserve ReadOnly from a prepared dependency tree through cp.
  // pnpm's synchronous rename cleanup cannot remove such entries; normalize only
  // this disposable staging copy while retaining every executable bit.
  await makeTreeOwnerWritable(join(stage, 'package'))
  manifest.bundledDependencies = Object.keys(manifest.dependencies ?? {})
  if (!manifest.bundledDependencies.length) throw new Error('Missing production dependencies')
  await writeFile(join(stage, 'package/package.json'), JSON.stringify(manifest, null, 2) + '\n')
  const inventory = JSON.parse(await readFile(join(stage, 'package/offline-payload.json'), 'utf8'));
  const packedManifest = await readFile(join(stage, 'package/package.json'));
  const entry = inventory.files?.find(file => file.path === 'package.json');
  if (entry) { entry.bytes = packedManifest.length; entry.sha256 = createHash('sha256').update(packedManifest).digest('hex'); }
  await writeFile(join(stage, 'package/offline-payload.json'), JSON.stringify(inventory, null, 2) + '\n');
  const tarball = join(out, 'dsh-audit-desktop-plugin.tgz')
  execFileSync(process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar', ['-czf', tarball, '-C', stage, 'package'], { stdio: 'inherit' })
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(tarball)) { hash.update(chunk); bytes += chunk.length }
  await cp(join(stage, 'package/offline-payload.json'), join(out, 'offline-payload.json'))
  await writeFile(join(out, 'bundle.json'), JSON.stringify({ schemaVersion: 1, name: manifest.name, version: manifest.version, tarball: 'dsh-audit-desktop-plugin.tgz', sha256: hash.digest('hex'), bytes }, null, 2) + '\n')
  console.log(JSON.stringify({ tarball, bytes, bundledDependencies: manifest.bundledDependencies }))
} finally { await rm(stage, { recursive: true, force: true }) }
