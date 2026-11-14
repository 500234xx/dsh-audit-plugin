import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks, createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const sourceRoot = resolve(process.env.AUDIT_QA_SOURCE_ROOT || fileURLToPath(new URL('..', import.meta.url)));
const anchor = process.env.AUDIT_QA_INSTALL_ANCHOR;
const installed = createRequire(anchor ? resolve(anchor) : join(sourceRoot, 'package.json'));
// Resolve before installing hooks: newer Node CJS resolution also invokes resolve hooks.
const dependencyPaths = new Map(['pdfjs-dist/package.json', 'pdfjs-dist/legacy/build/pdf.mjs',
  '@napi-rs/canvas', '@xmldom/xmldom', 'jszip'].map(name => [name, installed.resolve(name)]));
const packagePath = dependencyPaths.get('pdfjs-dist/package.json');
registerHooks({ resolve(specifier, context, next) {
  if (specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
    const target = fileURLToPath(new URL(specifier, context.parentURL)).replace(/\.js$/, '.ts');
    if (existsSync(target)) return next(pathToFileURL(target).href, context);
  }
  if (anchor && dependencyPaths.has(specifier))
    return next(pathToFileURL(dependencyPaths.get(specifier)).href, context);
  return next(specifier, context);
} });
const product = await import(pathToFileURL(resolve(process.env.AUDIT_QA_READER_ENTRY || join(sourceRoot, 'src/io/reader.ts'))).href);
const manifest = JSON.parse(await readFile(packagePath, 'utf8'));
assert.equal(manifest.version, '6.2.108', 'Run against the exact delivered PDF.js version');

function standardFontPdf() {
  const content = 'BT /F1 38 Tf 18 38 Td (AUDIT 123) Tj ET\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`];
  let raw = '%PDF-1.4\n'; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(raw)); raw += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(raw);
  raw += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  raw += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  raw += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(raw);
}

test('Node PDF.js renders nonembedded Helvetica glyphs without asset warnings and preserves original bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audit-pdf-assets-'));
  const reader = new product.DocumentReader({});
  const bytes = standardFontPdf(), path = join(root, 'standard Helvetica.pdf');
  await writeFile(path, bytes);
  const warnings = [], oldLog = console.log, oldWarn = console.warn;
  console.log = (...values) => { warnings.push(values.map(String).join(' ')); };
  console.warn = (...values) => { warnings.push(values.map(String).join(' ')); };
  try {
    const text = await reader.read(root, 'standard Helvetica.pdf', { mode: 'text', page: 1 });
    assert.match(text.text, /AUDIT 123/u);
    const rendered = await reader.read(root, 'standard Helvetica.pdf', { mode: 'image', page: 1 });
    const canvas = await import(pathToFileURL(dependencyPaths.get('@napi-rs/canvas')).href);
    const image = await canvas.loadImage(await readFile(rendered.imagePath));
    const target = canvas.createCanvas(image.width, image.height), ctx = target.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, image.width, image.height).data;
    let dark = 0, minX = image.width, maxX = 0, minY = image.height, maxY = 0;
    const columns = new Set();
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      if (data[i + 3] > 200 && data[i] < 100 && data[i + 1] < 100 && data[i + 2] < 100) {
        dark++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); columns.add(x);
      }
    }
    assert.ok(dark > 1000 && maxX - minX > 200 && maxY - minY > 40, `Expected readable glyph pixels; got ${dark} dark pixels, bbox ${maxX-minX}x${maxY-minY}`);
    let groups = 0, previous = -2;
    for (const x of [...columns].sort((a,b) => a-b)) { if (x > previous + 1) groups++; previous = x; }
    assert.ok(groups >= 7, `Expected distinct glyph regions, got ${groups}`);
    assert.deepEqual(warnings.filter(value => /Unable to load|font data|CMap|wasm|standardFont/iu.test(value)), [], 'No PDF asset read warning permitted');
  } finally {
    console.log = oldLog; console.warn = oldWarn;
    assert.deepEqual(await readFile(path), bytes, 'Original PDF must remain byte-for-byte unchanged');
    await reader.dispose(); await rm(root, { recursive: true, force: true });
  }
});

test('all Node PDF assets are decoded native directories with trailing separators, including spaces and Unicode', async () => {
  assert.equal(typeof product.pdfAssetPaths, 'function');
  const root = await mkdtemp(join(tmpdir(), 'audit PDF 资料 '));
  try {
    const paths = product.pdfAssetPaths(pathToFileURL(join(root, 'package.json')).href);
    const directory = name => join(root, name).replace(/\\/g, '/') + '/';
    assert.deepEqual(paths, { standardFontDataUrl: directory('standard_fonts'),
      cMapUrl: directory('cmaps'), wasmUrl: directory('wasm') });
    for (const value of Object.values(paths)) { assert.ok(value.endsWith('/')); assert.ok(!value.includes('\\')); assert.ok(!value.startsWith('file:')); assert.ok(!value.includes('%20')); }
    const actual = product.pdfAssetPaths(pathToFileURL(packagePath).href);
    for (const [key, file] of [['standardFontDataUrl', 'LiberationSans-Regular.ttf'], ['cMapUrl', 'Adobe-GB1-UCS2.bcmap'], ['wasmUrl', 'openjpeg.wasm']])
      assert.ok((await readFile(actual[key] + file)).length > 0, `Actual bundled asset must be readable: ${file}`);
  } finally { await rm(root, { recursive: true, force: true }); }
});
