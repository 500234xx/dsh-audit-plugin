/** Audit Host routes through the official in-process Fetch registry; no HTTP listener or model call. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const business = dirname(dirname(fileURLToPath(import.meta.url)));
const nativeRequire = createRequire(resolve(process.env.DSH_INSTALL_ANCHOR || join(business, 'package.json')));
const mode = process.env.DSH_AUDIT_HOST_MODE || 'source';
assert.ok(['source', 'installed'].includes(mode), 'Select source or installed Host verification explicitly');
const cordis = nativeRequire('@deepseek-ai/cordis');
const connectionModule = nativeRequire(mode === 'source'
  ? '@deepseek-ai/dsh-client-connection/src/index.ts'
  : '@deepseek-ai/dsh-client-connection');
const nativeManifest = JSON.parse(await readFile(nativeRequire.resolve('@deepseek-ai/dsh-client-connection/package.json'), 'utf8'));
assert.ok(['0.2.2-rc.1', '0.2.2-rc.2'].includes(nativeManifest.version), `unexpected connection version: ${nativeManifest.version}`);
const { Context, Service } = cordis;
const { HostConnectionService } = connectionModule;
assert.equal(typeof HostConnectionService, 'function');
const directory = await mkdtemp(join(tmpdir(), 'audit-native-host-lifecycle-'));
const ctx = new Context();
const paths = ['/api/audit-desktop/data', '/api/audit-desktop/download', '/api/audit-desktop/document'];
const observations = [];

// These peripheral services are not exercised by the list/validation routes.
// Keep this explicit, matching the upstream Fetch-registry fixture: BrowserAuth
// is unused because no HTTP admission occurs. Cookie and Host/Origin admission
// are covered by the official connection host tests, not this check.
class FixtureDependency extends Service {
  constructor(scope, key) { super(scope, key); }
  get() { return undefined; }
}

try {
  let AuditDesktop;
  if (mode === 'installed') {
    assert.ok(process.env.DSH_INSTALL_ANCHOR, 'Installed mode requires the official runtime anchor');
    assert.ok(process.env.DSH_COMPACTION_PROFILE_DIR || process.env.DSH_HOME, 'Installed mode requires an explicit QA profile or QA home');
    const boot = nativeRequire('@deepseek-ai/dsh-app-boot');
    const profileDir = resolve(process.env.DSH_COMPACTION_PROFILE_DIR || join(process.env.DSH_HOME, 'profiles', process.env.DSH_COMPACTION_PROFILE || 'desktop'));
    const home = resolve(process.env.DSH_HOME || join(profileDir, '../..'));
    const profile = boot.loadProfileDirectory('dsh', profileDir, resolve(process.env.DSH_INSTALL_ANCHOR));
    assert.equal(profile.skippedBundles.length, 0, 'The actual QA profile must load every selected bundle');
    const resolution = await boot.createRuntimeResolution({ installAnchor: resolve(process.env.DSH_INSTALL_ANCHOR), profile, home });
    const packages = new boot.PluginPackages(ctx, { resolution });
    const profileAnchor = join(profileDir, 'package.json');
    const installedAudit = packages.packageOf('@dsh-audit/desktop-plugin', pathToFileURL(profileAnchor).href);
    assert.equal(installedAudit?.name, '@dsh-audit/desktop-plugin', 'The actual QA profile must resolve an installed audit package');
    const profileRequire = createRequire(profileAnchor);
    AuditDesktop = profileRequire('@dsh-audit/desktop-plugin').default;
    assert.equal(createRequire(installedAudit.manifestPath)('@deepseek-ai/cordis').Context, Context,
      'The installed audit package must share the official runtime Cordis instance');
  } else {
    AuditDesktop = (await import(new URL('../lib/plugin.js', import.meta.url).href)).default;
  }
  assert.equal(typeof AuditDesktop, 'function');
  const provider = ctx.plugin(scope => {
    new HostConnectionService(scope, [], {});
    for (const key of ['attachments', 'sessions', 'fileUploads']) new FixtureDependency(scope, key);
  });
  await provider.await();
  const connection = ctx.get('connection');
  assert.ok(connection?.fetch?.register, 'The unchanged official Connection must provide its public Fetch registry');
  const shared = connection.createSharedFetchHandler('/api');
  const owner = connection.browserPeer;
  const guest = connection.createPeer({ principal: { kind: 'audit-test-guest' } });
  const request = (path, method = 'GET') => new Request(`http://127.0.0.1${path}`, { method });
  const pluginConfig = { dataRoot: join(directory, 'data'), runtimeRoot: join(directory, 'unused-runtime') };
  const auditFiber = ctx.plugin(AuditDesktop, pluginConfig);
  await auditFiber.await();

  const listed = await shared.fetch(request(paths[0]), owner);
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { items: [], warnings: [] });
  for (const path of paths) {
    assert.equal(shared.requestBodyMode({ method: 'GET', url: new URL(`http://127.0.0.1${path}`) }), 'buffered');
    const refused = await shared.fetch(request(path), guest);
    assert.equal(refused.status, 403, 'A non-owner Peer must not reach an audit route');
  }
  for (const path of paths.slice(1)) {
    const invalid = await shared.fetch(request(path), owner);
    assert.equal(invalid.status, 400, 'The registered business route must perform its usual input validation');
    assert.ok((await invalid.json()).error?.code);
  }
  const postDocument = await shared.fetch(request(paths[2], 'POST'), owner);
  assert.equal(postDocument.status, 400);
  assert.equal((await shared.fetch(request(paths[0], 'DELETE'), owner)).status, 404);
  observations.push('native registry dispatch, buffered bodies, business validation, and owner fence passed');

  await auditFiber.dispose();
  for (const path of paths) assert.equal((await shared.fetch(request(path), owner)).status, 404);
  const reloaded = ctx.plugin(AuditDesktop, pluginConfig);
  await reloaded.await();
  assert.equal((await shared.fetch(request(paths[0]), owner)).status, 200);
  await reloaded.dispose();
  for (const path of paths) assert.equal((await shared.fetch(request(path), owner)).status, 404);
  observations.push('audit plugin disposal withdraws all routes and a fresh mount can register them again');

  console.log(JSON.stringify({
    passed: observations.length,
    failed: 0,
    officialConnectionVersion: nativeManifest.version,
    auditPackageMode: mode,
    observations,
    modelRequests: 0,
    listeningServersStarted: 0,
    browserAuthentication: 'not exercised; in-process Peers use the upstream fixture boundary',
    fixtureDependencies: ['BrowserAuth', 'attachments', 'sessions', 'fileUploads'],
  }));
} finally {
  await ctx.fiber.dispose();
  await rm(directory, { recursive: true, force: true });
}
