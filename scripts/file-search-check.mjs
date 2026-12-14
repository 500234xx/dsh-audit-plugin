import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { DocumentReader } from '../lib/io/reader.js';
import { stripTypeScriptTypes } from 'node:module';
import { relative, resolve } from 'node:path';
import * as util from '../lib/core/util.js';

// Synthetic names and contents only. No Office process, model or actual audit input.
const workspace = await realpath(await mkdtemp(join(tmpdir(), 'audit-file-search-')));
const outside = await mkdtemp(join(tmpdir(), 'audit-file-search-outside-'));
const reader = new DocumentReader({ office: '', java: '', ofdJar: '', sevenZip: '' });
let failures = 0;
let checks = 0;
async function check(name, run) {
  checks++;
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures++; console.error(`FAIL ${name}: ${error.message}`); }
}
const paths = [
  '采购合同（终稿）2026.txt',
  '资料/采购合同（终稿）2026-补充说明.txt',
  '资料/深层/中文 项目[甲]+50%#附件.txt',
  '资料/深层/技术方案V2.TXT',
  '资料/深层/采购合同-附件1.txt',
  '别处/采购合同-附件2.txt',
  '内容命中.txt',
  '资料/验收�报告.txt',
  '资料/验收确认报告.txt',
  '.git/采购合同-忽略.txt',
  'node_modules/采购合同-忽略.txt',
  '.audit-temp-test/采购合同-忽略.txt',
];
const search = (query, directory = '.', offset = 0, limit = 300) =>
  reader.list(workspace, directory, offset, limit, { query });
try {
  for (const path of paths) {
    await mkdir(join(workspace, path, '..'), { recursive: true });
    await writeFile(join(workspace, path), path === '内容命中.txt' ? '只在内容存在的搜索词' : `synthetic:${path}`);
  }
  await check('empty query preserves shallow directory listing', async () => {
    assert.deepEqual(await search('   '), await reader.list(workspace));
    const list = await reader.list(workspace);
    assert.ok(list.items.some(item => item.name === '资料' && item.kind === 'directory'));
    assert.ok(!list.items.some(item => item.name === '采购合同-附件1.txt'));
  });
  await check('truncated filename finds complete nested candidates', async () => {
    const result = await search('采购合同…');
    assert.equal(result.total, 4);
    assert.equal(result.items.length, 4);
    for (const item of result.items) {
      assert.equal(item.kind, 'file');
      assert.ok(item.path.endsWith(item.name));
      assert.ok((await readFile(join(workspace, item.path), 'utf8')).startsWith('synthetic:'));
    }
    assert.ok(result.items.some(item => normalize(item.path) === normalize('资料/深层/采购合同-附件1.txt')));
  });
  await check('ellipsis separates known literal filename fragments', async () => {
    const result = await search('采购合同...补充说明');
    assert.equal(result.total, 1);
    assert.equal(normalize(result.items[0].path), normalize('资料/采购合同（终稿）2026-补充说明.txt'));
  });
  await check('Chinese and special characters are literal, not regex', async () => {
    const result = await search('[甲]+50%#');
    assert.equal(result.total, 1);
    assert.equal(result.items[0].name, '中文 项目[甲]+50%#附件.txt');
  });
  await check('filename search ignores case and can match relative directory', async () => {
    assert.equal((await search('技术方案v2.txt')).total, 1);
    const nested = await search('深层/技术方案');
    assert.equal(nested.total, 1);
    assert.equal(nested.items[0].name, '技术方案V2.TXT');
  });
  await check('directory narrows recursive search to its own subtree', async () => {
    const result = await search('采购合同', '资料');
    assert.equal(result.total, 2);
    assert.ok(result.items.every(item => normalize(item.path).startsWith(normalize('资料/'))));
    await assert.rejects(search('采购合同', '..'), error => error.code === 'INVALID_PATH');
  });
  await check('stable ordering and pagination return every candidate exactly once', async () => {
    const all = await search('采购合同');
    assert.equal(all.total, 4);
    const again = await search('采购合同');
    assert.deepEqual(again.items, all.items);
    const seen = [];
    let offset = 0;
    let pages = 0;
    do {
      const page = await search('采购合同', '.', offset, 2);
      pages++;
      assert.equal(page.total, 4);
      assert.equal(page.items.length, 2);
      seen.push(...page.items.map(item => item.path));
      offset = page.nextOffset;
    } while (offset !== null);
    assert.equal(pages, 2);
    assert.deepEqual(seen, all.items.map(item => item.path));
    assert.equal(new Set(seen).size, all.total);
  });
  await check('filename query does not search contents or invent a missing-file verdict', async () => {
    const result = await search('只在内容存在的搜索词');
    assert.equal(result.total, 0);
    assert.deepEqual(result.items, []);
    assert.equal(result.nextOffset, null);
  });
  await check('material checks use the real recursive reader and retain unread truncated candidates on zero matches', async () => {
    const file = join(workspace, '资料', '深层', '运营实施项(4).pdf');
    await writeFile(file, 'synthetic report contents only; filename lookup does not parse PDF');
    class Service { static init = Symbol('init'); constructor(ctx) { this.ctx = ctx; } }
    const raw = await readFile(process.env.AUDIT_RUNTIME_SOURCE || new URL('../src/plugin.ts', import.meta.url), 'utf8');
    const code = stripTypeScriptTypes(raw, { mode: 'transform' }).replace(/^import[^\n]*\n/gm, '').replaceAll('import.meta.url', 'moduleUrl').replaceAll('export class ', 'class ').replaceAll('export const ', 'const ').replace('export default AuditDesktop;', '');
    const bindings = { Service, join, relative, resolve, ...util, moduleUrl: new URL('../src/plugin.ts', import.meta.url).href };
    const Desktop = Function(...Object.keys(bindings), code + '\nreturn AuditDesktop;')(...Object.values(bindings));
    const run = { workspace, inputDirectory: workspace, errors: [], reads: Array.from({ length: 171 }, (_, index) => ({ path: join('资料', '深层', '技术方案V2.TXT'), page: index % 2 + 1, pageCount: 4, stage: 'rendered', imagePath: 'synthetic-image' })) };
    const runtime = new Desktop({}); runtime.reader = reader;
    runtime.runs = { ensure: async () => run, resolveListErrors: async () => {} }; runtime.refs = { snapshot: () => ({}) };
    const ctx = { sessionId: 'synthetic', workspace };
    const empty = await reader.list(workspace, '资料', 0, 300, { query: '用户报告' });
    assert.equal(empty.total, 0);
    const all = await runtime.checkMaterials(ctx, { directory: '资料', query: '用户报告', limit: 2 });
    assert.equal(all.matchCount, 0); assert.equal(all.total, 7); assert.equal(all.unreadTotal, 6);
    const seen = [...all.files]; let offset = all.nextOffset;
    while (offset !== null) {
      const page = await runtime.checkMaterials(ctx, { directory: '资料', query: '用户报告', limit: 2, offset });
      seen.push(...page.files); offset = page.nextOffset;
    }
    assert.equal(new Set(seen.map(item => item.path)).size, all.total);
    assert.ok(seen.some(item => item.name === '运营实施项(4).pdf' && item.readCount === 0));
    assert.ok(seen.every(item => !('reads' in item) && item.matchesQuery === false));
    const read = seen.find(item => item.name === '技术方案V2.TXT');
    assert.equal(read.readCount, 171); assert.deepEqual(read.readPages, [1, 2]); assert.equal(read.pageCount, 4); assert.equal(read.visualPending, true);
    const matched = await runtime.checkMaterials(ctx, { directory: '资料', query: '深层/技术方案', limit: 2 });
    assert.equal(matched.total, all.total); assert.equal(matched.matchCount, 1);
    assert.equal(matched.files[0].name, '技术方案V2.TXT'); assert.equal(matched.files[0].matchesQuery, true);
    await assert.rejects(runtime.checkMaterials(ctx, { directory: '..', query: '' }), error => error.code === 'INVALID_PATH');
  });
  await check('replacement character returns candidates, not reconstructed names', async () => {
    const result = await search('验收�报告');
    assert.equal(result.total, 2);
    assert.deepEqual(new Set(result.items.map(item => item.name)), new Set(['验收�报告.txt', '验收确认报告.txt']));
    for (const item of result.items) assert.ok((await readFile(join(workspace, item.path), 'utf8')).startsWith('synthetic:'));
    await assert.rejects(search('�…'), error => error.code === 'INVALID_INPUT');
  });
  await check('search does not recurse through external directory links', async () => {
    await writeFile(join(outside, '外部专有文件.txt'), 'outside');
    await symlink(outside, join(workspace, 'external-link'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal((await search('外部专有文件')).total, 0);
  });
  await check('invalid pagination fails rather than silently slicing candidates', async () => {
    for (const [offset, limit] of [[-1, 2], [0, 0], [0, 1001], [1.5, 2]]) {
      await assert.rejects(search('采购合同', '.', offset, limit), error => error.code === 'INVALID_INPUT');
    }
  });
} finally {
  await reader.dispose();
  await rm(workspace, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
}
console.log(`file-search-check: ${checks - failures} passed, ${failures} failed`);
if (failures) process.exitCode = 1;
