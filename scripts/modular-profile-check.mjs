/** Complete unchanged official profile boot with installed audit/model bundles and one loopback SSE fixture. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';

assert.ok(process.versions.electron, 'Run this installed-profile check with the official Electron in Node mode');
assert.ok(process.env.DSH_INSTALL_ANCHOR, 'The official installed runtime anchor is required');
assert.ok(process.env.DSH_HOME, 'An explicit synthetic QA home is required');
const fixtureKey = 'synthetic-qa-key-only';
const anchor = resolve(process.env.DSH_INSTALL_ANCHOR);
const home = resolve(process.env.DSH_HOME);
const qaRelative = relative(tmpdir(), home);
assert.ok(!isAbsolute(qaRelative) && !qaRelative.startsWith('..') && /^audit-modular-\d{8}[\\/]/.test(qaRelative),
  'This integration runs only in the explicit temporary audit QA tree');
const nativeRequire = createRequire(anchor);
const supportedVersions = ['0.2.2-rc.1', '0.2.2-rc.2'];
assert.ok(supportedVersions.includes(JSON.parse(await readFile(anchor, 'utf8')).version));
const desktopManifest = JSON.parse(await readFile(resolve(dirname(anchor), '../../../..', 'package.json'), 'utf8'));
assert.ok(supportedVersions.includes(desktopManifest.version));
// Mirror the Desktop launcher identity; export synthetic telemetry to this
// same local fixture, leaving the actual native telemetry services enabled.
process.env.DSH_CLIENT_VERSION = desktopManifest.version;
process.env.DSH_PRODUCT_ANALYTICS_OTLP_URL = 'http://127.0.0.1:19999/fixture/telemetry/v1/logs';
const boot = nativeRequire('@deepseek-ai/dsh-app-boot');
const yaml = nativeRequire('js-yaml');
const { runProfile } = nativeRequire('@deepseek-ai/dsh/profile-boot');
const { BlockAssembler, createUserMessage } = nativeRequire('@deepseek-ai/dsh-llm');
const profile = boot.loadProfileDirectory('dsh', join(home, 'profiles', 'desktop'), anchor);
assert.equal(profile.skippedBundles.length, 0, 'Every selected QA bundle must be available');
const homePatches = boot.loadOptionalPatches('dsh', join(home, 'cordis.patch.yml')) || [];
const rows = boot.composeEntries([...profile.layers.map(layer => layer.patches), profile.patches, homePatches], warning => {
  throw new Error('The actual QA profile has an unmatched native patch target');
});
const provider = rows.find(row => row.id === 'llm-pi-ai')?.config?.providers?.['audit-intranet'];
const endpoint = 'http://127.0.0.1:19999/fixture/chat/completions/V2';
assert.equal(provider?.baseURL, endpoint, 'The full-profile test must target only its local model fixture');
assert.equal(provider.timeoutMs, 600000);
assert.equal(provider.streamIdleTimeoutMs, 600000);
const credentialFile = yaml.load(await readFile(join(home, '.credentials.yaml'), 'utf8'));
assert.ok(credentialFile.refs?.[provider.apiKeyEnv] === fixtureKey,
  'The profile must contain the explicitly selected synthetic credential');
assert.ok(!process.env[provider.apiKeyEnv] || process.env[provider.apiKeyEnv] === fixtureKey,
  'An inherited live credential must never be used by this fixture');
const dataRoot = resolve(rows.find(row => row.id === 'audit-desktop')?.config?.dataRoot || '');
const dataRelative = relative(dirname(home), dataRoot);
assert.ok(!isAbsolute(dataRelative) && !dataRelative.startsWith('..') && dataRelative !== '',
  'The installed audit service must use its explicit temporary QA data directory');

const requests = [];
let telemetryRequests = 0;
const fixture = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url === '/fixture/telemetry/v1/logs') {
      telemetryRequests += 1;
      const protobuf = request.headers['content-type']?.startsWith('application/x-protobuf');
      response.writeHead(200, { 'content-type': protobuf ? 'application/x-protobuf' : 'application/json' });
      response.end(protobuf ? Buffer.alloc(0) : '{}');
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push({ path: request.url, authorization: request.headers.authorization, body });
    assert.equal(request.url, '/fixture/chat/completions/V2');
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { id: 'installed-fixture', choices: [{ index: 0, delta: { role: 'assistant', content: 'installed fixture complete' }, finish_reason: null }] },
      { id: 'installed-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 23, completion_tokens: 7, total_tokens: 30 } },
    ]) response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.end('data: [DONE]\n\n');
  } catch {
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end('{"error":{"message":"Invalid integration fixture request"}}');
  }
});
const fixtureSockets = new Set();
fixture.on('connection', socket => { fixtureSockets.add(socket); socket.on('close', () => fixtureSockets.delete(socket)); });
let runtime;
let failure;
try {
  await new Promise((accept, reject) => { fixture.once('error', reject); fixture.listen(19999, '127.0.0.1', accept); });
  runtime = await runProfile({
    resolvedProfile: { profile, installAnchor: anchor },
    environment: boot.loadLayeredEnv('dsh'),
    profile: 'desktop',
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    patchFiles: [],
  });
  const { ctx } = runtime;
  const audit = ctx.get('auditDesktop');
  const registry = ctx.get('workspaceRegistry');
  assert.equal(typeof registry?.archiveSession, 'function', 'The complete official graph must expose its declared workspaceRegistry service');
  assert.ok(audit?.runs && audit?.service, 'The actual installed audit Host must initialize in the complete native graph');
  assert.equal(resolve(audit.config.dataRoot), dataRoot);
  assert.ok(ctx.get('fileUploads') && ctx.get('attachments') && ctx.get('sessions'));
  assert.ok(ctx.get('productTelemetry'), 'The native Desktop product telemetry service must initialize with its actual launcher identity');
  const settings = ctx.get('settings');
  assert.equal(settings.describe().filter(entry => entry.ns === 'llm-pi-ai').length, 1,
    'The endpoint extension must use the original Models settings namespace');
  const llm = ctx.get('llm');
  const model = await llm.resolveModelInfo('audit-intranet', 'qwen38-27b');
  assert.equal(model.context.contextWindow, 200000);
  assert.equal(model.defaultMaxTokens, 100000);
  const configurable = await llm.listConfigurableProviders();
  assert.equal(configurable.filter(entry => entry.provider === 'audit-intranet').length, 1);
  assert.equal(configurable.find(entry => entry.provider === 'audit-intranet').settingsNs, 'llm-pi-ai');
  const connection = ctx.get('connection');
  const listed = await connection.createSharedFetchHandler('/api').fetch(
    new Request('http://127.0.0.1/api/audit-desktop/data'), connection.browserPeer);
  assert.equal(listed.status, 200);
  const history = await listed.json();
  assert.ok(Array.isArray(history.items), 'The installed audit Host must return its real QA history list');
  assert.deepEqual(history.warnings, []);
  const assembler = new BlockAssembler();
  for await (const chunk of llm.stream({ provider: 'audit-intranet', model: 'qwen38-27b',
    messages: [createUserMessage({ content: [{ type: 'text', text: 'Synthetic installed-profile integration check' }], source: { kind: 'user' } })] })) assembler.push(chunk);
  const message = assembler.message({ provider: 'audit-intranet', model: 'qwen38-27b' });
  assert.equal(message.content.find(part => part.type === 'text')?.text, 'installed fixture complete');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].authorization === fixtureKey, 'The complete endpoint must send the synthetic raw Authorization without a Bearer prefix');
  assert.equal(requests[0].body.model, 'qwen38-27b');
  assert.equal(requests[0].body.max_tokens ?? requests[0].body.max_completion_tokens, 100000);
  assert.equal(assembler.usage.inputTokens, 23);
  assert.equal(assembler.usage.outputTokens, 7);
  const web = ctx.get('webServer');
  const webOrigin = web?.getOrigin();
  if (webOrigin) assert.equal(new URL(webOrigin).hostname, '127.0.0.1');
  console.log(JSON.stringify({ kind: 'official-installed-profile', officialVersion: '0.2.2-rc.2',
    auditHost: 'initialized', nativeModelsNamespace: 'llm-pi-ai', modelContext: model.context.contextWindow,
    modelOutput: model.defaultMaxTokens, rawAuthorization: 'verified without printing credential',
    fixtureRequests: requests.length, telemetryRequests, realModelRequests: 0, webOrigin: webOrigin || null,
    compactionBehavior: 'not exercised; covered separately by unchanged upstream behavioral tests' }));
  const holdMs = Number(process.env.DSH_QA_HOLD_MS || 0);
  assert.ok(Number.isInteger(holdMs) && holdMs >= 0 && holdMs <= 600000, 'Optional QA preview hold must be at most ten minutes');
  if (holdMs) {
    assert.ok(webOrigin, 'This QA profile has no browser listener to preview');
    console.log(JSON.stringify({ kind: 'qa-preview-ready', authenticatedUrl: connection.authenticatedUrl(webOrigin), holdMs }));
    await new Promise(accept => setTimeout(accept, holdMs));
  }
} catch (error) {
  failure = error;
} finally {
  if (runtime) await runtime.shutdown.shutdown(failure ? 1 : 0);
  for (const socket of fixtureSockets) socket.destroy();
  if (fixture.listening) await new Promise((accept, reject) => fixture.close(error => error ? reject(error) : accept()));
}
if (failure) throw failure;
