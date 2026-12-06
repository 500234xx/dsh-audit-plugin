/** Corresponding source for independent plugins and the unchanged official build reference. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { BUSINESS_SOURCE_ROOTS, BUSINESS_SOURCE_FILES, BUSINESS_SOURCE_EXCLUSIONS, PUBLIC_RELEASE_DOCUMENTS, listBusinessSourceFiles } from './release-resources.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [output, harnessArg] = process.argv.slice(2);
if (![output, harnessArg].every(Boolean)) throw new Error('usage: node scripts/pack-source.mjs <output.zip> <official-source-root>');
const harness = resolve(harnessArg);
const official = JSON.parse(await readFile(join(root, 'desktop/official-client.json'), 'utf8'));
const git = args => execFileSync('git', args, { cwd: harness, encoding: 'utf8', maxBuffer: 32 * 1024 ** 2 });
if (git(['rev-parse', 'HEAD']).trim() !== official.commit || JSON.parse(await readFile(join(harness, 'package.json'), 'utf8')).version !== official.version) throw new Error('The source reference must be the selected official tag');
git(['diff', '--quiet', official.commit, '--']);
const zip = new JSZip(), files = [];
const digest = data => createHash('sha256').update(data).digest('hex');
async function add(base, prefix, name, gitMode) {
  const path = resolve(base, name), rel = relative(base, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../')) throw new Error('Source path escapes its root');
  const info = await lstat(path), symbolicLink = info.isSymbolicLink() || gitMode === '120000';
  if (!info.isSymbolicLink() && !info.isFile()) throw new Error('Unsupported source entry: ' + name);
  const data = info.isSymbolicLink() ? Buffer.from(await readlink(path)) : await readFile(path);
  const entry = prefix + '/' + name.replaceAll('\\', '/');
  zip.file(entry, data, { unixPermissions: symbolicLink ? 0o120777 : gitMode === '100755' ? 0o755 : 0o644 });
  files.push({ path: entry, bytes: data.length, sha256: digest(data), ...(symbolicLink ? { symbolicLink: true } : {}) });
}
const businessFiles = await listBusinessSourceFiles(root);
if (businessFiles.some(name => /^(?:specs\/|\.specify\/|AGENTS\.md$|README\.md$)/.test(name) || name.startsWith('docs/') && !PUBLIC_RELEASE_DOCUMENTS.includes(name))) throw new Error('Internal audit documents escaped the source recipe');
for (const name of businessFiles) await add(root, 'dsh-audit-desktop', name);
const entries = git(['ls-files', '--stage', '-z']).split('\0').filter(Boolean);
for (const entry of entries) {
  const match = /^([0-7]{6}) [0-9a-f]+ ([0-3])\t(.*)$/s.exec(entry);
  if (!match || match[2] !== '0' || !['100644', '100755', '120000'].includes(match[1])) throw new Error('Unresolved official source entry');
  await add(harness, 'official-dsh', match[3], match[1]);
}
zip.file('SOURCE-MANIFEST.json', JSON.stringify({ schemaVersion: 2,
  business: { package: '@dsh-audit/desktop-plugin', sourceRoots: BUSINESS_SOURCE_ROOTS, sourceFiles: BUSINESS_SOURCE_FILES, sourceExclusions: BUSINESS_SOURCE_EXCLUSIONS },
  official: { ...official, modified: false, sourceEntries: entries.length },
  editor: { name: 'dsh-univer-office', version: '0.6.2', license: 'Apache-2.0', integration: '@dsh-web/ui/office-buffer' },
  excluded: ['user credentials and deployment seeds', 'audit inputs, answers, sessions and results', 'runtime binaries and developer dependencies'], files,
}, null, 2));
zip.file('README-SOURCE.txt', [
  '本包为本次独立插件交付的对应源码，不包含密钥、原始审计资料或用户数据。',
  'dsh-audit-desktop/为独立审计插件；official-dsh/是未修改官方tag源码参考。',
  `官方参考：${official.tag}，commit ${official.commit}。正式客户端直接使用官方签名EXE，不自行编译或覆盖。`,
  'Windows x64构建机需Node24+、pnpm11.28.5；构建OFD另需JDK17+及Maven。终端用户无需安装这些工具。',
  `git clone --branch ${official.tag} https://github.com/deepseek-ai/deepseek-harness.git dsh-audit-desktop-harness`,
  '审计源码与上述官方检出保持兄弟目录；先在官方树pnpm install --frozen-lockfile并运行pnpm run build:lib:host。',
  '再在审计根pnpm install --frozen-lockfile，按desktop/BUILD-WINDOWS.ps1与desktop/OFFLINE-PAYLOAD.md构建独立插件。',
  '页内DOCX受控编辑统一通过src/client/audit-word-editor.js调用@dsh-web/ui/office-buffer桥接平台Apache-2.0 dsh-univer-office@0.6.2，已不再捆绑AGPL编辑器。',
  '证据原文预览与页内DOCX受控编辑统一复用@dsh-web/ui/office-buffer与dsh-univer-office@0.6.2；许可证见assets/licenses/client-dependencies/，无运行时CDN下载。',
  'Office/Java/OFD/7-Zip及物理生产依赖需按现有许可另备；本源码包不代替二进制来源记录，已记录的来源缺口仍保留。',
  '先安装官方客户端，再显式运行一次Install-Audit.cmd安装审计TGZ；日常使用官方客户端入口。',
  '通过原生Models维护连接与容量，普通启动不重复安装或回写。用户数据不属于插件代码。',
].join('\n') + '\n');
const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
await writeFile(resolve(output), bytes);
console.log(JSON.stringify({ path: resolve(output), bytes: bytes.length, sha256: digest(bytes), sourceEntries: files.length }));
