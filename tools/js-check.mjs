#!/usr/bin/env node
/**
 * 项目全过程智能审计 JS/TS 静态语义与 Cordis 宿主契约门禁（js-check.mjs）：
 * 1. 调用 scripts/check-source-syntax.mjs 扫描全部 .js / .mjs 模块语法
 * 2. 调用 oxlint（含 JS/MJS -> TS 同作用域同步 TDZ 镜像）扫描 src / scripts / tools
 *    （拦截 no-undef 未定义标识符、同步 TDZ 声明前引用、React Hooks 违规与重复键）
 * 3. 核验 src/plugin.ts 静态 Cordis inject 声明完备性
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OXLINT_CONFIG = path.join(REPO_ROOT, '.oxlintrc.json');
const SCAN_ROOTS = ['src', 'scripts', 'tools'];
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'dist', 'lib', 'runtime', 'target', '__pycache__']);

function resolveOxlintBin() {
  const home = os.homedir();
  const candidates = [
    process.env.OXLINT_BIN,
    path.join(home, '.cache', 'dsh-oxlint', 'node_modules', '.bin', 'oxlint'),
    path.join(REPO_ROOT, 'node_modules', '.bin', 'oxlint'),
  ].filter(Boolean);
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  const whichRes = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['oxlint'], { encoding: 'utf8' });
  if (whichRes.status === 0 && whichRes.stdout.trim()) {
    return whichRes.stdout.trim().split(/\r?\n/)[0];
  }
  return null;
}

function runOxlintWithTdzMirror(oxlintBin) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-oxlint-'));
  try {
    fs.copyFileSync(OXLINT_CONFIG, path.join(tmpDir, '.oxlintrc.json'));
    const mirrorDir = (relDir) => {
      const absDir = path.join(REPO_ROOT, relDir);
      if (!fs.existsSync(absDir)) return;
      for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(ent.name)) continue;
        const childRel = path.join(relDir, ent.name);
        if (ent.isDirectory()) {
          mirrorDir(childRel);
        } else if (ent.isFile()) {
          const ext = path.extname(ent.name);
          if (!['.js', '.jsx', '.mjs', '.ts', '.tsx'].includes(ext)) continue;
          const mappedExt = ext === '.jsx' || ext === '.tsx' ? '.tsx' : '.ts';
          const dest = path.join(tmpDir, childRel.slice(0, -ext.length) + mappedExt);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(path.join(REPO_ROOT, childRel), dest);
        }
      }
    };
    for (const rel of SCAN_ROOTS) mirrorDir(rel);
    return spawnSync(oxlintBin, ['-c', '.oxlintrc.json', '.'], { cwd: tmpDir, encoding: 'utf8' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const strict = process.argv.includes('--strict');

const synRes = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'check-source-syntax.mjs')], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
});
if (synRes.status !== 0) {
  console.error(`[js-check] Node 语法检查失败:\n${synRes.stderr || synRes.stdout}`);
  process.exit(1);
}

const oxlintBin = resolveOxlintBin();
let oxNote = 'oxlint skipped (non-strict)';
if (!oxlintBin) {
  if (strict) {
    console.error('[js-check] 未找到 oxlint（请执行 npm install --prefix ~/.cache/dsh-oxlint --no-save oxlint@1.51.0）');
    process.exit(1);
  }
} else {
  const oxRes = runOxlintWithTdzMirror(oxlintBin);
  if (oxRes.status !== 0) {
    console.error(`[js-check] JS/TS 语义门禁未通过:\n${oxRes.stdout}\n${oxRes.stderr}`);
    process.exit(1);
  }
  oxNote = 'oxlint AST+TDZ clean';
}

const pluginSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'plugin.ts'), 'utf8');
const injectMatch = pluginSrc.match(/static\s+inject\s*=\s*\[([^\]]+)\]/);
if (!injectMatch || !/export\s+const\s+inject\s*=/.test(pluginSrc)) {
  console.error('[js-check] src/plugin.ts 缺少 Cordis inject 静态声明导出');
  process.exit(1);
}
const declaredInject = new Set(
  [...injectMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]),
);
const cordisCore = new Set([
  'get', 'set', 'effect', 'on', 'once', 'emit', 'serial', 'parallel', 'bail',
  'inject', 'logger', 'scope', 'dispose', 'plugin', 'provide', 'mixin', 'root', 'state', 'events',
]);
for (const m of pluginSrc.matchAll(/\bthis\.ctx\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
  const prop = m[1];
  if (!cordisCore.has(prop) && !declaredInject.has(prop)) {
    console.error(`[js-check] src/plugin.ts 访问了 ctx.${prop} 但未在 AuditDesktop.inject 中声明 "${prop}"`);
    process.exit(1);
  }
}

console.log(`[js-check] PASSED (${synRes.stdout.trim()}, ${oxNote}, Cordis inject contract ok)`);
