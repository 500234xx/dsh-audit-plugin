import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { readFile, writeFile, mkdtemp, mkdir, rm, readdir, symlink, utimes } from 'node:fs/promises';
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
const { extractArchive } = await import(process.argv.includes('--source') ? '../src/io/archives.ts' : '../lib/io/archives.js');
const { run } = await import(process.argv.includes('--source') ? '../src/io/process.ts' : '../lib/io/process.js');
const { sweepStaleAuditTempDirs } = await import(process.argv.includes('--source') ? '../src/io/reader.ts' : '../lib/io/reader.js');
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

  // P1-7: Streaming large-ZIP extraction via CLI (when size > DSH_AUDIT_JSZIP_MAX_BYTES) + .7z + .tar.gz/.tgz + symlink rejection
  const sevenZipCandidates = ['/usr/bin/7z', '/usr/bin/7zz', '/usr/local/bin/7z', '/opt/homebrew/bin/7z', '/opt/homebrew/bin/7zz'];
  const sevenZipBin = sevenZipCandidates.find(p => existsSync(p));
  if (sevenZipBin) {
    const prevMax = process.env.DSH_AUDIT_JSZIP_MAX_BYTES;
    process.env.DSH_AUDIT_JSZIP_MAX_BYTES = '1';
    try {
      const streamed = await extractArchive(good, join(dir, 'streamed-zip'), { sevenZip: sevenZipBin });
      assert.equal(streamed.length, 2);
      assert.equal(await readFile(join(dir, 'streamed-zip', '中文', '记录.txt'), 'utf8'), '真实原文');
    } finally {
      if (prevMax === undefined) delete process.env.DSH_AUDIT_JSZIP_MAX_BYTES;
      else process.env.DSH_AUDIT_JSZIP_MAX_BYTES = prevMax;
    }
    const src7z = join(dir, 'src7z');
    await mkdir(join(src7z, '子目录'), { recursive: true });
    await writeFile(join(src7z, '子目录', '审计说明.txt'), '7z原文');
    const arc7z = join(dir, 'pack.7z');
    execFileSync(sevenZipBin, ['a', arc7z, '子目录'], { cwd: src7z, stdio: 'pipe' });
    const out7z = await extractArchive(arc7z, join(dir, 'out7z'), { sevenZip: sevenZipBin });
    assert.equal(out7z.length, 1);
    assert.equal(await readFile(join(dir, 'out7z', '子目录', '审计说明.txt'), 'utf8'), '7z原文');

    const linkSrc = join(dir, 'linksrc');
    await mkdir(linkSrc, { recursive: true });
    await symlink(good, join(linkSrc, 'evil-link'));
    const bad7z = join(dir, 'bad-link.7z');
    execFileSync(sevenZipBin, ['a', '-snl', bad7z, 'linksrc'], { cwd: dir, stdio: 'pipe' });
    await assert.rejects(extractArchive(bad7z, join(dir, 'bad7z-out'), { sevenZip: sevenZipBin }), e => e.code === 'ARCHIVE_LINK');
  }

  const tarBin = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : ['/usr/bin/tar', '/bin/tar', '/usr/local/bin/tar'].find(p => existsSync(p));
  if (tarBin) {
    const tarSrc = join(dir, 'tarsrc');
    await mkdir(join(tarSrc, '合同分册'), { recursive: true });
    await writeFile(join(tarSrc, '合同分册', '正文.txt'), 'tar原文');
    const tgzPath = join(dir, 'bundle.tar.gz');
    execFileSync(tarBin, ['-czf', tgzPath, '-C', tarSrc, '合同分册'], { stdio: 'pipe', env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const outTgz = await extractArchive(tgzPath, join(dir, 'out-tgz'), {});
    assert.equal(outTgz.length, 1);
    assert.equal(await readFile(join(dir, 'out-tgz', '合同分册', '正文.txt'), 'utf8'), 'tar原文');

    const linkTarSrc = join(dir, 'link-tar-src');
    await mkdir(linkTarSrc, { recursive: true });
    await symlink(good, join(linkTarSrc, 'escape.txt'));
    const badTgz = join(dir, 'bad-link.tgz');
    execFileSync(tarBin, ['-czf', badTgz, '-C', linkTarSrc, 'escape.txt'], { stdio: 'pipe', env: { ...process.env, COPYFILE_DISABLE: '1' } });
    await assert.rejects(extractArchive(badTgz, join(dir, 'bad-tgz-out'), {}), e => e.code === 'ARCHIVE_LINK');
  }

  // P1-8: Stale .audit-temp-* sweeper removes >24h dirs while preserving fresh, current-PID, and normal dirs
  const sweepWs = join(dir, 'sweep-ws');
  const staleTop = join(sweepWs, '.audit-temp-999991');
  const freshTop = join(sweepWs, '.audit-temp-999992');
  const selfPidTop = join(sweepWs, `.audit-temp-${process.pid}`);
  const nestedRun = join(sweepWs, '项目审计专员', '审计资料', 'run-01');
  const staleNested = join(nestedRun, '.audit-temp-999993');
  const normalDir = join(sweepWs, '正常业务目录');
  for (const d of [staleTop, freshTop, selfPidTop, staleNested, normalDir]) {
    await mkdir(d, { recursive: true });
    await writeFile(join(d, 'page.png'), 'x');
  }
  const oldDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const d of [staleTop, selfPidTop, staleNested]) {
    await utimes(join(d, 'page.png'), oldDate, oldDate);
    await utimes(d, oldDate, oldDate);
  }
  const swept = await sweepStaleAuditTempDirs([sweepWs]);
  assert.equal(swept.errors.length, 0);
  assert.equal(swept.removed.length, 2, 'Sweeps both stale top-level and stale nested .audit-temp-* dirs');
  assert.equal(existsSync(staleTop), false);
  assert.equal(existsSync(staleNested), false);
  assert.equal(existsSync(freshTop), true, 'Fresh .audit-temp-* dir (<24h) is preserved');
  assert.equal(existsSync(selfPidTop), true, 'Active process PID .audit-temp-* dir is preserved');
  assert.equal(existsSync(normalDir), true, 'Normal user directories are never touched');

  console.log(JSON.stringify({ checks: 18, failures: 0, sourceOnly: process.argv.includes('--source') }));
} finally { await rm(dir, { recursive: true, force: true }); }
