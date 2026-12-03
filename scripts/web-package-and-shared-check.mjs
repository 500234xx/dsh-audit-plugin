/**
 * End-to-end verification for DSH Web Intranet unification:
 * 1. Host Hub token resolution & `SharedAssetsClient.syncReferences` -> `ReferenceStore` digest parity.
 * 2. `DSH_DOC_RUNTIME_DIR` fallback resolution in `runtimePaths`.
 * 3. `pack-web.mjs` all-in-one `.tgz` limits (<20MB single file, <80MB uncompressed, <50MB tgz)
 *    and split `ofdrw-renderer.jar` + `bcprov.jar` JVM `Class-Path` resolution.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { References } = await import('../lib/core/references.js');
const { SharedAssetsClient } = await import('../lib/core/shared-client.js');
const { runtimePaths } = await import('../lib/io/process.js');

const scratch = await mkdtemp(join(tmpdir(), 'audit-web-check-'));

try {
  // 1. runtimePaths resolution for Linux Web container vs bundled fallback.
  const fallbackJar = join(scratch, 'fallback-ofd.jar');
  await writeFile(fallbackJar, 'PK\x03\x04', 'binary');
  const customRt = runtimePaths('/opt/dsh-runtime', fallbackJar);
  assert.equal(customRt.office, '/opt/dsh-runtime/office/program/soffice');
  assert.equal(customRt.java, '/opt/dsh-runtime/java/bin/java');
  assert.equal(customRt.sevenZip, '/opt/dsh-runtime/7zip/7z');
  assert.equal(customRt.ofdJar, fallbackJar);

  // 2. SharedAssetsClient + References sync with Host Hub token.
  const tokenFile = join(scratch, 'hub.token');
  await writeFile(tokenFile, 'synthetic-hub-token-99\n', 'utf8');
  const seedDir = join(root, 'assets/reference');
  const refDir = join(scratch, 'refs');
  const refs = new References(seedDir, refDir);
  await refs.load();

  const updatedPoliciesCsv = refs.exportCsv('policy').trimEnd()
    + '\r\npolicy_web_sync,国网审〔2026〕1号,内网共用测试制度,第一条,用于验证公共参考库快照同步\r\n';
  const classificationsCsv = refs.exportCsv('classification');

  let receivedAuth = '';
  const server = createServer((req, res) => {
    receivedAuth = String(req.headers.authorization || '');
    if (req.url === '/apps/audit/api/shared/references/bundle') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        policyCsv: updatedPoliciesCsv,
        classificationCsv: classificationsCsv,
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const prevPlatformUrl = process.env.DSH_PLATFORM_URL;
  const prevTokenFile = process.env.DSH_HOST_HUB_TOKEN_FILE;
  const prevNoProxy = process.env.NO_PROXY;
  process.env.DSH_PLATFORM_URL = `http://127.0.0.1:${port}`;
  process.env.DSH_HOST_HUB_TOKEN_FILE = tokenFile;
  process.env.NO_PROXY = '127.0.0.1,localhost';
  try {
    const client = new SharedAssetsClient({});
    assert.equal(client.enabled, true);
    const synced = await client.syncReferences(refs);
    assert.equal(synced, true);
    assert.equal(receivedAuth, 'token synthetic-hub-token-99');
    const found = refs.search('policy', '内网共用测试制度', 5, 0, 'all');
    assert.equal(found.total, 1);
    assert.equal(found.results[0].id, 'policy_web_sync');
    const digestAfterFirst = refs.digest;
    await client.syncReferences(refs);
    assert.equal(refs.digest, digestAfterFirst);
  } finally {
    server.close();
    if (prevPlatformUrl === undefined) delete process.env.DSH_PLATFORM_URL; else process.env.DSH_PLATFORM_URL = prevPlatformUrl;
    if (prevTokenFile === undefined) delete process.env.DSH_HOST_HUB_TOKEN_FILE; else process.env.DSH_HOST_HUB_TOKEN_FILE = prevTokenFile;
    if (prevNoProxy === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = prevNoProxy;
  }

  // 3. Web all-in-one `.tgz` build & catalog limits verification (when shaded OFD JAR is built).
  const shadedJar = join(root, 'components/ofdrw-renderer/target/ofdrw-renderer.jar');
  const hasShadedJar = await stat(shadedJar).then(s => s.isFile()).catch(() => false);
  if (hasShadedJar) {
    const webOut = join(scratch, 'web-dist');
    const packStdout = execFileSync(process.execPath, [join(root, 'scripts/pack-web.mjs'), webOut], {
      cwd: root,
      encoding: 'utf8',
    });
    const summary = JSON.parse(packStdout.trim());
    assert.equal(summary.name, 'dsh-web-audit');
    assert.ok(summary.bytes <= 50 * 1024 * 1024, 'tgz <= 50MB');
    assert.ok(summary.uncompressedBytes <= 80 * 1024 * 1024, 'uncompressed <= 80MB');
    assert.ok(summary.ofdMainBytes < 20 * 1024 * 1024, 'ofdrw-renderer.jar < 20MB');
    assert.ok(summary.ofdBcprovBytes < 20 * 1024 * 1024, 'bcprov.jar < 20MB');

    const extracted = join(scratch, 'extracted');
    await mkdir(extracted, { recursive: true });
    const tarBin = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
    execFileSync(tarBin, ['-xzf', summary.tarball, '-C', extracted], { stdio: 'pipe' });

    const manifest = JSON.parse(await readFile(join(extracted, 'package/package.json'), 'utf8'));
    assert.equal(manifest.dsh.requiresHostBoot, true);
    assert.equal(manifest.dsh.backend.serviceName, 'audit');
    assert.equal(manifest.dsh.digitalEmployee, undefined, 'Deprecated dsh.digitalEmployee must not be present in V3 native bundle');
    const presetYml = await readFile(join(extracted, 'package/presets/audit-desktop/cordis.patch.yml'), 'utf8');
    assert.ok(presetYml.includes('@deepseek-ai/dsh-agent-preset'), 'Native agent preset declaration required');
    assert.ok(presetYml.includes('id: audit-desktop') && presetYml.includes('name: 项目审计专员') && presetYml.includes('avatar: 稽'));
    const webClientJs = await readFile(join(extracted, 'package/lib/client.js'), 'utf8');
    assert.ok(webClientJs.includes('dsh-web-audit'), 'Web client bundle must register owner ID dsh-web-audit');
    assert.ok(!webClientJs.includes('@dsh-audit/desktop-plugin'), 'Web client bundle must not retain desktop owner ID');
    assert.ok(!webClientJs.includes('cdnjs.cloudflare.com'), 'Web client bundle must contain zero public CDN fallback URLs');
    assert.equal((webClientJs.match(/__ModuleLoader__\.load\(/g) || []).length, 1, 'Web client bundle must register exactly one top-level module');
    const tarEntries = execFileSync(tarBin, ['-tzf', summary.tarball], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    assert.ok(tarEntries.every(name => !name.split('/').some(seg => seg.startsWith('._'))), 'Tarball must not contain macOS AppleDouble ._* metadata files');
    await stat(join(extracted, 'package/service/app.py'));
    await stat(join(extracted, 'package/service/seed/policies.csv'));
    await stat(join(extracted, 'package/lib/ofd/ofdrw-renderer.jar'));
    await stat(join(extracted, 'package/lib/ofd/bcprov.jar'));

    const javaCandidates = [
      process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : '',
      '/opt/homebrew/opt/openjdk/bin/java',
      'java',
    ].filter(Boolean);
    let javaBin = '';
    for (const candidate of javaCandidates) {
      try {
        execFileSync(candidate, ['-version'], { stdio: 'pipe' });
        javaBin = candidate;
        break;
      } catch {}
    }
    if (javaBin) {
      // Prove `Class-Path: bcprov.jar` resolves BouncyCastle in `-cp ofdrw-renderer.jar` mode:
      // invoking SearchMain with no args prints usage / exits cleanly without NoClassDefFoundError.
      let stderrText = '';
      try {
        execFileSync(javaBin, ['-Djava.awt.headless=true', '-cp', join(extracted, 'package/lib/ofd/ofdrw-renderer.jar'), 'cn.dsh.audit.ofd.SearchMain'], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        stderrText = String(err.stderr || err.message || '');
      }
      assert.ok(!stderrText.includes('ClassNotFoundException') && !stderrText.includes('NoClassDefFoundError'), `Unexpected classpath error: ${stderrText}`);
    }
  }

  console.log(JSON.stringify({ kind: 'web-package-and-shared-check', ofdChecked: hasShadedJar, status: 'passed' }));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
