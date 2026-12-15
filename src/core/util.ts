import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile, realpath, readdir, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, join, dirname, resolve, relative, isAbsolute, sep } from 'node:path';
export class AuditError extends Error {
    constructor(public code: string, message: string, public status = 400) { super(message); this.name = 'AuditError'; }
}
export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const now = () => new Date().toISOString();
export function object(value: unknown, label = '对象'): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new AuditError('INVALID_INPUT', `${label}必须是对象`);
    return value as Record<string, unknown>;
}
export function text(value: unknown, label: string, required = false, max = 100000): string {
    if (value === undefined || value === null) {
        if (!required)
            return '';
        throw new AuditError('INVALID_INPUT', `缺少${label}`);
    }
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
        throw new AuditError('INVALID_INPUT', `${label}不是有效文本`);
    if (required && !value.trim())
        throw new AuditError('INVALID_INPUT', `${label}不能为空`);
    return value.replace(/\r\n?/g, '\n').trim();
}
export function array(value: unknown, label: string, max = 5000): unknown[] {
    if (value === undefined)
        return [];
    if (!Array.isArray(value) || value.length > max)
        throw new AuditError('INVALID_INPUT', `${label}必须是数组且不能超过${max}项`);
    return value;
}
export function strings(value: unknown, label: string): string[] { return array(value, label).map(v => text(v, label, true)); }
export function int(value: unknown, fallback: number, max: number, min = 0): number {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
        throw new AuditError('INVALID_INPUT', `数值须在${min}至${max}之间`);
    return value;
}
export function inside(root: string, candidate: string): string {
    const p = resolve(root, candidate);
    const rel = relative(resolve(root), p);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
        throw new AuditError('INVALID_PATH', '文件路径不在当前工作目录内');
    return p;
}
export async function existingInside(root: string, candidate: string): Promise<string> {
    if (!isAbsolute(candidate)) inside(root, candidate);
    const p = resolve(root, candidate);
    const actual = await realpath(p);
    const base = await realpath(root);
    inside(base, actual);
    return actual;
}
/** Slice a string on Unicode codepoint boundaries so its UTF-8 encoding never exceeds maxBytes. */
export function sliceUtf8Bytes(value: string, maxBytes: number): string {
    if (maxBytes <= 0 || Buffer.byteLength(value, 'utf8') <= maxBytes) return maxBytes <= 0 ? '' : value;
    let bytes = 0;
    let out = '';
    for (const ch of value) {
        const len = Buffer.byteLength(ch, 'utf8');
        if (bytes + len > maxBytes) break;
        bytes += len;
        out += ch;
    }
    return out;
}
/** Avoid reserved Windows names, collisions, and Linux ext4/overlay2 255-byte NAME_MAX limits without changing the displayed project name. */
export function safeName(value: string, maxBytes = 180): string {
    let v = value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[ .]+$/g, '');
    v = sliceUtf8Bytes(Array.from(v).slice(0, 100).join(''), Math.max(1, maxBytes - 1)).replace(/[ .]+$/g, '');
    if (!v || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(v))
        v = '_' + (v || 'file');
    return sliceUtf8Bytes(v, maxBytes);
}
/**
 * Rename tmp over path. Windows: a native handle (antivirus/indexer) holding the
 * destination can deny the overwrite-rename with EPERM/EACCES. Short retries cover
 * transient readers; when the denial persists, unlink+rename still succeeds on that
 * same lock. The fallback keeps a recoverable copy of the previous file and restores
 * it when replacement still fails, instead of losing it.
 */
type ReplacementOperations = Pick<typeof import('node:fs/promises'), 'rename' | 'copyFile' | 'rm'>;
export async function replaceFile(tmp: string, path: string, operations: ReplacementOperations = { rename, copyFile, rm }): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try {
            await operations.rename(tmp, path);
            return;
        }
        catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            if ((code === 'EPERM' || code === 'EACCES') && attempt < 5) {
                await new Promise(resolve => setTimeout(resolve, 20 * 2 ** attempt));
                continue;
            }
            if (code !== 'EPERM' && code !== 'EACCES')
                throw e;
            const backup = path + '.' + randomUUID() + '.bak';
            let backedUp = false;
            try {
                await operations.copyFile(path, backup);
                backedUp = true;
            }
            catch (copyError) {
                if (!isMissing(copyError)) throw copyError;
            }
            try {
                await operations.rm(path, { force: true });
                await operations.rename(tmp, path);
            }
            catch (replaceError) {
                if (backedUp) {
                    try { await operations.copyFile(backup, path); }
                    catch (restoreError) {
                        throw new AuditError('FILE_RECOVERY_REQUIRED', `文件替换与恢复均失败，旧版本保留在 ${backup}，新版本保留在 ${tmp}。请恢复文件后重试：${String(restoreError)}`);
                    }
                    await operations.rm(backup, { force: true }).catch(() => undefined);
                }
                throw replaceError;
            }
            if (backedUp) await operations.rm(backup, { force: true }).catch(() => undefined);
            return;
        }
    }
}
export async function atomicJson(path: string, value: unknown): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const tmp = path + '.' + randomUUID() + '.tmp';
    let retained = false;
    try {
        await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
        await replaceFile(tmp, path);
    }
    catch (error) { retained = error instanceof AuditError && error.code === 'FILE_RECOVERY_REQUIRED'; throw error; }
    finally {
        if (!retained) await rm(tmp, { force: true }).catch(() => undefined);
    }
}
/** Remove one owned JSON file and only this writer's exact retained recovery/temp siblings. */
export async function removeJsonFile(path: string, remove: typeof rm = rm): Promise<void> {
    const escaped = basename(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp('^' + escaped + '\\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.(?:bak|tmp)$', 'i');
    const names = await readdir(dirname(path)).catch(error => { if (isMissing(error)) return []; throw error; });
    for (const name of names.filter(name => pattern.test(name))) await remove(join(dirname(path), name), { force: true });
    await remove(path, { force: true });
}
/** Recover only a missing target from this writer's sole retained backup; never replace existing bytes. */
export async function recoverFile(path: string): Promise<string | undefined> {
    try { await stat(path); return; } catch (error) { if (!isMissing(error)) throw error; }
    const escaped = basename(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp('^' + escaped + '\\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.bak$', 'i');
    const backups = (await readdir(dirname(path)).catch(error => { if (isMissing(error)) return []; throw error; })).filter(name => pattern.test(name));
    if (!backups.length) return;
    if (backups.length !== 1) throw new AuditError('FILE_RECOVERY_AMBIGUOUS', `文件缺失且存在多个恢复版本，请人工核对后恢复：${path}`);
    const backup = join(dirname(path), backups[0]!);
    // COPYFILE_EXCL prevents startup recovery from overwriting a concurrent saved file.
    try { await copyFile(backup, path, constants.COPYFILE_EXCL); }
    catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') return; throw error; }
    return backup; // Caller removes it only after validating the recovered document/JSON.
}
export async function jsonFile<T>(path: string): Promise<T> {
    const backup = await recoverFile(path);
    const value = JSON.parse(await readFile(path, 'utf8')) as T;
    if (backup) await rm(backup, {force: true}).catch(() => undefined);
    return value;
}
export function isMissing(e: unknown): boolean { return typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT'; }
/** Strip sensitive absolute container/data roots from user-facing diagnostic warning strings. */
export function sanitizePathWarning(message: string, roots: readonly (string | null | undefined)[]): string {
    let out = message.replace(/\\/g, '/');
    for (const raw of roots) {
        if (!raw) continue;
        const norm = raw.replace(/\\/g, '/').replace(/\/+$/, '');
        if (!norm || norm === '/') continue;
        out = out.split(norm + '/').join('').split(norm).join('工作空间');
    }
    return out;
}
/** Serialize only writes to the same result. No worker, job queue or background service. */
export class KeyedWrites {
    private tails = new Map<string, Promise<unknown>>();
    async run<T>(key: string, work: () => Promise<T>): Promise<T> {
        const previous = this.tails.get(key) ?? Promise.resolve();
        const current = previous.catch(() => undefined).then(work);
        this.tails.set(key, current);
        try {
            return await current;
        }
        finally {
            if (this.tails.get(key) === current)
                this.tails.delete(key);
        }
    }
}
