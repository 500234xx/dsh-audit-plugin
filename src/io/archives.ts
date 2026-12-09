import { mkdir, readFile, writeFile, stat, lstat, rename, rm, mkdtemp, readdir } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { join, basename, relative, dirname } from 'node:path';
import JSZip from 'jszip';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { AuditError, inside } from '../core/util.js';
import { run, type RuntimePaths } from './process.js';

export type ArchiveKind = 'zip' | 'rar' | '7z' | 'tar.gz';

export function detectArchiveKind(filePath: string): ArchiveKind | null {
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.zip')) return 'zip';
    if (lower.endsWith('.rar')) return 'rar';
    if (lower.endsWith('.7z')) return '7z';
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tar.gz';
    return null;
}

const archiveMarker = '.dsh-audit-archive.json';
const archiveBytesLimit = 4 * 1024 ** 3;
const archiveMembersLimit = 40000;
const DEFAULT_JSZIP_MAX_BYTES = 50 * 1024 ** 2; // 50 MiB

function jszipMaxBytes(): number {
    const raw = (process.env.DSH_AUDIT_JSZIP_MAX_BYTES || '').trim();
    if (!raw) return DEFAULT_JSZIP_MAX_BYTES;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_JSZIP_MAX_BYTES;
}

function firstExisting(candidates: readonly (string | undefined)[]): string | null {
    for (const candidate of candidates) {
        const clean = (candidate || '').trim();
        if (clean && existsSync(clean)) return clean;
    }
    return null;
}

function resolveSevenZipBinary(runtime?: Partial<RuntimePaths>): string | null {
    const unixCandidates = process.platform === 'win32'
        ? []
        : ['/usr/bin/7z', '/usr/bin/7zz', '/usr/local/bin/7z', '/opt/homebrew/bin/7z', '/opt/homebrew/bin/7zz'];
    return firstExisting([runtime?.sevenZip, process.env.DSH_SEVENZIP_BIN, ...unixCandidates]);
}

function resolveUnzipBinary(): string | null {
    const unixCandidates = process.platform === 'win32'
        ? []
        : ['/usr/bin/unzip', '/bin/unzip', '/usr/local/bin/unzip'];
    return firstExisting([process.env.DSH_UNZIP_BIN, ...unixCandidates]);
}

function resolveTarBinary(): string | null {
    const osCandidates = process.platform === 'win32'
        ? ['C:/Windows/System32/tar.exe']
        : ['/usr/bin/tar', '/bin/tar', '/usr/local/bin/tar'];
    return firstExisting([process.env.DSH_TAR_BIN, ...osCandidates]);
}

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
    const kind = detectArchiveKind(path);
    if (!kind) {
        throw new AuditError('FORMAT_UNSUPPORTED', '这里只接受ZIP、RAR、7Z或TAR.GZ/TGZ资料包');
    }
    const archiveSize = (await stat(path)).size;
    if (archiveSize > archiveBytesLimit) {
        throw new AuditError('ARCHIVE_LIMIT', '资料包超过单次处理上限');
    }
    const stage = await mkdtemp(join(dirname(destination), '.unpack-'));
    let names: string[] = [];
    try {
        if (kind === 'zip') {
            if (archiveSize > jszipMaxBytes()) {
                // Large ZIPs (>50 MiB by default): stream via CLI instead of buffering entire archive in V8 heap.
                const sevenZipBin = resolveSevenZipBinary(runtime);
                if (sevenZipBin) {
                    names = await extractViaSevenZip(sevenZipBin, path, stage, signal);
                } else {
                    const unzipBin = resolveUnzipBinary();
                    if (unzipBin) {
                        names = await extractZipViaUnzip(unzipBin, path, stage, signal);
                    } else {
                        throw new AuditError(
                            'BUNDLED_COMPONENT_MISSING',
                            '大型ZIP资料包需要本地7z或unzip组件流式解包以避免内存溢出，当前环境缺少该组件',
                            503,
                        );
                    }
                }
            } else {
                names = await extractZipViaJsZip(path, stage, signal);
            }
        } else if (kind === 'rar' || kind === '7z') {
            const sevenZipBin = resolveSevenZipBinary(runtime) ?? runtime?.sevenZip;
            if (!sevenZipBin) {
                throw new AuditError('BUNDLED_COMPONENT_MISSING', `当前环境缺少7z组件，无法解包${kind.toUpperCase()}资料包`, 503);
            }
            names = await extractViaSevenZip(sevenZipBin, path, stage, signal);
        } else if (kind === 'tar.gz') {
            const tarBin = resolveTarBinary();
            if (!tarBin) {
                throw new AuditError('BUNDLED_COMPONENT_MISSING', '当前环境缺少tar组件，无法解包TAR.GZ/TGZ资料包', 503);
            }
            names = await extractTarGzViaTar(tarBin, path, stage, signal);
        }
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

async function extractZipViaJsZip(path: string, stage: string, signal?: AbortSignal): Promise<string[]> {
    let total = 0;
    const names: string[] = [];
    const z = await JSZip.loadAsync(await readFile(path), {
        decodeFileName: bytes => {
            const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes, c => c.charCodeAt(0));
            try {
                return new TextDecoder('utf-8', { fatal: true }).decode(data);
            } catch {
                return new TextDecoder('gb18030').decode(data);
            }
        },
    });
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
        const raw = (f as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? f.name;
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
        const meter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                total += chunk.length;
                done(total > archiveBytesLimit ? new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限') : null, chunk);
            },
        });
        await pipeline(f.nodeStream(), meter, createWriteStream(to, { flags: 'wx' }), { signal });
        names.push(name);
    }
    return names;
}

async function extractViaSevenZip(sevenZipBin: string, path: string, stage: string, signal?: AbortSignal): Promise<string[]> {
    const list = await run(sevenZipBin, ['l', '-slt', '-ba', '-sccUTF-8', path], { cwd: stage, signal, maxOutputBytes: 64 * 1024 * 1024 });
    let members = 0;
    let total = 0;
    const files: { name: string; member: string }[] = [];
    for (const block of list.split(/\r?\n\r?\n/)) {
        const member = /^Path = (.*)$/m.exec(block)?.[1];
        if (!member) continue;
        if (++members > archiveMembersLimit) throw new AuditError('ARCHIVE_LIMIT', '压缩包成员超过单次处理上限');
        const name = validateMember(member);
        if (member.replace(/\\/g, '/') === archiveMarker || name === archiveMarker) {
            throw new AuditError('INVALID_ARCHIVE_PATH', '资料包包含保留的解压摘要文件名');
        }
        const link = /^(?:Symbolic Link|Hard Link) = (.*)$/m.exec(block)?.[1]?.trim();
        const attrs = /^Attributes = (.*)$/m.exec(block)?.[1]?.trim() ?? '';
        const modeAttr = /^Mode = (.*)$/m.exec(block)?.[1]?.trim() ?? '';
        const winFlags = attrs.split(/\s+/)[0] ?? '';
        if (link || /(?:^|\s)l[rwx-]{9}/i.test(attrs) || /^l/.test(modeAttr) || /^[A-Z_]*L/i.test(winFlags)) {
            throw new AuditError('ARCHIVE_LINK', '压缩包包含链接');
        }
        const directory = /^Folder = \+$/m.test(block) || /^[A-Z_]*D/i.test(winFlags);
        const size = /^Size = (\d+)$/m.exec(block)?.[1];
        if (!directory && size === undefined) throw new AuditError('INVALID_ARCHIVE', '资料包成员缺少有效大小');
        total += Number(size ?? 0);
        if (!Number.isSafeInteger(total) || total > archiveBytesLimit) {
            throw new AuditError('ARCHIVE_LIMIT', '解压数据过大');
        }
        if (!directory && name && !name.startsWith('__MACOSX/') && !basename(name).startsWith('._')) {
            files.push({ name, member });
        }
    }
    // Small archives: stream member-by-member with strict per-byte stdout metering.
    // Large multi-file archives (>50 files, e.g. solid .7z or big .zip): single-pass extract after full preflight + post-verify.
    if (files.length <= 50) {
        const names: string[] = [];
        let actual = 0;
        for (const { name, member } of files) {
            signal?.throwIfAborted();
            const file = inside(stage, name);
            await mkdir(dirname(file), { recursive: true });
            try {
                await run(sevenZipBin, ['x', '-so', '-spd', '-y', '--', path, member], {
                    cwd: stage,
                    signal,
                    stdoutFile: file,
                    maxOutputBytes: archiveBytesLimit - actual,
                });
            } catch (error) {
                if (error instanceof AuditError && error.code === 'PROCESS_OUTPUT_LIMIT') {
                    throw new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限');
                }
                throw error;
            }
            actual += (await stat(file)).size;
            names.push(name);
        }
        return names;
    }
    await run(sevenZipBin, ['x', '-spd', '-y', `-o${stage}`, '--', path], { cwd: stage, signal, maxOutputBytes: 32 * 1024 * 1024 });
    return finalizeExtractedStage(stage);
}

async function extractZipViaUnzip(unzipBin: string, path: string, stage: string, signal?: AbortSignal): Promise<string[]> {
    const listing = await run(unzipBin, ['-Z', '-T', path], { cwd: stage, signal, maxOutputBytes: 64 * 1024 * 1024 });
    let members = 0;
    let total = 0;
    const files: { name: string; member: string }[] = [];
    for (const rawLine of listing.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const m = /^([ld-][^\s]+)\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\d{8}\.\d{6}\s+(.+)$/.exec(line);
        if (!m) continue;
        const perms = m[1]!;
        const size = Number(m[2]!);
        const member = m[3]!;
        if (++members > archiveMembersLimit) throw new AuditError('ARCHIVE_LIMIT', '压缩包成员超过单次处理上限');
        if (perms.startsWith('l')) throw new AuditError('ARCHIVE_LINK', '压缩包包含符号链接');
        const isDir = perms.startsWith('d') || member.endsWith('/');
        const name = validateMember(member.replace(/\/+$/, ''));
        if (name === archiveMarker) throw new AuditError('INVALID_ARCHIVE_PATH', '资料包包含保留的解压摘要文件名');
        if (!Number.isSafeInteger(size) || size < 0) throw new AuditError('INVALID_ARCHIVE', '压缩包成员大小无效');
        total += size;
        if (!Number.isSafeInteger(total) || total > archiveBytesLimit) {
            throw new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限');
        }
        if (!isDir && name && !name.startsWith('__MACOSX/') && !basename(name).startsWith('._')) {
            files.push({ name, member });
        }
    }
    const names: string[] = [];
    let actual = 0;
    for (const { name, member } of files) {
        signal?.throwIfAborted();
        const file = inside(stage, name);
        await mkdir(dirname(file), { recursive: true });
        try {
            await run(unzipBin, ['-p', '--', path, member], {
                cwd: stage,
                signal,
                stdoutFile: file,
                maxOutputBytes: archiveBytesLimit - actual,
            });
        } catch (error) {
            if (error instanceof AuditError && error.code === 'PROCESS_OUTPUT_LIMIT') {
                throw new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限');
            }
            throw error;
        }
        actual += (await stat(file)).size;
        names.push(name);
    }
    return names;
}

function normalizeTarMemberPath(raw: string): string {
    let cleaned = raw.replace(/\\/g, '/');
    while (cleaned.startsWith('./')) cleaned = cleaned.slice(2);
    cleaned = cleaned.replace(/\/+$/, '');
    if (cleaned === '.' || cleaned === '') return '';
    return validateMember(cleaned);
}

async function extractTarGzViaTar(tarBin: string, path: string, stage: string, signal?: AbortSignal): Promise<string[]> {
    const verboseList = await run(tarBin, ['-tzvf', path], { cwd: stage, signal, maxOutputBytes: 64 * 1024 * 1024 });
    let members = 0;
    let declaredTotal = 0;
    for (const rawLine of verboseList.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (++members > archiveMembersLimit) throw new AuditError('ARCHIVE_LIMIT', '压缩包成员超过单次处理上限');
        const kindChar = line[0];
        if (kindChar === 'l' || kindChar === 'h') {
            throw new AuditError('ARCHIVE_LINK', '压缩包包含符号链接或硬链接');
        }
        if (kindChar === 'c' || kindChar === 'b' || kindChar === 'p' || kindChar === 's') {
            throw new AuditError('INVALID_ARCHIVE', '压缩包包含不支持的特殊文件类型');
        }
        if (kindChar === 'd') continue;
        if (kindChar !== '-') throw new AuditError('INVALID_ARCHIVE', '压缩包成员类型无效');
        const gnuMatch = /^-\S+\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+/.exec(line);
        const bsdMatch = /^-\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+/.exec(line);
        const sizeStr = gnuMatch?.[1] ?? bsdMatch?.[1];
        if (sizeStr === undefined) throw new AuditError('INVALID_ARCHIVE', '压缩包成员缺少有效大小');
        const size = Number(sizeStr);
        if (!Number.isSafeInteger(size) || size < 0) throw new AuditError('INVALID_ARCHIVE', '压缩包成员大小无效');
        declaredTotal += size;
        if (!Number.isSafeInteger(declaredTotal) || declaredTotal > archiveBytesLimit) {
            throw new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限');
        }
    }

    const plainList = await run(tarBin, ['-tzf', path], { cwd: stage, signal, maxOutputBytes: 64 * 1024 * 1024 });
    let pathCount = 0;
    for (const rawLine of plainList.split(/\r?\n/)) {
        if (!rawLine) continue;
        if (++pathCount > archiveMembersLimit) throw new AuditError('ARCHIVE_LIMIT', '压缩包成员超过单次处理上限');
        const cleaned = normalizeTarMemberPath(rawLine);
        if (cleaned === archiveMarker) {
            throw new AuditError('INVALID_ARCHIVE_PATH', '资料包包含保留的解压摘要文件名');
        }
        if (cleaned) inside(stage, cleaned);
    }

    await run(tarBin, ['-xzf', path, '-C', stage], { cwd: stage, signal, maxOutputBytes: 16 * 1024 * 1024 });
    return finalizeExtractedStage(stage);
}

async function finalizeExtractedStage(stage: string): Promise<string[]> {
    const names: string[] = [];
    let actualTotal = 0;
    const walk = async (dir: string, top: boolean): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.name === '__MACOSX' || entry.name.startsWith('._')) {
                await rm(full, { recursive: true, force: true });
                continue;
            }
            const info = await lstat(full);
            if (info.isSymbolicLink()) {
                throw new AuditError('ARCHIVE_LINK', '解包结果含符号链接');
            }
            if (top && entry.name === archiveMarker) {
                throw new AuditError('INVALID_ARCHIVE_PATH', '资料包包含保留的解压摘要文件名');
            }
            inside(stage, full);
            if (info.isDirectory()) {
                await walk(full, false);
            } else if (info.isFile()) {
                actualTotal += info.size;
                if (actualTotal > archiveBytesLimit) {
                    throw new AuditError('ARCHIVE_LIMIT', '解压数据超过单次处理上限');
                }
                const rel = relative(stage, full).replace(/\\/g, '/');
                validateMember(rel);
                names.push(rel);
            }
        }
    };
    await walk(stage, true);
    return names;
}

function validateMember(name: string): string {
    name = name.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').some(p => p === '..' || /[<>:"|?*\x00-\x1f]/.test(p) || (/[ .]$/.test(p))))
        throw new AuditError('INVALID_ARCHIVE_PATH', '资料包中含不适合Windows的路径：' + name);
    return name;
}

async function allFiles(root: string, top = true): Promise<string[]> {
    const out: string[] = [];
    for (const e of await readdir(root, { withFileTypes: true })) {
        if (top && e.name === archiveMarker) continue;
        const p = join(root, e.name);
        if (e.isSymbolicLink())
            throw new AuditError('ARCHIVE_LINK', '解包结果含链接');
        if (e.isDirectory())
            out.push(...await allFiles(p, false));
        else if (e.isFile())
            out.push(p);
    }
    return out;
}

async function archiveDigest(path: string, signal?: AbortSignal): Promise<string> {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(path, { signal })) digest.update(chunk);
    return digest.digest('hex');
}
