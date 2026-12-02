/**
 * Build the DSH Web Intranet all-in-one tarball (`dist/web/dsh-web-audit-<version>.tgz`).
 *
 * Satisfies `deploy/platform/app/catalog.py` & `deploy/hub/guardian.py` contracts:
 * - Single `.tgz` <= 50MB, total uncompressed <= 80MB, every member <= 20MB.
 * - Splits `org/bouncycastle/**` from shaded `ofdrw-renderer.jar` into sibling `bcprov.jar`
 *   referenced via `Class-Path: bcprov.jar` in `META-INF/MANIFEST.MF` so every JAR < 20MB.
 * - Includes `package/service/app.py` + `package/service/seed/*.csv` for `dsh-app-audit`,
 *   and sets `dsh.requiresHostBoot = true` so both Cordis Host tools and `dsh-app-audit` deploy.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const SINGLE_FILE_MAX = 20 * 1024 * 1024;
const UNCOMPRESSED_MAX = 80 * 1024 * 1024;
const TGZ_MAX = 50 * 1024 * 1024;

async function splitOfdJar(shadedJarPath, outDir) {
  const shadedBytes = await readFile(shadedJarPath);
  const srcZip = await JSZip.loadAsync(shadedBytes);
  const mainZip = new JSZip();
  const bcZip = new JSZip();

  for (const [entryName, entry] of Object.entries(srcZip.files)) {
    if (entry.dir) continue;
    if (/^META-INF\/[^/]+\.(?:SF|DSA|RSA|EC)$/i.test(entryName)) continue;
    if (entryName === 'META-INF/MANIFEST.MF') continue;
    const content = await entry.async('uint8array');
    if (entryName.startsWith('org/bouncycastle/')) {
      bcZip.file(entryName, content);
    } else {
      mainZip.file(entryName, content);
    }
  }

  const mainManifest = [
    'Manifest-Version: 1.0',
    'Main-Class: cn.dsh.audit.ofd.RenderMain',
    'Class-Path: bcprov.jar',
    '',
  ].join('\r\n');
  const bcManifest = [
    'Manifest-Version: 1.0',
    '',
  ].join('\r\n');
  mainZip.file('META-INF/MANIFEST.MF', mainManifest);
  bcZip.file('META-INF/MANIFEST.MF', bcManifest);

  await mkdir(outDir, { recursive: true });
  const mainBytes = await mainZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const bcBytes = await bcZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

  assert.ok(mainBytes.length < SINGLE_FILE_MAX, `ofdrw-renderer.jar (${mainBytes.length}) exceeds 20MB single-file limit`);
  assert.ok(bcBytes.length < SINGLE_FILE_MAX, `bcprov.jar (${bcBytes.length}) exceeds 20MB single-file limit`);

  await writeFile(join(outDir, 'ofdrw-renderer.jar'), mainBytes);
  await writeFile(join(outDir, 'bcprov.jar'), bcBytes);
  return { mainBytes: mainBytes.length, bcBytes: bcBytes.length };
}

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
const shadedOfd = resolve(process.env.AUDIT_OFD_JAR || join(root, 'components/ofdrw-renderer/target/ofdrw-renderer.jar'));

for (const required of [
  join(root, 'lib/plugin.js'),
  join(root, 'lib/scope.js'),
  join(root, 'lib/client.js'),
  join(root, 'service/app.py'),
  join(root, 'assets/reference/policies.csv'),
  join(root, 'assets/reference/classifications.csv'),
  shadedOfd,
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
  for (const dirName of ['lib', 'assets']) {
    await cp(join(root, dirName), join(pkgDir, dirName), { recursive: true });
  }
  // Remove build metafile (~1.2MB) not needed at runtime inside container.
  await rm(join(pkgDir, 'lib/client.meta.json'), { force: true });

  // Rewrite client bundle registration owner ID to match Web package name `dsh-web-audit`
  // so DSH ClientModuleSystem resolves `dsh-web-audit` on first combo load without duplicate re-execution.
  const webClientPath = join(pkgDir, 'lib/client.js');
  const rawClientJs = await readFile(webClientPath, 'utf8');
  const rewrittenClientJs = rawClientJs.replaceAll('@dsh-audit/desktop-plugin', 'dsh-web-audit');
  assert.ok(rewrittenClientJs !== rawClientJs && rewrittenClientJs.includes('dsh-web-audit'), 'Failed to rewrite client module ID to dsh-web-audit');
  await writeFile(webClientPath, rewrittenClientJs, 'utf8');

  // Split OFD renderer JAR so every member stays strictly below 20MB.
  const ofdSizes = await splitOfdJar(shadedOfd, join(pkgDir, 'lib/ofd'));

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
    description: '审计智能体：原件取证核查、共用标准事项库与政策分类库、可编辑审计记录与底稿。',
    exports: pkgRaw.exports,
    dependencies: pkgRaw.dependencies,
    peerDependencies: Object.fromEntries(Object.keys(pkgRaw.peerDependencies || {}).map(k => [k, '*'])),
    peerDependenciesMeta: Object.fromEntries(Object.keys(pkgRaw.peerDependencies || {}).map(k => [k, { optional: true }])),
    dsh: {
      kind: 'plugin',
      appKind: 'business-app',
      category: 'app',
      title: '审计',
      requiresHostBoot: true,
      backend: {
        serviceName: 'audit',
        port: 8000,
        healthz: '/healthz',
      },
      market: {
        title: '审计智能体',
        summary: '导入事项库与资料包，逐项取证核查文件内容与签章，在线审阅并导出审计记录与底稿 Word。',
      },
      digitalEmployee: {
        presetId: 'audit-desktop',
        nativePreset: true,
        title: '项目审计专员',
        avatar: '稽',
        avatarChar: '稽',
        roleTitle: '取证审计 · 事项核查与底稿成稿',
        description: '上传事项库 Excel 与被审项目资料包（ZIP/RAR），按冻结范围逐页取证核查并生成可编辑《审计记录》《审计底稿》。',
        welcomePrompt: '您好，我是项目审计专员。请上传事项库 Excel 与项目资料包（ZIP/RAR），我将逐项取证核查并同步在「资料库 → 项目审计专员」生成可编辑的《审计记录》与《审计底稿》。',
        starterPrompts: [
          '请按本次上传的事项库 Excel 全量核查项目资料包，逐项保存记录与证据，并生成《审计记录》与《审计底稿》',
          '请仅核查本次上传事项库第 1 个工作表的第 2 至 10 行事项，技术读取异常单独记录不混同缺证',
          '继续核查当前项目中尚未完结的事项，结合我补充上传的签章扫描件更新审计记录',
        ],
        order: 25,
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
    ofdMainBytes: ofdSizes.mainBytes,
    ofdBcprovBytes: ofdSizes.bcBytes,
    fileCount: files.length,
    sha256,
  }));
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
