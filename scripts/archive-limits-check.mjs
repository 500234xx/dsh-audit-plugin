import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFile, writeFile, mkdtemp, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';

// Auxiliary source check. The same tests load release lib files after Windows build.
if (process.argv.includes('--source')) registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.js') && context.parentURL?.includes('/src/')) specifier = specifier.slice(0, -3) + '.ts';
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context);
    return { format: 'module', source: stripTypeScriptTypes(requireText(url), { mode: 'transform' }), shortCircuit: true };
  }
});
function requireText(url) { return readFileSync(new URL(url), 'utf8'); }
import { readFileSync, existsSync } from 'node:fs';
const { extractArchive } = await import(process.argv.includes('--source') ? '../src/io/archives.ts' : '../lib/io/archives.js');
const { run } = await import(process.argv.includes('--source') ? '../src/io/process.ts' : '../lib/io/process.js');
const dir = await mkdtemp(join(tmpdir(), 'audit-archive-limits-'));
try {
  const normal = new JSZip().file('中文/记录.txt', '真实原文').file('small.txt', 'abc');
  const goodBytes = await normal.generateAsync({ type: 'nodebuffer' });
  const good = join(dir, 'normal.zip'); await writeFile(good, goodBytes);
  const files = await extractArchive(good, join(dir, 'normal'), {});
  assert.equal(files.length, 2);
  assert.equal(await readFile(join(dir, 'normal', '中文', '记录.txt'), 'utf8'), '真实原文');
  const bytes = Buffer.from(goodBytes);
  // Two forged declared sizes exceed the existing 4GiB aggregate limit.
  // No giant buffer or disk fixture is created; preflight must precede decompression.
  let members = 0;
  for (let i = 0; i < bytes.length - 46; i++) {
    if (bytes.readUInt32LE(i) !== 0x02014b50) continue;
    const nameBytes = bytes.readUInt16LE(i + 28);
    const name = bytes.subarray(i + 46, i + 46 + nameBytes).toString();
    if (name.endsWith('/')) continue;
    bytes.writeUInt32LE(0x90000000, i + 24); members++;
  }
  assert.equal(members, 2);
  const bad = join(dir, 'large.zip'); await writeFile(bad, bytes);
  await assert.rejects(extractArchive(bad, join(dir, 'large'), {}), e => e.code === 'ARCHIVE_LIMIT', 'declared aggregate rejected before inflating a member');
  assert.deepEqual((await readdir(dir)).filter(x => x.startsWith('.unpack-')), []);
  assert.deepEqual(await readFile(good), goodBytes, 'original archive preserved');
  const producer=join(dir,'producer.mjs');
  await writeFile(producer,"import{writeFileSync}from'node:fs';if(process.argv[4])writeFileSync(process.argv[4],String(process.pid));process.stdout.write(Buffer.alloc(Number(process.argv[2]), 65)); if(process.argv[3]==='wait')setInterval(()=>{},1000);");
  await assert.rejects(run(process.execPath,[producer,'100'],{cwd:dir,maxOutputBytes:32}),e=>e.code==='PROCESS_OUTPUT_LIMIT','oversized listing cannot be silently accepted');
  const output=join(dir,'stream.bin');
  await assert.rejects(run(process.execPath,[producer,'100'],{cwd:dir,stdoutFile:output,maxOutputBytes:32}),e=>e.code==='PROCESS_OUTPUT_LIMIT','streamed member bytes are bounded before disk write');
  assert.ok((await readFile(output)).length<=32,'overflow chunk must not reach the destination');
  const exact=join(dir,'exact.bin');
  await run(process.execPath,[producer,'32'],{cwd:dir,stdoutFile:exact,maxOutputBytes:32});
  assert.equal((await readFile(exact)).length,32,'exact boundary remains a valid streamed member');
  const stopped=join(dir,'cancelled.bin'),pidFile=join(dir,'producer.pid'),controller=new AbortController();
  const pending=run(process.execPath,[producer,'8','wait',pidFile],{cwd:dir,stdoutFile:stopped,maxOutputBytes:100,signal:controller.signal});
  const deadline=Date.now()+5000;
  while(!existsSync(pidFile)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  controller.abort();
  await assert.rejects(pending,e=>e.code==='CANCELLED');
  assert.throws(()=>process.kill(Number(readFileSync(pidFile,'utf8')),0),e=>e.code==='ESRCH','cancellation must wait for the producer process to exit');
  await rm(stopped,{force:true});
  console.log(JSON.stringify({ checks: 12, failures: 0, sourceOnly: process.argv.includes('--source') }));
} finally { await rm(dir, { recursive: true, force: true }); }
