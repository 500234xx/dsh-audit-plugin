/** Keyless integration checks for the unchanged official DSH compaction composition. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const business = dirname(dirname(fileURLToPath(import.meta.url)));
const harness = process.env.DSH_CARRIER_ROOT || resolve(business, '../dsh-audit-desktop-harness');
const officialVersions = ['0.2.2-rc.1', '0.2.2-rc.2'];
const structureOnly = process.argv.includes('--structure-only');
const expectedPresets = ['standard', 'cordis', 'ptc', 'minimal', 'audit-desktop'];
const json = async path => JSON.parse(await readFile(path, 'utf8'));

function semverTool() {
  const anchors = [
    process.env.DSH_INSTALL_ANCHOR,
    join(business, 'package.json'),
    join(harness, 'package.json'),
    resolve(dirname(process.execPath), '../lib/node_modules/npm/package.json'),
  ].filter(Boolean);
  for (const anchor of anchors) {
    try { return createRequire(resolve(anchor))('semver'); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  throw new Error('The existing official runtime or Node/npm toolchain must provide semver; no dependency is downloaded by this check');
}

test('audit consumers declare the selected official DSH version instead of the retired carrier', async () => {
  const [app, target] = await Promise.all([
    json(join(business, 'package.json')), json(join(harness, 'package.json')),
  ]);
  assert.ok(officialVersions.includes(target.version), `unexpected official DSH version: ${target.version}`);
  const semver = semverTool();
  const consumers = Object.entries(app.peerDependencies || {}).filter(([name]) => name.startsWith('@deepseek-ai/dsh-'));
  assert.ok(consumers.length > 0, 'The audit package must declare its native DSH consumers');
  for (const [name, version] of consumers) {
    assert.ok(semver.satisfies(target.version, version), `${name} does not accept the selected official release`);
    assert.ok(!semver.satisfies('0.2.0-rc.2', version), `${name} still accepts the retired baseline`);
  }
  assert.ok(semver.satisfies('4.1.0', app.peerDependencies?.['@deepseek-ai/cordis'] || ''), 'Cordis 4.1.0 must be accepted');
  assert.ok(!semver.satisfies('4.0.4', app.peerDependencies?.['@deepseek-ai/cordis'] || ''), 'Retired Cordis 4.0.4 must not be accepted');
  for (const version of Object.values(app.devDependencies || {})) {
    assert.ok(!version.includes('dsh-audit-desktop-harness-rc2'), 'Development resolution still selects the retired carrier');
  }
});

let installed;
async function officialConfiguration() {
  if (installed) return installed;
  installed = (async () => {
    assert.ok(process.env.DSH_INSTALL_ANCHOR, 'DSH_INSTALL_ANCHOR must identify the official installed runtime package.json');
    const anchor = resolve(process.env.DSH_INSTALL_ANCHOR);
    const manifest = await json(anchor);
    assert.equal(manifest.name, '@deepseek-ai/dsh');
    assert.ok(officialVersions.includes(manifest.version), `unexpected official DSH version: ${manifest.version}`);
    const nativeRequire = createRequire(anchor);
    const include = nativeRequire('@deepseek-ai/cordis-plugin-include');
    const yaml = nativeRequire('js-yaml');
    const boot = nativeRequire('@deepseek-ai/dsh-app-boot');
    const profile = process.env.DSH_COMPACTION_PROFILE || 'desktop';
    assert.ok(process.env.DSH_COMPACTION_PROFILE_DIR || process.env.DSH_HOME,
      'Explicitly select a QA profile directory or QA DSH_HOME for this inspection');
    const profileDir = resolve(process.env.DSH_COMPACTION_PROFILE_DIR || join(process.env.DSH_HOME, 'profiles', profile));
    const home = resolve(process.env.DSH_HOME || join(profileDir, '../..'));
    const optionalBytes = async path => {
      try { return await readFile(path); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    };
    const protectedPaths = [join(profileDir, 'package.json'), join(profileDir, 'cordis.patch.yml')];
    const before = await Promise.all(protectedPaths.map(optionalBytes));
    const rootConfig = join(profileDir, 'cordis.yml');
    assert.ok(await optionalBytes(rootConfig),
      'The QA profile has no native cordis.yml root; complete one official profile startup before inspecting its composition');
    let loaded, rendered;
    let warnings = 0;
    try {
      // The CLI reserves "desktop" for Electron, including --dump-config.
      // Use the exact public composition functions that its dump mode calls;
      // never copy the profile or invent a second YAML composition algorithm.
      loaded = boot.loadProfileDirectory('dsh', profileDir, anchor);
      const layers = loaded.layers.map(layer => ({ label: layer.packageName, patches: layer.patches }));
      layers.push({ label: loaded.patchPath, patches: loaded.patches });
      const homePatch = boot.loadOptionalPatches('dsh', join(home, 'cordis.patch.yml'));
      if (homePatch) layers.push({ label: 'home', patches: homePatch });
      rendered = boot.renderConfigDump('dsh', rootConfig, layers, () => { warnings += 1; });
    } catch {
      throw new Error('The official profile composition could not be inspected; inspect local diagnostics without sharing provider headers');
    }
    const after = await Promise.all(protectedPaths.map(optionalBytes));
    for (let index = 0; index < before.length; index++) {
      assert.ok(before[index] === null ? after[index] === null : after[index] !== null && before[index].equals(after[index]),
        'Native configuration inspection changed the QA profile; reinitialize the QA fixture before proceeding');
    }
    assert.ok(loaded.skippedBundles.length === 0, 'The native composition skipped one or more bundles');
    assert.equal(warnings, 0, 'The native composition contains patch targets that did not match');
    // The dump may include private provider headers. Never print it or parser
    // exceptions that include its original lines, including on failure.
    let rows;
    try { rows = yaml.load(rendered, { schema: include.entryListSchema }); }
    catch { throw new Error('The official configuration dump could not be parsed; inspect locally without sharing provider headers'); }
    assert.ok(Array.isArray(rows), 'The official composer must return a complete configuration entry list');
    return { rows, nativeRequire, profile, layers: loaded.layers };
  })();
  return installed;
}

function activeEntries(rows) {
  const entries = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.disabled === true) continue;
    entries.push(row);
    if (row.name === 'cordis:group' && Array.isArray(row.config)) entries.push(...activeEntries(row.config));
  }
  return entries;
}

test('the official installed composer resolves native compaction and /compact for every in-use preset', { skip: structureOnly }, async () => {
  const { rows } = await officialConfiguration();
  const entries = activeEntries(rows);
  const presets = entries.filter(row => row.name === '@deepseek-ai/dsh-agent-preset');
  for (const id of expectedPresets) {
    const declaration = presets.find(row => row.config?.id === id);
    assert.ok(declaration, `Missing active preset: ${id}`);
    const scoped = activeEntries(declaration.config.plugins || []);
    assert.equal(scoped.filter(row => row.name === '@deepseek-ai/dsh-compaction-basic').length, 1, `${id}: expected one native compaction backend`);
    assert.equal(scoped.filter(row => row.name === '@deepseek-ai/dsh-command-compact').length, 1, `${id}: expected one native /compact registration`);
  }
  const audit = presets.find(row => row.config?.id === 'audit-desktop');
  const auditPlugins = activeEntries(audit.config.plugins || []);
  for (const name of ['@dsh-audit/desktop-plugin/scope', '@deepseek-ai/dsh-tool-skill', '@deepseek-ai/dsh-tool-fs']) {
    assert.equal(auditPlugins.filter(row => row.name === name).length, 1, `Audit preset must retain ${name}`);
  }
});

test('the audit bundle inserts its own Host and preset without patching native declarations', { skip: structureOnly }, async () => {
  const { layers } = await officialConfiguration();
  const audit = layers.find(layer => layer.packageName === '@dsh-audit/desktop-plugin');
  assert.ok(audit, 'The audit bundle must be selected by the actual QA profile');
  const nativeIds = new Set(layers.filter(layer => layer !== audit)
    .flatMap(layer => layer.patches.flatMap(patch => patch.insert || [])).map(row => row.id));
  const ownIds = new Set();
  for (const patch of audit.patches) {
    assert.ok(Array.isArray(patch.insert) && patch.id === undefined, 'Audit must not override a native root declaration');
    for (const row of patch.insert) {
      assert.ok(typeof row.id === 'string' && !nativeIds.has(row.id) && !ownIds.has(row.id), 'An audit declaration conflicts with an existing root id');
      ownIds.add(row.id);
    }
  }
  assert.ok(ownIds.has('audit-desktop') && ownIds.has('preset-audit-desktop'));
});

test('all in-use presets resolve valid compaction policies with audit-desktop using pure-percentage zero-hardcoded headroom', { skip: structureOnly }, async () => {
  const { rows, nativeRequire } = await officialConfiguration();
  const basicModule = nativeRequire('@deepseek-ai/dsh-compaction-basic');
  const cordis = nativeRequire('@deepseek-ai/cordis');
  const ctx = new cordis.Context();
  try {
    const baseline = new basicModule.default(ctx, { auto: false }).config;
    const auditBaseline = new basicModule.default(ctx, {
      thresholdRatio: 0.72,
      headroomTokens: 0,
      retainRatio: 0.12,
      maxTokens: 8192,
      auto: false,
    }).config;
    assert.equal(baseline.thresholdRatio, 0.8);
    assert.equal(baseline.headroomTokens, 65536);
    assert.equal(baseline.maxTokens, 65536);
    assert.equal(baseline.retainRatio, 0.16);
    const presets = activeEntries(rows).filter(row => row.name === '@deepseek-ai/dsh-agent-preset');
    for (const id of expectedPresets) {
      const declaration = presets.find(row => row.config?.id === id);
      assert.ok(declaration, `Missing active preset: ${id}`);
      const backend = activeEntries(declaration.config.plugins || []).find(row => row.name === '@deepseek-ai/dsh-compaction-basic');
      assert.ok(backend, `Missing compaction backend: ${id}`);
      assert.notEqual(backend.config?.auto, false, `${id}: native automatic compaction is disabled`);
      const presetContext = new cordis.Context();
      const configured = new basicModule.default(presetContext, { ...backend.config, auto: false });
      const expectedConfig = id === 'audit-desktop' ? auditBaseline : baseline;
      try { assert.deepEqual(configured.config, expectedConfig, `${id}: compaction policy differs from expected policy`); }
      finally { await presetContext.fiber.dispose(); }
    }
  } finally { await ctx.fiber.dispose(); }
});

test('the installed intranet model retains 200k context, 100k output and audit-desktop scales purely by percentage across windows', { skip: structureOnly }, async () => {
  const { rows, nativeRequire } = await officialConfiguration();
  const providerId = process.env.DSH_COMPACTION_PROVIDER || 'audit-intranet';
  const modelId = process.env.DSH_COMPACTION_MODEL || 'qwen38-27b';
  const providers = activeEntries(rows).flatMap(row => row.config?.providers?.[providerId] ? [row.config.providers[providerId]] : []);
  assert.equal(providers.length, 1, 'Exactly one enabled configuration must own the intranet provider');
  const provider = providers[0];
  const model = provider.models?.find(entry => entry.id === modelId);
  assert.ok(model, 'The configured intranet model is missing');
  assert.equal(model.contextWindow, 200000);
  assert.equal(model.maxTokens, 100000);
  assert.equal(provider.timeoutMs, 600000);
  assert.equal(provider.streamIdleTimeoutMs, 600000);
  const presets = activeEntries(rows).filter(row => row.name === '@deepseek-ai/dsh-agent-preset');
  const auditPreset = presets.find(row => row.config?.id === 'audit-desktop');
  assert.ok(auditPreset, 'Missing audit-desktop preset');
  const auditBackend = activeEntries(auditPreset.config.plugins || []).find(row => row.name === '@deepseek-ai/dsh-compaction-basic');
  assert.ok(auditBackend, 'Missing audit-desktop compaction-basic');
  const basic = nativeRequire('@deepseek-ai/dsh-compaction-basic');
  const { Context } = nativeRequire('@deepseek-ai/cordis');
  const ctx = new Context();
  try {
    const policy = new basic.default(ctx, { ...auditBackend.config, auto: false }).config;
    assert.equal(policy.headroomTokens, 0);
    // Pure-percentage verification across 200k (with 100k output reservation) and 128k/32k (with 0 reservation):
    const threshold = Math.floor(Math.min(model.contextWindow * policy.thresholdRatio,
      model.contextWindow - model.maxTokens - policy.headroomTokens));
    const retained = Math.floor((model.contextWindow - model.maxTokens) * policy.retainRatio);
    assert.equal(threshold, 100000);
    assert.equal(retained, 12000);
    for (const win of [32768, 131072, 262144]) {
      assert.equal(
        Math.floor(Math.min(win * policy.thresholdRatio, win - policy.headroomTokens)),
        Math.floor(win * 0.72),
      );
    }
    console.log(JSON.stringify({ kind: 'native-compaction-budget', contextWindow: model.contextWindow,
      outputLimit: model.maxTokens, threshold, retainedTailBudget: retained, summaryLimit: policy.maxTokens,
      timeoutMs: provider.timeoutMs, streamIdleTimeoutMs: provider.streamIdleTimeoutMs,
      modelRequests: 0 }));
  } finally { await ctx.fiber.dispose(); }
});
