import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AuditError, hash, isMissing, KeyedWrites, replaceFile } from './util.js';
import type { Classification, Policy } from './types.js';
/** RFC-4180 style CSV records, including quoted newlines; never split CSV on each LF. */
export function csvRows(raw: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quote = false;
    raw = raw.replace(/^\uFEFF/, '');
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]!;
        if (c === '"') {
            if (quote && raw[i + 1] === '"') {
                field += '"';
                i++;
            }
            else if (!field || quote)
                quote = !quote;
            else
                field += c;
        }
        else if (c === ',' && !quote) {
            row.push(field);
            field = '';
        }
        else if ((c === '\n' || c === '\r') && !quote) {
            if (c === '\r' && raw[i + 1] === '\n')
                i++;
            row.push(field);
            if (row.some(x => x.trim()))
                rows.push(row);
            row = [];
            field = '';
        }
        else
            field += c;
    }
    if (quote)
        throw new AuditError('INVALID_CSV', 'CSV引号未闭合');
    row.push(field);
    if (row.some(x => x.trim()))
        rows.push(row);
    return rows;
}
function slices(raw: string): string[] { return csvRows(raw).map(r => r.length > 1 ? r.slice(1).join(',') : r[0]!).filter(v => v && v.trim() !== '切片' && !v.includes('ARG0-ARG11')); }
function terms(q: string): { ngrams3: string[]; ngrams2: string[]; alnum: string[]; hanChars: string[] } {
    const ngrams3 = new Set<string>();
    const ngrams2 = new Set<string>();
    const alnum = new Set<string>();
    const hanChars = new Set<string>();
    const norm = q.normalize('NFKC').toLowerCase();
    for (const w of norm.match(/[a-z0-9]+(?:[-_./][a-z0-9]+)*|[\p{Script=Han}]+/gu) ?? []) {
        if (/^[a-z0-9]/.test(w)) {
            if (w.length >= 2) alnum.add(w);
            for (const sub of w.split(/[-_./]+/).filter(s => s.length >= 2)) alnum.add(sub);
        } else {
            for (const ch of w) hanChars.add(ch);
            for (let i = 0; i < w.length - 1; i++) ngrams2.add(w.slice(i, i + 2));
            for (let i = 0; i < w.length - 2; i++) ngrams3.add(w.slice(i, i + 3));
        }
    }
    return { ngrams3: [...ngrams3], ngrams2: [...ngrams2], alnum: [...alnum], hanChars: [...hanChars] };
}
function parsePolicies(raw: string): Policy[] {
    const structured = structuredRows(raw, ['id', 'documentNumber', 'name', 'article', 'text']);
    if (structured) return unique(structured.map(row => policyEntry(Object.fromEntries(['id', 'documentNumber', 'name', 'article', 'text'].map((key, i) => [key, row[i]])))));
    const entries = slices(raw);
    if (!entries.length) throw new AuditError('EMPTY_REFERENCES', '政策文件没有有效内容；清空政策请使用结构化CSV表头');
    return unique(entries.map(slice => {
        const m = /^([\s\S]*?)-\s*第[^-]+章[^-]*-\s*(第[^-]+条)\s*-([\s\S]+)$/.exec(slice);
        const boundary = m?.[1]?.lastIndexOf('-') ?? -1;
        if (!m || boundary < 1)
            throw new AuditError('INVALID_POLICY_CSV', '制度切片无法识别文号、名称、条号：' + slice.slice(0, 90));
        return { id: 'policy_' + hash(slice).slice(0, 20), documentNumber: m[1]!.slice(0, boundary).trim(), name: m[1]!.slice(boundary + 1).trim(), article: m[2]!.trim(), text: m[3]!.trim() };
    }));
}
function parseClassifications(raw: string): Classification[] {
    const structured = structuredRows(raw, ['id', 'level1', 'level2', 'level3', 'examples']);
    if (structured) {
        const values = unique(structured.map(row => {
            let examples: unknown;
            try { examples = JSON.parse(row[4]!); } catch { throw new AuditError('INVALID_REFERENCE', '分类examples必须是JSON字符串数组'); }
            return classificationEntry({ id: row[0], levels: row.slice(1, 4), examples });
        }));
        if (!values.length) throw new AuditError('EMPTY_REFERENCES', '分类文件没有有效内容');
        return values;
    }
    const groups = new Map<string, Classification>();
    for (const slice of slices(raw)) {
        const parts = slice.split('-').map(v => v.trim());
        if (parts.length < 3)
            throw new AuditError('INVALID_CLASS_CSV', '分类必须具有三级路径：' + slice.slice(0, 80));
        const levels: [
            string,
            string,
            string
        ] = [parts[0]!, parts[1]!, parts[2]!];
        const key = JSON.stringify(levels);
        if (!groups.has(key))
            groups.set(key, { id: 'class_' + hash(key).slice(0, 20), levels, examples: [] });
        const example = parts.slice(3).join('-');
        if (example && !groups.get(key)!.examples.includes(example))
            groups.get(key)!.examples.push(example);
    }
    if (!groups.size)
        throw new AuditError('EMPTY_REFERENCES', '分类文件没有有效内容');
    return [...groups.values()];
}
export class References {
    policies: Policy[] = [];
    classifications: Classification[] = [];
    digest = '';
    private writes = new KeyedWrites();
    private state: Record<ReferenceKind, ReferenceState> = {
        policy: { count: 0, valid: false, error: '尚未加载', source: '' },
        classification: { count: 0, valid: false, error: '尚未加载', source: '' },
    };
    private raw: Record<ReferenceKind, string> = { policy: '', classification: '' };
    constructor(readonly bundledRoot: string, readonly overrideRoot: string) { }
    private async content(kind: ReferenceKind) {
        const name = fileName(kind);
        try { return { raw: await readFile(join(this.overrideRoot, name), 'utf8'), source: 'override' }; }
        catch (e) {
            if (!isMissing(e)) throw e;
            return { raw: await readFile(join(this.bundledRoot, name), 'utf8'), source: 'bundled' };
        }
    }
    async load(): Promise<void> {
        const c = await this.content('classification');
        const classifications = parseClassifications(c.raw);
        let p = { raw: '', source: 'unavailable' }, policies: Policy[] = [], error = '';
        try { p = await this.content('policy'); policies = parsePolicies(p.raw); }
        catch (e) { error = e instanceof Error ? e.message : String(e); }
        this.raw = { policy: p.raw, classification: c.raw };
        this.policies = policies; this.classifications = classifications;
        this.state = {
            policy: { count: policies.length, valid: !error, error, source: p.source },
            classification: { count: classifications.length, valid: true, error: '', source: c.source },
        };
        this.digest = hash(p.raw + '\0' + c.raw);
    }
    /** Apply an authenticated shared reference bundle pulled from the platform service without mutating bundled files. */
    applySharedBundle(policyRaw: string, classificationRaw: string): ReferenceStatus {
        const classifications = parseClassifications(classificationRaw);
        let policies: Policy[] = [], error = '';
        try { policies = parsePolicies(policyRaw); }
        catch (e) { error = e instanceof Error ? e.message : String(e); }
        this.raw = { policy: policyRaw, classification: classificationRaw };
        this.policies = policies;
        this.classifications = classifications;
        this.state = {
            policy: { count: policies.length, valid: !error, error, source: 'shared' },
            classification: { count: classifications.length, valid: true, error: '', source: 'shared' },
        };
        this.digest = hash(policyRaw + '\0' + classificationRaw);
        return this.status();
    }
    status(): ReferenceStatus { return structuredClone({ digest: this.digest, ...this.state }); }
    snapshot(): ReferenceSnapshot { return structuredClone({ digest: this.digest, policies: this.policies, classifications: this.classifications, status: this.status() }); }
    static fromSnapshot(snapshot: ReferenceSnapshot): References {
        const frozen = new References('', '');
        frozen.policies = structuredClone(snapshot.policies);
        frozen.classifications = structuredClone(snapshot.classifications);
        frozen.digest = snapshot.digest;
        for (const kind of ['policy', 'classification'] as const) {
            const count = kind === 'policy' ? frozen.policies.length : frozen.classifications.length;
            frozen.state[kind] = snapshot.status?.[kind]
                ? { ...structuredClone(snapshot.status[kind]), count, source: 'run-snapshot' }
                : { count, valid: count > 0, error: count > 0 ? '' : '该历史快照未记录参考库加载状态', source: 'run-snapshot' };
        }
        return frozen;
    }
    policy(id: string): Policy { const v = this.policies.find(p => p.id === id); if (!v)
        throw new AuditError('UNKNOWN_POLICY', '政策ID不在本地参考文件中：' + id); return structuredClone(v); }
    classification(id: string): Classification { const v = this.classifications.find(p => p.id === id); if (!v)
        throw new AuditError('UNKNOWN_CLASS', '分类ID不在本地参考文件中：' + id); return structuredClone(v); }
    search(kind: 'policy' | 'classification', query: string, limit = 12, offset = 0, matchMode: 'ranked' | 'all' = 'ranked') {
        fileName(kind);
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000 || !Number.isInteger(offset) || offset < 0)
            throw new AuditError('INVALID_REFERENCE', '参考库分页参数无效');
        const all = kind === 'policy' ? this.policies : this.classifications;
        const cleanQuery = query.trim();
        if (!cleanQuery) {
            return { digest: this.digest, total: all.length, offset, results: structuredClone(all.slice(offset, offset + limit)), nextOffset: offset + limit < all.length ? offset + limit : null };
        }
        if (matchMode === 'all') {
            const words = cleanQuery.normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
            const matched = all.filter(value => {
                const s = JSON.stringify(value).normalize('NFKC').toLowerCase();
                return words.every(w => s.includes(w));
            });
            return { digest: this.digest, total: matched.length, offset, results: structuredClone(matched.slice(offset, offset + limit)), nextOffset: offset + limit < matched.length ? offset + limit : null };
        }
        // Dynamic IDF + multi-granularity field-weighted scoring so abbreviations like "质保金"
        // match "质量保证金" and "签章" matches "签字盖章" without hardcoding domain dictionaries.
        const normQuery = cleanQuery.normalize('NFKC').toLowerCase();
        const parsed = terms(cleanQuery);
        const docs = all.map(value => {
            if (kind === 'policy') {
                const p = value as Policy;
                const primary = `${p.name} ${p.documentNumber} ${p.article}`.normalize('NFKC').toLowerCase();
                const full = `${primary} ${p.text} ${p.id}`.normalize('NFKC').toLowerCase();
                return { primary, full };
            }
            const c = value as Classification;
            const primary = `${c.levels[2]} ${c.levels[1]} ${c.levels[0]}`.normalize('NFKC').toLowerCase();
            const full = `${primary} ${c.examples.join(' ')} ${c.id}`.normalize('NFKC').toLowerCase();
            return { primary, full };
        });
        const totalDocs = Math.max(1, docs.length);
        const idfOf = (tok: string): number => {
            let df = 0;
            for (const d of docs) if (d.full.includes(tok)) df++;
            return df === 0 ? 0 : Math.log(1 + totalDocs / df);
        };
        const idf3 = new Map(parsed.ngrams3.map(t => [t, idfOf(t)]));
        const idf2 = new Map(parsed.ngrams2.map(t => [t, idfOf(t)]));
        const idfAlnum = new Map(parsed.alnum.map(t => [t, idfOf(t)]));
        const idfChar = new Map(parsed.hanChars.map(t => [t, idfOf(t)]));
        const scored = all.map((value, i) => {
            const { primary, full } = docs[i]!;
            let score = 0;
            if (primary.includes(normQuery)) score += 160;
            else if (full.includes(normQuery)) score += 100;
            for (const t of parsed.alnum) {
                const w = idfAlnum.get(t) ?? 0;
                if (w > 0 && full.includes(t)) score += (primary.includes(t) ? 14 : 9) * w;
            }
            for (const t of parsed.ngrams3) {
                const w = idf3.get(t) ?? 0;
                if (w > 0 && full.includes(t)) score += (primary.includes(t) ? 12 : 7) * w;
            }
            for (const t of parsed.ngrams2) {
                const w = idf2.get(t) ?? 0;
                if (w > 0 && full.includes(t)) score += (primary.includes(t) ? 7 : 4) * w;
            }
            let charHits = 0;
            let charScore = 0;
            for (const ch of parsed.hanChars) {
                const w = idfChar.get(ch) ?? 0;
                // Ubiquitous stop-characters appearing in >65% of entries carry negligible weight
                if (w > 0.9 && full.includes(ch)) {
                    charHits++;
                    charScore += (primary.includes(ch) ? 2.2 : 1.1) * w;
                }
            }
            if (charHits >= Math.min(2, parsed.hanChars.length)) {
                score += charScore;
            }
            return { value, i, score };
        })
            .filter(x => x.score > 0)
            .sort((a, b) => b.score - a.score || a.i - b.i);
        return { digest: this.digest, total: scored.length, offset, results: structuredClone(scored.slice(offset, offset + limit).map(x => x.value)), nextOffset: offset + limit < scored.length ? offset + limit : null };
    }
    exportCsv(kind: ReferenceKind): string {
        fileName(kind);
        if (!this.state[kind].valid) throw new AuditError('INVALID_REFERENCES', this.state[kind].error);
        return serialize(kind, kind === 'policy' ? this.policies : this.classifications);
    }
    /** Legacy path API remains supported. New callers must supply the observed digest. */
    async update(kind: ReferenceKind, source: string, expectedDigest?: string): Promise<ReferenceStatus> {
        const version = expectedDigest ?? this.digest;
        return this.importCsv(kind, await readFile(source, 'utf8'), version);
    }
    async importCsv(kind: ReferenceKind, raw: string, expectedDigest: string): Promise<ReferenceStatus> {
        fileName(kind);
        return this.writes.run('references', async () => {
            await this.checkVersion(expectedDigest);
            await this.commit(kind, raw);
            return this.status();
        });
    }
    async upsert(kind: ReferenceKind, value: unknown, expectedDigest: string): Promise<{ entry: Policy | Classification; status: ReferenceStatus }> {
        fileName(kind);
        return this.writes.run('references', async () => {
            await this.checkVersion(expectedDigest);
            if (!this.state[kind].valid) throw new AuditError('INVALID_REFERENCES', '请先导入有效CSV修复参考库：' + this.state[kind].error);
            const input = record(value);
            const all: (Policy | Classification)[] = structuredClone(kind === 'policy' ? this.policies : this.classifications);
            const id = input.id === undefined || input.id === '' ? null : required(input.id, 'ID');
            const at = id ? all.findIndex(v => v.id === id) : -1;
            if (id && at < 0) throw new AuditError('UNKNOWN_REFERENCE', '要修改的参考条目不存在：' + id, 404);
            const entry = kind === 'policy' ? policyEntry({ ...input, id: id ?? 'policy_' + randomUUID() }) : classificationEntry({ ...input, id: id ?? 'class_' + randomUUID() });
            if (at >= 0) all[at] = entry; else all.push(entry);
            await this.commit(kind, serialize(kind, all));
            return { entry: structuredClone(entry), status: this.status() };
        });
    }
    async remove(kind: ReferenceKind, id: string, expectedDigest: string): Promise<ReferenceStatus> {
        fileName(kind);
        return this.writes.run('references', async () => {
            await this.checkVersion(expectedDigest);
            const all = kind === 'policy' ? this.policies : this.classifications;
            if (!all.some(v => v.id === id)) throw new AuditError('UNKNOWN_REFERENCE', '要删除的参考条目不存在：' + id, 404);
            await this.commit(kind, serialize(kind, all.filter(v => v.id !== id)));
            return this.status();
        });
    }
    private async checkVersion(expectedDigest: string): Promise<void> {
        // Reload disk under this Host's write lock to detect edits made since the
        // caller read it. This is not an interprocess transaction/lock.
        await this.load();
        if (!expectedDigest || expectedDigest !== this.digest)
            throw new AuditError('REVISION_CONFLICT', '参考库已更新，请重新读取后保存；本次修改未覆盖', 409);
    }
    private async commit(kind: ReferenceKind, raw: string): Promise<void> {
        const values = kind === 'policy' ? parsePolicies(raw) : parseClassifications(raw);
        const destination = join(this.overrideRoot, fileName(kind));
        await mkdir(this.overrideRoot, { recursive: true });
        const temporary = destination + '.' + randomUUID() + '.tmp';
        try {
            await writeFile(temporary, raw, { encoding: 'utf8', flag: 'wx' });
            await replaceFile(temporary, destination);
        } finally { await rm(temporary, { force: true }).catch(() => undefined); }
        this.raw[kind] = raw;
        if (kind === 'policy') this.policies = values as Policy[]; else this.classifications = values as Classification[];
        this.state[kind] = { count: values.length, valid: true, error: '', source: 'override' };
        this.digest = hash(this.raw.policy + '\0' + this.raw.classification);
    }
}

export type ReferenceKind = 'policy' | 'classification';
export interface ReferenceState { count: number; valid: boolean; error: string; source: string; }
export interface ReferenceStatus { digest: string; policy: ReferenceState; classification: ReferenceState; }
export interface ReferenceSnapshot { digest: string; policies: Policy[]; classifications: Classification[]; status?: ReferenceStatus; }
function fileName(kind: ReferenceKind): string {
    if (kind === 'policy') return 'policies.csv';
    if (kind === 'classification') return 'classifications.csv';
    throw new AuditError('INVALID_REFERENCE', '参考库类型须为policy或classification');
}
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AuditError('INVALID_REFERENCE', '参考条目须为对象');
    return value as Record<string, unknown>;
}
function required(value: unknown, label: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new AuditError('INVALID_REFERENCE', label + '不能为空');
    return value.trim();
}
function policyEntry(value: unknown): Policy {
    const v = record(value);
    return { id: required(v.id, 'ID'), documentNumber: required(v.documentNumber, '文号'), name: required(v.name, '政策名称'), article: required(v.article, '条号'), text: required(v.text, '条文') };
}
function classificationEntry(value: unknown): Classification {
    const v = record(value);
    if (!Array.isArray(v.levels) || v.levels.length !== 3) throw new AuditError('INVALID_REFERENCE', '分类必须具有三级路径');
    const examples = v.examples ?? [];
    if (!Array.isArray(examples) || examples.some(v => typeof v !== 'string')) throw new AuditError('INVALID_REFERENCE', '分类examples须为字符串数组');
    return { id: required(v.id, 'ID'), levels: v.levels.map(v => required(v, '分类名称')) as [string, string, string], examples: [...new Set(examples.map(v => v.trim()).filter(Boolean))] };
}
function unique<T extends { id: string }>(values: T[]): T[] {
    if (new Set(values.map(v => v.id)).size !== values.length) throw new AuditError('DUPLICATE_REFERENCE', 'CSV中参考ID重复');
    return values;
}
function structuredRows(raw: string, header: string[]): string[][] | null {
    const rows = csvRows(raw);
    if (rows[0]?.[0] !== 'id') return null;
    if (JSON.stringify(rows[0]) !== JSON.stringify(header) || rows.slice(1).some(r => r.length !== header.length))
        throw new AuditError('INVALID_CSV', '结构化参考CSV的表头或字段数不正确');
    return rows.slice(1);
}
function serialize(kind: ReferenceKind, values: (Policy | Classification)[]): string {
    const rows: string[][] = kind === 'policy'
        ? [['id', 'documentNumber', 'name', 'article', 'text'], ...values.map(v => { const p = v as Policy; return [p.id, p.documentNumber, p.name, p.article, p.text]; })]
        : [['id', 'level1', 'level2', 'level3', 'examples'], ...values.map(v => { const c = v as Classification; return [c.id, ...c.levels, JSON.stringify(c.examples)]; })];
    return rows.map(row => row.map(v => /[,"\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v).join(',')).join('\r\n') + '\r\n';
}
