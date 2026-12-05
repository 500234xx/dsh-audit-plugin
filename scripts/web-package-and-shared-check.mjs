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
const { DocumentReader } = await import('../lib/io/reader.js');
const { ocrPageViaOpenGateway } = await import('../lib/io/open-ocr.js');
const { default: JSZip } = await import('jszip');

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
    assert.ok(presetYml.includes('id: audit-desktop') && presetYml.includes('name: 项目审计专员') && presetYml.includes('avatar: 审'));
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

      // 4. Verify Web-mode Open Gateway `doc/convert` + `vision/ocr` fallback on scanned PDF & image-only `.ofd`,
      //    503 Fail-Loud Chinese explanation, and 100% untouched Desktop standalone behavior.
      const wsOcr = join(scratch, 'ocr-workspace');
      await mkdir(wsOcr, { recursive: true });
      const blankPdfBytes = Buffer.from([
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >> endobj',
        '4 0 obj << /Length 0 >> stream',
        'endstream endobj',
        'xref',
        '0 5',
        '0000000000 65535 f ',
        '0000000009 00000 n ',
        '0000000058 00000 n ',
        '0000000115 00000 n ',
        '0000000203 00000 n ',
        'trailer << /Size 5 /Root 1 0 R >>',
        'startxref',
        '252',
        '%%EOF',
      ].join('\n'), 'ascii');
      await writeFile(join(wsOcr, 'scanned-settlement.pdf'), blankPdfBytes);

      const ofdNs = 'http://www.ofdspec.org/2016';
      const ofdZip = new JSZip();
      ofdZip.file('OFD.xml', `<ofd:OFD xmlns:ofd="${ofdNs}" Version="1.0" DocType="OFD"><ofd:DocBody><ofd:DocInfo><ofd:DocID>scan-invoice-ofd</ofd:DocID></ofd:DocInfo><ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot></ofd:DocBody></ofd:OFD>`);
      ofdZip.file('Doc_0/Document.xml', `<ofd:Document xmlns:ofd="${ofdNs}"><ofd:CommonData><ofd:MaxUnitID>30</ofd:MaxUnitID><ofd:PageArea><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:PageArea></ofd:CommonData><ofd:Pages><ofd:Page ID="1" BaseLoc="Pages/Page_1/Content.xml"/></ofd:Pages></ofd:Document>`);
      ofdZip.file('Doc_0/Pages/Page_1/Content.xml', `<ofd:Page xmlns:ofd="${ofdNs}"><ofd:Content><ofd:Layer ID="21"></ofd:Layer></ofd:Content></ofd:Page>`);
      await writeFile(join(wsOcr, 'scanned-invoice.ofd'), await ofdZip.generateAsync({ type: 'nodebuffer' }));

      const ocrReader = new DocumentReader({
        office: 'soffice',
        java: javaBin,
        sevenZip: '7z',
        ofdJar: join(extracted, 'package/lib/ofd/ofdrw-renderer.jar'),
      });

      let gatewayHits = [];
      let convertPayloads = [];
      let ocrStatusMode = 200;
      const openGatewayServer = createServer(async (req, res) => {
        gatewayHits.push(req.url);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const rawBody = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/api/open/v1/doc/convert') {
          try { convertPayloads.push(JSON.parse(rawBody)); } catch {}
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ok: true,
            source_filename: 'scanned.pdf',
            target_format: 'png_pages',
            page_count: 1,
            pages: [{ page: 2, mime: 'image/png', content_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }],
          }));
          return;
        }
        if (req.url === '/api/open/v1/vision/ocr') {
          if (ocrStatusMode === 503) {
            res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: '外部视觉 OCR 算力节点暂未配置' }));
            return;
          }
          if (ocrStatusMode === '503_text') {
            res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('vision-ocr-pool-not-ready');
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ok: true,
            text: '工程结算审定单：核定结算总价人民币 1286500.00 元，数电发票代码无误。',
          }));
          return;
        }
        res.writeHead(404).end();
      });
      await new Promise(resolve => openGatewayServer.listen(0, '127.0.0.1', resolve));
      const ocrAddr = openGatewayServer.address();
      const ocrPort = typeof ocrAddr === 'object' && ocrAddr ? ocrAddr.port : 0;

      const prevOpenUrl = process.env.DSH_OPEN_API_URL;
      const prevJhUser = process.env.JUPYTERHUB_USER;
      const prevJhToken = process.env.JUPYTERHUB_API_TOKEN;
      try {
        // 4a. Desktop standalone mode (zero Web env vars): 0 gateway calls, original local behavior preserved!
        delete process.env.DSH_OPEN_API_URL;
        delete process.env.JUPYTERHUB_USER;
        delete process.env.JUPYTERHUB_API_TOKEN;
        gatewayHits = [];
        const desktopPdf = await ocrReader.read(wsOcr, 'scanned-settlement.pdf', { mode: 'text', page: 1 });
        assert.equal(desktopPdf.text, '');
        assert.ok(desktopPdf.note.includes('此页没有可提取文字'));
        const desktopOfd = await ocrReader.read(wsOcr, 'scanned-invoice.ofd', { mode: 'text', page: 1 });
        assert.equal(desktopOfd.text, '');
        assert.ok(desktopOfd.note.includes('无原生文字'));
        assert.equal(gatewayHits.length, 0, 'Desktop standalone mode must make zero open-gateway calls');

        // 4b. Intranet Web mode (DSH_OPEN_API_URL): local single-page PNG goes directly to vision/ocr without full-file doc/convert upload!
        process.env.DSH_OPEN_API_URL = `http://127.0.0.1:${ocrPort}/api/open/v1`;
        ocrStatusMode = 200;
        gatewayHits = [];
        const webPdf = await ocrReader.read(wsOcr, 'scanned-settlement.pdf', { mode: 'text', page: 1 });
        assert.ok(webPdf.text.includes('1286500.00'), 'Web mode scanned PDF must extract OCR text');
        assert.equal(webPdf.ocrSource, 'open_gateway_vision_ocr');
        assert.deepEqual(gatewayHits, ['/api/open/v1/vision/ocr'], 'PDF with local canvas render must send single-page PNG directly to vision/ocr');

        gatewayHits = [];
        const webOfd = await ocrReader.read(wsOcr, 'scanned-invoice.ofd', { mode: 'text', page: 1 });
        assert.ok(webOfd.text.includes('数电发票代码无误'), 'Web mode image-only OFD must extract OCR text');
        assert.equal(webOfd.ocrSource, 'open_gateway_vision_ocr');
        assert.deepEqual(gatewayHits, ['/api/open/v1/vision/ocr'], 'OFD with local rendered PNG must send single-page PNG directly to vision/ocr');

        // 4c. External OCR unconfigured (503 JSON & 503 plain text): Fail-Loud without double-reading response body!
        ocrStatusMode = 503;
        await assert.rejects(
          () => ocrReader.read(wsOcr, 'scanned-settlement.pdf', { mode: 'text', page: 1 }),
          err => err.code === 'VISION_OCR_UNAVAILABLE' && err.status === 503 && err.message.includes('vision/ocr') && err.message.includes('503'),
        );
        await assert.rejects(
          () => ocrReader.read(wsOcr, 'scanned-invoice.ofd', { mode: 'text', page: 1 }),
          err => err.code === 'VISION_OCR_UNAVAILABLE' && err.status === 503 && err.message.includes('vision/ocr'),
        );
        ocrStatusMode = '503_text';
        await assert.rejects(
          () => ocrReader.read(wsOcr, 'scanned-settlement.pdf', { mode: 'text', page: 1 }),
          err => err.code === 'VISION_OCR_UNAVAILABLE' && err.status === 503 && err.message.includes('vision-ocr-pool-not-ready'),
        );

        // 4d. When local page PNG rendering is unavailable, fall back to canonical /doc/convert contract (`pages`, `response_mode: "json"`) -> /vision/ocr.
        ocrStatusMode = 200;
        gatewayHits = [];
        convertPayloads = [];
        const fallbackOcr = await ocrPageViaOpenGateway({
          filePath: join(wsOcr, 'scanned-settlement.pdf'),
          pageNumber: 2,
          renderPagePng: async () => null,
        });
        assert.ok(fallbackOcr && fallbackOcr.includes('1286500.00'));
        assert.deepEqual(gatewayHits, ['/api/open/v1/doc/convert', '/api/open/v1/vision/ocr']);
        assert.equal(convertPayloads[0]?.pages, '2');
        assert.equal(convertPayloads[0]?.response_mode, 'json');
        assert.equal(convertPayloads[0]?.target_format, 'png_pages');
      } finally {
        await ocrReader.dispose();
        openGatewayServer.close();
        if (prevOpenUrl === undefined) delete process.env.DSH_OPEN_API_URL; else process.env.DSH_OPEN_API_URL = prevOpenUrl;
        if (prevJhUser === undefined) delete process.env.JUPYTERHUB_USER; else process.env.JUPYTERHUB_USER = prevJhUser;
        if (prevJhToken === undefined) delete process.env.JUPYTERHUB_API_TOKEN; else process.env.JUPYTERHUB_API_TOKEN = prevJhToken;
      }
    }
  }

  console.log(JSON.stringify({ kind: 'web-package-and-shared-check', ofdChecked: hasShadedJar, status: 'passed' }));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
