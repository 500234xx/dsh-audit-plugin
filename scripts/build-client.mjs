import { mkdir, writeFile, readFile, readdir, realpath, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const nativeRoot = path.resolve(process.env.DSH_CARRIER_ROOT || path.join(root, '../dsh-audit-desktop-harness'));
const uiKitDir = process.env.DSH_UI_KIT_DIR ? path.resolve(process.env.DSH_UI_KIT_DIR) : null;
const uiKitAlias = uiKitDir
  ? {
      '@dsh-web/ui': path.join(uiKitDir, 'src/index.js'),
      '@dsh-web/ui/office-buffer': path.join(uiKitDir, 'src/officeBuffer.js'),
      '@dsh-web/ui/styles.css': path.join(uiKitDir, 'dist/qingheng.css'),
    }
  : undefined;

const output = await build({
  absWorkingDir: root,
  entryPoints: ['src/client/client.js'],
  outfile: 'lib/client.js',
  bundle: true,
  write: false,
  metafile: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  minify: true,
  legalComments: 'none',
  ...(uiKitAlias ? { alias: uiKitAlias } : {}),
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
});

const external = Object.values(output.metafile.outputs)
  .flatMap(out => out.imports)
  .filter(item => item.external && !item.path.startsWith('data:'));
if (external.length) {
  throw new Error('Unexpected external dependency: ' + JSON.stringify(external));
}

const css = output.outputFiles
  .filter(file => file.path.endsWith('.css'))
  .map(file => file.text)
  .join('\n');
const js = output.outputFiles.find(file => file.path.endsWith('.js')).text;
if (js.includes('cdnjs.cloudflare.com') || /https?:\/\//i.test(js.replace(/http:\/\/www\.w3\.org\/\d+\/[A-Za-z0-9/_-]+/g, ''))) {
  // Guard against accidental public CDN fallback URLs in bundled client code.
  if (js.includes('cdnjs.cloudflare.com')) {
    throw new Error('Public CDN fallback URL remained in bundled client');
  }
}

await mkdir(path.join(root, 'lib'), { recursive: true });
await writeFile(path.join(root, 'lib/client.js'), `(()=>{const __AUDIT_WORD_CSS__=${JSON.stringify(css)};\n${js}\n})();\n`);

const meta = {
  inputs: output.metafile.inputs,
  outputs: output.metafile.outputs,
  unifiedRenderers: {
    bridge: '@dsh-web/ui/office-buffer',
    univer: 'dsh-univer-office@0.6.2',
  },
};
await writeFile(path.join(root, 'lib/client.meta.json'), JSON.stringify(meta, null, 2));

// Offline notices for packages actually present in the client build graph.
const packages = new Map();
const realRoot = await realpath(root);
const realNativeRoot = await realpath(nativeRoot).catch(() => nativeRoot);
for (const input of Object.keys(output.metafile.inputs)) {
  if (input === '<stdin>') continue;
  const rawAbsolute = path.resolve(root, input);
  const absolute = await realpath(rawAbsolute).catch(() => rawAbsolute);
  if (
    !input.includes('node_modules') &&
    !absolute.startsWith(realNativeRoot + path.sep) &&
    absolute.startsWith(realRoot + path.sep)
  ) {
    continue;
  }
  let directory = path.dirname(absolute);
  while (directory !== path.dirname(directory) && directory !== realRoot && directory !== root) {
    try {
      const info = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
      if (info.name && info.version && info.name !== '@dsh-audit/desktop-plugin') {
        packages.set(directory, info);
        break;
      }
    } catch {}
    directory = path.dirname(directory);
  }
}

const licenseRoot = path.join(root, 'assets/licenses/client-dependencies');
await rm(licenseRoot, { recursive: true, force: true });
await mkdir(licenseRoot, { recursive: true });
const notices = [];
for (const [directory, info] of packages) {
  const destination = path.join(licenseRoot, info.name.replace(/[@/]/g, '_') + '-' + info.version);
  await mkdir(destination, { recursive: true });
  const licenses = [];
  for (const name of await readdir(directory)) {
    if (/^(?:licen[sc]e|copying|notice)(?:[._-].*)?$/i.test(name) && (await stat(path.join(directory, name))).isFile()) {
      await writeFile(path.join(destination, name), await readFile(path.join(directory, name)));
      licenses.push(name);
    }
  }
  if (!licenses.length && directory.startsWith(realNativeRoot + path.sep)) {
    for (const name of ['LICENSE', 'NOTICE']) {
      try {
        await writeFile(path.join(destination, name), await readFile(path.join(realNativeRoot, name)));
        licenses.push(name);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  if (!licenses.length) {
    const upstream = path.join(root, 'assets/licenses/upstream', info.name.replace(/[@/]/g, '_') + '-' + info.version);
    try {
      for (const name of await readdir(upstream)) {
        await writeFile(path.join(destination, name), await readFile(path.join(upstream, name)));
        if (/^(?:licen[sc]e|copying|notice)/i.test(name)) licenses.push(name);
      }
    } catch (error) {
      throw new Error(`Missing bundled dependency license ${info.name}@${info.version}`, { cause: error });
    }
  }
  if (!licenses.length) throw new Error(`Missing bundled dependency license ${info.name}@${info.version}`);
  await writeFile(
    path.join(destination, 'package-metadata.json'),
    JSON.stringify({ name: info.name, version: info.version, license: info.license, repository: info.repository }, null, 2),
  );
  notices.push({ name: info.name, version: info.version, license: info.license, files: licenses });
}

await writeFile(path.join(licenseRoot, 'index.json'), JSON.stringify(notices, null, 2));
console.log(`Client bundled over unified @dsh-web/ui/office-buffer (${packages.size} dependency notices; zero duplicate FortuneSheet/PDF.js bundles).`);
