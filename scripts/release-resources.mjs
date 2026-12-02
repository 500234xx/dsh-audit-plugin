/** Reviewed source roots and headless conversion runtime selection for this release. */
import { readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'

export const RUNTIME_RECIPE = Object.freeze({
  schemaVersion: 1,
  id: 'win32-x64-headless-audit-1',
  roots: ['office', 'java', 'ofd', '7zip', 'licenses'],
  exclusions: ['Office MSI distribution files', 'Office interactive help', 'Office spelling/thesaurus dictionaries'],
  preserved: ['Office conversion programs, filters and registry', 'fonts and encoding resources', 'Java/OFD/7zip', 'all retained component licenses and notices'],
})

/** @returns Whether a path belongs to the runtime, with the exclusion reason when applicable. */
export function runtimeResourceDecision(path) {
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized) return { include: true }
  if (normalized.startsWith('/') || normalized.split('/').includes('..')) throw new Error('Runtime path escapes its root: ' + path)
  const root = normalized.split('/')[0]
  if (!RUNTIME_RECIPE.roots.includes(root)) throw new Error('Unknown runtime root: ' + root)
  if (root === 'office') {
    if (/\.msi$/i.test(normalized)) return { include: false, reason: 'Office MSI distribution file' }
    if (/^office\/help(?:\/|$)/i.test(normalized)) return { include: false, reason: 'Office interactive help' }
    if (/^office\/share\/extensions\/dict-[^/]+(?:\/|$)/i.test(normalized)) return { include: false, reason: 'Office spelling/thesaurus dictionary' }
  }
  return { include: true }
}

export const PUBLIC_RELEASE_DOCUMENTS = Object.freeze(['docs/USER-GUIDE.md', 'docs/INSTALL-OFFLINE.md', 'docs/SOURCE-AND-INTERFACES.md'])
export const BUSINESS_SOURCE_ROOTS = Object.freeze(['src', 'service', 'assets', 'presets', 'scripts', 'desktop', 'components', 'patches', '.github'])
export const BUSINESS_SOURCE_FILES = Object.freeze(['THIRD_PARTY_NOTICES.md', 'LICENSE', 'LICENSE.md', '.gitignore', '.npmrc', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.client.json', 'cordis.patch.yml', ...PUBLIC_RELEASE_DOCUMENTS])
export const BUSINESS_SOURCE_EXCLUSIONS = Object.freeze(['scripts/real-input-compat-check.mjs'])
const generatedNames = new Set(['node_modules', '.git', '.zcode', 'runtime', 'target', 'dist', 'lib', 'evidence', '__pycache__', '.pytest_cache'])

/** Collect explicit business build/source inputs without traversing arbitrary sibling data roots. */
export async function listBusinessSourceFiles(root) {
  const selected = []
  async function walk(path) {
    if (BUSINESS_SOURCE_EXCLUSIONS.includes(path.replaceAll('\\', '/')) || /(?:^|[\\/])(?:private\.expected|[^/\\]+\.private\.expected)(?:\.|$)/i.test(path)) return
    const absolute = join(root, path)
    const current = await lstat(absolute)
    if (current.isSymbolicLink()) return
    if (current.isFile()) { selected.push(path.replaceAll('\\', '/')); return }
    if (!current.isDirectory()) throw new Error('Unsupported corresponding-source entry: ' + path)
    const entries = (await readdir(absolute, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (generatedNames.has(entry.name) || /^\.env(?:\.|$)/.test(entry.name) || /\.(tgz|zip)$/i.test(entry.name) || entry.name === 'HANDOFF-FILES.sha256.json') continue
      await walk(join(path, entry.name))
    }
  }
  for (const file of BUSINESS_SOURCE_FILES) {
    try { await walk(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  for (const directory of BUSINESS_SOURCE_ROOTS) {
    try { await walk(directory) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return selected.sort()
}
