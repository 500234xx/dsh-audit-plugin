import { copyFile, cp, mkdir, readdir, rename, rm, rmdir, stat, realpath, lstat } from 'node:fs/promises';
import { createReadStream, constants, realpathSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { atomicJson, AuditError, hash, inside, isMissing, jsonFile, KeyedWrites, removeJsonFile, safeName, sanitizePathWarning, text } from './util.js';
import type { ReferenceSnapshot } from './references.js';
import { reconcileNativeVisualErrors } from './native-visual-errors.js';
import type { ChecklistScope } from './types.js';

export const AUDIT_EMPLOYEE_DIR = '项目审计专员';
export const AUDIT_INPUTS_SUBDIR = '审计资料';

export type RunStatus = 'preparing' | 'running' | 'paused' | 'failed' | 'completed' | 'cancelled';
export interface RunInput { id: string; digest: string; name: string; path: string; bytes: number; role: string; importedAt: string; sourcePaths?: string[]; }
export interface ReadReceipt { path: string; operation?: string; mode?: string; page?: number; pageCount?: number; sheet?: string; offset?: number; length?: number; totalChars?: number; [key: string]: unknown; }
export interface RunRequest { path?: string; directory?: string; mode?: string; page?: number; sheet?: string; query?: string; offset?: number; length?: number; limit?: number; }
export interface RunRead extends ReadReceipt { id: string; recordedAt: string; recoveryCandidates?: Pick<RunError, 'id' | 'updatedAt'>[]; }
export interface RunError { id: string; operation: string; path?: string; page?: number; code: string; message: string; itemId?: string; createdAt: string; updatedAt: string; resolved: boolean; resolvedAt?: string;
    request?: RunRequest; recovery?: { kind: 'same_request'; receiptId?: string; request: RunRequest };
    native?: { callId: string; callSeq: number; resultSeq: number; at: string; recoveredCallId?: string; recoveredResultSeq?: number }; }
export interface Run {
    schemaVersion: 1; sessionId: string; workspace: string; name: string; createdAt: string; updatedAt: string;
    status: RunStatus; directory: string; inputDirectory: string; inputs: RunInput[]; reads: RunRead[]; errors: RunError[];
    referenceSnapshot?: ReferenceSnapshot;
    scope?: ChecklistScope;
    deleting?: boolean;
}
export interface RunSummary {
    schemaVersion: 1; sessionId: string; workspace: string; name: string; createdAt: string; updatedAt: string;
    status: RunStatus; directory: string; inputDirectory: string; errorCount: number; deleting?: boolean;
}
export interface RunContext { sessionId: string; workspace: string; }
interface Pointer { sessionId: string; directory: string; deletion?: Run; }
interface FileStamp { mtimeMs: number; ctimeMs: number; size: number; ino: number; }
function sameStamp(a: FileStamp, b: FileStamp): boolean {
    return a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size && a.ino === b.ino;
}
async function statStamp(filePath: string): Promise<FileStamp | null> {
    try {
        const info = await stat(filePath);
        return { mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, size: info.size, ino: info.ino };
    } catch (e) {
        if (isMissing(e)) return null;
        throw e;
    }
}
function toRunSummary(run: Run, deleting = false): RunSummary {
    return {
        schemaVersion: 1,
        sessionId: run.sessionId,
        workspace: run.workspace,
        name: run.name,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        status: deleting ? 'failed' : run.status,
        directory: run.directory,
        inputDirectory: run.inputDirectory,
        errorCount: deleting ? 1 : run.errors.filter(e => !e.resolved).length,
        ...(deleting ? { deleting: true } : {}),
    };
}
const statuses = new Set<RunStatus>(['preparing', 'running', 'paused', 'failed', 'completed', 'cancelled']);
/** Local run metadata only. Native DSH owns workspace/session execution and history. */
export class RunStore {
    private directories = new Map<string, string>();
    private deletions = new Map<string, Run>();
    private pointerCache = new Map<string, { stamp: FileStamp; pointer: Pointer }>();
    private summaryCache = new Map<string, { directory: string; stamp: FileStamp; summary: RunSummary }>();
    private writes = new KeyedWrites();
    private trashWorkspaceRoot: string | null = null;
    warnings: string[] = [];
    constructor(readonly root: string, private removeTree: typeof rm = rm) {}
    /** Enable DSH Web personal library 7-day `.trash/` recycle bin integration for the container single workspace. */
    setTrashWorkspaceRoot(workspaceRoot: string | null): void {
        if (!workspaceRoot) {
            this.trashWorkspaceRoot = null;
            return;
        }
        try {
            this.trashWorkspaceRoot = realpathSync(resolve(workspaceRoot));
        } catch {
            this.trashWorkspaceRoot = resolve(workspaceRoot);
        }
    }
    workspaceRootForSanitize(): string | null { return this.trashWorkspaceRoot; }
    private pointerPath(sessionId: string) { return join(this.root, 'runs', hash(text(sessionId, 'sessionId', true)) + '.json'); }
    directory(sessionId: string): string | undefined { return this.directories.get(sessionId); }
    private async readPointerCached(filePath: string): Promise<Pointer> {
        const stamp = await statStamp(filePath);
        const cached = this.pointerCache.get(filePath);
        if (stamp && cached && sameStamp(cached.stamp, stamp)) return cached.pointer;
        const pointer = await jsonFile<Pointer>(filePath);
        const postStamp = await statStamp(filePath);
        if (postStamp) this.pointerCache.set(filePath, { stamp: postStamp, pointer });
        else this.pointerCache.delete(filePath);
        return pointer;
    }
    private async readSummaryAt(sessionId: string, directory: string): Promise<RunSummary> {
        const runPath = join(directory, 'run.json');
        const stamp = await statStamp(runPath);
        const cached = this.summaryCache.get(sessionId);
        if (stamp && cached && resolve(cached.directory) === resolve(directory) && sameStamp(cached.stamp, stamp)) {
            return { ...cached.summary };
        }
        const run = await this.readAt(sessionId, directory);
        const summary = toRunSummary(run);
        const postStamp = await statStamp(runPath);
        if (postStamp) this.summaryCache.set(sessionId, { directory: run.directory, stamp: postStamp, summary });
        else this.summaryCache.delete(sessionId);
        return { ...summary };
    }
    private async cacheRunSummary(run: Run): Promise<void> {
        const postStamp = await statStamp(join(run.directory, 'run.json'));
        if (postStamp) this.summaryCache.set(run.sessionId, { directory: run.directory, stamp: postStamp, summary: toRunSummary(run) });
        else this.summaryCache.delete(run.sessionId);
    }
    private sanitizeRunWarning(message: string): string {
        if (!this.trashWorkspaceRoot) return message;
        return sanitizePathWarning(message, [this.trashWorkspaceRoot, this.root]);
    }
    async load(workspaces: readonly string[] = [], options: { skipIndexed?: boolean } = {}): Promise<void> {
        const names = await readdir(join(this.root, 'runs')).catch(e => { if (isMissing(e)) return []; throw e; });
        const directories = new Map<string, string>(), deletions = new Map<string, Run>(); const warnings: string[] = [];
        const seenPointerFiles = new Set<string>(), seenSessions = new Set<string>();
        for (const name of names.filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
            const pointerPath = join(this.root, 'runs', name);
            seenPointerFiles.add(pointerPath);
            try {
                const pointer = await this.readPointerCached(pointerPath);
                if (name !== hash(text(pointer.sessionId, 'sessionId', true)) + '.json') throw new AuditError('BAD_RUN', '发现指针与会话不匹配');
                if (pointer.deletion) {
                    const run = this.validateRun(pointer.deletion, pointer.sessionId, pointer.directory);
                    deletions.set(run.sessionId, run);
                    directories.set(run.sessionId, run.directory);
                    seenSessions.add(run.sessionId);
                } else {
                    const summary = await this.readSummaryAt(pointer.sessionId, pointer.directory);
                    directories.set(summary.sessionId, summary.directory);
                    seenSessions.add(summary.sessionId);
                }
            } catch (e) {
                // In Web single-workspace mode, if a task folder was externally removed from the workspace
                // (e.g. emptied from Personal Library trash), auto-prune the stale pointer instead of leaving a stuck ENOENT banner.
                if (this.trashWorkspaceRoot && isMissing(e)) {
                    await removeJsonFile(pointerPath, this.removeTree).catch(() => undefined);
                    this.pointerCache.delete(pointerPath);
                    seenPointerFiles.delete(pointerPath);
                    continue;
                }
                const rawErr = e instanceof Error ? e.message : String(e);
                warnings.push(this.sanitizeRunWarning(`有一次审计无法读取（${name}）：${rawErr}`));
            }
        }
        for (const key of this.pointerCache.keys()) if (!seenPointerFiles.has(key)) this.pointerCache.delete(key);
        for (const key of this.summaryCache.keys()) if (!seenSessions.has(key)) this.summaryCache.delete(key);
        // Recovery warnings describe durable history when `load()` runs without a workspace scan;
        // when `workspaces` are actively scanned, refresh recovery warnings from the live scan so resolved warnings clear.
        const recovered = workspaces.length ? [] : this.warnings.filter(warning => warning.startsWith('工作区 ') || warning.startsWith('成果目录 '));
        this.directories = directories; this.deletions = deletions; this.warnings = [...new Set([...warnings, ...recovered])];
        for (const workspace of [...new Set(workspaces)]) {
            // One unreadable project must not prevent the remaining history from loading.
            try { await this.recoverWorkspace(workspace, options); }
            catch (error) {
                if (!isMissing(error)) this.warnings.push(this.sanitizeRunWarning(`工作区 ${basename(workspace)} 未恢复索引：${error instanceof Error ? error.message : String(error)}`));
            }
        }
    }
    /** Only caller-supplied native workspace roots are searched; run payloads never supply scan roots. */
    async recoverWorkspace(workspace: string, options: { skipIndexed?: boolean } = {}): Promise<void> {
        const root = await realpath(resolve(workspace));
        const results = join(root, AUDIT_EMPLOYEE_DIR);
        const entries = await readdir(results, { withFileTypes: true }).catch(error => { if (isMissing(error)) return []; throw error; });
        const alreadyIndexedDirs = options.skipIndexed ? new Set([...this.directories.values()].map(d => resolve(d))) : null;
        const found = new Map<string, Run>();
        for (const entry of entries) {
            if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name === AUDIT_INPUTS_SUBDIR) continue;
            try {
                const directory = await realpath(join(results, entry.name)); inside(results, directory);
                if (alreadyIndexedDirs?.has(resolve(directory))) continue;
                const candidate = await jsonFile<Run>(join(directory, 'run.json'));
                const run = await this.readAt(text(candidate.sessionId, 'sessionId', true), directory);
                if (await realpath(run.workspace) !== root) throw new AuditError('RUN_WORKSPACE_CONFLICT', '成果不属于当前原生工作区');
                const previous = found.get(run.sessionId);
                if (previous && previous.directory !== run.directory) throw new AuditError('RUN_RECOVERY_AMBIGUOUS', '同一会话有多个成果目录，需人工核对');
                found.set(run.sessionId, run);
            } catch (error) {
                if (error instanceof AuditError && error.code === 'RUN_RECOVERY_AMBIGUOUS') throw error;
                this.warnings.push(this.sanitizeRunWarning(`成果目录 ${entry.name} 未恢复索引：${error instanceof Error ? error.message : String(error)}`));
            }
        }
        for (const scanned of found.values()) await this.writes.run(scanned.sessionId, async () => {
            // A deletion may have held this lock while the workspace scan read
            // its old run.json. Recover only a run that still exists now.
            let run: Run;
            try { run = await this.readAt(scanned.sessionId, scanned.directory); }
            catch (error) { if (isMissing(error)) return; throw error; }
            if (await realpath(run.workspace) !== root) throw new AuditError('RUN_WORKSPACE_CONFLICT', '成果不属于当前原生工作区');
            let existing: Pointer | undefined;
            try { existing = await jsonFile<Pointer>(this.pointerPath(run.sessionId)); } catch (error) { if (!isMissing(error)) throw error; }
            if (existing && (existing.sessionId !== run.sessionId || resolve(existing.directory) !== resolve(run.directory)))
                throw new AuditError('RUN_RECOVERY_CONFLICT', '现有会话索引与工作区成果不一致，请人工核对');
            if (!existing) await atomicJson(this.pointerPath(run.sessionId), {sessionId: run.sessionId, directory: run.directory});
            if (existing?.deletion) this.deletions.set(run.sessionId, this.validateRun(existing.deletion, run.sessionId, run.directory));
            this.directories.set(run.sessionId, run.directory);
        });
    }
    /** Hold the existing task writer while a caller uses this run's owned files. Do not re-enter task writes from the callback. */
    async withRun<T>(sessionId: string, work: (run: Readonly<Run>) => Promise<T>): Promise<T> {
        return this.writes.run(sessionId, async () => work(await this.read(sessionId)));
    }
    async freezeScope(sessionId: string, scope: ChecklistScope): Promise<void> {
        return this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId);
            if (run.scope && JSON.stringify(run.scope) !== JSON.stringify(scope)) throw new AuditError('CHECKLIST_SCOPE_CONFLICT', '本轮已冻结审计范围；修改范围请新建审计任务');
            if (!run.scope) { run.scope = structuredClone(scope); await this.persist(run); }
        });
    }
    private async readAt(sessionId: string, directory: string): Promise<Run> {
        const run = await jsonFile<Run>(join(directory, 'run.json'));
        return this.validateRun(run, sessionId, directory);
    }
    private validateRun(run: Run, sessionId: string, directory: string): Run {
        if (run.schemaVersion !== 1 || run.sessionId !== sessionId || resolve(run.directory) !== resolve(directory)
            || !Array.isArray(run.inputs) || !Array.isArray(run.reads) || !Array.isArray(run.errors) || !statuses.has(run.status))
            throw new AuditError('BAD_RUN', '审计运行信息不完整或会话不匹配');
        inside(join(run.workspace, AUDIT_EMPLOYEE_DIR), run.directory);
        inside(join(run.workspace, AUDIT_EMPLOYEE_DIR, AUDIT_INPUTS_SUBDIR), run.inputDirectory);
        return run;
    }
    async read(sessionId: string): Promise<Run> {
        if (this.deletions.has(sessionId)) throw new AuditError('RUN_DELETE_PENDING', '该任务删除尚未完成，请重试删除', 409);
        let directory = this.directory(sessionId);
        if (!directory) {
            try {
                const pointer = await jsonFile<Pointer>(this.pointerPath(sessionId));
                if (pointer.sessionId !== sessionId) throw new AuditError('BAD_RUN', '发现指针与会话不匹配');
                if (pointer.deletion) {
                    this.deletions.set(sessionId, this.validateRun(pointer.deletion, sessionId, pointer.directory));
                    throw new AuditError('RUN_DELETE_PENDING', '该任务删除尚未完成，请重试删除', 409);
                }
                directory = pointer.directory;
            } catch (e) { if (isMissing(e)) throw new AuditError('RUN_NOT_FOUND', '该会话尚未发起审计', 404); throw e; }
        }
        const run = await this.readAt(sessionId, directory);
        this.directories.set(sessionId, run.directory);
        return structuredClone(run);
    }
    async list(): Promise<RunSummary[]> {
        await this.load(this.trashWorkspaceRoot ? [this.trashWorkspaceRoot] : [], { skipIndexed: true });
        const runs: RunSummary[] = [];
        for (const [id, directory] of this.directories.entries()) {
            const pending = this.deletions.get(id);
            if (pending) { runs.push(toRunSummary(pending, true)); continue; }
            const cached = this.summaryCache.get(id);
            if (cached && resolve(cached.directory) === resolve(directory)) {
                runs.push({ ...cached.summary });
                continue;
            }
            try { runs.push(await this.readSummaryAt(id, directory)); }
            catch (e) { this.warnings.push(this.sanitizeRunWarning(`审计 ${id} 暂时无法读取：${e instanceof Error ? e.message : String(e)}`)); }
        }
        return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.sessionId.localeCompare(b.sessionId));
    }
    /** Verify the selected task identity before native stopping or physical cleanup. */
    async deletionTarget(sessionId: string, createdAt: string): Promise<Run> {
        let pointer: Pointer | undefined;
        try { pointer = await jsonFile<Pointer>(this.pointerPath(sessionId)); }
        catch (error) { if (!isMissing(error)) throw error; }
        if (pointer && pointer.sessionId !== sessionId) throw new AuditError('BAD_RUN', '发现指针与会话不匹配');
        const run = pointer?.deletion ? this.validateRun(pointer.deletion, sessionId, pointer.directory) : await this.read(sessionId);
        if (run.createdAt !== createdAt) throw new AuditError('RUN_DELETE_CONFLICT', '任务已变更，请重新选择后删除', 409);
        await this.validateDeletionPaths(run);
        return structuredClone(run);
    }
    private async validateDeletionPaths(run: Run): Promise<void> {
        const label = basename(run.directory);
        if (!/(?:^|-)\d{8}-\d{6}-\d{3}-[a-f0-9]{12}$/.test(label) || !label.endsWith(hash(run.sessionId).slice(0, 12))
            || basename(run.inputDirectory) !== label
            || relative(join(run.workspace, AUDIT_EMPLOYEE_DIR), dirname(run.directory)) !== ''
            || relative(join(run.workspace, AUDIT_EMPLOYEE_DIR, AUDIT_INPUTS_SUBDIR), dirname(run.inputDirectory)) !== '')
            throw new AuditError('RUN_DELETE_PATH', '任务目录身份不匹配，未执行删除', 409);
        const check = async (path: string): Promise<void> => {
            let entry;
            try { entry = await lstat(path); } catch (error) { if (isMissing(error)) return; throw error; }
            if (entry.isSymbolicLink()) throw new AuditError('RUN_DELETE_PATH', '任务目录含链接，请先核对链接后重试删除', 409);
            inside(await realpath(run.workspace), await realpath(path));
            if (entry.isDirectory()) for (const child of await readdir(path)) await check(join(path, child));
        };
        for (const path of [run.directory, run.inputDirectory]) await check(path);
    }
    private async moveTreeToWorkspaceTrash(wsRoot: string, targetPath: string): Promise<void> {
        let info;
        try {
            info = await lstat(targetPath);
        } catch (error) {
            if (isMissing(error)) return;
            throw error;
        }
        if (info.isSymbolicLink()) {
            throw new AuditError('RUN_DELETE_PATH', '任务目录含链接，请先核对链接后重试删除', 409);
        }
        const realRoot = await realpath(resolve(wsRoot));
        const realTarget = await realpath(targetPath);
        inside(realRoot, realTarget);
        const relPath = relative(realRoot, realTarget).replace(/\\/g, '/');
        const origName = basename(realTarget);
        const calcBytes = async (p: string, depth = 8): Promise<number> => {
            if (depth < 0) return 0;
            const st = await lstat(p).catch(() => null);
            if (!st || st.isSymbolicLink()) return 0;
            if (st.isFile()) return st.size;
            if (!st.isDirectory()) return 0;
            let total = 0;
            for (const child of await readdir(p).catch(() => [])) {
                total += await calcBytes(join(p, child), depth - 1);
            }
            return total;
        };
        const sizeBytes = await calcBytes(realTarget);
        const trashDir = join(realRoot, '.trash');
        const indexFile = join(trashDir, 'index.json');
        await mkdir(trashDir, { recursive: true });
        const nowMs = Date.now();
        const retentionMs = 7 * 24 * 60 * 60 * 1000;
        const id = `${nowMs.toString(36)}_${randomBytes(4).toString('hex')}`;
        const safeLeaf = origName.replace(/[/\\:\x00-\x1f]/g, '_').slice(0, 100) || 'audit-task';
        const storedName = `${id}__${safeLeaf}`;
        const storedFull = join(trashDir, storedName);
        try {
            await rename(realTarget, storedFull);
        } catch (err) {
            if (err && typeof err === 'object' && 'code' in err && err.code === 'EXDEV') {
                await cp(realTarget, storedFull, { recursive: true });
                await rm(realTarget, { recursive: true, force: true });
            } else {
                throw err;
            }
        }
        let existingItems: Record<string, unknown>[] = [];
        try {
            const raw = await jsonFile<{ version?: number; items?: unknown[] }>(indexFile);
            if (Array.isArray(raw?.items)) {
                existingItems = raw.items.filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'));
            }
        } catch (error) {
            if (!isMissing(error)) throw error;
        }
        const parentRel = dirname(relPath).replace(/\\/g, '/');
        const entry = {
            id,
            storedName,
            origName,
            origPath: relPath,
            parentPath: parentRel === '.' ? '' : parentRel,
            ext: '',
            is_folder: info.isDirectory(),
            size_bytes: sizeBytes,
            deletedAt: new Date(nowMs).toISOString(),
            expiresAt: new Date(nowMs + retentionMs).toISOString(),
        };
        const kept: Record<string, unknown>[] = [];
        for (const it of existingItems) {
            const deletedMs = Date.parse(String(it.deletedAt || '')) || 0;
            if (deletedMs > 0 && nowMs - deletedMs > retentionMs) {
                const prevStored = typeof it.storedName === 'string' ? basename(it.storedName) : '';
                if (prevStored && prevStored !== 'index.json') {
                    await rm(join(trashDir, prevStored), { recursive: true, force: true }).catch(() => undefined);
                }
                continue;
            }
            kept.push(it);
        }
        await atomicJson(indexFile, { version: 1, items: [entry, ...kept] });
    }
    private async pruneEmptyAuditDirs(workspace: string): Promise<void> {
        const empDir = join(workspace, AUDIT_EMPLOYEE_DIR);
        const inputsDir = join(empDir, AUDIT_INPUTS_SUBDIR);
        for (const candidate of [inputsDir, empDir]) {
            try {
                const entries = await readdir(candidate);
                if (entries.length === 0) {
                    await rmdir(candidate).catch(() => undefined);
                }
            } catch {
                // Directory already absent or non-empty.
            }
        }
    }
    /** Delete only this run's owned trees; retain a retry record until every cleanup has succeeded. */
    async deleteRun(sessionId: string, createdAt: string, cleanup?: (run: Run) => Promise<void>): Promise<void> {
        return this.writes.run(sessionId, async () => {
            const run = await this.deletionTarget(sessionId, createdAt);
            await atomicJson(this.pointerPath(sessionId), { sessionId, directory: run.directory, deletion: run });
            this.deletions.set(sessionId, run);
            const runWsReal = await realpath(run.workspace).catch(() => resolve(run.workspace));
            const trashWsReal = this.trashWorkspaceRoot
                ? await realpath(this.trashWorkspaceRoot).catch(() => this.trashWorkspaceRoot)
                : null;
            const useTrash =
                trashWsReal !== null
                && this.removeTree === rm
                && runWsReal === trashWsReal;
            if (useTrash) {
                await this.moveTreeToWorkspaceTrash(run.workspace, run.inputDirectory);
                await this.moveTreeToWorkspaceTrash(run.workspace, run.directory);
                await this.pruneEmptyAuditDirs(run.workspace);
            } else {
                await this.removeTree(run.inputDirectory, { recursive: true, force: true });
                await this.removeTree(run.directory, { recursive: true, force: true });
            }
            await cleanup?.(run);
            await removeJsonFile(this.pointerPath(sessionId), this.removeTree);
            this.directories.delete(sessionId);
            this.deletions.delete(sessionId);
            this.summaryCache.delete(sessionId);
            this.pointerCache.delete(this.pointerPath(sessionId));
        });
    }
    /** Mirror visual tool failures only for an existing audit run; replay is byte-stable when unchanged. */
    async reconcileVisualErrors(sessionId: string, events: readonly unknown[]): Promise<Run | null> {
        return this.writes.run(sessionId, async () => {
            let run: Run;
            try { run = await this.read(sessionId); }
            catch (error) { if (error instanceof AuditError && error.code === 'RUN_NOT_FOUND') return null; throw error; }
            const errors = reconcileNativeVisualErrors(run, events);
            if (JSON.stringify(errors) !== JSON.stringify(run.errors)) { run.errors = errors; await this.persist(run); }
            return structuredClone(run);
        });
    }
    async ensure(ctx: RunContext, projectName = '', referenceSnapshot?: ReferenceSnapshot): Promise<Run> {
        try { await this.read(ctx.sessionId); }
        catch (error) { if (!(error instanceof AuditError && error.code === 'RUN_NOT_FOUND')) throw error; await this.recoverWorkspace(ctx.workspace); }
        return this.writes.run(ctx.sessionId, async () => {
            text(ctx.sessionId, 'sessionId', true);
            const workspace = await realpath(resolve(ctx.workspace));
            try {
                const run = await this.read(ctx.sessionId);
                if (resolve(run.workspace) !== workspace) throw new AuditError('RUN_WORKSPACE_CONFLICT', '当前会话已绑定其他项目工作区', 409);
                if (!run.referenceSnapshot && referenceSnapshot && run.status === 'preparing') {
                    run.referenceSnapshot = structuredClone(referenceSnapshot); await this.persist(run);
                }
                return run;
            } catch (e) { if (!(e instanceof AuditError && e.code === 'RUN_NOT_FOUND')) throw e; }
            const date = new Date(), createdAt = date.toISOString();
            const pad = (n: number, length = 2) => String(n).padStart(length, '0');
            const cleanPrefix = projectName.trim()
                ? Array.from(safeName(projectName.trim(), 72).replace(/^[-_.\s]+|[-_.\s]+$/g, '')).slice(0, 32).join('')
                : '';
            const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}-${hash(ctx.sessionId).slice(0, 12)}`;
            const label = cleanPrefix ? `${cleanPrefix}-${stamp}` : stamp;
            const directory = join(workspace, AUDIT_EMPLOYEE_DIR, label), inputDirectory = join(workspace, AUDIT_EMPLOYEE_DIR, AUDIT_INPUTS_SUBDIR, label);
            const run: Run = { schemaVersion: 1, sessionId: ctx.sessionId, workspace, name: text(projectName, '项目名'), createdAt, updatedAt: createdAt,
                status: 'preparing', directory, inputDirectory, inputs: [], reads: [], errors: [],
                ...(referenceSnapshot !== undefined ? { referenceSnapshot: structuredClone(referenceSnapshot) } : {}) };
            await mkdir(inputDirectory, { recursive: true });
            await atomicJson(join(directory, 'run.json'), run);
            await atomicJson(this.pointerPath(ctx.sessionId), { sessionId: ctx.sessionId, directory });
            this.directories.set(ctx.sessionId, directory);
            await this.cacheRunSummary(run);
            return structuredClone(run);
        });
    }
    private async persist(run: Run): Promise<void> { run.updatedAt = new Date().toISOString(); await atomicJson(join(run.directory, 'run.json'), run); await this.cacheRunSummary(run); }
    async update(sessionId: string, value: { name?: string; status?: RunStatus } | ((run: Readonly<Run>) => { name?: string; status?: RunStatus }), guard?: (run: Readonly<Run>) => boolean): Promise<Run> {
        return this.writes.run(sessionId, async () => {
            if (typeof value !== 'function' && (!value || Object.keys(value).some(k => k !== 'name' && k !== 'status'))) throw new AuditError('INVALID_RUN_PATCH', '仅可更新运行状态和项目显示名');
            const run = await this.read(sessionId);
            if (guard && !guard(run)) return structuredClone(run);
            const patch = typeof value === 'function' ? value(structuredClone(run)) : value;
            if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(k => k !== 'name' && k !== 'status')) throw new AuditError('INVALID_RUN_PATCH', '仅可更新运行状态和项目显示名');
            if (patch.name !== undefined) run.name = text(patch.name, '项目名');
            if (patch.status !== undefined) {
                if (!statuses.has(patch.status)) throw new AuditError('INVALID_RUN_PATCH', '审计运行状态无效');
                run.status = patch.status;
            }
            await this.persist(run); return structuredClone(run);
        });
    }
    async importFile(ctx: RunContext, source: string, name: string, role = ''): Promise<RunInput> {
        await this.ensure(ctx);
        return this.writes.run(ctx.sessionId, async () => {
            const run = await this.read(ctx.sessionId), requested = resolve(source);
            let original: string;
            try { original = await realpath(requested); }
            catch (error) {
                if (!isMissing(error)) throw error;
                // Legacy snapshots without a verified source association cannot safely
                // be matched by basename. A missing unknown original remains an error.
                const prior = run.inputs.find(input => input.name === name && input.sourcePaths?.includes(requested));
                if (!prior) throw error;
                if (await fileDigest(inside(run.inputDirectory, resolve(run.workspace, prior.path))) !== prior.digest)
                    throw new AuditError('INPUT_SNAPSHOT_CHANGED', '历史原件已移走且本轮快照已改变，不能复用');
                const requestedRole = text(role, '资料类型');
                if (prior.role && requestedRole && prior.role !== requestedRole) throw new AuditError('INPUT_ROLE_CONFLICT', '历史附件快照资料类型与本次引用不一致');
                if (!prior.role && requestedRole) { prior.role = requestedRole; await this.persist(run); }
                return structuredClone(prior);
            }
            if (!(await stat(original)).isFile()) throw new AuditError('UPLOAD_NOT_FILE', '只能导入原始文件');
            const digest = await fileDigest(original), displayName = text(name, '文件名', true);
            const rawExt = extname(displayName);
            const extension = rawExt.replace(/[^.a-zA-Z0-9]/g, '').slice(0, 16);
            const stem = displayName.slice(0, displayName.length - rawExt.length);
            const safe = Array.from(safeName(stem, 180 - Buffer.byteLength(extension, 'utf8'))).slice(0, Math.max(1, 80 - extension.length)).join('') + extension;
            const id = hash(digest + '\0' + displayName), destination = join(run.inputDirectory, digest.slice(0, 16) + '_' + safe);
            const existing = run.inputs.find(v => v.id === id);
            if (existing) {
                if (await fileDigest(inside(run.workspace, existing.path)) !== digest) throw new AuditError('INPUT_SNAPSHOT_CHANGED', '本轮原件快照已被修改，不能作为相同输入复用');
                const requestedRole = text(role, '资料类型');
                if (existing.role && requestedRole && existing.role !== requestedRole) throw new AuditError('INPUT_ROLE_CONFLICT', '同一原件快照不能以另一资料类型静默复用');
                if (!existing.role && requestedRole) existing.role = requestedRole;
                this.associateSource(run, existing, [requested, original]); await this.persist(run);
                return structuredClone(existing);
            }
            const temporary = destination + '.' + randomUUID() + '.tmp';
            try {
                await copyFile(original, temporary);
                if (await fileDigest(temporary) !== digest) throw new AuditError('SOURCE_CHANGED', '复制期间原文件发生变化，请重新上传');
                // Exclusive copy preserves a snapshot even when two Host instances race.
                try { await copyFile(temporary, destination, constants.COPYFILE_EXCL); }
                catch (e) {
                    if (!(e && typeof e === 'object' && 'code' in e && e.code === 'EEXIST')) throw e;
                    if (await fileDigest(destination) !== digest) throw new AuditError('INPUT_SNAPSHOT_CHANGED', '已有原件快照内容与上传摘要不一致');
                }
            } finally { await rm(temporary, { force: true }).catch(() => undefined); }
            const input: RunInput = { id, digest, name: displayName, path: relative(run.workspace, destination), bytes: (await stat(destination)).size, role: text(role, '资料类型'), importedAt: new Date().toISOString() };
            run.inputs.push(input); this.associateSource(run, input, [requested, original]); await this.persist(run); return structuredClone(input);
        });
    }
    private associateSource(run: Run, input: RunInput, paths: string[]): void {
        const aliases = new Set(paths);
        // The current source version owns its aliases; older immutable content stays.
        for (const prior of run.inputs) if (prior !== input && prior.sourcePaths)
            prior.sourcePaths = prior.sourcePaths.filter(path => !aliases.has(path));
        input.sourcePaths = [...new Set([...(input.sourcePaths ?? []), ...paths])];
    }
    /** Exact associations belong to this run; names and arbitrary cache roots grant no access. */
    inputForPath(run: Readonly<Run>, path: string): RunInput | undefined {
        const key = (value: string) => {
            const absolute = resolve(run.workspace, value);
            return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
        };
        const requested = key(path);
        const candidates = run.inputs.filter(input => key(input.path) === requested
            || input.sourcePaths?.some(source => key(source) === requested));
        if (candidates.length > 1) throw new AuditError('INPUT_SOURCE_AMBIGUOUS', '原附件路径对应多个本轮快照，请核对原件');
        return candidates[0];
    }
    /** Read only the verified immutable project copy, even if its old cache source moved or changed. */
    async snapshotPath(sessionId: string, path: string): Promise<string | undefined> {
        const run = await this.read(sessionId), input = this.inputForPath(run, path);
        if (!input) return undefined;
        const original = await realpath(inside(run.inputDirectory, resolve(run.workspace, input.path)));
        inside(run.inputDirectory, original);
        if (!(await stat(original)).isFile()) throw new AuditError('UPLOAD_NOT_FILE', '本轮原件快照不是文件');
        if (await fileDigest(original) !== input.digest) throw new AuditError('INPUT_SNAPSHOT_CHANGED', '本轮原件快照已被修改，请恢复原件后重试');
        return relative(run.workspace, original);
    }
    private receiptPath(run: Run, path: string): string {
        const local = this.inputForPath(run, path)?.path ?? path;
        return relative(run.workspace, inside(run.inputDirectory, inside(run.workspace, local)));
    }
    private samePath(run: Run, a: string | undefined, b: string | undefined): boolean {
        if (!a || !b) return false;
        const key = (path: string) => { const value = resolve(run.workspace, path); return process.platform === 'win32' ? value.toLowerCase() : value; };
        return key(a) === key(b);
    }
    /** Enrich the existing audit_read receipt with the bytes actually returned to its caller. */
    async captureReadResult(sessionId: string, result: Record<string, unknown>, options: { receiptId?: string; offset?: number; mode?: string; sheet?: string; query?: string } = {}): Promise<RunRead> {
        return this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId), path = this.receiptPath(run, text(result.path, '读取路径', true));
            const receiptId = options.receiptId ?? result.receiptId;
            const receipt = run.reads.find(r => typeof receiptId === 'string' && r.id === receiptId && r.path === path && r.page === result.page && r.locator === result.locator
                && r.offset === (options.offset ?? 0) && r.mode === (options.mode ?? 'text')
                && r.sheet === options.sheet && r.query === options.query);
            if (!receipt) throw new AuditError('READ_RECEIPT_MISSING', '本次读取没有对应回执');
            if (typeof result.text !== 'string' && typeof result.imagePath !== 'string'
                && !['cells', 'matches', 'headerCells', 'rows'].some(key => Array.isArray(result[key])))
                throw new AuditError('READ_RESULT_INCOMPLETE', '读取结果尚未返回内容，不能确认读取成功');
            const content = {
                text: typeof result.text === 'string' ? result.text : undefined,
                cells: Array.isArray(result.cells) ? structuredClone(result.cells) : undefined,
                matches: Array.isArray(result.matches) ? structuredClone(result.matches) : undefined,
                headerCells: Array.isArray(result.headerCells) ? structuredClone(result.headerCells) : undefined,
                rows: Array.isArray(result.rows) ? structuredClone(result.rows) : undefined,
                imagePath: typeof result.imagePath === 'string' ? result.imagePath : receipt.imagePath,
            };
            const digest = hash(JSON.stringify(content));
            if (receipt.contentCaptured) {
                if (receipt.contentDigest !== digest) throw new AuditError('READ_RESULT_CONFLICT', '该读取回执已保存其他内容，请重新读取，不能覆盖原回执');
                return structuredClone(receipt);
            }
            Object.assign(receipt, content);
            receipt.contentCaptured = true;
            receipt.contentDigest = digest;
            const candidates = new Map((receipt.recoveryCandidates ?? []).map(error => [error.id, error.updatedAt]));
            for (const error of run.errors) {
                const request = error.request;
                if (error.resolved || !request || !['audit_read', 'read'].includes(error.operation)
                    || candidates.get(error.id) !== error.updatedAt || !this.samePath(run, error.path, receipt.path)
                    || !this.samePath(run, request.path, receipt.path)
                    || (request.mode ?? 'text') !== (receipt.mode ?? 'text') || (request.page ?? 1) !== (receipt.page ?? 1)
                    || (request.sheet ?? '') !== (receipt.sheet ?? '') || (request.query ?? '') !== (receipt.query ?? '')
                    || (request.offset ?? 0) !== (receipt.offset ?? 0)
                    || (request.length !== undefined && request.length !== receipt.requestedLength)) continue;
                error.resolved = true; error.resolvedAt = error.updatedAt = new Date().toISOString();
                error.recovery = { kind: 'same_request', receiptId: receipt.id, request: structuredClone(request) };
            }
            await this.persist(run); return structuredClone(receipt);
        });
    }
    async recordRead(sessionId: string, receipt: ReadReceipt): Promise<RunRead> {
        return this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId), path = this.receiptPath(run, text(receipt.path, '读取路径', true));
            if (!(await stat(inside(run.workspace, path))).isFile()) throw new AuditError('READ_NOT_FILE', '读取回执须对应本轮文件');
            const normalized = { ...structuredClone(receipt), path };
            const id = hash(JSON.stringify(normalized) + '\0' + randomUUID());
            const value: RunRead = { ...normalized, id, recordedAt: new Date().toISOString(),
                recoveryCandidates: run.errors.filter(error => !error.resolved && ['audit_read', 'read'].includes(error.operation) && this.samePath(run, error.path, path)).map(({ id, updatedAt }) => ({ id, updatedAt })) };
            run.reads.push(value);
            await this.persist(run); return structuredClone(value);
        });
    }
    async recordError(sessionId: string, value: { operation: string; path?: string; code: string; message: string; itemId?: string; resolved?: boolean; request?: RunRequest }): Promise<RunError> {
        return this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId), operation = text(value.operation, '操作', true), code = text(value.code, '错误类型', true);
            const path = value.path ? this.receiptPath(run, value.path) : undefined;
            const itemId = value.itemId ? text(value.itemId, '事项ID', true) : undefined;
            const request = value.request ? structuredClone(value.request) : undefined;
            if (request?.path) request.path = this.receiptPath(run, request.path);
            if (request?.directory) request.directory = this.receiptPath(run, request.directory);
            const identity = [operation, path ?? '', code, itemId ?? ''];
            const id = hash(JSON.stringify(request ? [...identity, randomUUID()] : identity)), stamp = new Date().toISOString();
            const old = run.errors.find(e => e.id === id);
            const error: RunError = { id, operation, ...(path ? { path } : {}), code, message: text(value.message, '异常说明', true), ...(itemId ? { itemId } : {}),
                createdAt: old?.createdAt ?? stamp, updatedAt: stamp, resolved: value.resolved === true, ...(value.resolved ? { resolvedAt: stamp } : {}), ...(request ? { request } : {}) };
            run.errors = run.errors.filter(e => e.id !== id).concat(error);
            await this.persist(run); return structuredClone(error);
        });
    }
    /** A successful listing recovers only failures for the same directory, query and requested page observed before that attempt. */
    async resolveListErrors(sessionId: string, request: RunRequest, previous: Pick<RunError, 'id' | 'updatedAt'>[]): Promise<void> {
        await this.resolveRequestErrors(sessionId, 'audit_list', request, previous, (run, failed, succeeded) =>
            this.samePath(run, failed.directory, succeeded.directory) && (failed.query ?? '') === (succeeded.query ?? '')
            && (failed.offset ?? 0) === (succeeded.offset ?? 0) && (failed.limit ?? 300) === (succeeded.limit ?? 300));
    }
    /** Extraction identity includes both the immutable source and the actual destination. */
    async resolveUnpackErrors(sessionId: string, request: RunRequest, previous: Pick<RunError, 'id' | 'updatedAt'>[]): Promise<void> {
        await this.resolveRequestErrors(sessionId, 'audit_unpack', request, previous, (run, failed, succeeded, error) =>
            this.samePath(run, error.path, succeeded.path) && this.samePath(run, failed.path, succeeded.path)
            && this.samePath(run, failed.directory, succeeded.directory));
    }
    /** Match the entire successful request and unchanged pre-attempt error identities under the write lock. */
    private async resolveRequestErrors(sessionId: string, operation: string, request: RunRequest, previous: Pick<RunError, 'id' | 'updatedAt'>[],
        matches: (run: Run, failed: RunRequest, succeeded: RunRequest, error: RunError) => boolean): Promise<void> {
        const succeeded = structuredClone(request), expected = new Map(previous.map(error => [error.id, error.updatedAt]));
        await this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId);
            const stamp = new Date().toISOString(); let changed = false;
            for (const error of run.errors) {
                const failed = error.request;
                if (error.resolved || error.operation !== operation || !failed || expected.get(error.id) !== error.updatedAt
                    || !matches(run, failed, succeeded, error)) continue;
                error.resolved = true; error.resolvedAt = error.updatedAt = stamp;
                error.recovery = { kind: 'same_request', request: structuredClone(succeeded) }; changed = true;
            }
            if (changed) await this.persist(run);
        });
    }
    /** A saved record recovers only earlier failures for that exact item, without a path target. */
    async resolveRecordErrors(sessionId: string, itemId: string, previous: Pick<RunError, 'id' | 'updatedAt'>[]): Promise<void> {
        const target = text(itemId, '事项ID', true);
        await this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId), expected = new Map(previous.map(error => [error.id, error.updatedAt]));
            const stamp = new Date().toISOString(); let changed = false;
            for (const error of run.errors) {
                if (!error.resolved && error.operation === 'audit_record' && error.itemId === target && !error.path && expected.get(error.id) === error.updatedAt) {
                    error.resolved = true; error.resolvedAt = error.updatedAt = stamp; changed = true;
                }
            }
            if (changed) await this.persist(run);
        });
    }
    async resolveError(sessionId: string, errorId: string): Promise<RunError> {
        return this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId), error = run.errors.find(e => e.id === errorId);
            if (!error) throw new AuditError('UNKNOWN_RUN_ERROR', '该运行异常不存在', 404);
            error.resolved = true; error.resolvedAt = error.updatedAt = new Date().toISOString();
            await this.persist(run); return structuredClone(error);
        });
    }
    /** Resolve only failures observed before this successful operation attempt. */
    async resolveOperationErrors(sessionId: string, operation: string, previous: Pick<RunError, 'id' | 'updatedAt'>[]): Promise<void> {
        await this.writes.run(sessionId, async () => {
            const run = await this.read(sessionId), expected = new Map(previous.map(error => [error.id, error.updatedAt]));
            const stamp = new Date().toISOString(); let changed = false;
            for (const error of run.errors) {
                if (!error.resolved && error.operation === operation && !error.path && !error.itemId && expected.get(error.id) === error.updatedAt) {
                    error.resolved = true; error.resolvedAt = error.updatedAt = stamp; changed = true;
                }
            }
            if (changed) await this.persist(run);
        });
    }
}
/** Immediate project directories under the plugin-owned audit root; missing root is empty. */
export async function auditWorkspaceRoots(root: string): Promise<string[]> {
    const entries = await readdir(root, { withFileTypes: true }).catch(error => { if (isMissing(error)) return []; throw error; });
    return entries.filter(entry => entry.isDirectory()).map(entry => join(root, entry.name));
}
async function fileDigest(path: string): Promise<string> {
    const digest = createHash('sha256'); for await (const chunk of createReadStream(path)) digest.update(chunk); return digest.digest('hex');
}
