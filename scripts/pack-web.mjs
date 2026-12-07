/**
 * Build the DSH Web Intranet all-in-one tarball (`dist/web/dsh-web-audit-<version>.tgz`).
 *
 * Satisfies `deploy/platform/app/catalog.py` & `deploy/hub/guardian.py` contracts:
 * - Single `.tgz` <= 50MB, total uncompressed <= 80MB, every member <= 20MB.
 * - Excludes desktop-only `ofdrw-renderer.jar` / `bcprov.jar` (Web containers delegate `.ofd`
 *   and Office page rendering to the shared `doc-service` Open Gateway, keeping the Web bundle < 1.5MB).
 * - Sets business app `dsh.title = "项目全过程智能审计"` so sidebar app navigation is cleanly distinguished
 *   from the bundled Digital Employee `"项目审计专员"`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const SINGLE_FILE_MAX = 20 * 1024 * 1024;
const UNCOMPRESSED_MAX = 80 * 1024 * 1024;
const TGZ_MAX = 50 * 1024 * 1024;

async function collectStats(dir, relPrefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const info = await lstat(abs);
    assert.ok(!info.isSymbolicLink(), `Symlink forbidden in Web package: ${rel}`);
    if (info.isDirectory()) {
      out.push(...(await collectStats(abs, rel)));
    } else if (info.isFile()) {
      assert.ok(info.size <= SINGLE_FILE_MAX, `Single file exceeds 20MB limit: ${rel} (${info.size} bytes)`);
      out.push({ path: rel, bytes: info.size });
    }
  }
  return out;
}

const pkgRaw = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = pkgRaw.version;

for (const required of [
  join(root, 'lib/plugin.js'),
  join(root, 'lib/scope.js'),
  join(root, 'lib/client.js'),
  join(root, 'service/app.py'),
  join(root, 'assets/reference/policies.csv'),
  join(root, 'assets/reference/classifications.csv'),
]) {
  await stat(required).catch(() => {
    throw new Error(`Missing required build artifact for pack:web: ${required}`);
  });
}

const stagingRoot = join(tmpdir(), `dsh-web-audit-stage-${process.pid}-${Date.now()}`);
const pkgDir = join(stagingRoot, 'package');
const outDir = resolve(process.argv[2] || join(root, 'dist/web'));

try {
  await mkdir(pkgDir, { recursive: true });
  for (const dirName of ['lib', 'assets', 'locale']) {
    await cp(join(root, dirName), join(pkgDir, dirName), { recursive: true });
  }
  await rm(join(pkgDir, 'lib/client.meta.json'), { force: true });
  await rm(join(pkgDir, 'lib/ofd'), { recursive: true, force: true });
  await rm(join(pkgDir, 'assets/ofd'), { recursive: true, force: true });

  // Rewrite client bundle registration owner ID to match Web package name `dsh-web-audit`
  // so DSH ClientModuleSystem resolves `dsh-web-audit` on first combo load without duplicate re-execution.
  const webClientPath = join(pkgDir, 'lib/client.js');
  const rawClientJs = await readFile(webClientPath, 'utf8');
  const rewrittenClientJs = rawClientJs.replaceAll('@dsh-audit/desktop-plugin', 'dsh-web-audit');
  assert.ok(rewrittenClientJs !== rawClientJs && rewrittenClientJs.includes('dsh-web-audit'), 'Failed to rewrite client module ID to dsh-web-audit');
  await writeFile(webClientPath, rewrittenClientJs, 'utf8');

  // Rewrite Cordis patch descriptors to match Web package name `dsh-web-audit`.
  const rootPatch = (await readFile(join(root, 'cordis.patch.yml'), 'utf8'))
    .replaceAll('@dsh-audit/desktop-plugin', 'dsh-web-audit');
  const presetPatch = (await readFile(join(root, 'presets/audit-desktop/cordis.patch.yml'), 'utf8'))
    .replaceAll('@dsh-audit/desktop-plugin', 'dsh-web-audit');
  await writeFile(join(pkgDir, 'cordis.patch.yml'), rootPatch);
  await mkdir(join(pkgDir, 'presets/audit-desktop'), { recursive: true });
  await writeFile(join(pkgDir, 'presets/audit-desktop/cordis.patch.yml'), presetPatch);

  // Stage managed backend service (`package/service/`) for `dsh-app-audit`.
  await mkdir(join(pkgDir, 'service/seed'), { recursive: true });
  await cp(join(root, 'service/app.py'), join(pkgDir, 'service/app.py'));
  await cp(join(root, 'assets/reference/policies.csv'), join(pkgDir, 'service/seed/policies.csv'));
  await cp(join(root, 'assets/reference/classifications.csv'), join(pkgDir, 'service/seed/classifications.csv'));

  const webManifest = {
    name: 'dsh-web-audit',
    version,
    type: 'module',
    description: '项目全过程智能审计工作台：原件确定性取证核查、共用标准事项库与政策分类库、Univer 在线审阅与导出审计记录和底稿。',
    exports: pkgRaw.exports,
    dependencies: pkgRaw.dependencies,
    peerDependencies: Object.fromEntries(Object.keys(pkgRaw.peerDependencies || {}).map(k => [k, '*'])),
    peerDependenciesMeta: Object.fromEntries(Object.keys(pkgRaw.peerDependencies || {}).map(k => [k, { optional: true }])),
    dsh: {
      kind: 'plugin',
      appKind: 'business-app',
      category: 'app',
      title: '项目全过程智能审计',
      requiresHostBoot: true,
      backend: {
        serviceName: 'audit',
        port: 8000,
        healthz: '/healthz',
      },
      market: {
        title: '项目全过程智能审计',
        summary: '导入标准审计事项库与送审资料包，逐项确定性取证核查文件内容与签章，在线审阅并导出审计记录与底稿 Word。',
      },
      bundle: pkgRaw.dsh.bundle,
      client: pkgRaw.dsh.client,
    },
  };
  await writeFile(join(pkgDir, 'package.json'), JSON.stringify(webManifest, null, 2) + '\n');

  const files = await collectStats(pkgDir, 'package');
  const uncompressedBytes = files.reduce((sum, item) => sum + item.bytes, 0);
  assert.ok(uncompressedBytes <= UNCOMPRESSED_MAX, `Total uncompressed size (${uncompressedBytes}) exceeds 80MB limit`);

  await mkdir(outDir, { recursive: true });
  const tarballPath = join(outDir, `dsh-web-audit-${version}.tgz`);
  const tarBin = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
  execFileSync(tarBin, ['-czf', tarballPath, '-C', stagingRoot, 'package'], {
    stdio: 'pipe',
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });

  const tarballBytes = await readFile(tarballPath);
  assert.ok(tarballBytes.length <= TGZ_MAX, `Web tarball (${tarballBytes.length}) exceeds 50MB limit`);
  const sha256 = createHash('sha256').update(tarballBytes).digest('hex');

  console.log(JSON.stringify({
    kind: 'web-all-in-one-package',
    name: webManifest.name,
    version,
    tarball: tarballPath,
    bytes: tarballBytes.length,
    uncompressedBytes,
    fileCount: files.length,
    sha256,
  }));
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
