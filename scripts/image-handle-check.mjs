/** Windows real-file handle regression: synthetic only, no model or global cache changes. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { mkdtemp, writeFile, readFile, rename, unlink, rmdir, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

if (process.platform !== 'win32') throw Error('This check requires native Windows file-sharing semantics')
if (!process.argv[2]) throw Error('usage: node scripts/image-handle-check.mjs <private-runtime-root> [actual-plugin-root]')
const plugin = resolve(process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const requireFromPlugin = createRequire(join(plugin, 'package.json'))
const sharp = requireFromPlugin('sharp')
const { DocumentReader } = await import(pathToFileURL(join(plugin, 'lib/io/reader.js')).href)
const { runtimePaths } = await import(pathToFileURL(join(plugin, 'lib/io/process.js')).href)
const workspace = await mkdtemp(join(tmpdir(), 'audit-image-handles-'))
const reader = new DocumentReader(runtimePaths(resolve(process.argv[2])))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const present = async path => access(path).then(() => true, () => false)
const results = []
const width = 64, height = 48, pixels = Buffer.alloc(width * height * 3)
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const at = (y * width + x) * 3
  pixels[at] = x * 4; pixels[at + 1] = y * 5; pixels[at + 2] = 180
}
for (const format of ['gif', 'webp']) {
  const name = `合成原件.${format}`, source = join(workspace, name), moved = source + '.roundtrip'
  // Buffer input here cannot cache a fixture's source-file handle.
  const bytes = await sharp(pixels, { raw: { width, height, channels: 3 } }).toFormat(format).toBuffer()
  await writeFile(source, bytes)
  const item = { format, originalSha256: sha(bytes), preReadRename: false, imageDecoded: false, postReadRename: false, postReadDeleteRestore: false, originalUnchanged: false }
  try {
    await rename(source, moved); await rename(moved, source); item.preReadRename = true
    const image = await reader.read(workspace, name, { mode: 'image', page: 1 })
    assert.equal(image.pageCount, 1)
    const png = await readFile(image.imagePath)
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    const metadata = await sharp(png).metadata()
    assert.deepEqual([metadata.width, metadata.height], [width, height])
    item.imageDecoded = true
    item.originalUnchanged = sha(await readFile(source)) === item.originalSha256
    assert.ok(item.originalUnchanged)
    // Immediate after return: no GC, cache disable, retry, or process exit masking a lock.
    await rename(source, moved)
    await rename(moved, source)
    item.postReadRename = true
    await unlink(source)
    await writeFile(source, bytes)
    item.postReadDeleteRestore = true
    assert.equal(sha(await readFile(source)), item.originalSha256)
  } catch (error) {
    item.error = { code: error.code ?? null, message: error.message }
  } finally {
    if (!(await present(source)) && await present(moved)) await rename(moved, source).catch(() => {})
    if (await present(source)) item.originalUnchanged = sha(await readFile(source)) === item.originalSha256
  }
  results.push(item)
}
await reader.dispose()
const report = { workspace, plugin, synthetic: true, modelCalls: 0, sharpCacheUnchanged: true, results, pass: results.every(item => item.preReadRename && item.imageDecoded && item.postReadRename && item.postReadDeleteRestore && item.originalUnchanged) }
// Emit before best-effort cleanup; a locked source must remain observable in the report.
console.log(JSON.stringify(report, null, 2))
for (const format of ['gif', 'webp']) await unlink(join(workspace, `合成原件.${format}`)).catch(() => {})
await rmdir(workspace).catch(() => {})
process.exitCode = report.pass ? 0 : 1
