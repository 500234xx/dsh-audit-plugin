/** Explicit one-time setup; this file is never part of the ordinary DSH startup. */
import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installOfflinePlugin } from './install-offline-plugin.mjs';

async function json(file) {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw new Error('Cannot read setup JSON: ' + file); }
}

export async function setupAudit({ clientRoot, bundleRoot, home }) {
  if (![clientRoot, bundleRoot, home].every(value => typeof value === 'string' && value)) {
    throw new Error('Setup requires clientRoot, bundleRoot and home');
  }
  const client = resolve(clientRoot), delivery = resolve(bundleRoot), targetHome = resolve(home);
  const expected = await json(join(delivery, 'official-client.json'));
  const node = join(client, 'DeepSeek Harness.exe');
  const installAnchor = join(client, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
  const actual = await json(installAnchor);
  if (actual.name !== '@deepseek-ai/dsh' || actual.version !== expected.version) {
    throw new Error('Use the official DSH client supplied with this delivery: ' + expected.version);
  }
  const pnpm = join(client, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs');
  await Promise.all([node, pnpm].map(file => access(file)));
  const native = createRequire(installAnchor);
  const { initProfile } = native('@deepseek-ai/dsh-app-boot');
  const { PROFILE_TEMPLATES } = native('@deepseek-ai/dsh-official-bundles');
  const profile = join(targetHome, 'profiles', 'desktop');
  initProfile(profile, PROFILE_TEMPLATES.web.bundles);
  const hasUniverBundle = await access(join(delivery, 'packages', 'univer-office', 'bundle.json')).then(() => true, () => false);
  const packageDirs = hasUniverBundle ? ['univer-office', 'audit'] : ['audit'];
  const installed = [];
  for (const packageDir of packageDirs) {
    const result = await installOfflinePlugin({ profile, bundle: join(delivery, 'packages', packageDir),
      installAnchor, node, pnpm,
      onProgress: ({ phase }) => console.log(JSON.stringify({ package: packageDir, phase })),
    });
    installed.push({ package: packageDir, status: result.status, enabled: result.enabled });
  }
  return { home: targetHome, profile, installed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = {};
  try {
    for (let index = 2; index < process.argv.length; index += 2) {
      const name = process.argv[index], value = process.argv[index + 1];
      if (!['--client-root', '--bundle-root', '--home'].includes(name) || !value) throw new Error('Invalid setup arguments');
      args[name] = value;
    }
    console.log(JSON.stringify(await setupAudit({ clientRoot: args['--client-root'],
      bundleRoot: args['--bundle-root'] || dirname(fileURLToPath(import.meta.url)),
      home: args['--home'] })));
  } catch (error) {
    // Do not print a configuration value, JSON parser source excerpt or credential.
    console.error(error instanceof Error ? error.message : 'Audit setup failed');
    process.exitCode = 1;
  }
}
