/** Keyless business checks; installed-runtime checks require an explicit QA environment. */
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const carrier = process.env.DSH_CARRIER_ROOT || resolve(root, '../dsh-audit-desktop-harness');
const runtimeOnly = process.argv.includes('--runtime-only');
const runtimeRequested = runtimeOnly || process.argv.includes('--runtime-integration');
const sourceAnchor = join(carrier, 'apps/cli/package.json');
const runtimeAnchor = process.env.DSH_AUDIT_NATIVE_ANCHOR || process.env.DSH_INSTALL_ANCHOR;
const runtimeExecutable = process.env.DSH_RUNTIME_EXECUTABLE || process.execPath;
if (runtimeRequested && (!runtimeAnchor || !(process.env.DSH_COMPACTION_PROFILE_DIR || process.env.DSH_HOME))) {
  throw new Error('Installed-runtime checks require the official runtime anchor and an explicit QA profile directory or QA DSH_HOME');
}
if (runtimeRequested && !process.versions.electron && !process.env.DSH_RUNTIME_EXECUTABLE) {
  throw new Error('Run installed-runtime checks with the official Electron in Node mode, or set DSH_RUNTIME_EXECUTABLE to that official executable');
}
const environment = { ...process.env, DSH_CARRIER_ROOT: carrier,
  DSH_INSTALL_ANCHOR: sourceAnchor,
  DSH_AUDIT_HOST_MODE: 'source',
  NO_PROXY: [process.env.NO_PROXY, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',') };
const sourceCases = [
  ['typecheck', ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--noEmit']],
  ['client-typecheck', ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.client.json', '--noEmit']],
  ['host-build', ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']],
  ['client-build', ['scripts/build-client.mjs']],
  ...[
    'core-maintenance-check', 'launch-recovery-check', 'archive-limits-check',
    'release-resource-check', 'setup-artifacts-check', 'client-state-check',
    'checklist-snapshot-check', 'begin-reentry-check', 'run-storage-check', 'service-fix-check',
    'document-edit-check', 'manual-review-check', 'evidence-provenance-check', 'evidence-preview-check', 'evidence-injection-check', 'office-preview-check', 'ofd-preview-check', 'file-search-check',
    'material-absence-check', 'stop-state-check', 'read-recovery-check', 'native-visual-errors-check', 'checkpoint-evidence-check', 'pdf-assets-check',
    'reference-maintenance-check', 'reference-search-check', 'reference-panel-check',
    'client-check', 'audit-navigation-check', 'audit-process-ui-check', 'audit-task-delete-check', 'audit-word-editor-check',
    'runtime-flow-check', 'unified-contract-recovery-check', 'unified-service-check', 'windows-core-smoke',
    'task-deletion-check', 'task-document-delete-check', 'native-upload-contract-check', 'web-package-and-shared-check',
    'accuracy-and-selfheal-check',
  ].map(name => [name, [...(['read-recovery-check', 'native-visual-errors-check', 'checkpoint-evidence-check', 'pdf-assets-check'].includes(name) ? ['--experimental-transform-types'] : []), 'scripts/' + name + '.mjs']]),
  ['upload-import-check', ['scripts/upload-import-check.mjs']],
  ['modular-native-dependency-structure', ['scripts/modular-compaction-check.mjs', '--structure-only']],
  ['native-host-lifecycle-source', ['--experimental-transform-types', 'scripts/native-host-lifecycle-check.mjs'], { DSH_INSTALL_ANCHOR: join(root, 'package.json') }],
  ['offline-resource-check', ['desktop/offline-resource-check.mjs']],
];
if (process.argv.includes('--components') && !runtimeOnly) sourceCases.push(['format-matrix', ['scripts/format-matrix-check.mjs']]);
const runtimeEnvironment = { DSH_INSTALL_ANCHOR: runtimeAnchor, DSH_AUDIT_NATIVE_ANCHOR: runtimeAnchor, DSH_AUDIT_HOST_MODE: 'installed', ELECTRON_RUN_AS_NODE: '1' };
const runtimeCases = [
  ['modular-profile-installed', ['scripts/modular-profile-check.mjs'], runtimeEnvironment],
  ['modular-compaction-installed', ['scripts/modular-compaction-check.mjs'], runtimeEnvironment],
  ['native-host-lifecycle-installed', ['scripts/native-host-lifecycle-check.mjs'], runtimeEnvironment],
];
const cases = runtimeOnly ? runtimeCases : [...sourceCases, ...(runtimeRequested ? runtimeCases : [])];
const results = [];
for (const [name, args, overrides] of cases) {
  const started = Date.now();
  const executable = runtimeCases.some(([runtimeName]) => runtimeName === name) ? runtimeExecutable : process.execPath;
  const result = spawnSync(executable, args, { cwd: root, env: { ...environment, ...overrides }, encoding: 'utf8', maxBuffer: 8 * 1024 ** 2 });
  const exit = result.status ?? 1;
  const record = { name, exit, durationMs: Date.now() - started, stdout: result.stdout?.trim(), stderr: result.stderr?.trim(), error: result.error?.message };
  results.push(record);
  console.log(JSON.stringify(record));
  // Type/build failures make downstream compiled-code results meaningless.
  if (exit && ['typecheck', 'host-build', 'client-build'].includes(name)) break;
}
const failed = results.filter(item => item.exit !== 0).length;
const runtimeExecuted = results.filter(item => runtimeCases.some(([name]) => item.name === name)).length;
console.log(JSON.stringify({ kind: 'summary', scope: runtimeOnly ? 'installed-runtime' : runtimeRequested ? 'source-and-installed-runtime' : 'business-source',
  planned: cases.length, executed: results.length, passed: results.length - failed, failed, skipped: cases.length - results.length,
  installedRuntime: { requested: runtimeRequested, planned: runtimeCases.length, executed: runtimeExecuted,
    status: runtimeExecuted === 0 ? 'not-run' : runtimeExecuted === runtimeCases.length && results.filter(item => runtimeCases.some(([name]) => item.name === name)).every(item => item.exit === 0) ? 'passed' : 'incomplete-or-failed' },
  modelRequests: 0 }));
process.exitCode = failed || results.length !== cases.length ? 1 : 0;
