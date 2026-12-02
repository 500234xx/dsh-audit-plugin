#!/usr/bin/env node
/**
 * 青衡设计系统前端门禁（ui-lint.mjs）：
 * 1. 禁止 Emoji 与装饰符号
 * 2. 禁止业务源码中硬编码十六进制色值与 rgb/rgba（tokens.css 等令牌定义文件除外）
 * 3. 禁止虚线边框（dashed）
 * 4. 禁止员工界面裸露禁用技术黑话与规格编号前缀
 * 5. 禁止引用未在 tools/tokens.css 注册的 var(--q-*) 幽灵样式令牌
 *
 * 用法：node tools/ui-lint.mjs <目录1> [目录2...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_CANDIDATES = [
  path.join(REPO_ROOT, 'tools/tokens.css'),
];
const DEFINED_Q_TOKENS = new Set();
for (const tp of TOKEN_CANDIDATES) {
  if (fs.existsSync(tp)) {
    const css = fs.readFileSync(tp, 'utf8');
    for (const m of css.matchAll(/(--q-[a-zA-Z0-9_-]+)\s*:/g)) {
      DEFINED_Q_TOKENS.add(m[1]);
    }
  }
}

const EXEMPT_COLOR_FILES = new Set(['tokens.css', 'generatedStyles.js', 'qingheng.css', 'utils.js', 'chartTheme.js']);
const SCAN_EXTS = new Set(['.js', '.jsx', '.mjs', '.ts', '.tsx', '.css', '.html']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'dist', 'lib', 'vendor', '__pycache__']);

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2705}\u{2728}\u{2726}\u2713\u2715\u2717\u2605\u2606]/gu;
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g;
const RGB_COLOR_RE = /\brgba?\s*\(/g;
const DASHED_RE = /\bdashed\b/g;
const FORBIDDEN_TERMS = [
  'System Prompt',
  'Streamable-HTTP',
  '无头浏览器',
  '无头引擎',
  '0 秒热组装',
  '0秒热组装',
  '幂等导入',
  '【1.1',
  '【1.2',
  '【2.1',
  '【2.2',
  '【2.3',
];

function stripComments(text, ext) {
  if (ext === '.html') return text.replace(/<!--[\s\S]*?-->/g, '');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function collectFiles(targetPath, out = []) {
  if (!fs.existsSync(targetPath)) return out;
  const st = fs.statSync(targetPath);
  if (st.isFile()) {
    if (SCAN_EXTS.has(path.extname(targetPath))) out.push(targetPath);
    return out;
  }
  for (const ent of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    collectFiles(path.join(targetPath, ent.name), out);
  }
  return out;
}

const targets = process.argv.slice(2);
if (!targets.length) {
  console.error('Usage: node tools/ui-lint.mjs <path1> [path2...]');
  process.exit(2);
}

const files = [];
for (const t of targets) collectFiles(path.resolve(t), files);

const errors = [];
for (const file of files) {
  const base = path.basename(file);
  if (base === 'generatedStyles.js' || base === 'qingheng.css') continue;
  const ext = path.extname(file);
  const raw = fs.readFileSync(file, 'utf8');
  const code = stripComments(raw, ext);

  const emojiMatches = [...code.matchAll(EMOJI_RE)];
  if (emojiMatches.length > 0) {
    const sample = [...new Set(emojiMatches.map((m) => m[0]))].slice(0, 6).join(' ');
    errors.push(`${file}: 检测到禁止的 Emoji/装饰符 (${emojiMatches.length} 处): ${sample}`);
  }

  if (!EXEMPT_COLOR_FILES.has(base)) {
    const noAnchors = code.replace(/(?:href|to|querySelector|getElementById)\s*(?:=|\()\s*['"`]#[a-zA-Z0-9_-]+['"`]/g, '');
    const hexes = [...noAnchors.matchAll(HEX_COLOR_RE)].map((m) => m[0]);
    const rgbs = [...noAnchors.matchAll(RGB_COLOR_RE)].map((m) => m[0]);
    if (hexes.length > 0 || rgbs.length > 0) {
      const sample = [...new Set([...hexes, ...rgbs])].slice(0, 6).join(', ');
      errors.push(`${file}: 检测到非令牌硬编码颜色 (${hexes.length + rgbs.length} 处): ${sample}`);
    }
  }

  if (DASHED_RE.test(code)) {
    errors.push(`${file}: 检测到禁止的虚线样式 (dashed)`);
  }

  for (const term of FORBIDDEN_TERMS) {
    if (code.includes(term)) {
      errors.push(`${file}: 检测到禁用技术黑话/规格前缀 "${term}"`);
    }
  }

  if (DEFINED_Q_TOKENS.size > 0 && base !== 'tokens.css') {
    const unknownTokens = new Set();
    for (const m of code.matchAll(/var\(\s*(--q-[a-zA-Z0-9_-]+)/g)) {
      if (!DEFINED_Q_TOKENS.has(m[1])) unknownTokens.add(m[1]);
    }
    if (unknownTokens.size > 0) {
      errors.push(`${file}: 引用了未在 tokens.css 定义的令牌: ${[...unknownTokens].join(', ')}`);
    }
  }
}

if (errors.length > 0) {
  console.error(`[ui-lint] FAILED (${errors.length} violations across ${files.length} files):`);
  for (const e of errors.slice(0, 40)) console.error('  -', e);
  if (errors.length > 40) console.error(`  ... and ${errors.length - 40} more`);
  process.exit(1);
}

console.log(`[ui-lint] PASSED (${files.length} files clean, 0 violations)`);
