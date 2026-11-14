import { mkdir, readFile, writeFile, stat, rename, rm, mkdtemp, readdir } from 'node:fs/promises';
import { join, basename, extname, dirname } from 'node:path';
import JSZip from 'jszip';
import { createReadStream, createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { AuditError, inside, safeName } from '../core/util.js';
import { run, type RuntimePaths } from './process.js';
/** Archive bytes are originals. Extraction is idempotent and never overwrites the user's source files. */
export async function extractArchive(path: string, destination: string, runtime: RuntimePaths, signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted();
    const digest = await archiveDigest(path, signal);
    await mkdir(dirname(destination), { recursive: true });
    try {
        await stat(destination);
        let marker: { schemaVersion?: number; digest?: string } = {};
        try { marker = JSON.parse(await readFile(join(destination, archiveMarker), 'utf8')); } catch { /* unmarked old extracts cannot prove input identity */ }
        if (marker.schemaVersion !== 1 || marker.digest !== digest)
            throw new AuditError('ARCHIVE_DESTINATION_MISMATCH', '解压目录属于其他资料包或未记录原包摘要，请选择新的解压目录；原目录未修改', 409);
        return await allFiles(destination);
    }
    catch (e) {
        if (!(typeof e === 'object' && e && 'code' in e && e.code === 'ENOENT'))
            throw e;
    }
    const stage = await mkdtemp(join(dirname(destination), '.unpack-'));
    let total = 0;
    const names: string[] = [];
    try {
        if (extname(path).toLowerCase() === '.zip') {
            if ((await stat(path)).size > archiveBytesLimit) throw new AuditError('ARCHIVE_LIMIT', '资料包超过单次处理上限');
            const z = await JSZip.loadAsync(await readFile(path), { decodeFileName: bytes => { const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes, c => c.charCodeAt(0)); try {
                    return new TextDecoder('utf-8', { fatal: true }).decode(data);
                }
                catch {
                    return new TextDecoder('gb18030').decode(data);
                } } });
            const members = Object.values(z.files);
            if (members.length > archiveMembersLimit) throw new AuditError('ARCHIVE_LIMIT', '压缩包成员超过单次处理上限');
            // JSZip 3.10.1 retains central-directory sizes on loaded entries. This
            // pinned-version adapter is only a preflight: actual streamed bytes
            // remain bounded even when archive metadata is absent or dishonest.
            let declared = 0;
            for (const member of members) {
                const data = (member as unknown as { _data?: { uncompressedSize?: number } })._data;
                const rawSize = data?.uncompressedSize;
                // The pinned parser reads a 32-bit field with bitwise operators.
                // Restore its unsigned representation before aggregate checking.
                const size = rawSize !== undefined && rawSize < 0 && rawSize >= -0x80000000 ? rawSize + 0x100000000 : rawSize;
                if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) throw new AuditError('INVALID_ARCHIVE', '压缩包成员大小无效');
                declared += size ?? 0;
                if (declared > archiveBytesLimit) throw new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限');
            }
            for (const f of members) {
                signal?.throwIfAborted();
                const raw = (f as unknown as {
                    unsafeOriginalName?: string;
                }).unsafeOriginalName ?? f.name;
                const name = validateMember(raw);
                if (name === archiveMarker) throw new AuditError('INVALID_ARCHIVE_PATH', '资料包包含保留的解压摘要文件名');
                if (!name || name.startsWith('__MACOSX/') || basename(name).startsWith('._'))
                    continue;
                const to = inside(stage, name);
                if (f.dir) {
                    await mkdir(to, { recursive: true });
                    continue;
                }
                const unix = typeof f.unixPermissions === 'string' ? parseInt(f.unixPermissions, 8) : f.unixPermissions;
                if (unix && ((unix & 0o170000) === 0o120000))
                    throw new AuditError('ARCHIVE_LINK', '压缩包包含符号链接');
                await mkdir(dirname(to), { recursive: true });
                const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
                    total += chunk.length;
                    done(total > archiveBytesLimit ? new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限') : null, chunk);
                } });
                await pipeline(f.nodeStream(), meter, createWriteStream(to, { flags: 'wx' }), { signal });
                names.push(name);
            }
        }
        else if (extname(path).toLowerCase() === '.rar') {
            const list = await run(runtime.sevenZip, ['l', '-slt', '-ba', '-sccUTF-8', path], { cwd: stage, signal });
            let members = 0;
            const files:{name:string;member:string}[]=[];
            for (const block of list.split(/\r?\n\r?\n/)) {
                const member = /^Path = (.*)$/m.exec(block)?.[1];
                if (!member)
                    continue;
                if (++members > archiveMembersLimit) throw new AuditError('ARCHIVE_LIMIT', '压缩包成员超过单次处理上限');
                const name=validateMember(member);
                if (member.replace(/\\/g, '/') === archiveMarker) throw new AuditError('INVALID_ARCHIVE_PATH', '资料包包含保留的解压摘要文件名');
                const link = /^(?:Symbolic Link|Hard Link) = (.*)$/m.exec(block)?.[1]?.trim();
                if (link)
                    throw new AuditError('ARCHIVE_LINK', '压缩包包含链接');
                const directory=/^Folder = \+$/m.test(block);
                const size=/^Size = (\d+)$/m.exec(block)?.[1];
                if(!directory&&size===undefined)throw new AuditError('INVALID_ARCHIVE','资料包成员缺少有效大小');
                total += Number(size ?? 0);
                if (!Number.isSafeInteger(total) || total > archiveBytesLimit)
                    throw new AuditError('ARCHIVE_LIMIT', '解压数据过大');
                if(!directory&&name&&!name.startsWith('__MACOSX/')&&!basename(name).startsWith('._'))files.push({name,member});
            }
            let actual = 0;
            for (const {name,member} of files) {
                signal?.throwIfAborted();
                const file=inside(stage,name);await mkdir(dirname(file),{recursive:true});
                try{await run(runtime.sevenZip,['x','-so','-spd','-y','--',path,member],{cwd:stage,signal,stdoutFile:file,maxOutputBytes:archiveBytesLimit-actual});}
                catch(error){if(error instanceof AuditError&&error.code==='PROCESS_OUTPUT_LIMIT')throw new AuditError('ARCHIVE_LIMIT','解压数据超过单次处理上限');throw error;}
                actual += (await stat(file)).size;
                names.push(name);
            }
        }
        else
            throw new AuditError('FORMAT_UNSUPPORTED', '这里只接受ZIP或RAR资料包');
        if (await archiveDigest(path, signal) !== digest) throw new AuditError('SOURCE_CHANGED', '解压期间原包发生变化，请重新上传后再解压');
        await writeFile(join(stage, archiveMarker), JSON.stringify({ schemaVersion: 1, digest }), { flag: 'wx' });
        await rename(stage, destination);
    }
    catch (e) {
        await rm(stage, { recursive: true, force: true });
        throw e;
    }
    // Extract one requested archive at a time. Nested archives stay visible and can be
    // opened on demand; one bad nested file must not invalidate a successful outer unpack.
    return names.map(n => join(destination, n));
}
function validateMember(name: string): string {
    name = name.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').some(p => p === '..' || /[<>:"|?*\x00-\x1f]/.test(p) || (/[ .]$/.test(p))))
        throw new AuditError('INVALID_ARCHIVE_PATH', '资料包中含不适合Windows的路径：' + name);
    return name;
}
async function allFiles(root: string, top = true): Promise<string[]> { const out: string[] = []; for (const e of await readdir(root, { withFileTypes: true })) {
    if (top && e.name === archiveMarker) continue;
    const p = join(root, e.name);
    if (e.isSymbolicLink())
        throw new AuditError('ARCHIVE_LINK', '解包结果含链接');
    if (e.isDirectory())
        out.push(...await allFiles(p, false));
    else if (e.isFile())
        out.push(p);
} return out; }
const archiveMarker = '.dsh-audit-archive.json';
const archiveBytesLimit = 4 * 1024 ** 3;
const archiveMembersLimit = 40000;
async function archiveDigest(path: string, signal?: AbortSignal): Promise<string> {
    const digest = createHash('sha256'); for await (const chunk of createReadStream(path, { signal })) digest.update(chunk); return digest.digest('hex');
}
