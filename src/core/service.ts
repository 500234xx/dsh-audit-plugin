import { mkdir, readdir, readFile, rm, lstat, realpath, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { array, atomicJson, AuditError, existingInside, hash, inside, int, isMissing, jsonFile, KeyedWrites, now, object, sanitizePathWarning, strings, text } from './util.js';
import { References } from './references.js';
import { validateChecklistScope } from './checklist.js';
import type { Run, RunRead, RunStore, RunSummary } from './runs.js';
import type { AuditRecord, CheckpointDefinition, CheckpointResult, Evidence, Finding, Item, Result, SessionContext, Summary, Workpaper } from './types.js';
const sourceText = (v: string) =>
    v
        .normalize('NFC')
        .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '')
        .replace(/\s+/gu, '');
function quoteInSource(quote: string, values: string[]): boolean {
    const parts = quote.split(/(?:…+|\.{3,}|[|｜])/u).map(sourceText).filter(Boolean);
    return parts.length > 0 && parts.every(part => values.some(value => sourceText(value).includes(part)));
}
function cellInRange(ref: string, range: string): boolean {
    const coord = (v: string) => { const m = /^\$?([A-Z]+)\$?(\d+)$/i.exec(v); if (!m) return null; let col = 0; for (const c of m[1]!.toUpperCase()) col = col * 26 + c.charCodeAt(0) - 64; return { col, row: Number(m[2]) }; };
    const [start, end = start] = range.split(':'), a = coord(start!), b = coord(end!), p = coord(ref);
    return Boolean(a && b && p && p.col >= a.col && p.col <= b.col && p.row >= a.row && p.row <= b.row);
}
function receiptSources(read: RunRead, position?: Evidence['position']): string[] {
    if (position?.page !== undefined && read.page !== position.page) return [];
    const cells = [...(Array.isArray(read.cells) ? read.cells : []), ...(Array.isArray(read.matches) ? read.matches.flatMap((m: any) => Array.isArray(m.cells) ? m.cells : []) : []), ...(Array.isArray(read.headerCells) ? read.headerCells : [])] as any[];
    if (cells.length) {
        if (!position?.sheet || !position.range) return [];
        return cells.filter(c => c.sheet === position.sheet && typeof c.ref === 'string' && cellInRange(c.ref, position.range!)).flatMap(c => [c.display, c.value].filter(v => v !== undefined && v !== null).map(String));
    }
    if (Array.isArray(read.rows)) return read.rows.filter((r: any) => !position?.line || r.row === position.line).flatMap((r: any) => Array.isArray(r.cells) ? r.cells.map(String) : []);
    if (position?.sheet || position?.range) return [];
    if (typeof read.text !== 'string') return [];
    if (position?.line) {
        if (read.offset !== undefined && read.offset !== 0) return [];
        const line = read.text.split(/\r?\n/)[position.line - 1]; return line === undefined ? [] : [line];
    }
    return [read.text];
}
/** Keep each rejection's code; unrelated I/O failures must remain authoritative. */
class EvidenceValidationError extends AuditError {
    constructor(readonly failures: AuditError[]) {
        super('EVIDENCE_VALIDATION_FAILED', '本次证据未保存，请只修正下列字段，保留其余合法证据：\n'
            + failures.map(error => `[${error.code}] ${error.message}`).join('\n'));
    }
}
function throwEvidenceFailures(errors: unknown[]): void {
    if (!errors.length) return;
    const unexpected = errors.findIndex(error => !(error instanceof AuditError));
    if (unexpected >= 0) throw errors[unexpected];
    const failures = (errors as AuditError[]).flatMap(error => error instanceof EvidenceValidationError ? error.failures : [error]);
    if (failures.length === 1) throw failures[0];
    throw new EvidenceValidationError(failures);
}
/** Examples are copied only from the same requested receipt and selected source region. */
function evidenceSourceFeedback(reads: RunRead[], position: Evidence['position'], origin: string,
    visualReads: SessionContext['visualReads'], key: (path: string) => string, budget: {remaining: number}): string {
    const candidates: unknown[] = [];
    for (const read of [...reads].reverse()) {
        if (candidates.length >= 2 || budget.remaining <= 0) break;
        const actualPosition = position || read.page ? {...(read.page ? {page: read.page} : {}), ...position} : undefined;
        if (origin === 'visual') {
            const imagePath = read.imagePath;
            if (position?.sheet || position?.range || position?.line || typeof imagePath !== 'string' || (position?.page && read.page !== position.page)
                || !visualReads?.some(v => key(v.imagePath) === key(imagePath))) continue;
            candidates.push({receiptId: read.id, origin: 'visual', ...(actualPosition ? {position: actualPosition} : {}), locator: read.locator, imagePath});
            budget.remaining--;
        } else {
            for (const value of receiptSources(read, position)) {
                if (candidates.length >= 2 || budget.remaining <= 0) break;
                const quote = value.trim().slice(0,300);
                if (!quote || !quoteInSource(quote, receiptSources(read, position))) continue;
                candidates.push({receiptId: read.id, origin: 'text', ...(actualPosition ? {position: actualPosition} : {}), locator: read.locator, quote});
                budget.remaining--;
            }
        }
    }
    return candidates.length ? ' 同文件及所选位置的已读来源示例（仅供修正引用，须自行核对support，不代表强相关或结论）：'
        + JSON.stringify(candidates) : budget.remaining <= 0 ? ' 本次来源示例展示已达上限；请使用已读回执核对该字段，必要时重新读取对应原文。这不表示资料或回执缺失。'
            : ' 当前指定回执及位置没有可提供的已读来源示例；请核对receiptId/position，必要时重新读取对应原文。';
}
function textList(value: unknown, label: string): string {
    if (Array.isArray(value)) return value.map(v => text(v, label, false, 4000)).filter(Boolean).join('；');
    return text(value, label);
}
/** Shared untrusted-field boundary. Checkpoint definitions are never accepted from tool parameters. */
export function normalizeRegistrationItems(value: unknown): Item[] {
    const items = array(value, '审计事项').map((raw, i): Item => {
        const x = object(raw, '事项');
        return { id: text(x.id, '事项ID', false, 200) || `item-${i + 1}`, title: text(x.title, '事项名称', true, 800), question: text(x.question, '审计问题'), standard: text(x.standard, '判断标准'), materials: textList(x.materials, '需查资料'), checks: textList(x.checks, '核对点'), risks: textList(x.risks, '风险提示'), source: text(x.source, '原表位置', true, 1500) };
    });
    if (!items.length)
        throw new AuditError('NO_ITEMS', '先读取用户事项Excel，再登记有效审计事项');
    if (new Set(items.map(i => i.id)).size !== items.length)
        throw new AuditError('DUPLICATE_ITEM', '事项ID重复');
    return items;
}
/** Canonical registration fields shared by initial begin and repeat comparisons. */
function registration(value: unknown): { project: Pick<Result['project'], 'name' | 'auditee' | 'date' | 'indexPrefix'>; items: Item[] } {
    const v = object(value);
    const p = object(v.project, '项目信息');
    const items = normalizeRegistrationItems(v.items);
    return { project: { name: text(p.name, '审计项目名称', false, 500), auditee: text(p.auditee, '被审计单位', false, 500), date: text(p.date, '审计日期', false, 50), indexPrefix: text(p.indexPrefix, '索引前缀', false, 100) || 'CW-04' }, items };
}
/** Internal Excel adapter supplies definitions separately from untrusted tool arguments. */
function trustedCheckpoints(items: Item[], originals?: readonly Item[]): Item[] {
    if (!originals) return items;
    const normalized = registration({ project: {}, items: originals }).items;
    if (JSON.stringify(normalized) !== JSON.stringify(items))
        throw new AuditError('CHECKPOINT_DEFINITION_CONFLICT', '核查点定义须与已登记的原Excel事项一致');
    return items.map((item, index) => {
        const raw = originals[index]!.checkpoints;
        if (raw === undefined) return item;
        const definitions = array(raw, '原表核查点').map(value => {
            const point = object(value, '原表核查点'), source = object(point.source, '原表核查点出处');
            return { id: text(point.id, '原表核查点ID', true, 200), requirement: text(point.requirement, '原表核查要求', true),
                source: { field: text(source.field, '原表字段', true), ref: text(source.ref, '原表单元格', true), fragment: text(source.fragment, '原表片段', true) } };
        });
        if (!definitions.length || new Set(definitions.map(point => point.id)).size !== definitions.length)
            throw new AuditError('CHECKPOINT_DEFINITION_CONFLICT', '原表核查点为空或标识重复');
        return { ...item, checkpoints: definitions };
    });
}
const evidenceIdentity = (evidence: Evidence | undefined): string => JSON.stringify(evidence && {
    path: evidence.path, locator: evidence.locator, position: evidence.position, receiptId: evidence.receiptId,
    origin: evidence.origin, quote: evidence.quote, observation: evidence.observation, visualCallId: evidence.visualCallId,
});
/** Source provenance is checked separately; this validates explicit point-to-source ownership. */
function checkpointResults(definitions: readonly CheckpointDefinition[] | undefined, raw: unknown, evidence: readonly Evidence[]): CheckpointResult[] | undefined {
    if (!definitions) {
        if (raw !== undefined) throw new AuditError('CHECKPOINT_DEFINITION_REQUIRED', '该历史事项没有冻结核查点，不能由模型或编辑页补造关联');
        return undefined;
    }
    const supplied = array(raw, '逐点核查结果');
    const expected = new Set(definitions.map(point => point.id)), seen = new Set<string>();
    const results = supplied.map(value => {
        const x = object(value, '逐点核查结果'), checkpointId = text(x.checkpointId, '核查点ID', true, 200);
        if (!expected.has(checkpointId) || seen.has(checkpointId)) throw new AuditError('CHECKPOINT_ID_CONFLICT', '核查点不存在或重复；请使用audit_begin返回的原表核查点ID');
        seen.add(checkpointId);
        const status = text(x.status, '核查点状态', true);
        if (!['supported', 'contradicted', 'missing', 'blocked', 'pending'].includes(status))
            throw new AuditError('CHECKPOINT_STATUS_INVALID', '核查点状态须为supported、contradicted、missing、blocked或pending');
        const gap = text(x.gap, '核查点缺口'), checkedScope = text(x.checkedScope, '实际核查范围');
        const links = array(x.evidenceLinks, '核查点证据关联').map(value => {
            const link = object(value, '核查点证据关联');
            if (typeof link.evidenceIndex !== 'number' || !Number.isSafeInteger(link.evidenceIndex) || link.evidenceIndex < 0 || link.evidenceIndex >= evidence.length)
                throw new AuditError('CHECKPOINT_EVIDENCE_UNKNOWN', '核查点只能引用本记录evidence数组中已校验的零基索引');
            const original = evidence[link.evidenceIndex]!;
            if (!original.receiptId || !['text', 'visual'].includes(original.origin ?? ''))
                throw new AuditError('CHECKPOINT_EVIDENCE_UNVERIFIED', '逐点原文须具备本轮实际读取回执及text/visual来源');
            const relation = text(link.relation, '证据关系', true);
            if (relation !== 'support' && relation !== 'contradict') throw new AuditError('CHECKPOINT_RELATION_INVALID', '证据关系须为support或contradict');
            return { evidenceIndex: link.evidenceIndex, relation, reason: text(link.reason, '该原文与本核查要求的直接关系', true, 2000) } as CheckpointResult['evidenceLinks'][number];
        });
        if (new Set(links.map(link => link.evidenceIndex + ':' + link.relation)).size !== links.length)
            throw new AuditError('CHECKPOINT_EVIDENCE_DUPLICATE', '同一核查点的相同证据关系不能重复');
        if (status === 'supported' && (!links.some(link => link.relation === 'support') || links.some(link => link.relation === 'contradict')))
            throw new AuditError('CHECKPOINT_RELATION_CONFLICT', '已支持的核查点须有直接支持原文；存在反证时不能标为supported');
        if (status === 'contradicted' && !links.some(link => link.relation === 'contradict'))
            throw new AuditError('CHECKPOINT_RELATION_CONFLICT', '有差异的核查点须关联直接反证原文');
        if (['missing', 'blocked', 'pending'].includes(status) && links.length)
            throw new AuditError('CHECKPOINT_RELATION_CONFLICT', '缺证、读取受阻和待核查状态不把无关材料列为支持或反证');
        if (['missing', 'blocked'].includes(status) && (!gap || !checkedScope))
            throw new AuditError('CHECKPOINT_GAP_REQUIRED', '缺证或读取受阻须说明实际核查范围、缺什么及影响确认哪个核查点');
        return { checkpointId, status, evidenceLinks: links, gap, checkedScope } as CheckpointResult;
    });
    if (seen.size !== expected.size) throw new AuditError('CHECKPOINT_RESULTS_INCOMPLETE', '须逐一说明本事项全部原表核查点；未核查用pending，读取失败用blocked，不得省略');
    return definitions.map(point => results.find(result => result.checkpointId === point.id)!);
}
/** Visible fields a human may edit through save(); compared before/after to mark edited items. */
const recordSnapshot = (rec: AuditRecord) => JSON.stringify(rec);
const paperSnapshot = (w: Workpaper) => JSON.stringify({ index: w.index, title: w.title, body: w.body, policyBasis: w.policyBasis, suggestion: w.suggestion, remediation: w.remediation, auditeeOpinion: w.auditeeOpinion });
/** One finding contract for Agent writes and direct human review. */
function normalizeFinding(f: Record<string, unknown>, id: string, evidence: Evidence[], references: References, requireBasis: boolean, preserveLegacyEmptyEvidence = false): Finding {
    const kind = text(f.kind, '问题性质', true);
    if (kind !== 'confirmed' && kind !== 'insufficient') throw new AuditError('INVALID_FINDING', 'kind须为confirmed或insufficient');
    const basis = f.basis === undefined ? undefined : text(f.basis, '判断依据', true);
    if (requireBasis && basis === undefined) throw new AuditError('FINDING_BASIS_REQUIRED', '本轮问题须明确basis：原文直接证明异常用documented_fact；仅未定位资料用material_not_located和insufficient');
    if (basis !== undefined && basis !== 'documented_fact' && basis !== 'material_not_located') throw new AuditError('INVALID_FINDING_BASIS', 'basis须为documented_fact或material_not_located');
    if (basis === 'material_not_located' && kind === 'confirmed') throw new AuditError('UNCONFIRMED_MATERIAL_ABSENCE', '已查范围未定位到资料不能确认为未编制或未交付。请核对完整候选及潜在反证；未确认前保留证据不足并说明缺口');
    const cid = text(f.classificationId, '三级分类ID');
    const classification = cid ? references.classification(cid) : null;
    const policies = [...new Set(strings(f.policyIds, '政策ID'))].map(id => references.policy(id));
    const missingEvidence = typeof f.missingEvidence === 'string' ? (f.missingEvidence.trim() ? [text(f.missingEvidence, '缺少的证据', true)] : []) : strings(f.missingEvidence, '缺少的证据');
    if (kind === 'insufficient' && !missingEvidence.length) throw new AuditError('MISSING_GAP', '证据不足须说明缺什么及影响确认什么');
    if (kind === 'confirmed' && !evidence.length && !preserveLegacyEmptyEvidence) throw new AuditError('MISSING_EVIDENCE', '已证实的问题至少要有一条文件证据');
    return { id, kind, ...(basis !== undefined ? {basis} : {}), summary:text(f.summary,'问题摘要',true,1500), body:text(f.body,'问题事实',true),
        classificationId:cid || null, classification:classification?.levels ?? null, evidence, missingEvidence, policyIds:policies.map(p=>p.id), policies,
        applicability:text(f.applicability,'政策适用说明'), suggestion:text(f.suggestion,'审计建议') };
}
interface ResultSummaryCacheEntry {
    path: string;
    mtimeMs: number;
    ctimeMs: number;
    size: number;
    ino: number;
    summary: {
        sessionId: string;
        projectName: string;
        auditee: string;
        workspace: string;
        createdAt: string;
        updatedAt: string;
        recordCount: number;
        workpaperCount: number;
        itemCount: number;
        revision: number;
        completedAt: string | null;
    };
}
function toResultSummary(r: Result): ResultSummaryCacheEntry['summary'] {
    return {
        sessionId: r.sessionId,
        projectName: r.project.name || '',
        auditee: r.project.auditee,
        workspace: r.workspace,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        recordCount: r.records.length,
        workpaperCount: r.workpapers.length,
        itemCount: r.items.length,
        revision: r.revision,
        completedAt: r.completedAt,
    };
}
/** Directory-backed business state. No auth, database, session copy or background worker. */
export class AuditService {
    private writes = new KeyedWrites();
    private legacyResults = new Set<string>();
    private resultSummaryCache = new Map<string, ResultSummaryCacheEntry>();
    constructor(readonly root: string, readonly references: References, readonly runs?: RunStore) { }
    private legacyDirectory(sessionId: string): string { return join(this.root, '成果', hash(text(sessionId, 'sessionId', true)).slice(0, 32)); }
    directory(sessionId: string): string { return (!this.legacyResults.has(sessionId) && this.runs?.directory(sessionId)) || this.legacyDirectory(sessionId); }
    resultPath(sessionId: string): string { return join(this.directory(sessionId), 'result.json'); }
    private async cacheResultSummary(sessionId: string, filePath: string, r: Result): Promise<ResultSummaryCacheEntry['summary']> {
        const summary = toResultSummary(r);
        try {
            const info = await stat(filePath);
            this.resultSummaryCache.set(sessionId, { path: filePath, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, size: info.size, ino: info.ino, summary });
        } catch {
            this.resultSummaryCache.delete(sessionId);
        }
        return summary;
    }
    private async getSummary(sessionId: string): Promise<ResultSummaryCacheEntry['summary']> {
        const primary = this.resultPath(sessionId);
        const cached = this.resultSummaryCache.get(sessionId);
        for (const candidate of primary === join(this.legacyDirectory(sessionId), 'result.json') ? [primary] : [primary, join(this.legacyDirectory(sessionId), 'result.json')]) {
            try {
                const info = await stat(candidate);
                if (cached && cached.path === candidate && cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs && cached.size === info.size && cached.ino === info.ino) {
                    return cached.summary;
                }
                break;
            } catch (e) {
                if (!isMissing(e)) throw e;
            }
        }
        const r = await this.get(sessionId);
        return this.cacheResultSummary(sessionId, this.resultPath(sessionId), r);
    }
    /** The Word writer uses the same item lock while deriving a deliberate new version. */
    async withSavedResult<T>(sessionId: string, operation: (result: Result) => Promise<T>): Promise<T> {
        return this.writes.run(sessionId, async () => operation(await this.get(sessionId)));
    }
    async get(sessionId: string): Promise<Result> {
        try {
            let r: Result;
            try { r = await jsonFile<Result>(this.resultPath(sessionId)); }
            catch (e) {
                if (!isMissing(e) || this.directory(sessionId) === this.legacyDirectory(sessionId)) throw e;
                r = await jsonFile<Result>(join(this.legacyDirectory(sessionId), 'result.json'));
                this.legacyResults.add(sessionId);
            }
            if (r.schemaVersion !== 1 || r.sessionId !== sessionId)
                throw new AuditError('BAD_RESULT', '成果格式或会话标识不匹配');
            return r;
        }
        catch (e) {
            if (isMissing(e))
                throw new AuditError('NOT_FOUND', '该会话尚未建立审计成果', 404);
            throw e;
        }
    }
    /** One run keeps the reference version it started with, including subsequent chat turns. */
    async referencesFor(sessionId: string): Promise<References> {
        let snapshot;
        try { snapshot = (await this.get(sessionId)).referenceSnapshot; }
        catch (e) { if (!(e instanceof AuditError && e.code === 'NOT_FOUND')) throw e; }
        if (!snapshot && this.runs) {
            try { snapshot = (await this.runs.read(sessionId)).referenceSnapshot; }
            catch (e) { if (!(e instanceof AuditError && e.code === 'RUN_NOT_FOUND')) throw e; }
        }
        if (!snapshot) return this.references;
        return References.fromSnapshot(snapshot);
    }
    async list(): Promise<{ items: Summary[]; warnings: string[] }> {
        const runs = await this.runs?.list() ?? [];
        const entries = await readdir(join(this.root, '成果'), { withFileTypes: true }).catch(e => { if (isMissing(e))
            return []; throw e; });
        const out: Summary[] = [];
        const warnings: string[] = [...(this.runs?.warnings ?? [])];
        const seenSessions = new Set<string>();
        const summaryFrom = (r: ResultSummaryCacheEntry['summary'], run?: RunSummary): Summary => ({
            sessionId: r.sessionId,
            projectName: r.projectName || run?.name || basename(r.workspace) || '未命名审计',
            auditee: r.auditee,
            workspace: r.workspace,
            createdAt: run?.createdAt ?? r.createdAt,
            updatedAt: r.updatedAt,
            recordCount: r.recordCount,
            workpaperCount: r.workpaperCount,
            itemCount: r.itemCount,
            revision: r.revision,
            status: run?.status ?? (r.completedAt ? 'completed' : 'paused'),
            errorCount: run?.errorCount ?? 0,
        });
        for (const run of runs) {
            seenSessions.add(run.sessionId);
            if (run.deleting) {
                out.push({ sessionId: run.sessionId, projectName: run.name || basename(run.workspace), workspace: run.workspace,
                    auditee: '', createdAt: run.createdAt, updatedAt: run.updatedAt, itemCount: 0, recordCount: 0,
                    workpaperCount: 0, revision: 0, status: 'failed', errorCount: 1 });
                continue;
            }
            try { out.push(summaryFrom(await this.getSummary(run.sessionId), run)); }
            catch (e) {
                if (e instanceof AuditError && e.code === 'NOT_FOUND') out.push({ sessionId: run.sessionId, projectName: run.name || basename(run.workspace), workspace: run.workspace, auditee: '', createdAt: run.createdAt, updatedAt: run.updatedAt, itemCount: 0, recordCount: 0, workpaperCount: 0, revision: 0, status: run.status, errorCount: run.errorCount });
                else {
                    const msg = `审计 ${run.name || run.sessionId} 成果无法读取：${e instanceof Error ? e.message : String(e)}`;
                    const wsSan = this.runs?.workspaceRootForSanitize?.();
                    warnings.push(wsSan ? sanitizePathWarning(msg, [wsSan, this.root]) : msg);
                }
            }
        }
        for (const entry of entries.filter(e => e.isDirectory())) {
            // One damaged result must not hide the others; surface it instead of failing the list.
            try {
                const filePath = join(this.root, '成果', entry.name, 'result.json');
                const cacheKey = 'legacy:' + entry.name;
                const cached = this.resultSummaryCache.get(cacheKey);
                let parsedSummary: ResultSummaryCacheEntry['summary'] | null = null;
                try {
                    const info = await stat(filePath);
                    if (cached && cached.path === filePath && cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs && cached.size === info.size && cached.ino === info.ino) {
                        parsedSummary = cached.summary;
                    }
                } catch (e) {
                    if (!isMissing(e)) throw e;
                }
                if (!parsedSummary) {
                    const r = await jsonFile<Result>(filePath);
                    if (r.schemaVersion !== 1 || !r.sessionId || !Array.isArray(r.records) || !Array.isArray(r.workpapers))
                        throw new AuditError('BAD_RESULT', '成果字段不完整');
                    parsedSummary = await this.cacheResultSummary(cacheKey, filePath, r);
                }
                seenSessions.add(cacheKey);
                if (out.some(row => row.sessionId === parsedSummary.sessionId)) continue;
                this.legacyResults.add(parsedSummary.sessionId);
                out.push(summaryFrom(parsedSummary));
            }
            catch (e) {
                const msg = `有一份本机成果无法读取（${entry.name}）：${e instanceof Error ? e.message : String(e)}；其余成果不受影响。`;
                const wsSan = this.runs?.workspaceRootForSanitize?.();
                warnings.push(wsSan ? sanitizePathWarning(msg, [wsSan, this.root]) : msg);
            }
        }
        for (const key of this.resultSummaryCache.keys()) {
            if (!seenSessions.has(key)) this.resultSummaryCache.delete(key);
        }
        return { items: out.sort((a, b) => (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt)), warnings };
    }
    /** Serialize task cleanup with business writes and remove only verified same-session legacy output. */
    async deleteRun(sessionId: string, createdAt: string, cleanup?: (run: Run) => Promise<void>): Promise<void> {
        return this.writes.run(sessionId, async () => {
            if (!this.runs) throw new AuditError('RUN_NOT_FOUND', '该任务没有可核对的本轮目录', 404);
            await this.runs.deleteRun(sessionId, createdAt, async run => {
                const legacy = this.legacyDirectory(sessionId);
                let result: Result | undefined;
                try { result = await jsonFile<Result>(join(legacy, 'result.json')); }
                catch (error) { if (!isMissing(error)) throw error; }
                if (result) {
                    const sameWorkspace = resolve(result.workspace) === resolve(run.workspace)
                        || (await realpath(result.workspace).catch(() => resolve(result.workspace))) === (await realpath(run.workspace).catch(() => resolve(run.workspace)));
                    if (result.schemaVersion !== 1 || result.sessionId !== sessionId || !sameWorkspace)
                        throw new AuditError('RUN_DELETE_PATH', '历史成果与当前任务身份不匹配，未删除历史成果', 409);
                    if ((await lstat(legacy)).isSymbolicLink()) throw new AuditError('RUN_DELETE_PATH', '历史成果目录是链接，未执行删除', 409);
                    inside(await realpath(join(this.root, '成果')), await realpath(legacy));
                    await rm(legacy, { recursive: true, force: true });
                }
                await cleanup?.(run);
            });
            this.legacyResults.delete(sessionId);
            this.resultSummaryCache.delete(sessionId);
            this.resultSummaryCache.delete('legacy:' + hash(text(sessionId, 'sessionId', true)).slice(0, 32));
        });
    }
    async begin(ctx: SessionContext, value: unknown, originalItems?: readonly Item[]): Promise<Result> {
        return this.writes.run(ctx.sessionId, async () => {
            const incoming = registration(value);
            incoming.items = trustedCheckpoints(incoming.items, originalItems);
            try {
                const existing = await this.get(ctx.sessionId);
                if (existing.scope) validateChecklistScope(incoming.items, existing.scope);
                // Compare the full normalized definition, without touching saved output.
                const previous = registration(existing);
                // An old result is not migrated merely by repeating begin after an application upgrade.
                previous.items = trustedCheckpoints(previous.items, existing.items);
                const comparable = { ...incoming, items: incoming.items.map((item, index) => {
                    const prior = existing.items[index];
                    if (prior?.checkpoints !== undefined) return item;
                    const { checkpoints: _newDefinition, ...legacy } = item; return legacy;
                }) };
                if (JSON.stringify(comparable) === JSON.stringify(previous))
                    return existing;
                throw new AuditError('ALREADY_BEGUN', '本会话已建立审计成果，登记信息或事项清单与本次提供的内容不一致（'
                    + `已登记 ${existing.items.length} 项：${existing.items.map(i => i.id).join('、')}）。`
                    + '新增或修改事项须在原会话继续核对，或另建会话重新登记；不得静默替换已登记事项。', 409);
            }
            catch (e) {
                if (!(e instanceof AuditError && e.code === 'NOT_FOUND'))
                    throw e;
            }
            const run = await this.runs?.ensure(ctx, incoming.project.name, this.references.snapshot());
            if (run?.scope) validateChecklistScope(incoming.items, run.scope);
            const snapshot = run?.referenceSnapshot ?? this.references.snapshot();
            const result: Result = { schemaVersion: 1, sessionId: ctx.sessionId, workspace: resolve(ctx.workspace),
                project: { ...incoming.project, preparer: '', reviewer: '' },
                items: incoming.items, ...(run?.scope ? {scope: structuredClone(run.scope)} : {}), records: [], workpapers: [], referenceDigest: snapshot.digest, referenceSnapshot: snapshot, createdAt: run?.createdAt ?? now(), updatedAt: now(), completedAt: null, revision: 1, humanEdited: false, humanEditedItemIds: [] };
            await atomicJson(this.resultPath(ctx.sessionId), result);
            await this.cacheResultSummary(ctx.sessionId, this.resultPath(ctx.sessionId), result);
            await this.runs?.update(ctx.sessionId, {name: incoming.project.name || run?.name, status: 'running'});
            return result;
        });
    }
    private async evidence(workspace: string, raw: unknown, run?: Run, visualReads: SessionContext['visualReads'] = [], fieldPath = 'evidence', budget = {remaining: 12}): Promise<Evidence[]> {
        const checked = await Promise.allSettled(array(raw, '证据').map(async (v, index) => {
          try {
            const e = object(v, '证据');
            const path = text(e.path, '证据文件路径', true, 4000);
            const actual = await existingInside(workspace, path);
            if (run) {
                await existingInside(run.inputDirectory, actual);
                const normalized = (p: string) => process.platform === 'win32' ? resolve(workspace, p).toLowerCase() : resolve(workspace, p);
                if (!run.reads.some(read => normalized(read.path) === normalized(path))) throw new AuditError('EVIDENCE_NOT_READ', '该文件尚无本轮读取回执；请先读取与事项直接相关的原文再登记证据');
            }
            const quote = text(e.quote, '证据摘录');
            const observation = text(e.observation, '视觉观察');
            const support = text(e.support, '直接支撑的事实', Boolean(run), 2000);
            let position: Evidence['position'];
            if (e.position !== undefined) {
                const p = object(e.position, '原文位置');
                position = {};
                if (p.page !== undefined) position.page = int(p.page, 1, 1000000, 1);
                if (p.line !== undefined) position.line = int(p.line, 1, 10000000, 1);
                if (p.sheet !== undefined) position.sheet = text(p.sheet, '工作表', true, 500);
                if (p.range !== undefined) { position.range = text(p.range, '单元格范围', true, 100); if (!/^\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?$/i.test(position.range)) throw new AuditError('INVALID_POSITION', 'Excel位置须为A1或A1:B2形式'); }
            }
            let provenance: Pick<Evidence, 'receiptId' | 'origin' | 'visualCallId'> = {};
            if (run) {
                const key = (p: string) => { const value = resolve(workspace, p); return process.platform === 'win32' ? value.toLowerCase() : value; };
                const requested = text(e.receiptId, '读取回执ID');
                const reads = run.reads.filter(r => key(r.path) === key(path) && (!requested || r.id === requested));
                const origin = text(e.origin, '证据来源') || (quote ? 'text' : 'visual');
                if (!quote && !observation) {
                    const expectedOrigin = text(e.origin, '证据来源') || 'text';
                    const field = expectedOrigin === 'visual' ? 'observation' : 'quote';
                    const example = expectedOrigin === 'visual'
                        ? 'origin="visual"，quote留空，observation填写该页实际read_image后的观察，不能复制文本或编造观察。'
                        : 'origin="text"，observation留空，quote填写同一回执及位置的真实原文片段。';
                    throw new AuditError('EVIDENCE_CONTENT_REQUIRED', `${fieldPath}[${index}].${field} 缺少实际内容；${example}`
                        + evidenceSourceFeedback(reads, position, expectedOrigin, visualReads, key, budget));
                }
                if (origin !== 'text' && origin !== 'visual') throw new AuditError('EVIDENCE_ORIGIN_INVALID', '证据来源只能是text或visual');
                if (origin === 'text') {
                    const read = [...reads].reverse().find(r => quote && quoteInSource(quote, receiptSources(r, position)));
                    if (!read) {
                        const where = position?.sheet && position.range ? `${position.sheet}!${position.range}` : position?.page ? `物理第${position.page}页` : text(e.locator, '原文位置', false, 500).slice(0,140);
                        const parts = quote.split(/(?:…+|\.{3,}|[|｜])/u).filter(part => sourceText(part));
                        const unmatched = parts.find(part => !reads.some(r => quoteInSource(part, receiptSources(r, position)))) ?? quote;
                        const guide = position?.sheet || position?.range
                            ? 'Excel只引用实际单元格值，多值用省略号或|分段；坐标放position/locator，不写坐标=值或表格说明。'
                            : '使用audit_read返回的真实摘录，保留原文标点；同一回执内可用省略号或|分段，不拼入表头说明或目录输出。';
                        throw new AuditError('EVIDENCE_SOURCE_MISMATCH', `第${index+1}条证据 ${fieldPath}[${index}].quote（${basename(path).slice(0,180)}${where ? '；'+where : ''}）：摘录不属于对应已读原文片段或位置。需修正提交片段：${unmatched.trim().slice(0,180)}。${guide}所有分段须在同一实际回执及所选位置内；请只修正该条引用，保留其余合法证据。`
                            + evidenceSourceFeedback(reads, position, 'text', visualReads, key, budget));
                    }
                    if (observation) throw new AuditError('EVIDENCE_ORIGIN_INVALID', '视觉观察须单独使用visual来源及实际页图');
                    provenance = {receiptId: read.id, origin: 'text'};
                } else {
                    if (!observation || quote) throw new AuditError('EVIDENCE_ORIGIN_INVALID', '扫描页请填写实际observation并留空quote，不要求OCR逐字引用');
                    const read = [...reads].reverse().find(r => typeof r.imagePath === 'string' && (!position?.page || r.page === position.page) && visualReads?.some(v => key(v.imagePath) === key(r.imagePath as string)));
                    if (!read) throw new AuditError('EVIDENCE_VISUAL_NOT_READ', '对应原页尚无成功read_image调用；生成页图不等于视觉已读');
                    const visual = visualReads!.find(v => key(v.imagePath) === key(read.imagePath as string))!;
                    provenance = {receiptId: read.id, origin: 'visual', visualCallId: visual.callId};
                }
            }
            return { path, locator: text(e.locator, '页码、单元格或段落定位', true, 500), quote, ...(observation ? { observation } : {}), ...(support ? {support} : {}), ...(position ? {position} : {}), ...provenance };
          } catch (error) {
              if (error instanceof AuditError && !error.message.includes(`${fieldPath}[${index}]`))
                  throw new AuditError(error.code, `${fieldPath}[${index}]：${error.message}；请只修正该条，保留其余合法证据。`, error.status);
              throw error;
          }
        }));
        throwEvidenceFailures(checked.flatMap(result => result.status === 'rejected' ? [result.reason] : []));
        return checked.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    }
    async writeRecord(ctx: SessionContext, value: unknown): Promise<AuditRecord> {
        return this.writes.run(ctx.sessionId, async () => {
            const r = await this.get(ctx.sessionId);
            this.checkContext(r, ctx);
            const references = await this.referencesFor(ctx.sessionId);
            const run = this.runs?.directory(ctx.sessionId) ? await this.runs.read(ctx.sessionId) : undefined;
            if (run?.scope || r.scope) validateChecklistScope(r.items, (run?.scope ?? r.scope)!);
            const x = object(value, '记录');
            const itemId = text(x.itemId, 'itemId', true);
            // Once a user has edited saved text, do not let the Agent replace that same item's
            // record. Other not-yet-recorded items may still continue normally.
            const protectedItems = new Set(r.humanEditedItemIds ?? (r.humanEdited ? r.records.map(v => v.itemId) : []));
            if (protectedItems.has(itemId))
                throw new AuditError('DRAFT_PROTECTED', '该事项已有人工编辑内容；请在审计过程对应事项中修改，其他事项仍可继续审计', 409);
            const at = r.items.findIndex(i => i.id === itemId);
            if (at < 0)
                throw new AuditError('UNKNOWN_ITEM', '记录对应事项不存在');
            const rawFindings = array(x.findings, '问题').map(raw => object(raw, '问题'));
            const budget = {remaining: 12};
            const evidenceGroups = await Promise.allSettled([
                this.evidence(r.workspace, x.evidence, run, ctx.visualReads, 'evidence', budget),
                ...rawFindings.map((f, i) => this.evidence(r.workspace, f.evidence, run, ctx.visualReads, `findings[${i}].evidence`, budget)),
            ]);
            const evidenceErrors = evidenceGroups.flatMap(group => group.status === 'rejected' ? [group.reason] : []);
            throwEvidenceFailures(evidenceErrors);
            const evidenceValues = evidenceGroups.flatMap(group => group.status === 'fulfilled' ? [group.value] : []);
            const evidence = evidenceValues[0]!;
            const checks = checkpointResults(r.items[at]!.checkpoints, x.checks, evidence);
            const findings: Finding[] = [];
            for (const [i, f] of rawFindings.entries()) findings.push(normalizeFinding(f, `${itemId}-f${i + 1}`, evidenceValues[i + 1]!, references, Boolean(run)));
            const unresolvedChecks = checks?.some(check => check.status !== 'supported') ?? false;
            const outcome = findings.some(f => f.kind === 'confirmed') ? 'issue' : findings.length || unresolvedChecks ? 'insufficient' : 'no_issue';
            if (x.outcome === 'no_issue' && unresolvedChecks)
                throw new AuditError('CHECKPOINT_OUTCOME_CONFLICT', '仍有反证、缺证、读取受阻或待核查点，不能把整个事项标为未发现问题');
            if (x.outcome !== undefined && x.outcome !== outcome)
                throw new AuditError('INCONSISTENT_OUTCOME', '记录判断与问题内容不一致；读取失败应先解决，不得用证据不足代替');
            if (!evidence.length && !findings.length && !unresolvedChecks)
                throw new AuditError('MISSING_EVIDENCE', '未发现问题的记录也必须说明核查的资料与事实');
            const record: AuditRecord = { id: `record-${at + 1}`, itemId, index: `JL-${r.project.indexPrefix}-${String(at + 1).padStart(2, '0')}`, title: r.items[at]!.title, outcome, body: text(x.body, '审计事项记录正文', true), evidence, findings, attachments: text(x.attachments, '附件说明'), feedback: '', ...(checks ? { checks } : {}) };
            r.records = r.records.filter(v => v.itemId !== itemId).concat(record).sort((a, b) => r.items.findIndex(i => i.id === a.itemId) - r.items.findIndex(i => i.id === b.itemId));
            const paper = workpaperForRecord(r, record);
            r.workpapers = r.workpapers.filter(w => !w.recordIds.includes(record.id));
            if (paper) r.workpapers.push(paper);
            r.workpapers.sort((a, b) => r.records.findIndex(x => a.recordIds.includes(x.id)) - r.records.findIndex(x => b.recordIds.includes(x.id)));
            r.completedAt = null;
            r.updatedAt = now();
            r.revision++;
            await atomicJson(this.resultPath(ctx.sessionId), r);
            await this.cacheResultSummary(ctx.sessionId, this.resultPath(ctx.sessionId), r);
            return record;
        });
    }
    async writeRecordWithGuidance(ctx: SessionContext, value: unknown): Promise<AuditRecord & { auditProgress?: ReturnType<typeof buildAuditProgress>; advisories?: string[] }> {
        const record = await this.writeRecord(ctx, value);
        const result = await this.get(ctx.sessionId).catch(() => null);
        const refs = await this.referencesFor(ctx.sessionId).catch(() => this.references);
        const advisories = buildRecordAdvisories(record, refs);
        const auditProgress = result ? buildAuditProgress(result) : undefined;
        return {
            ...record,
            ...(auditProgress ? { auditProgress } : {}),
            ...(advisories.length ? { advisories } : {}),
        };
    }
    async finish(ctx: SessionContext): Promise<{
        result: Result;
        warnings: string[];
        directory: string;
    }> {
        return this.writes.run(ctx.sessionId, async () => {
            const r = await this.get(ctx.sessionId);
            this.checkContext(r, ctx);
            const run = this.runs?.directory(ctx.sessionId) ? await this.runs.read(ctx.sessionId) : undefined;
            if (run?.scope || r.scope) validateChecklistScope(r.items, (run?.scope ?? r.scope)!);
            if (r.items.some(item => item.checkpoints) && !auditCoverageComplete(r))
                throw new AuditError('CHECKPOINT_REVIEW_INCOMPLETE', '仍有事项或核查点待核查、读取受阻；当前记录已保留，请继续处理后再完成审计');
            if (!r.completedAt) {
                r.completedAt = now();
                r.updatedAt = now();
                r.revision++;
                await atomicJson(this.resultPath(ctx.sessionId), r);
                await this.cacheResultSummary(ctx.sessionId, this.resultPath(ctx.sessionId), r);
            }
            return { result: r, warnings: qualityWarnings(r), directory: this.directory(ctx.sessionId) };
        });
    }
    /** Human editor updates only visible output fields. Session, input items and source links remain stable. */
    async save(sessionId: string, revision: number, value: unknown): Promise<Result> {
        return this.writes.run(sessionId, async () => {
            const r = await this.get(sessionId);
            const references = await this.referencesFor(sessionId);
            const run = this.runs?.directory(sessionId) ? await this.runs.read(sessionId) : undefined;
            // A human may retain an already verified native visual read while editing its
            // observation. New file/page associations still require fresh provenance.
            const visualReads: NonNullable<SessionContext['visualReads']> = [];
            if (run) for (const old of r.records.flatMap(rec => [...rec.evidence, ...rec.findings.flatMap(f => f.evidence)])) {
                const read = run.reads.find(read => read.id === old.receiptId);
                if (old.origin === 'visual' && old.visualCallId && typeof read?.imagePath === 'string') visualReads.push({imagePath: read.imagePath, callId: old.visualCallId});
            }
            if (revision !== r.revision)
                throw new AuditError('REVISION_CONFLICT', '文件已被另一窗口更新，请重新读取后保存；当前修改未覆盖', 409);
            const v = object(value), p = object(v.project, '项目信息');
            for (const key of ['name', 'auditee', 'date', 'indexPrefix', 'preparer', 'reviewer'] as const)
                r.project[key] = text(p[key], key, false, 500);
            const records = array(v.records, '记录');
            const workpapers = array(v.workpapers, '底稿');
            if (records.length < r.records.length || records.length > r.items.length || workpapers.length !== r.workpapers.length)
                throw new AuditError('STRUCTURE_CHANGED', '编辑不能遗漏记录或底稿；请重新读取成果');
            const recordIds = new Set<string>(), paperIds = new Set<string>();
            // Legacy results predate item-level tracking: a human-edited result without
            // the list conservatively protects every recorded item.
            const editedItemIds = new Set(r.humanEditedItemIds ?? (r.humanEdited ? r.records.map(x => x.itemId) : []));
            const renumbered: { previousIndex: string; currentIndex: string }[] = [];
            for (const raw of records) {
                const x = object(raw), id = text(x.id, '记录ID', true);
                if (recordIds.has(id))
                    throw new AuditError('DUPLICATE_RECORD', '记录ID重复');
                recordIds.add(id);
                let rec = r.records.find(z => z.id === id);
                if (!rec) {
                    const itemId = text(x.itemId, '事项ID', true), at = r.items.findIndex(item => item.id === itemId);
                    if (at < 0 || r.records.some(record => record.itemId === itemId) || id !== `record-${at + 1}`) throw new AuditError('UNKNOWN_RECORD', '记录须对应已登记的原事项，不能新增或替换事项');
                    rec = {id,itemId,index:`JL-${r.project.indexPrefix}-${String(at+1).padStart(2,'0')}`,title:r.items[at]!.title,outcome:'insufficient',body:'',attachments:'',feedback:'',evidence:[],findings:[]};
                    r.records.push(rec);
                }
                const previousIndex = rec.index;
                const beforeRecord = recordSnapshot(rec);
                const oldEvidence = rec.evidence, oldChecks = rec.checks;
                if (x.evidence !== undefined && JSON.stringify(x.evidence) !== JSON.stringify(rec.evidence)) rec.evidence = await this.evidence(r.workspace, x.evidence, run, visualReads);
                const item = r.items.find(item => item.id === rec.itemId)!;
                const submittedChecks = x.checks === undefined ? oldChecks : x.checks;
                if (oldChecks && JSON.stringify(submittedChecks) === JSON.stringify(oldChecks)
                    && oldChecks.some(check => check.evidenceLinks.some(link => evidenceIdentity(oldEvidence[link.evidenceIndex]) !== evidenceIdentity(rec.evidence[link.evidenceIndex]))))
                    throw new AuditError('CHECKPOINT_LINK_CHANGED', '证据删除、换序或原文位置变更后须明确更新核查点关联；不能让原索引指向另一条原文');
                const editedChecks = checkpointResults(item.checkpoints, submittedChecks, rec.evidence);
                if (editedChecks) rec.checks = editedChecks;
                for (const k of ['index', 'title', 'body', 'attachments', 'feedback'] as const)
                    rec[k] = text(x[k], k, k === 'body');
                if (rec.index !== previousIndex)
                    renumbered.push({ previousIndex, currentIndex: rec.index });
                if (x.findings !== undefined) {
                    const fs = array(x.findings, '问题');
                    const seenFindings = new Set<string>();
                    const kept: Finding[] = [];
                    for (const [findingIndex, rawf] of fs.entries()) {
                        const f = object(rawf);
                        const fid = text(f.id, '问题ID', true);
                        if (seenFindings.has(fid))
                            throw new AuditError('DUPLICATE_FINDING', '问题ID重复');
                        seenFindings.add(fid);
                        const previous = rec.findings.find(z => z.id === fid);
                        const ev = previous && (f.evidence === undefined || JSON.stringify(f.evidence) === JSON.stringify(previous.evidence))
                            ? previous.evidence : await this.evidence(r.workspace, f.evidence, run, visualReads, `findings[${findingIndex}].evidence`);
                        kept.push(normalizeFinding({...previous,...f},fid,ev,references,Boolean(run) && !previous,
                            Boolean(previous?.kind==='confirmed'&&!previous.evidence.length&&(f.evidence===undefined||JSON.stringify(f.evidence)===JSON.stringify(previous.evidence))&&f.kind===previous.kind)));
                    }
                    rec.findings = kept;
                }
                rec.outcome = rec.findings.some(f => f.kind === 'confirmed') ? 'issue' : rec.findings.length || rec.checks?.some(check => check.status !== 'supported') ? 'insufficient' : 'no_issue';
                const afterRecord = recordSnapshot(rec);
                if (afterRecord !== beforeRecord) editedItemIds.add(rec.itemId);
            }
            if (r.records.some(record => !recordIds.has(record.id))) throw new AuditError('STRUCTURE_CHANGED', '编辑不能遗漏原有事项记录');
            r.records.sort((a,b)=>r.items.findIndex(item=>item.id===a.itemId)-r.items.findIndex(item=>item.id===b.itemId));
            const generated = aggregate(r);
            const generatedById = new Map(generated.map(w => [w.id, w]));
            for (const raw of workpapers) {
                const x = object(raw), id = text(x.id, '底稿ID', true);
                if (paperIds.has(id))
                    throw new AuditError('DUPLICATE_PAPER', '底稿ID重复');
                paperIds.add(id);
                const w = generatedById.get(id);
                if (!w) continue;
                const previous = r.workpapers.find(paper=>paper.id===id);
                // A review changes the canonical item, not an untouched stale workpaper form.
                if (previous && paperSnapshot(previous) === paperSnapshot(x as unknown as Workpaper)) continue;
                const beforePaper = paperSnapshot(w);
                for (const k of ['index', 'title', 'body', 'policyBasis', 'suggestion', 'remediation', 'auditeeOpinion'] as const)
                    w[k] = text(x[k], k, k === 'body');
                const afterPaper = paperSnapshot(w);
                if (afterPaper !== beforePaper) {
                    for (const rec of r.records)
                        if (w.recordIds.includes(rec.id)) editedItemIds.add(rec.itemId);
                }
            }
            r.workpapers = generated;
            // Record indexes appear verbatim inside generated workpaper bodies. Renumbering a
            // record must follow through, or a workpaper would cite a stale index. Applied after
            // the field loop above, which would otherwise restore the caller's stale payload.
            for (const { previousIndex, currentIndex } of renumbered) {
                for (const w of r.workpapers) {
                    if (w.body.includes(previousIndex))
                        w.body = w.body.split(previousIndex).join(currentIndex);
                }
            }
            r.humanEdited = true;
            r.humanEditedItemIds = [...editedItemIds];
            const reviewIncomplete = r.items.some(item => item.checkpoints) && !auditCoverageComplete(r);
            if (reviewIncomplete) r.completedAt = null;
            r.revision++;
            r.updatedAt = now();
            await atomicJson(this.resultPath(sessionId), r);
            await this.cacheResultSummary(sessionId, this.resultPath(sessionId), r);
            if (reviewIncomplete) await this.runs?.update(sessionId, { status: 'paused' }, run => run.status === 'completed');
            return r;
        });
    }
    private checkContext(r: Result, c: SessionContext) { if (resolve(r.workspace) !== resolve(c.workspace))
        throw new AuditError('WORKSPACE_CHANGED', '会话工作目录已变化，请使用原目录或新建审计会话'); }
}
/** One audit item stays one business unit. Only confirmed issues create a workpaper. */
export function aggregate(result: Result): Workpaper[] {
    return result.records.map(r => workpaperForRecord(result, r)).filter((w): w is Workpaper => Boolean(w));
}
function workpaperForRecord(result: Result, r: AuditRecord): Workpaper | null {
    const findings = r.findings.filter(f => f.kind === 'confirmed');
    if (!findings.length) return null;
    const classified = findings.find(f => f.classification) ?? findings[0]!;
    const policies = [...new Map(findings.flatMap(f => f.policies).map(p => [p.id, p])).values()];
    const body = findings.map((f, i) => findings.length > 1 ? `${i + 1}. ${f.body}` : f.body).join('\n\n');
    const basis = policies.map(p => `《${p.name}》（${p.documentNumber}）${p.article}：“${p.text}”`).join('\n\n');
    const applicability = [...new Set(findings.map(f => f.applicability).filter(Boolean))].join('\n');
    const pos = Math.max(0, result.items.findIndex(i => i.id === r.itemId));
    return {
        id: 'paper-' + r.id, index: `DG-${result.project.indexPrefix}-${String(pos + 1).padStart(2, '0')}`,
        classificationId: classified.classificationId, classification: classified.classification,
        title: r.title, body, recordIds: [r.id], findingIds: findings.map(f => f.id), policies,
        policyBasis: basis + (basis && applicability ? '\n\n' : '') + (applicability ? '适用说明：\n' + applicability : ''),
        suggestion: [...new Set(findings.map(f => f.suggestion).filter(Boolean))].join('\n'),
        remediation: '', auditeeOpinion: ''
    };
}
export function qualityWarnings(r: Result): string[] {
    const warnings: string[] = [];
    if (!r.project.auditee)
        warnings.push('被审计单位尚未填写');
    if (!r.project.date)
        warnings.push('审计日期尚未填写');
    if (!auditCoverageComplete(r))
        warnings.push(r.items.some(item => item.checkpoints) ? '原事项或核查点尚未全部核查，读取受阻部分仍待处理' : '记录未覆盖全部事项');
    for (const w of r.workpapers) {
        if (!w.classification)
            warnings.push(`${w.index} 尚未匹配三级问题分类`);
    }
    for (const rec of r.records) {
        if (/到现场|现场检查发现/.test(rec.body))
            warnings.push(`${rec.index} 含现场检查表述，请确认有相应事实来源`);
        if (/全面深入|闭环赋能|显著提升|存在一定不足/.test(rec.body))
            warnings.push(`${rec.index} 建议改用具体事实描述`);
    }
    return warnings;
}
export function buildAuditProgress(r: Result): {
    recordedCount: number;
    totalItems: number;
    remainingCount: number;
    remainingItems: { id: string; title: string; source: string }[];
} {
    const recordedIds = new Set(r.records.map(rec => rec.itemId));
    const remaining = r.items.filter(item => !recordedIds.has(item.id));
    return {
        recordedCount: r.records.length,
        totalItems: r.items.length,
        remainingCount: remaining.length,
        remainingItems: remaining.slice(0, 8).map(item => ({ id: item.id, title: item.title, source: item.source })),
    };
}
export function buildRecordAdvisories(record: AuditRecord, references?: References): string[] {
    const advisories: string[] = [];
    const unresolvedRe = /(?:待核实|尚未核实|无法确认|尚不能确认|待补充|未能确认|尚不明确)/u;
    if (record.outcome === 'no_issue' && unresolvedRe.test(record.body)) {
        advisories.push('自检提示：本事项 outcome 为 no_issue（未发现问题），但记录正文中含有“待核实/无法确认”等未闭合表述；若关键判断前提尚未闭合，可核对是否应调整为 insufficient（如仅为不影响结论的旁支说明可忽略）。');
    }
    for (const [idx, f] of record.findings.entries()) {
        if (f.kind === 'confirmed' && unresolvedRe.test(f.body)) {
            advisories.push(`自检提示：findings[${idx}] 标记为 confirmed（已确认问题），但问题描述中含有待核/无法确认表述；请确认已证差异与未闭合前提是否已清晰切分（未闭合部分可单独拆为 insufficient）。`);
        }
        if (f.kind === 'confirmed' && !f.classificationId && (references?.classifications.length ?? 0) > 0) {
            advisories.push(`自检提示：findings[${idx}] 已确认问题尚未填写三级问题分类 classificationId；可调用 audit_reference(kind="classification") 检索匹配，若本轮参考库确无适用分类可保持留空。`);
        }
        if (f.kind === 'confirmed' && !f.suggestion.trim()) {
            advisories.push(`自检提示：findings[${idx}] 已确认问题尚未填写审计建议 suggestion；建议针对已证差异补充核减、整改或补签建议。`);
        }
    }
    return advisories;
}
/** Completion is row/identity coverage, not a count that extra or duplicate records can satisfy. */
export function auditCoverageComplete(r: Result): boolean {
    try { if (r.scope) validateChecklistScope(r.items, r.scope); } catch { return false; }
    const expected = new Set(r.items.map(item => item.id)), actual = new Set(r.records.map(record => record.itemId));
    return expected.size === r.items.length && actual.size === r.records.length && expected.size === actual.size
        && [...expected].every(id => actual.has(id))
        && r.items.every(item => !item.checkpoints || (() => {
            const record = r.records.find(record => record.itemId === item.id);
            try {
                const checks = checkpointResults(item.checkpoints, record?.checks, record?.evidence ?? []);
                return Boolean(checks?.every(check => check.status !== 'pending' && check.status !== 'blocked'));
            } catch { return false; }
        })());
}
