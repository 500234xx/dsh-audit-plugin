import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { atomicJson, AuditError, hash, isMissing, KeyedWrites, replaceFile, recoverFile } from './util.js';
import { qualityWarnings, type AuditService } from './service.js';
import type { Evidence, Result, Workpaper } from './types.js';
type Fields = Record<string, string>;
export type DocumentKind = 'record' | 'workpaper';
/** The actual saved DOCX bytes and their relationship to the Agent's analysis snapshot. */
export interface SavedDocument {
    bytes: Buffer;
    digest: string;
    edited: boolean;
    /** Null means the preserved historical file has no known source analysis revision. */
    sourceRevision: number | null;
    analysisChanged: boolean;
    readOnly?: boolean;
    fileName?: string;
}
interface DocumentMetadata {
    digest: string;
    edited: boolean;
    sourceRevision: number | null;
    sourceHash: string | null;
    savedAt: string;
}
interface DocumentVersion extends DocumentMetadata { id: string; kind: DocumentKind; fileName: string; }
interface DocumentsMetadata { version: 1; documents: Partial<Record<DocumentKind, DocumentMetadata>>; history?: DocumentVersion[]; }
const kinds: DocumentKind[] = ['record', 'workpaper'];
const filenames: Record<DocumentKind, string> = { record: '审计记录.docx', workpaper: '审计底稿.docx' };
type HeldDocuments = { metadata: DocumentsMetadata; bytes: Partial<Record<DocumentKind, Buffer>>; };
/** Generate initial drafts from reviewed templates; edited DOCX files remain the document source. */
export class WordExporter {
    private writes = new KeyedWrites();
    constructor(readonly templateRoot: string, readonly service: AuditService) { }
    /** Settle admitted Word writes before task cleanup; late writes must re-read the removed result. */
    async cleanupTask(sessionId: string, cleanup: () => Promise<void>): Promise<void> {
        return this.writes.run(sessionId, cleanup);
    }
    async export(sessionId: string, expectedRevision: number): Promise<{
        directory: string;
        files: string[];
        revision: number;
        warnings: string[];
    }> {
        return this.writes.run(sessionId, async () => {
            const r = await this.service.get(sessionId);
            if (!r.records.length)
                throw new AuditError('NOT_READY', '尚未形成可导出的审计记录');
            if (r.revision !== expectedRevision)
                throw new AuditError('REVISION_CONFLICT', '成果已更新，请刷新并确认后导出', 409);
            const held = await this.ensureDocuments(sessionId, r);
            if (hash(JSON.stringify(await this.service.get(sessionId))) !== hash(JSON.stringify(r)))
                throw new AuditError('REVISION_CONFLICT', '导出期间审计分析已更新，请刷新后重试', 409);
            const dir = this.service.directory(sessionId);
            const warnings = qualityWarnings(r);
            if (kinds.some(kind => held.metadata.documents[kind]?.edited && this.view(r, held, kind).analysisChanged)) {
                warnings.push('人工Word文稿已保留；审计分析已有更新或历史来源不明，请在文稿中核对修订。导出不会用分析快照覆盖人工文稿。');
            }
            return { directory: dir, files: kinds.map(kind => join(dir, filenames[kind])), revision: r.revision, warnings };
        });
    }
    /** Read the saved DOCX bytes, creating or refreshing only unedited drafts. */
    async openDocument(sessionId: string, kind: DocumentKind, version?: string): Promise<SavedDocument> {
        return this.writes.run(sessionId, async () => {
            this.checkKind(kind);
            const result = await this.service.get(sessionId);
            if (version) {
                const held = await this.readDocuments(sessionId);
                const entry = held.metadata.history?.find(entry=>entry.id===version && entry.kind===kind);
                if (!entry) throw new AuditError('DOCUMENT_MISSING', '历史文稿不存在', 404);
                const bytes = await readFile(join(this.service.directory(sessionId), '文稿历史', entry.fileName));
                if (hash(bytes) !== entry.digest) throw new AuditError('DOCUMENT_CONFLICT', '历史文稿已被外部修改，请核对文件后重试', 409);
                return {bytes,digest:entry.digest,edited:entry.edited,sourceRevision:entry.sourceRevision,
                    analysisChanged:entry.sourceRevision!==result.revision || entry.sourceHash!==hash(JSON.stringify(result)),readOnly:true,fileName:entry.fileName};
            }
            const held = await this.ensureDocuments(sessionId, result);
            return this.view(await this.service.get(sessionId), held, kind);
        });
    }
    async listDocumentVersions(sessionId: string, kind: DocumentKind): Promise<Pick<DocumentVersion, 'id' | 'fileName' | 'savedAt' | 'sourceRevision' | 'edited'>[]> {
        return this.writes.run(sessionId, async()=>{
            this.checkKind(kind); await this.service.get(sessionId);
            return ((await this.readDocuments(sessionId)).metadata.history ?? []).filter(entry=>entry.kind===kind).reverse()
                .map(({id,fileName,savedAt,sourceRevision,edited})=>({id,fileName,savedAt,sourceRevision,edited}));
        });
    }
    /** Explicit user action: retain the exact existing DOCX before creating a new current draft. */
    async createNewDocument(sessionId: string, kind: DocumentKind, expectedRevision: number, expectedDigest: string): Promise<SavedDocument> {
        this.checkKind(kind);
        return this.writes.run(sessionId,()=>this.service.withSavedResult(sessionId,async result=>{
            if(result.revision!==expectedRevision)throw new AuditError('REVISION_CONFLICT','事项已更新，请重新核对后生成新版',409);
            const held=await this.readDocuments(sessionId),old=held.bytes[kind],meta=held.metadata.documents[kind];
            if(!old||!meta)throw new AuditError('DOCUMENT_MISSING','请先打开当前Word文稿',404);
            if(hash(old)!==expectedDigest)throw new AuditError('DOCUMENT_CONFLICT','当前Word已被修改，请重新打开后核对',409);
            const generated=await this.renderDocument(result,kind);
            const dir=this.service.directory(sessionId),current=await readFile(join(dir,filenames[kind]));
            if(hash(current)!==expectedDigest)throw new AuditError('DOCUMENT_CONFLICT','生成期间Word被外部修改，原稿保留',409);
            const id=randomUUID(),date=new Date(),pad=(n:number)=>String(n).padStart(2,'0');
            const stamp=`${date.getFullYear()}${pad(date.getMonth()+1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
            const fileName=filenames[kind].replace('.docx',`-${stamp}-${id.slice(0,8)}.docx`);
            const history=join(dir,'文稿历史');await mkdir(history,{recursive:true});
            await writeFile(join(history,fileName),old,{flag:'wx'});
            held.metadata.history=[...(held.metadata.history??[]),{...meta,id,kind,fileName}];
            // Commit the retained original before changing the current file. A failed write stays retryable.
            await atomicJson(join(dir,'documents.json'),held.metadata);
            await this.writeDocument(join(dir,filenames[kind]),generated,expectedDigest);
            held.bytes[kind]=generated;
            held.metadata.documents[kind]={digest:hash(generated),edited:false,sourceRevision:result.revision,sourceHash:hash(JSON.stringify(result)),savedAt:new Date().toISOString()};
            await atomicJson(join(dir,'documents.json'),held.metadata);
            return this.view(result,held,kind);
        }));
    }
    /** Save edited DOCX bytes exactly once against the digest the editor originally opened. */
    async saveDocument(sessionId: string, kind: DocumentKind, expectedDigest: string, bytes: Buffer): Promise<SavedDocument> {
        this.checkKind(kind);
        const documentBytes = Buffer.from(bytes);
        await validateDocx(documentBytes);
        return this.writes.run(sessionId, async () => {
            await this.service.get(sessionId);
            const held = await this.readDocuments(sessionId);
            const current = held.bytes[kind], previous = held.metadata.documents[kind];
            if (current === undefined || previous === undefined)
                throw new AuditError('DOCUMENT_MISSING', 'Word文稿不存在，请先打开当前成果', 404);
            if (hash(current) !== expectedDigest)
                throw new AuditError('DOCUMENT_CONFLICT', 'Word已被另一个编辑或外部应用修改，请重新打开后核对', 409);
            await this.writeDocument(join(this.service.directory(sessionId), filenames[kind]), documentBytes, expectedDigest);
            held.bytes[kind] = documentBytes;
            held.metadata.documents[kind] = { ...previous, digest: hash(documentBytes), edited: true, savedAt: new Date().toISOString() };
            await atomicJson(join(this.service.directory(sessionId), 'documents.json'), held.metadata);
            // This deliberately does not write result.json: the document is an independent human revision.
            return this.view(await this.service.get(sessionId), held, kind);
        });
    }
    private checkKind(kind: DocumentKind): void {
        if (!kinds.includes(kind)) throw new AuditError('INVALID_INPUT', '未知的Word文稿类型');
    }
    private view(result: Result, held: HeldDocuments, kind: DocumentKind): SavedDocument {
        const meta = held.metadata.documents[kind], bytes = held.bytes[kind];
        if (meta === undefined || bytes === undefined)
            throw new AuditError('DOCUMENT_MISSING', 'Word文稿不存在', 404);
        return { bytes: Buffer.from(bytes), digest: hash(bytes), edited: meta.edited, sourceRevision: meta.sourceRevision,readOnly:false,fileName:filenames[kind],
            analysisChanged: meta.sourceRevision !== result.revision || meta.sourceHash !== hash(JSON.stringify(result)) };
    }
    private async readDocuments(sessionId: string): Promise<HeldDocuments> {
        const dir = this.service.directory(sessionId);
        let metadata: DocumentsMetadata;
        const metadataPath = join(dir, 'documents.json');
        const metadataBackup = await recoverFile(metadataPath);
        try {
            metadata = documentMetadata(JSON.parse(await readFile(metadataPath, 'utf8')));
            if (metadataBackup) await rm(metadataBackup, {force: true}).catch(() => undefined);
        }
        catch (error) {
            if (!isMissing(error)) {
                if (error instanceof AuditError) throw error;
                throw new AuditError('BAD_DOCUMENT_METADATA', 'Word文稿元数据无法读取；保留现有文稿，请核对后重试');
            }
            metadata = { version: 1, documents: {} };
        }
        const bytes: HeldDocuments['bytes'] = {};
        for (const kind of kinds) {
            const recoveredBackup = await recoverFile(join(dir, filenames[kind]));
            try { bytes[kind] = await readFile(join(dir, filenames[kind])); }
            catch (error) { if (!isMissing(error)) throw error; }
            const actual = bytes[kind], previous = metadata.documents[kind];
            if (actual === undefined) {
                if (previous?.edited) throw new AuditError('DOCUMENT_MISSING', '人工Word文稿已移走或删除，请恢复原文件后重试', 404);
                continue;
            }
            await validateDocx(actual);
            if (recoveredBackup) await rm(recoveredBackup, {force: true}).catch(() => undefined);
            const digest = hash(actual);
            if (previous === undefined) {
                // No metadata means an existing legacy document, not permission to regenerate it.
                metadata.documents[kind] = { digest, edited: true, sourceRevision: null, sourceHash: null, savedAt: new Date().toISOString() };
            } else if (previous.digest !== digest) {
                // Covers external Word edits and recovery after a DOCX replacement committed before its metadata.
                metadata.documents[kind] = { ...previous, digest, edited: true, savedAt: new Date().toISOString() };
            }
        }
        return { metadata, bytes };
    }
    private async ensureDocuments(sessionId: string, result: Result): Promise<HeldDocuments> {
        if (!result.records.length) throw new AuditError('NOT_READY', '尚未形成可导出的审计记录');
        const dir = this.service.directory(sessionId);
        await mkdir(dir, { recursive: true });
        const held = await this.readDocuments(sessionId), sourceHash = hash(JSON.stringify(result));
        const pending: Partial<Record<DocumentKind, Buffer>> = {};
        for (const kind of kinds) {
            const meta = held.metadata.documents[kind];
            if (held.bytes[kind] !== undefined && (meta?.edited || (meta?.sourceRevision === result.revision && meta.sourceHash === sourceHash))) continue;
            pending[kind] = await this.renderDocument(result,kind);
        }
        if (hash(JSON.stringify(await this.service.get(sessionId))) !== sourceHash)
            throw new AuditError('REVISION_CONFLICT', '生成Word时审计分析已更新，请刷新后重试', 409);
        for (const kind of kinds) {
            const generated = pending[kind];
            if (generated === undefined) continue;
            // Observe an external editor once more before replacing an unedited draft.
            const latest = await readFile(join(dir, filenames[kind])).catch(error => { if (isMissing(error)) return undefined; throw error; });
            if (latest !== undefined && (held.bytes[kind] === undefined || hash(latest) !== hash(held.bytes[kind]!)))
                throw new AuditError('DOCUMENT_CONFLICT', '生成期间Word已被外部应用修改，请重新打开后核对', 409);
            await this.writeDocument(join(dir, filenames[kind]), generated, held.bytes[kind] === undefined ? null : hash(held.bytes[kind]!));
            held.bytes[kind] = generated;
            held.metadata.documents[kind] = { digest: hash(generated), edited: false, sourceRevision: result.revision, sourceHash, savedAt: new Date().toISOString() };
        }
        await atomicJson(join(dir, 'documents.json'), held.metadata);
        return held;
    }
    private async renderDocument(result: Result, kind: DocumentKind): Promise<Buffer> {
        if(!result.records.length)throw new AuditError('NOT_READY','尚未形成可导出的审计记录');
        const forms = kind === 'record'
            ? result.records.map(rec => ({ ...common(result), index: rec.index, title: rec.title, body: rec.body,
                attachments: evidenceList([...rec.evidence, ...rec.findings.flatMap(finding => finding.evidence)], rec.attachments), feedback: rec.feedback }))
            : result.workpapers.length ? result.workpapers.map(w => paperFields(result, w))
            : [{ ...common(result), index: `DG-${result.project.indexPrefix}-00`, title: '当前核查结果说明', body: '当前已保存的审计事项未形成问题底稿。具体已核查范围、事实及尚待复核内容见审计记录。', attachments: '对应记录：\n' + result.records.map(rec => rec.index + ' ' + rec.title).join('\n'), classification: '', remediation: '', policyBasis: '', suggestion: '', auditeeOpinion: '' }];
        return this.fill(kind,forms);
    }
    private async writeDocument(path: string, bytes: Buffer, expectedDigest: string | null): Promise<void> {
        const temporary = path + '.' + randomUUID() + '.tmp';
        let retained = false;
        try {
            await writeFile(temporary, bytes, { flag: 'wx' });
            const current = await readFile(path).catch(error => { if (isMissing(error)) return undefined; throw error; });
            if ((current === undefined ? null : hash(current)) !== expectedDigest)
                throw new AuditError('DOCUMENT_CONFLICT', '写入前Word已被修改，请重新打开后核对', 409);
            await replaceFile(temporary, path);
        }
        catch (error) {
            retained = error instanceof AuditError && error.code === 'FILE_RECOVERY_REQUIRED';
            if (error instanceof AuditError) throw error;
            throw new AuditError('EXPORT_FAILED', 'Word写入失败（可能被Word占用），请关闭文件后重试：' + String(error));
        }
        finally { if (!retained) await rm(temporary, { force: true }); }
    }
    private async fill(kind: 'record' | 'workpaper', forms: Fields[]): Promise<Buffer> {
        const bytes = await readFile(join(this.templateRoot, kind + '.docx'));
        if (!forms.length)
            throw new AuditError('NO_FORMS', '没有可导出的记录');
        const zip = await JSZip.loadAsync(bytes), doc = await zip.file('word/document.xml')!.async('string');
        const m = /<w:body>([\s\S]*?)<\/w:body>/.exec(doc);
        if (!m)
            throw new AuditError('BAD_TEMPLATE', '模板没有文档主体');
        const sec = /<w:sectPr\b[\s\S]*?<\/w:sectPr>\s*$/.exec(m[1]!);
        if (!sec)
            throw new AuditError('BAD_TEMPLATE', '模板缺少节配置');
        const source = m[1]!.slice(0, sec.index);
        const filled = forms.map(fields => source.replace(/\{\{([a-zA-Z]+)\}\}/g, (_all, key: string) => {
            if (!(key in fields))
                throw new AuditError('BAD_TEMPLATE', '未提供模板字段：' + key);
            return field(fields[key]!);
        })).join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        zip.file('word/document.xml', doc.replace(m[0], `<w:body>${filled}${sec[0]}</w:body>`));
        const settings = zip.file('word/settings.xml');
        if (settings) {
            let xml = await settings.async('string');
            xml = xml.replace(/<w:updateFields\b[^>]*\/>/g, '');
            zip.file('word/settings.xml', xml.replace('</w:settings>', '<w:updateFields w:val="true"/></w:settings>'));
        }
        return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    }
}
function documentMetadata(value: unknown): DocumentsMetadata {
    const bad = (): never => { throw new AuditError('BAD_DOCUMENT_METADATA', 'Word文稿元数据格式无效；保留现有文稿，请核对后重试'); };
    const record = (item: unknown): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item);
    if (!record(value) || value.version !== 1) return bad();
    const raw = value.documents;
    if (!record(raw)) return bad();
    const documents: DocumentsMetadata['documents'] = {};
    for (const kind of kinds) {
        if (!(kind in raw)) continue;
        const item = raw[kind];
        if (item === null || typeof item !== 'object' || !('digest' in item) || typeof item.digest !== 'string' || !/^[0-9a-f]{64}$/.test(item.digest)
            || !('edited' in item) || typeof item.edited !== 'boolean' || !('sourceRevision' in item)
            || !(item.sourceRevision === null || (typeof item.sourceRevision === 'number' && Number.isSafeInteger(item.sourceRevision) && item.sourceRevision > 0))
            || !('sourceHash' in item) || !(item.sourceHash === null || (typeof item.sourceHash === 'string' && /^[0-9a-f]{64}$/.test(item.sourceHash)))
            || !('savedAt' in item) || typeof item.savedAt !== 'string') return bad();
        documents[kind] = { digest: item.digest, edited: item.edited, sourceRevision: item.sourceRevision, sourceHash: item.sourceHash, savedAt: item.savedAt };
    }
    let history: DocumentVersion[]=[];
    if(value.history!==undefined){
        if(!Array.isArray(value.history))return bad();
        const ids=new Set<string>();
        history=value.history.map(entry=>{
            if(!record(entry)||typeof entry.id!=='string'||!/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/.test(entry.id)||ids.has(entry.id)||!kinds.includes(entry.kind as DocumentKind)
                ||typeof entry.fileName!=='string'||!/^审计(?:记录|底稿)-\d{8}-\d{6}-[0-9a-f]{8}\.docx$/.test(entry.fileName))return bad();
            ids.add(entry.id);
            const kind=entry.kind as DocumentKind;
            if(!entry.fileName.startsWith(filenames[kind].replace('.docx','-')))return bad();
            const parsed=documentMetadata({version:1,documents:{[kind]:entry}}).documents[kind]!;
            return {...parsed,id:entry.id,kind,fileName:entry.fileName};
        });
    }
    return { version: 1, documents, ...(history.length?{history}:{}) };
}
/** Validate a WordprocessingML package without reserializing any of the editor's bytes. */
async function validateDocx(bytes: Buffer): Promise<void> {
    try {
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('missing document bytes');
        const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
        const parse = async (path: string) => {
            const part = zip.file(path);
            if (part === null) throw new Error('missing ' + path);
            if (part.unsafeOriginalName !== undefined && part.unsafeOriginalName !== path) throw new Error('invalid package part path');
            const raw = await part.async('string');
            if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error('unsupported XML declaration');
            const xml = new DOMParser({ onError: (_level, message) => { throw new Error(message); } }).parseFromString(raw, 'text/xml');
            if (xml.documentElement === null) throw new Error('missing XML root');
            return xml;
        };
        const [contentTypes, relationships, document] = await Promise.all([parse('[Content_Types].xml'), parse('_rels/.rels'), parse('word/document.xml')]);
        if (contentTypes.documentElement?.localName !== 'Types' || contentTypes.documentElement.namespaceURI !== 'http://schemas.openxmlformats.org/package/2006/content-types'
            || relationships.documentElement?.localName !== 'Relationships' || relationships.documentElement.namespaceURI !== 'http://schemas.openxmlformats.org/package/2006/relationships')
            throw new Error('invalid DOCX package XML');
        const mainType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
        if (!Array.from(contentTypes.getElementsByTagName('*')).some(node => node.localName === 'Override' && node.getAttribute('PartName') === '/word/document.xml' && node.getAttribute('ContentType') === mainType))
            throw new Error('not a DOCX Word main part');
        if (!Array.from(relationships.getElementsByTagName('*')).some(node => node.localName === 'Relationship' && node.getAttribute('Type')?.endsWith('/officeDocument') && ['word/document.xml', '/word/document.xml'].includes(node.getAttribute('Target') ?? '') && node.getAttribute('TargetMode') !== 'External'))
            throw new Error('missing Word document relationship');
        const root = document.documentElement;
        if (root === null) throw new Error('missing Word document root');
        const namespace = root.namespaceURI;
        if (root.localName !== 'document' || !['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'].includes(namespace ?? '') || !document.getElementsByTagNameNS(namespace!, 'body').length)
            throw new Error('invalid Word document body');
    } catch (error) {
        throw new AuditError('BAD_DOCX', '上传内容不是有效的DOCX文稿，请在Word编辑器中保存后重试：' + String(error));
    }
}
function field(text: string): string { if (!text.trim()) return '</w:t></w:r><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t xml:space="preserve">　</w:t></w:r><w:r><w:t xml:space="preserve">'; return inline(text); }
function inline(text: string): string { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r\n?/g, '\n').replace(/\n/g, '</w:t><w:br/><w:t xml:space="preserve">'); }
function common(r: Result): Fields { return { projectName: r.project.name, auditee: r.project.auditee, date: r.project.date, index: '', title: '', body: '', preparer: r.project.preparer, reviewer: r.project.reviewer }; }
function evidenceLocation(e: Pick<Evidence, 'position' | 'locator'>): string {
    const p = e.position;
    if (p?.page !== undefined && Number.isInteger(p.page) && p.page > 0) return `第${p.page}页`;
    if (p?.sheet) return p.sheet + (p.range ? '!' + p.range : '');
    if (p?.range) return '单元格' + p.range;
    if (p?.line !== undefined && Number.isInteger(p.line) && p.line > 0) return `第${p.line}行`;
    return e.locator.trim() || '定位待核实';
}
/** Presentation only: original paths and verified positions remain in the result. */
function evidenceList(evidence: Pick<Evidence, 'path' | 'locator' | 'position'>[], supplement = ''): string {
    const sources = [...new Map(evidence.map(e => [JSON.stringify([e.path, evidenceLocation(e)]), e])).values()];
    const paths = [...new Set(sources.map(e => e.path))];
    const parts = new Map(paths.map(path => [path, path.split(/[\\/]+/).filter(p => p && !/^[A-Za-z]:$/.test(p))]));
    const names = new Map(paths.map((path, index) => {
        const own = parts.get(path)!;
        const peers = paths.filter(other => other !== path && parts.get(other)!.at(-1) === own.at(-1));
        let depth = 1;
        while (depth < own.length && peers.some(other => parts.get(other)!.slice(-depth).join('/') === own.slice(-depth).join('/'))) depth++;
        let name = own.slice(-depth).join('/') || '资料';
        if (peers.some(other => parts.get(other)!.slice(-depth).join('/') === name)) name += `（来源${index + 1}）`;
        return [path, name];
    }));
    const list = sources.length
        ? '依据资料：\n' + sources.map((e, i) => `${i + 1}. ${names.get(e.path)}（${evidenceLocation(e)}）`).join('\n')
        : '附件名称及件数、页数待人工核定。';
    return list + (supplement.trim() ? '\n补充说明：\n' + supplement : '');
}
function paperFields(r: Result, w: Workpaper): Fields { return { ...common(r), index: w.index, title: w.title, body: w.body, classification: w.classification?.join('—') ?? '', remediation: w.remediation, attachments: '相对应的记录：\n' + w.recordIds.map(id => { const rec = r.records.find(z => z.id === id); if (!rec)
        throw new AuditError('BROKEN_REFERENCE', '底稿引用的记录不存在'); return rec.index + ' ' + rec.title; }).join('\n'), policyBasis: w.policyBasis, suggestion: w.suggestion, auditeeOpinion: w.auditeeOpinion }; }
