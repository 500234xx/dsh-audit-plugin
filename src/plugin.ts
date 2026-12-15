import { Context, Service } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-session';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type {} from '@deepseek-ai/dsh-session-persistence';
import type {} from '@deepseek-ai/dsh-attachment';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-workspace';
import type {} from '@deepseek-ai/dsh-client-file-upload';
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import { homedir } from 'node:os';
import { join, basename, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile, stat, lstat, realpath } from 'node:fs/promises';
import { AuditService, normalizeRegistrationItems, qualityWarnings } from './core/service.js';
import { aggregateWorkbookRange, evaluateAuditExpression } from './core/compute.js';
import { References } from './core/references.js';
import { SharedAssetsClient } from './core/shared-client.js';
import { WordExporter } from './core/exporter.js';
import { buildAuditLedgerXlsx, buildStandardChecklistTemplateXlsx, cleanEvidenceDisplayName } from './core/ledger.js';
import { AuditError, array, int, object, safeName, text, hash, existingInside, inside, isMissing, KeyedWrites } from './core/util.js';
import { RunStore, auditWorkspaceRoots, type Run, type RunRequest } from './core/runs.js';
import { LaunchStore, recoverLaunch, declaredChecklistPaths, requestWasAccepted, type Launch } from './core/launches.js';
import { captureChecklist, checklistFromWorkbook, bindChecklistItems, itemsFromChecklists, selectedChecklistSources, freezeChecklistScope, validateChecklistScope, type ChecklistSnapshot } from './core/checklist.js';
import { DocumentReader, type ReadOptions } from './io/reader.js';
import { officeConvert, runtimePaths, scratch } from './io/process.js';
import { extractArchive } from './io/archives.js';
import type { Item, SessionContext } from './core/types.js';
export interface Config {
    dataRoot?: string;
    runtimeRoot?: string;
    /** Project root scanned once at startup to restore runs whose index was lost. */
    workspaceRoot?: string;
    /** Optional personal library root override for container-local file import. */
    libraryRoot?: string;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        auditDesktop: AuditDesktop;
    }
}
export class AuditDesktop extends Service {
    static inject = ['connection', 'attachments', 'sessions', 'fileUploads'];
    declare service: AuditService;
    declare reader: DocumentReader;
    declare refs: References;
    declare shared: SharedAssetsClient;
    declare exporter: WordExporter;
    declare runs: RunStore;
    declare launches: LaunchStore;
    private checklistCache = new Map<string, { size: number; modified: number; snapshot: ChecklistSnapshot }>();
    private sessionRequests = new KeyedWrites();
    constructor(ctx: Context, readonly config: Config = {}) { super(ctx, 'auditDesktop'); }
    private async singleContainerWorkspace(): Promise<string | null> {
        const envRoot = (process.env.DSH_WORKSPACE_ROOT || '').trim();
        const candidate = envRoot || (process.env.JUPYTERHUB_USER ? join(homedir(), '工作空间') : '');
        if (!candidate) return null;
        try {
            const info = await stat(candidate);
            return info.isDirectory() ? await realpath(candidate) : null;
        } catch {
            return null;
        }
    }
    private async resolveLibraryRoot(): Promise<string | null> {
        const explicit = (this.config?.libraryRoot || process.env.DSH_LIBRARY_ROOT || '').trim();
        if (explicit) {
            try {
                const info = await stat(explicit);
                return info.isDirectory() ? await realpath(explicit) : null;
            } catch {
                return null;
            }
        }
        return this.singleContainerWorkspace();
    }
    private async resolveLibraryFile(libraryRoot: string, rawPath: unknown): Promise<{ fullPath: string; relPath: string; name: string; bytes: number }> {
        const raw = text(rawPath, '资料库文件路径', true, 2000);
        if (raw.includes('\0') || /[\x00-\x1f\x7f]/.test(raw)) {
            throw new AuditError('INVALID_PATH', '资料库路径包含非法控制字符', 400);
        }
        if (raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) {
            throw new AuditError('INVALID_PATH', '个人资料库仅接受工作空间内的相对路径', 403);
        }
        const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
        const segments = normalized.split('/').filter(Boolean);
        const hiddenSegments = new Set(['.trash', '.Trash', '回收站', '__MACOSX', '.ipynb_checkpoints', 'node_modules', '__pycache__', '资料库引用']);
        if (!segments.length) throw new AuditError('INVALID_PATH', '资料库文件路径不能为空', 400);
        for (const seg of segments) {
            if (seg === '.' || seg === '..' || seg.startsWith('.') || hiddenSegments.has(seg)) {
                throw new AuditError('INVALID_PATH', '禁止访问隐藏、回收站或越界路径', 403);
            }
        }
        const realRoot = await realpath(libraryRoot);
        const candidate = inside(realRoot, segments.join('/'));
        let probe = realRoot;
        for (const seg of segments) {
            probe = join(probe, seg);
            let entry;
            try { entry = await lstat(probe); }
            catch (error) {
                if (isMissing(error)) throw new AuditError('NOT_FOUND', `个人资料库中未找到文件：${normalized}`, 404);
                throw error;
            }
            if (entry.isSymbolicLink()) {
                throw new AuditError('INVALID_PATH', '禁止通过符号链接访问资料库外部路径', 403);
            }
        }
        const fullPath = await realpath(candidate);
        inside(realRoot, fullPath);
        const info = await stat(fullPath);
        if (!info.isFile()) throw new AuditError('UPLOAD_NOT_FILE', '只能导入个人资料库中的具体文件', 400);
        return {
            fullPath,
            relPath: relative(realRoot, fullPath).replace(/\\/g, '/'),
            name: basename(fullPath),
            bytes: info.size,
        };
    }
    protected async [Service.init](): Promise<void> {
        const assetRoot = fileURLToPath(new URL('../assets/', import.meta.url));
        const root = this.config.dataRoot ?? join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'DSH', 'audit-desktop');
        const runtime = this.config.runtimeRoot ?? process.env.DSH_DOC_RUNTIME_DIR ?? fileURLToPath(new URL(`../runtime/${process.platform}-${process.arch}/`, import.meta.url));
        const fallbackOfd = this.config.runtimeRoot ? undefined : fileURLToPath(new URL('./ofd/ofdrw-renderer.jar', import.meta.url));
        this.refs = new References(join(assetRoot, 'reference'), join(root, '参考资料'));
        await this.refs.load();
        this.shared = new SharedAssetsClient();
        if (this.shared.enabled) {
            await this.shared.syncReferences(this.refs).catch(error => {
                this.ctx.logger.warn(`启动期同步公共参考库未就绪：${error instanceof Error ? error.message : String(error)}`);
            });
        }
        this.runs = new RunStore(root);
        this.launches = new LaunchStore(root);
        // The local index can be lost with a profile reset while 审计成果 remains.
        // Scan only the plugin's own bounded project root; per-run identity is still
        // verified by RunStore before any pointer is recreated.
        const workspaceRoot = this.config.workspaceRoot ?? (this.config.dataRoot ? join(this.config.dataRoot, '审计工作区') : join(homedir(), 'Documents', '审计工作区'));
        const workspaces = await auditWorkspaceRoots(workspaceRoot).catch((error): string[] => {
            // An unreadable project root must degrade history, not disable the plugin.
            this.ctx.logger.warn(`审计工作区扫描失败（${workspaceRoot}）：${error instanceof Error ? error.message : String(error)}`);
            return [];
        });
        const containerWs = await this.singleContainerWorkspace();
        if (containerWs) {
            this.runs.setTrashWorkspaceRoot(containerWs);
        }
        const allWorkspaces = containerWs && !workspaces.includes(containerWs) ? [...workspaces, containerWs] : workspaces;
        await this.runs.load(allWorkspaces);
        this.service = new AuditService(root, this.refs, this.runs);
        this.registerRunLifecycle();
        this.reader = new DocumentReader(runtimePaths(runtime, fallbackOfd));
        void this.reader.sweepStaleTemporaryDirs(allWorkspaces).then(({ removed, errors }) => {
            if (removed.length) {
                this.ctx.logger.info(`启动清理过期临时页图目录 ${removed.length} 个`);
            }
            for (const err of errors) {
                this.ctx.logger.warn(`启动清理临时目录跳过异常：${err}`);
            }
        }).catch(error => {
            this.ctx.logger.warn(`启动清理过期临时目录失败：${error instanceof Error ? error.message : String(error)}`);
        });
        this.exporter = new WordExporter(join(assetRoot, 'templates'), this.service);
        const connection = this.ctx.get('connection') as HostConnectionHandle | undefined;
        if (!connection?.fetch?.register)
            throw new Error('审计桌面插件需要兼容的DSH原生连接服务，请检查客户端与插件版本');
        for (const [path, methods] of [
            ['/api/audit-desktop/data', ['GET', 'POST']],
            ['/api/audit-desktop/download', ['GET']],
            ['/api/audit-desktop/document', ['GET', 'POST']],
            ['/api/audit-desktop/checklist-preview', ['POST']],
            ['/api/audit-desktop/evidence-file', ['GET']],
            ['/api/audit-desktop/supplement', ['POST']],
        ] as const) {
            this.ctx.effect(() => connection.fetch.register({ path, methods: [...methods], requestBody: 'buffered', fetch: request => this.route(request) }), 'audit-desktop: ' + path);
        }
        this.ctx.effect(() => () => this.reader.dispose(), 'audit-desktop: remove temporary page images');
    }
    async prepareUploads(session: {
        snapshotEvents(): readonly unknown[];
    }, ctx: SessionContext): Promise<unknown> {
        await this.ensureRun(ctx);
        const refs = new Map<string, Record<string, unknown>>();
        const mentions = new Set<string>();
        const humanTexts:string[]=[];
        const collect = (v: unknown): void => {
            if (!v || typeof v !== 'object')
                return;
            if (Array.isArray(v)) {
                v.forEach(collect);
                return;
            }
            const r = v as Record<string, unknown>;
            if (typeof r.attachmentId === 'string' && typeof r.bytes === 'number' && (typeof r.name === 'string' || typeof r.mediaType === 'string'))
                refs.set(r.attachmentId + '\0' + String(r.name ?? ''), r);
            else
                Object.values(r).forEach(collect);
        };
        for (const event of session.snapshotEvents()) {
            if (!event || typeof event !== 'object')
                continue;
            const e = event as {
                type?: string;
                data?: {
                    source?: {
                        kind?: string;
                    };
                    content?: unknown;
                };
            };
            // Only original human messages. Tool-result page images must never be re-imported as originals.
            if (e.type === 'user/message' && e.data?.source?.kind === 'user') {
                collect(e.data.content);
                // Native rc2 Desktop nonimage files use the official whitespace @path
                // or closed @"path with spaces" spelling in original human text blocks.
                if (Array.isArray(e.data.content)) {
                    for (const block of e.data.content) {
                        if (!block || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string')
                            continue;
                        humanTexts.push(block.text);
                        const grammar = /(?:^|\s)@(?:"([^"\u0000-\u001f\u007f-\u009f]+)"(?=\s|$)|([^\s"\u0000-\u001f\u007f-\u009f]+))/gu;
                        for (const match of block.text.matchAll(grammar))
                            mentions.add(match[1] ?? match[2]);
                    }
                }
            }
        }
        const workspace = await realpath(ctx.workspace);
        const sources = new Map<string, { source: string; originalName: string; image: boolean; identity: string }>();
        const addSource = async (path: string, originalName: string, image: boolean, identity?: string): Promise<void> => {
            const requested = resolve(workspace, path);
            let source: string;
            try { source = await realpath(requested); }
            catch (error) { if (!isMissing(error)) throw error; source = requested; }
            if (!sources.has(source))
                sources.set(source, { source: requested, originalName, image, identity: identity ?? source });
        };
        for (const ref of refs.values()) {
            const image = typeof ref.mediaType === 'string';
            const source = image ? this.ctx.attachments.imageHostPath(ref as never) : this.ctx.attachments.fileHostPath(ref as never);
            if (!source)
                throw new AuditError('ATTACHMENT_NOT_LOCAL', 'DSH附件存储未提供本地原文路径');
            const originalName = typeof ref.name === 'string' ? ref.name : `image-${String(ref.attachmentId).slice(0, 8)}.${String(ref.mediaType).split('/')[1]}`;
            await addSource(source, originalName, image, String(ref.attachmentId));
        }
        for (const path of mentions)
            await addSource(path, basename(path), false);
        const files = [],trustedItemPaths:string[]=[],seenInputPaths=new Set<string>();
        const launch=await this.launches.forSession(ctx.sessionId);
        const pageLibrary=launch?.files.find(file=>file.role==='items');
        const launchImportedPaths=new Set((launch?.files??[]).map(file=>file.importedPath).filter((p):p is string=>Boolean(p)));
        for (const { source, originalName, image, identity } of sources.values()) {
            const role = /\.(xlsx?|csv)$/i.test(originalName) ? 'items' : 'materials';
            const input = await this.runs.importFile(ctx, source, originalName, role);
            const { sourcePaths: _sourcePaths, ...snapshot } = input;
            seenInputPaths.add(input.path);
            files.push({ ...snapshot, kind: image ? 'image' : 'file', note: image ? '本轮DSH规范化图片快照' : '本轮字节不变的原始文件快照' });
            if(pageLibrary?.attachmentId===identity)trustedItemPaths.push(input.path);
        }
        const run=await this.runs.read(ctx.sessionId);
        for (const input of run.inputs) {
            if (seenInputPaths.has(input.path) || !launchImportedPaths.has(input.path)) continue;
            await this.runs.snapshotPath(ctx.sessionId, input.path);
            const { sourcePaths: _sourcePaths, ...snapshot } = input;
            seenInputPaths.add(input.path);
            files.push({ ...snapshot, kind: 'file', note: '本轮字节不变的原始文件快照' });
            if (pageLibrary && (pageLibrary.importedPath === input.path || pageLibrary.attachmentId === 'library:' + input.id)) {
                trustedItemPaths.push(input.path);
            }
        }
        let originalItems = await this.checklistsForRun(run);
        const prior=await this.service.get(ctx.sessionId).catch(error=>{if(error instanceof AuditError&&error.code==='NOT_FOUND')return null;throw error;});
        if(!run.scope&&!prior){
            const candidates=run.inputs.filter(file=>file.role==='items'&&/\.xlsx?$/i.test(file.name));
            const declared=pageLibrary?trustedItemPaths:declaredChecklistPaths(humanTexts,candidates);
            const selectedInputs=candidates.filter(file=>declared.includes(file.path));
            let selected=originalItems.checklists.filter(file=>declared.includes(file.path));
            // A selected unreadable library is a read failure, not a missing declaration.
            // Unselected business spreadsheets retain their nonblocking warnings.
            if(selected.length<selectedInputs.length){
                const captured=await this.checklistsForRun({...run,inputs:selectedInputs},[],undefined,true);
                selected=captured.checklists;
                originalItems={checklists:[...originalItems.checklists.filter(file=>!declared.includes(file.path)),...selected],warnings:originalItems.warnings};
            }
            let confirmedBy:'page'|'human'=pageLibrary?'page':'human',subset:string[]=[];
            if(launch?.scopeSelection?.mode==='subset'&&launch.scopeSelection.sources?.length){
                confirmedBy='human';
                subset=[...launch.scopeSelection.sources];
            } else if(!pageLibrary){
                // Only human text chooses the checklist. Archive contents and model parameters never authorize scope.
                const scopeText=humanTexts.find(value=>/本轮事项范围\s*[：:]/.test(value));
                if(scopeText){const tail=scopeText.split(/本轮事项范围\s*[：:]/)[1]||'';subset=tail.split(/\r?\n/).map(value=>value.trim().replace(/^[-*]\s*/, '')).filter(value=>/^[^\n]+#[^\n]+![A-Z]+\d+:[A-Z]+\d+$/i.test(value));if(!subset.length)throw new AuditError('CHECKLIST_SCOPE_REQUIRED','请用原事项库文件名、工作表和单元格范围明确本轮事项范围');}
            }
            if(!selected.length&&(candidates.length||pageLibrary))throw new AuditError('CHECKLIST_SCOPE_REQUIRED','请在原会话明确哪份 Excel 是本轮事项库；资料包中的业务表格不自动当作事项库');
            if(selected.length)await this.runs.freezeScope(ctx.sessionId,freezeChecklistScope(selected,{mode:subset.length?'subset':'all',sources:subset.length?subset:undefined,confirmedBy}));
        }
        const frozenRun=await this.runs.read(ctx.sessionId),scope=frozenRun.scope;
        const selectedChecklists=scope?originalItems.checklists.filter(file=>scope.rows.some(row=>row.path===file.path)):originalItems.checklists;
        const names = new Map<string, number>();
        for (const file of selectedChecklists) { const name = file.name.normalize('NFC').toLowerCase(); names.set(name, (names.get(name) ?? 0) + 1); }
        return { workspace: ctx.workspace, files, scope, checklists: selectedChecklists.map(file => ({ name: file.name, path: file.path, sheets: file.sheets.map(sheet => ({ name: sheet.name, note: sheet.note, rows: sheet.rows.filter(row=>!scope||scope.rows.some(selected=>selected.path===file.path&&selected.sheet===sheet.name&&selected.row===row.row)).map(row => ({ title: row.title, source: (names.get(file.name.normalize('NFC').toLowerCase())! > 1 ? file.path : file.name) + '#' + sheet.name + '!' + row.range })) })) })), warnings: originalItems.warnings, note: '原文已快照到本轮审计资料目录；只登记已冻结scope中的原行，不把业务Excel加入事项库。事项按原表名称和source地址登记，同名事项库使用所列本轮路径；未识别表头的原行须先核对有效事项范围，压缩包请audit_unpack。后续只审阅本轮资料，不读取旧成果作为原始证据。' };
    }
    /** Original Excel snapshots are the persisted source; this cache only avoids repeated conversion. */
    async checklistsForRun(run: Run, items: readonly { id: string; source: string }[] = [], signal?: AbortSignal, strict = false): Promise<{ checklists: ChecklistSnapshot[]; warnings: string[] }> {
        const snapshots: ChecklistSnapshot[] = [], checklists: ChecklistSnapshot[] = [], warnings: string[] = [];
        for (const input of run.inputs.filter(value => value.role === 'items' && /\.xlsx?$/i.test(value.name))) {
            try {
                signal?.throwIfAborted();
                const path = await existingInside(run.workspace, input.path);
                inside(run.inputDirectory, path);
                const info = await stat(path), key = run.sessionId + '\0' + input.id;
                let cached = this.checklistCache.get(key);
                if (strict || !cached || cached.size !== info.size || cached.modified !== info.mtimeMs) {
                    const snapshot = await captureChecklist(path, { path: input.path, name: input.name, digest: input.digest }, this.reader.runtime, signal);
                    cached = { size: info.size, modified: info.mtimeMs, snapshot };
                    this.checklistCache.set(key, cached);
                }
                snapshots.push(cached.snapshot);
            } catch (error) {
                if (signal?.aborted || strict) throw error;
                warnings.push(`${input.name}：${error instanceof Error ? error.message : String(error)}`);
            }
        }
        for (const snapshot of snapshots) {
            try { checklists.push(bindChecklistItems(snapshot, items, snapshots)); }
            catch (error) {
                if (strict) throw error;
                checklists.push(snapshot);
                warnings.push(`${snapshot.name}：${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return { checklists, warnings };
    }
    async registrationItems(ctx: SessionContext, value: unknown, signal?: AbortSignal): Promise<Item[]> {
        let run = await this.runs.read(ctx.sessionId);
        const prior=await this.service.get(ctx.sessionId).catch(error=>{if(error instanceof AuditError&&error.code==='NOT_FOUND')return null;throw error;});
        if(!prior&&!run.scope){
            const events=await this.launchEvents(ctx.sessionId);
            const hasExcel=(value:unknown):boolean=>{
                if(Array.isArray(value))return value.some(hasExcel);
                if(!value||typeof value!=='object')return false;
                const block=value as Record<string,unknown>;
                if(typeof block.name==='string'&&/\.xlsx?$/i.test(block.name)&&typeof block.attachmentId==='string')return true;
                if(block.type==='text'&&typeof block.text==='string')return /(?:^|\s)@(?:"[^"\r\n]+\.xlsx?"|[^\s"]+\.xlsx?)(?=\s|$)/i.test(block.text);
                return Object.values(block).some(hasExcel);
            };
            const pageLibrary=(await this.launches.forSession(ctx.sessionId))?.files.some(file=>file.role==='items');
            if(pageLibrary||events.some(event=>{const e=event as {type?:string;data?:{source?:{kind?:string};content?:unknown}};return e.type==='user/message'&&e.data?.source?.kind==='user'&&hasExcel(e.data.content);})){await this.prepareUploads({snapshotEvents:()=>events},ctx);run=await this.runs.read(ctx.sessionId);}
        }
        // Other supported chat inputs retain their existing registration contract.
        if (!run.inputs.some(input => input.role === 'items' && /\.xlsx?$/i.test(input.name))) return normalizeRegistrationItems(value);
        if(!run.scope&&!prior)throw new AuditError('CHECKLIST_SCOPE_REQUIRED','请先导入附件并确认本轮事项库范围');
        const items = array(value, '审计事项').map((raw, index) => {
            const item = object(raw, '事项');
            return { id: text(item.id, '事项ID', false, 200) || `item-${index + 1}`, source: text(item.source, '原表位置', true, 1500) };
        });
        if(run.scope)validateChecklistScope(items,run.scope);
        const selected = selectedChecklistSources(items, run.inputs.filter(input => input.role === 'items' && /\.xlsx?$/i.test(input.name)));
        const original = await this.checklistsForRun({ ...run, inputs: selected }, [], signal, true);
        return itemsFromChecklists(items, original.checklists);
    }
    async ensureRun(ctx: SessionContext, name = '') {
        if (this.shared?.enabled && !this.runs.directory(ctx.sessionId)) {
            await this.shared.syncReferences(this.refs).catch(error => {
                this.ctx.logger.warn(`开审前同步公共参考库失败，沿用最近已载入快照：${error instanceof Error ? error.message : String(error)}`);
            });
        }
        return this.runs.ensure(ctx, name, this.refs.snapshot());
    }
    private async parseChecklistPreviewSnapshot(request: Request, url: URL): Promise<ChecklistSnapshot> {
        const ctype = (request.headers.get('content-type') || '').toLowerCase();
        if (ctype.includes('application/json')) {
            const v = object(await request.json());
            if (v.libraryPath !== undefined) {
                const libraryRoot = await this.resolveLibraryRoot();
                if (!libraryRoot) {
                    throw new AuditError('LIBRARY_UNAVAILABLE', '当前环境未启用个人资料库本地目录，请改用本地文件上传', 404);
                }
                const resolved = await this.resolveLibraryFile(libraryRoot, v.libraryPath);
                return captureChecklist(resolved.fullPath, { path: resolved.name, name: resolved.name }, this.reader.runtime, request.signal);
            }
            const fileName = text(v.name || url.searchParams.get('name') || '事项表.xlsx', '文件名', true, 500);
            const b64 = text(v.base64, '事项表内容', true, 60_000_000);
            const rawBytes = Buffer.from(b64, 'base64');
            return this.parseChecklistBytes(rawBytes, fileName, request.signal);
        }
        const rawBytes = Buffer.from(await request.arrayBuffer());
        if (!rawBytes.length) {
            throw new AuditError('INVALID_INPUT', '事项表文件为空，请选择有效的 .xlsx 或 .xls 工作簿');
        }
        const fileName = text(url.searchParams.get('name') || '事项表.xlsx', '文件名', true, 500);
        return this.parseChecklistBytes(rawBytes, fileName, request.signal);
    }
    private async parseChecklistBytes(rawBytes: Buffer, fileName: string, signal?: AbortSignal): Promise<ChecklistSnapshot> {
        if (rawBytes[0] === 0x50 && rawBytes[1] === 0x4b) {
            return checklistFromWorkbook(rawBytes, { path: fileName, name: fileName });
        }
        if (extname(fileName).toLowerCase() === '.xls') {
            return scratch(async work => {
                const tempPath = join(work, safeName(basename(fileName, '.xls')) + '.xls');
                await writeFile(tempPath, rawBytes);
                return captureChecklist(tempPath, { path: fileName, name: fileName }, this.reader.runtime, signal);
            });
        }
        throw new AuditError('BAD_OFFICE', '事项表须为有效的 .xlsx 或 .xls Excel 工作簿');
    }
    private projectChecklistPreview(snapshot: ChecklistSnapshot) {
        const sheets = snapshot.sheets.map(sheet => {
            const rows = sheet.rows.map(row => {
                const source = `${snapshot.name}#${sheet.name}!${row.range}`;
                let checkpointCount = 1;
                let standard = '';
                let materials = '';
                let checks = '';
                let question = '';
                let risks = '';
                if (sheet.headerRow !== null) {
                    try {
                        const [parsed] = itemsFromChecklists([{ id: `preview-${row.row}`, source }], [snapshot]);
                        if (parsed) {
                            checkpointCount = parsed.checkpoints?.length ?? 1;
                            standard = parsed.standard;
                            materials = parsed.materials;
                            checks = parsed.checks;
                            question = parsed.question;
                            risks = parsed.risks;
                        }
                    } catch {
                        // Ambiguous duplicate headers surface on sheet warnings without crashing preview.
                    }
                }
                return {
                    row: row.row,
                    range: row.range,
                    sequence: row.sequence,
                    title: row.title,
                    source,
                    checkpointCount,
                    standard,
                    materials,
                    checks,
                    question,
                    risks,
                };
            });
            return {
                name: sheet.name,
                headerRow: sheet.headerRow,
                note: sheet.note ?? null,
                columns: sheet.columns,
                rows,
            };
        });
        const totalRows = sheets.reduce((sum, s) => sum + s.rows.length, 0);
        const validRows = sheets.reduce((sum, s) => sum + (s.headerRow !== null ? s.rows.length : 0), 0);
        const warnings = sheets.filter(s => s.note).map(s => `${s.name}：${s.note}`);
        return {
            name: snapshot.name,
            digest: snapshot.digest,
            converted: snapshot.converted,
            totalRows,
            validRows,
            warnings,
            sheets,
        };
    }
    /**
     * Delete one audit task even when its native Session is gone. The run directory
     * is the durable owner of the task; a Session is only a companion whose workspace
     * must match when it still exists. Archiving is best-effort for that reason.
     */
    async deleteRun(sessionId: string, createdAt: string): Promise<{ deleted: true; sessionId: string; archived: boolean; sessionPresent: boolean }> {
        const run = await this.runs.deletionTarget(sessionId, createdAt);
        const header = await this.nativeHeader(sessionId).catch(() => undefined);
        if (header?.cwd) {
            const native = await realpath(header.cwd).catch(() => undefined);
            const owned = await realpath(run.workspace).catch(() => resolve(run.workspace));
            if (native && native !== owned)
                throw new AuditError('RUN_WORKSPACE_CONFLICT', '关联对话记录与审计任务不属于同一工作区，未执行删除', 409);
        }
        const id = sessionId as SessionId;
        const state = await this.sessionState(sessionId);
        let archived = false;
        // Archiving is a companion bookmark, not a prerequisite. When the registry
        // is unavailable we still stop a live Agent below and delete the run.
        const registry = this.ctx.get('workspaceRegistry');
        if (state !== 'missing' && registry) {
            try {
                await registry.archiveSession(id, { stopActivity: true });
                archived = true;
            } catch (error) {
                // A Session removed between the probe and the archive call is already
                // effectively archived; audit-owned files must still be cleaned up.
                if (!(error instanceof Error && error.name === 'WorkspaceUnknownSessionError')) throw error;
            }
        }
        const live = this.ctx.get('agents')?.get(id);
        if (live) { live.cancel({ kind: 'user' }); await live.whenIdle(); }
        await this.exporter.cleanupTask(sessionId, async () => {
            await this.service.deleteRun(sessionId, createdAt, async () => { await this.launches.deleteSession(sessionId); });
        });
        for (const key of this.checklistCache.keys()) if (key.startsWith(sessionId + '\0')) this.checklistCache.delete(key);
        return { deleted: true, sessionId, archived, sessionPresent: state !== 'missing' };
    }
    /** Live or persisted native header; a removed Session is not a storage fault. */
    private async nativeHeader(sessionId: string, signal?: AbortSignal) {
        return nativeHeaderOf(this.ctx, sessionId, signal);
    }
    /** Distinguish a definitively removed Session from a storage fault that must surface. */
    private async sessionState(sessionId: string): Promise<'present' | 'missing' | 'unknown'> {
        if (this.ctx.sessions?.get?.(sessionId as SessionId)) return 'present';
        const persistence = this.ctx.get('sessionPersistence');
        if (!persistence) return 'unknown';
        try { return (await persistence.stat(sessionId as SessionId))?.header ? 'present' : 'missing'; }
        catch { return 'unknown'; }
    }
    async nativeContext(sessionId: string, signal?: AbortSignal): Promise<SessionContext> {
        const header = await this.nativeHeader(sessionId, signal);
        if (!header?.cwd) throw new AuditError('NO_WORKSPACE', '请先选择当前对话的项目工作区');
        return { sessionId, workspace: header.cwd };
    }
    private async launchEvents(sessionId:string):Promise<readonly unknown[]> {
        const loaded=this.ctx.sessions.get(sessionId as SessionId);
        if(loaded)return loaded.snapshotEvents();
        const persistence=this.ctx.get('sessionPersistence');
        if(!persistence)throw new AuditError('NATIVE_UNAVAILABLE','对话记录存储暂不可用，请稍后恢复');
        if(!await persistence.stat(sessionId as SessionId))return [];
        const handle=await persistence.open(sessionId as SessionId,'read');
        try{return (await handle.read()).events;}finally{await handle.close();}
    }
    private resolveLaunchReceipt(sessionId:string,receiptId:string) {
        const agent=this.ctx.get('agents')?.get(sessionId as never);
        // The registry returns a bare Agent. Resolve through its own Context so
        // native receipt checks retain Agent scope without requiring its preset to inject fileUploads.
        return agent?.ctx.get('fileUploads')?.resolve(agent,receiptId as never);
    }
    private async verifyLaunchImported(sessionId: string, importedPath: string): Promise<boolean> {
        try {
            return Boolean(await this.runs?.snapshotPath(sessionId, importedPath));
        } catch {
            return false;
        }
    }
    private async launchRecovery():Promise<(Launch&{missingFiles:number[];sessionAvailable?:boolean})|null> {
        const launch=await this.launches.read();if(!launch)return null;
        const events=await this.launchEvents(launch.sessionId);
        // Before preparation no Session is expected; only a lost prepared Session is news.
        const state=launch.prepared?await this.sessionState(launch.sessionId):'unknown';
        const recovered=await recoverLaunch(launch,{events,resolveReceipt:receiptId=>this.resolveLaunchReceipt(launch.sessionId,receiptId),verifyImported:file=>file.importedPath?this.verifyLaunchImported(launch.sessionId,file.importedPath):false});
        return {...recovered, ...(state==='unknown'?{}:{sessionAvailable:state==='present'})};
    }
    /**
     * Staging-only admission probe. Editing or abandoning an unsubmitted preparation
     * must not fail just because the native event log is temporarily unreadable; the
     * persisted `sent` flag is the conservative fallback in that case.
     */
    private async launchAdmission():Promise<{launch:Launch;sent:boolean}> {
        const launch=await this.launches.read();
        if(!launch)throw new AuditError('LAUNCH_NOT_FOUND','待继续任务已变更',404);
        try{return {launch,sent:requestWasAccepted(launch.requestId,await this.launchEvents(launch.sessionId))};}
        catch(error){
            if(error instanceof AuditError&&error.code==='NATIVE_UNAVAILABLE')return {launch,sent:launch.sent};
            throw error;
        }
    }
    async sourceSnapshot(ctx: SessionContext, path: string): Promise<string> {
        const run = await this.ensureRun(ctx);
        const snapshot = await this.runs.snapshotPath(ctx.sessionId, path);
        if (snapshot !== undefined) return snapshot;
        const original = await existingInside(ctx.workspace, path);
        try { inside(run.inputDirectory, original); return relative(run.workspace, original); }
        catch (e) { if (!(e instanceof AuditError && e.code === 'INVALID_PATH')) throw e; }
        // A directly mentioned existing workspace original receives the same snapshot
        // isolation as files selected in the page or attached in native chat.
        const input = await this.runs.importFile(ctx, original, basename(original));
        return input.path;
    }
    /** Mirror native visual outcomes and current turn lifecycle for existing audit runs. */
    private registerRunLifecycle(): void {
        this.ctx.on('session/event', async (session, event) => {
            if (this.ctx.sessions.get(session.id) !== session) return;
            if (event.type === 'tool/result') {
                const callId = event.data.message.source.kind === 'tool' ? event.data.message.source.callId : undefined;
                const events = session.snapshotEvents();
                if (events.some(value => value.type === 'tool/call' && value.data.callId === callId && value.data.name === 'read_image')) {
                    try { await this.runs.reconcileVisualErrors(session.id, events); }
                    catch (error) { this.ctx.logger.warn(`原生视觉读取异常未能保存：${error instanceof Error ? error.message : String(error)}`); }
                }
            }
            if (event.type !== 'turn/start' && event.type !== 'turn/end') return;
            const status = event.type === 'turn/start' ? 'running'
                : event.data.reason.kind === 'error' ? 'failed'
                : event.data.reason.kind === 'max-tokens' ? 'paused'
                : event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'user' ? 'cancelled' : null;
            if (!status) return;
            const current = () => {
                if (this.ctx.sessions.get(session.id) !== session) return false;
                const latest = [...session.snapshotEvents()].reverse().find(value => value.type === 'turn/start' || value.type === 'turn/end');
                return latest?.type === event.type && latest.seq === event.seq && latest.data.turn === event.data.turn;
            };
            if (!current()) return;
            try {
                await this.runs.update(session.id, { status }, run => current() && (status === 'running'
                    ? run.status === 'failed' || run.status === 'cancelled' || run.status === 'paused'
                    : run.status === 'running' || run.status === 'preparing'));
            } catch (error) {
                if (!(error instanceof AuditError && error.code === 'RUN_NOT_FOUND')) this.ctx.logger.warn(`审计执行状态未能保存：${error instanceof Error ? error.message : String(error)}`);
            }
        });
    }
    async reportError(ctx: SessionContext, operation: string, error: unknown, path?: string, itemId?: string, request?: RunRequest): Promise<void> {
        const run = await this.ensureRun(ctx);
        const code = error instanceof AuditError ? error.code : 'IO_ERROR';
        const message = error instanceof Error ? error.message : String(error);
        const normalize = (path: string | undefined): string | undefined => {
            if (!path) return undefined;
            try {
                const target = this.runs.inputForPath(run, path)?.path ?? path;
                return relative(run.workspace, inside(run.inputDirectory, resolve(run.workspace, target)));
            }
            catch { /* retain failure text, never associate another run's path */ }
        };
        const local = normalize(path);
        const target = request ? { ...request, ...(request.path ? { path: normalize(request.path) } : {}), ...(request.directory ? { directory: normalize(request.directory) } : {}) } : undefined;
        await this.runs.recordError(ctx.sessionId, { operation, code, message: local ? message : (path ? `${message}（请求路径：${path}）` : message), ...(local ? { path: local } : {}), ...(itemId ? { itemId } : {}), ...(target ? { request: target } : {}) });
    }
    async compute(
        ctx: SessionContext,
        options: { expression?: string; baseline?: number; path?: string; sheet?: string; range?: string },
        signal?: AbortSignal,
    ): Promise<unknown> {
        const hasExpr = typeof options.expression === 'string' && options.expression.trim().length > 0;
        const hasRange = typeof options.path === 'string' && options.path.trim().length > 0;
        if (!hasExpr && !hasRange) {
            throw new AuditError('INVALID_INPUT', 'audit_compute 请至少提供 expression（数学算式）或 path+range（Excel工作表区间）');
        }
        const out: Record<string, unknown> = {};
        if (hasExpr) {
            out.formula = evaluateAuditExpression(options.expression!, options.baseline);
        }
        if (hasRange) {
            const rangeStr = text(options.range, '单元格范围', true, 200);
            const local = await this.sourceSnapshot(ctx, options.path!);
            const run = await this.runs.read(ctx.sessionId);
            const absolute = await existingInside(run.workspace, local);
            const ext = extname(absolute).toLowerCase();
            if (!['.xlsx', '.xls'].includes(ext)) {
                throw new AuditError('INVALID_INPUT', 'audit_compute 的工作表区间聚合仅支持 .xlsx 或 .xls 工作簿');
            }
            const rawBytes = await readFile(absolute);
            const isOle = rawBytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
            const xlsxBytes = ext === '.xls' || isOle
                ? await scratch(async work => readFile(await officeConvert(this.reader.runtime, absolute, 'xlsx', work, signal)))
                : rawBytes;
            out.sheetRange = await aggregateWorkbookRange(xlsxBytes, {
                path: local,
                sheet: options.sheet,
                range: rangeStr,
            });
        }
        return out;
    }
    async list(ctx: SessionContext, options: { directory?: string; query?: string; offset?: number; limit?: number } = {}): Promise<unknown> {
        const run = await this.ensureRun(ctx);
        let directory = options.directory;
        const request: RunRequest = { directory, query: options.query ?? '', offset: options.offset ?? 0, limit: options.limit ?? 300 };
        try {
            directory = relative(run.workspace, !directory || directory === '.' ? run.inputDirectory : inside(run.inputDirectory, resolve(run.workspace, directory)));
            request.directory = directory;
            const previous = run.errors.filter(error => !error.resolved && error.operation === 'audit_list');
            const value = object(await this.reader.list(run.workspace, directory, int(options.offset, 0, 1000000), int(options.limit, 300, 1000, 1), { query: options.query }));
            // Extraction bookkeeping is not an audit original; preserve native paging.
            if (Array.isArray(value.items)) value.items = value.items.filter(item => !(item && typeof item === 'object' && 'name' in item && item.name === '.dsh-audit-archive.json'));
            await this.runs.resolveListErrors(ctx.sessionId, request, previous);
            return value;
        } catch (error) { await this.reportError(ctx, 'audit_list', error, directory, undefined, request).catch(() => undefined); throw error; }
    }
    async read(ctx: SessionContext, path: string, options: ReadOptions = {}, signal?: AbortSignal) {
        let local = path;
        try {
            local = await this.sourceSnapshot(ctx, path);
            const run = await this.runs.read(ctx.sessionId);
            const result = await this.reader.read(run.workspace, local, options, signal);
            const pending = await this.runs.recordRead(ctx.sessionId, {
                path: local, operation: 'audit_read', mode: options.mode ?? 'text', locator: result.locator,
                ...(result.page !== undefined ? { page: result.page } : {}), ...(result.pageCount !== undefined ? { pageCount: result.pageCount } : {}),
                ...(options.sheet ? { sheet: options.sheet } : {}), ...(options.query ? { query: options.query } : {}),
                offset: options.offset ?? 0, length: result.searchOnly ? result.scannedPages as number : result.text?.length ?? options.length ?? 0, ...(options.length !== undefined ? { requestedLength: options.length } : {}),
                ...(result.totalChars !== undefined ? { totalChars: result.totalChars } : {}), ...(result.totalCells !== undefined ? { totalCells: result.totalCells } : {}),
                ...(result.nextOffset !== undefined ? { nextOffset: result.nextOffset } : {}),
                ...(result.searchOnly ? {searchOnly: true, scannedRange: result.scannedRange, searchRange: result.searchRange, scannedPages: result.scannedPages, emptyTextPages: result.emptyTextPages, rangeFinished: result.rangeFinished, wholeFileSearched: result.wholeFileSearched, stage: 'located', state: 'located', note: '仅正文定位；须普通读取命中页后才能作为证据'} : result.imagePath ? { imagePath: result.imagePath, stage: 'rendered', state: 'rendered', note: '页图已生成，仍须read_image视觉核查' } : { stage: 'text_read', state: 'textread' }),
            });
            const receipt = await this.runs.captureReadResult(ctx.sessionId, { ...result, path: local }, { ...options, receiptId: pending.id });
            return { ...result, path: local, receiptId: receipt.id };
        } catch (e) { await this.reportError(ctx, 'audit_read', e, local, undefined, { path: local, mode: options.mode ?? 'text', page: options.page ?? 1, offset: options.offset ?? 0,
            ...(options.length !== undefined ? { length: options.length } : {}), ...(options.sheet ? { sheet: options.sheet } : {}), ...(options.query ? { query: options.query } : {}) }).catch(() => undefined); throw e; }
    }
    async unpack(ctx: SessionContext, path: string, directory?: string, signal?: AbortSignal): Promise<unknown> {
        let local = path;
        const request: RunRequest = { path, directory };
        try {
            const run = await this.ensureRun(ctx); local = await this.sourceSnapshot(ctx, path);
            request.path = local;
            const original = await existingInside(run.workspace, local);
            const defaultName = basename(original).replace(/\.(?:tar\.gz|tgz|zip|rar|7z)$/i, '').replace(/^[a-f0-9]{16,64}_/, '') || basename(original, extname(original)).replace(/^[a-f0-9]{16,64}_/, '');
            const destination = directory ? inside(run.inputDirectory, resolve(run.workspace, directory)) : join(run.inputDirectory, '解压', safeName(defaultName) + '-' + hash(local).slice(0, 12));
            request.directory = relative(run.workspace, destination);
            const previous = (await this.runs.read(ctx.sessionId)).errors.filter(error => !error.resolved && error.operation === 'audit_unpack');
            const files = await extractArchive(original, destination, this.reader.runtime, signal);
            await this.runs.resolveUnpackErrors(ctx.sessionId, request, previous);
            return { directory: relative(run.workspace, destination), files: files.slice(0, 300).map(f => relative(run.workspace, f)), fileCount: files.length, truncated: files.length > 300, note: '本轮按原包摘要核验解压；原包未修改，嵌套包仍需按需解开。' };
        } catch (e) { await this.reportError(ctx, 'audit_unpack', e, local, undefined, request).catch(() => undefined); throw e; }
    }
    async checkMaterials(ctx: SessionContext, options: { directory?: string; query?: string; offset?: number; limit?: number } = {}) {
        const run = await this.ensureRun(ctx);
        const directory = !options.directory || options.directory === '.' ? relative(run.workspace, run.inputDirectory)
            : relative(run.workspace, inside(run.inputDirectory, resolve(run.workspace, options.directory)));
        const query = text(options.query, '文件名查询', false, 1000);
        const matches = new Set<string>();
        // Reuse the reader's filename semantics solely to annotate candidates.
        // The complete inventory is always enumerated without a query filter.
        if (query) {
            let offset = 0;
            do {
                const page = object(await this.list(ctx, { directory, query, offset, limit: 300 }));
                for (const item of (page.items as { path: string }[]) ?? []) matches.add(item.path);
                offset = typeof page.nextOffset === 'number' ? page.nextOffset : -1;
            } while (offset >= 0);
        }
        const files: { path: string; name: string; readCount: number; readPages: number[]; pageCount?: number; visualPending: boolean; matchesQuery: boolean }[] = [];
        const visit = async (directory: string): Promise<void> => {
            let start = 0;
            do {
                const page = object(await this.list(ctx, { directory, offset: start, limit: 300 }));
                for (const value of (page.items as { path: string; name: string; kind: string }[]) ?? []) {
                    if (value.kind === 'directory') await visit(value.path);
                    else if (value.kind === 'file' && value.name !== '.dsh-audit-archive.json') {
                        const reads = run.reads.filter(r => r.path === value.path && r.searchOnly !== true);
                        const counts = reads.map(r => r.pageCount).filter((n): n is number => typeof n === 'number');
                        files.push({ path: value.path, name: value.name, readCount: reads.length, readPages: [...new Set(reads.map(r => r.page).filter((n): n is number => typeof n === 'number'))].sort((a, b) => a - b), ...(counts.length ? { pageCount: Math.max(...counts) } : {}), visualPending: reads.some(r => r.stage === 'rendered'), matchesQuery: matches.has(value.path) });
                    }
                }
                start = typeof page.nextOffset === 'number' ? page.nextOffset : -1;
            } while (start >= 0);
        };
        await visit(directory);
        files.sort((a, b) => Number(b.matchesQuery) - Number(a.matchesQuery) || a.path.localeCompare(b.path, 'zh-CN') || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const offset = int(options.offset, 0, 1000000), limit = int(options.limit, 300, 1000, 1);
        const page = files.slice(offset, offset + limit);
        return { directory, query, scope: { recursive: true, queryFiltersCandidates: false }, completeListing: true,
            total: files.length, matchCount: files.filter(file => file.matchesQuery).length, offset, limit, files: page,
            unreadTotal: files.filter(file => !file.readCount).length, unreadCandidates: page.filter(file => !file.readCount).map(({ path, name }) => ({ path, name })),
            nextOffset: offset + limit < files.length ? offset + limit : null, readingCertified: false, missingCertified: false,
            note: '目录枚举完整，但候选输出仍按nextOffset分页；query仅标记并优先显示文件名匹配，零匹配不能证明资料缺失。unreadTotal是全目录未读数，unreadCandidates只列当前页无读取回执的候选；已有回执也不证明相关正文或全部页已覆盖。请实际读取潜在报告及反证，未读候选不作成果证据。rendered仅表示生成页图，仍须read_image；未展开压缩包内容不在此枚举范围内。不认证阅读覆盖或缺失结论。' };
    }
    private async route(request: Request): Promise<Response> {
        const url = new URL(request.url);
        let sessionId = url.searchParams.get('session');
        if (!sessionId && request.method === 'POST' && url.pathname.endsWith('/data')) {
            try { const body: unknown = await request.clone().json(); if (body && typeof body === 'object' && 'sessionId' in body && typeof body.sessionId === 'string') sessionId = body.sessionId; }
            catch (_invalidBody) { return this.handleRequest(request); }
        }
        return sessionId ? this.sessionRequests.run(sessionId, () => this.handleRequest(request)) : this.handleRequest(request);
    }
    private async handleRequest(request: Request): Promise<Response> {
        try {
            const url = new URL(request.url);
            if (url.pathname.endsWith('/checklist-preview')) {
                if (request.method !== 'POST') throw new AuditError('INVALID_METHOD', '事项表预览仅支持POST', 405);
                const snapshot = await this.parseChecklistPreviewSnapshot(request, url);
                return json(this.projectChecklistPreview(snapshot));
            }
            if (url.pathname.endsWith('/evidence-file')) {
                if (request.method !== 'GET') throw new AuditError('INVALID_METHOD', '证据原文读取仅支持GET', 405);
                const sid = text(url.searchParams.get('session'), 'session', true);
                const rawPath = text(url.searchParams.get('path'), 'path', true, 4000);
                const mode = url.searchParams.get('mode') || 'binary';
                return this.runs.withRun(sid, async run => {
                    const workspace = await realpath(run.workspace);
                    const target = await existingInside(workspace, rawPath);
                    const inputOwner = await existingInside(workspace, run.inputDirectory);
                    let allowedInsideOwner = false;
                    try {
                        inside(inputOwner, target);
                        allowedInsideOwner = true;
                    } catch {
                        const processTempRoot = await realpath(join(workspace, `.audit-temp-${process.pid}`)).catch(() => null);
                        if (processTempRoot) {
                            inside(processTempRoot, target);
                            allowedInsideOwner = true;
                        }
                    }
                    if (!allowedInsideOwner) {
                        inside(inputOwner, target);
                    }
                    const info = await stat(target);
                    if (!info.isFile()) throw new AuditError('NOT_A_FILE', '证据路径不是文件', 400);
                    if (mode === 'text') {
                        const offset = numericParam(url.searchParams.get('offset'), 1, 10_000_000, 1);
                        const limit = numericParam(url.searchParams.get('limit'), 200, 2000, 1);
                        const content = await readFile(target, 'utf8');
                        const allLines = content.split(/\r?\n/);
                        const slice = allLines.slice(offset - 1, offset - 1 + limit);
                        return json({
                            text: slice.join('\n'),
                            offset,
                            lines: slice.length,
                            totalLines: allLines.length,
                            eof: offset - 1 + slice.length >= allLines.length,
                        });
                    }
                    const bytes = await readFile(target);
                    const displayName = cleanEvidenceDisplayName(target, run);
                    return new Response(new Uint8Array(bytes), {
                        headers: {
                            'content-type': evidenceMimeType(target),
                            'cache-control': 'no-store',
                            'x-evidence-filename': encodeURIComponent(displayName),
                        },
                    });
                });
            }
            if (url.pathname.endsWith('/supplement')) {
                if (request.method !== 'POST') throw new AuditError('INVALID_METHOD', '补充资料上传仅支持POST', 405);
                const sid = text(url.searchParams.get('session'), 'session', true);
                const fileName = text(url.searchParams.get('name'), '文件名', true, 500);
                const rawBytes = Buffer.from(await request.arrayBuffer());
                if (!rawBytes.length) throw new AuditError('INVALID_INPUT', '补充上传的文件内容为空');
                const existingRun = await this.runs.read(sid);
                const imported = await scratch(async work => {
                    const tempFile = join(work, safeName(fileName, 140));
                    await writeFile(tempFile, rawBytes);
                    return this.runs.importFile({ sessionId: sid, workspace: existingRun.workspace }, tempFile, fileName, 'materials');
                });
                const { sourcePaths: _sourcePaths, ...snapshot } = imported;
                return json({ ok: true, imported: [snapshot] });
            }
            if (url.pathname.endsWith('/download') || url.pathname.endsWith('/document')) {
                const kind = url.searchParams.get('kind');
                if (url.pathname.endsWith('/download') && kind === 'template') {
                    if (request.method !== 'GET') throw new AuditError('INVALID_METHOD', '模板下载仅支持GET', 405);
                    const tplBytes = await buildStandardChecklistTemplateXlsx();
                    return new Response(new Uint8Array(tplBytes), {
                        headers: {
                            'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('标准审计事项表模板.xlsx')}`,
                            'cache-control': 'no-store',
                        },
                    });
                }
                if (url.pathname.endsWith('/download') && kind === 'ledger') {
                    if (request.method !== 'GET') throw new AuditError('INVALID_METHOD', '台账导出仅支持GET', 405);
                    const sid = text(url.searchParams.get('session'), 'session', true);
                    const result = await this.service.get(sid);
                    const run = await this.runs.read(sid).catch(() => null);
                    const ledger = await buildAuditLedgerXlsx(result, run);
                    return new Response(new Uint8Array(ledger.bytes), {
                        headers: {
                            'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(ledger.fileName)}`,
                            'cache-control': 'no-store',
                        },
                    });
                }
                const sid = text(url.searchParams.get('session'), 'session', true);
                if (kind !== 'record' && kind !== 'workpaper')
                    throw new AuditError('INVALID_KIND', '下载类型无效');
                const name = kind === 'record' ? '审计记录.docx' : '审计底稿.docx';
                const version = url.searchParams.get('version') || undefined;
                if (request.method === 'POST' && url.pathname.endsWith('/document')) {
                    if (version) throw new AuditError('DOCUMENT_READ_ONLY','历史文稿保留原件，请切换当前文稿后编辑',409);
                    const digest = text(request.headers.get('if-match'), 'If-Match', true).replace(/^"|"$/g, '');
                    const value = await this.exporter.saveDocument(sid, kind, digest, Buffer.from(await request.arrayBuffer()));
                    const response = json({ digest: value.digest, edited: value.edited, sourceRevision: value.sourceRevision, analysisChanged: value.analysisChanged });
                    response.headers.set('etag', '"' + value.digest + '"');
                    return response;
                }
                if (request.method !== 'GET') throw new AuditError('INVALID_METHOD', '文稿仅支持GET或POST', 405);
                const value = await this.exporter.openDocument(sid, kind,version);
                let downloadName = value.fileName || name;
                if (url.pathname.endsWith('/download')) {
                    const resultMeta = await this.service.get(sid).catch(() => null);
                    const rawProjName = (resultMeta?.project?.name || '').trim()
                        || ((await this.runs.read(sid).catch(() => null))?.name || '').trim();
                    const projPrefix = safeName(rawProjName, 60);
                    if (projPrefix && !downloadName.startsWith(projPrefix)) {
                        downloadName = `${projPrefix}-${downloadName}`;
                    }
                }
                return new Response(new Uint8Array(value.bytes), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`, 'cache-control': 'no-store', etag: '"' + value.digest + '"', 'x-document-edited': String(value.edited), 'x-document-read-only':String(Boolean(value.readOnly)), 'x-source-revision': value.sourceRevision === null ? '' : String(value.sourceRevision), 'x-analysis-changed': String(value.analysisChanged) } });
            }
            if (request.method === 'GET') {
                if (url.searchParams.get('action') === 'environment') {
                    const containerWs = await this.singleContainerWorkspace();
                    const libRoot = await this.resolveLibraryRoot();
                    return json({
                        singleWorkspace: Boolean(containerWs),
                        sharedServiceEnabled: Boolean(this.shared?.enabled),
                        libraryLocalImport: Boolean(libRoot),
                    });
                }
                if(url.searchParams.get('action')==='launchRecover')return json({launch:await this.launchRecovery()});
                const action = url.searchParams.get('action') ?? 'list';
                if (action === 'list') {
                    return json(await this.service.list());
                }
                if (action === 'references') {
                    const kind = referenceKind(url.searchParams.get('kind'));
                    const sid = url.searchParams.get('session');
                    const refs = sid ? await this.service.referencesFor(sid) : this.refs;
                    return json({ ...refs.search(kind, url.searchParams.get('q') ?? '', numericParam(url.searchParams.get('limit'), 12, 1000, 1), numericParam(url.searchParams.get('offset'), 0, 1000000), 'all'), status: refs.status() });
                }
                if (action === 'referenceStatus') return json(this.refs.status());
                if (action === 'referenceExport') return json({ csv: this.refs.exportCsv(referenceKind(url.searchParams.get('kind'))) });
                if (action === 'session') {
                    try {
                        const sid = text(url.searchParams.get('session'), 'session', true), loaded = this.ctx.sessions.get(sid as SessionId);
                        let recovered = false;
                        // Explicit opens ask for one workspace scan; the six-second poll
                        // must not re-read every run directory on each tick.
                        if (url.searchParams.get('recover') === '1') {
                            try{const context=await this.nativeContext(sid,request.signal);await this.runs.recoverWorkspace(context.workspace);recovered=true;}
                            catch(error){if(!(error instanceof AuditError&&error.code==='NO_WORKSPACE'))throw error;}
                        }
                        const readRun = () => loaded ? this.runs.reconcileVisualErrors(sid, loaded.snapshotEvents()).then(value => value ?? this.runs.read(sid)) : this.runs.read(sid);
                        let run;
                        try { run = await readRun(); }
                        catch (error) {
                            if (!(error instanceof AuditError && error.code === 'RUN_NOT_FOUND') || recovered) throw error;
                            try{const context=await this.nativeContext(sid,request.signal);await this.runs.recoverWorkspace(context.workspace);}
                            catch(recoverError){if(!(recoverError instanceof AuditError&&recoverError.code==='NO_WORKSPACE'))throw recoverError;}
                            run = await readRun();
                        }
                        const result = await this.service.get(sid).catch(error => { if (error instanceof AuditError && error.code === 'NOT_FOUND') return null; throw error; });
                        const originalItems = await this.checklistsForRun(run, result?.items || [], request.signal);
                        const scopedChecklists = run.scope
                            ? originalItems.checklists
                                .filter(file => run.scope!.rows.some(r => r.path === file.path))
                                .map(file => ({
                                    ...file,
                                    sheets: file.sheets
                                        .map(sheet => ({
                                            ...sheet,
                                            rows: sheet.rows.filter(row => run.scope!.rows.some(r => r.path === file.path && r.sheet === sheet.name && r.row === row.row)),
                                        }))
                                        .filter(sheet => sheet.rows.length > 0 || Boolean(sheet.note)),
                                }))
                            : originalItems.checklists;
                        const full = url.searchParams.get('full') === '1';
                        return json({ run: full ? run : projectSlimRun(run), checklists: scopedChecklists, checklistWarnings: originalItems.warnings });
                    }
                    catch (e) { if (e instanceof AuditError && e.code === 'RUN_NOT_FOUND') return json({ run: null }); throw e; }
                }
                if (action === 'files') {
                    const ctx = await this.nativeContext(text(url.searchParams.get('session'), 'session', true), request.signal);
                    return json(await this.list(ctx, { directory: url.searchParams.get('directory') ?? undefined, offset: numericParam(url.searchParams.get('offset'), 0, 1000000), limit: numericParam(url.searchParams.get('limit'), 300, 1000, 1) }));
                }
                if (action === 'get') {
                    const sid = text(url.searchParams.get('session'), 'session', true);
                    if (url.searchParams.get('allowEmpty') === '1') {
                        const result = await this.service.get(sid).catch(error => {
                            if (error instanceof AuditError && error.code === 'NOT_FOUND') return null;
                            throw error;
                        });
                        return json({ result, warnings: result ? qualityWarnings(result) : [] });
                    }
                    const result = await this.service.get(sid);
                    return json({ result, warnings: qualityWarnings(result) });
                }
                if(action==='documentVersions'){
                    const kind=url.searchParams.get('kind');
                    if(kind!=='record'&&kind!=='workpaper')throw new AuditError('INVALID_KIND','文稿类型无效');
                    return json({versions:await this.exporter.listDocumentVersions(text(url.searchParams.get('session'),'session',true),kind)});
                }
                throw new AuditError('UNKNOWN_ACTION', '未知读取操作');
            }
            const v = object(await request.json());
            const action = text(v.action ?? url.searchParams.get('action'), 'action', true);
            if (action === 'import-library') {
                const libraryRoot = await this.resolveLibraryRoot();
                if (!libraryRoot) {
                    throw new AuditError('LIBRARY_UNAVAILABLE', '当前环境未启用个人资料库本地目录，请改用浏览器上传。', 404);
                }
                if (v.dryRun === true || (!v.sessionId && !v.requestId && Array.isArray(v.paths))) {
                    const rawPaths = Array.isArray(v.paths) ? array(v.paths, '资料库文件列表', 100) : [v.path];
                    if (!rawPaths.length) throw new AuditError('INVALID_INPUT', '请至少选择一个个人资料库文件');
                    const validated = [];
                    for (const rawPath of rawPaths) {
                        const resolved = await this.resolveLibraryFile(libraryRoot, rawPath);
                        validated.push({ path: resolved.relPath, name: resolved.name, bytes: resolved.bytes });
                    }
                    return json({ ok: true, mode: 'local', files: validated });
                }
                if (v.requestId !== undefined) {
                    const launch = await this.launches.read();
                    if (!launch || launch.requestId !== v.requestId) {
                        throw new AuditError('LAUNCH_NOT_FOUND', '待继续任务已变更', 404);
                    }
                    const ctx = await this.nativeContext(launch.sessionId, request.signal);
                    const run = await this.ensureRun(ctx, launch.title);
                    const files = structuredClone(launch.files);
                    const index = int(v.fileIndex, 0, files.length - 1);
                    const resolved = await this.resolveLibraryFile(libraryRoot, v.path ?? files[index]!.libraryPath);
                    const displayName = v.name !== undefined ? text(v.name, '文件名', true, 500) : resolved.name;
                    const role = files[index]!.role;
                    const imported = await this.runs.importFile(ctx, resolved.fullPath, displayName, role);
                    files[index]!.libraryPath = resolved.relPath;
                    files[index]!.importedPath = imported.path;
                    files[index]!.digest = imported.digest;
                    files[index]!.bytes = imported.bytes;
                    files[index]!.attachmentId = 'library:' + imported.id;
                    await this.ctx.get('sessionPersistence')?.flush();
                    const recovery = await recoverLaunch(
                        { ...launch, files },
                        {
                            events: await this.launchEvents(launch.sessionId),
                            resolveReceipt: id => this.resolveLaunchReceipt(launch.sessionId, id),
                            verifyImported: file => file.importedPath ? this.verifyLaunchImported(launch.sessionId, file.importedPath) : false,
                        },
                    );
                    const saved = await this.launches.update(
                        launch.requestId,
                        int(v.revision, 0, Number.MAX_SAFE_INTEGER),
                        {
                            files: recovery.files,
                            sent: recovery.sent,
                            prepared: Boolean(run),
                            workspaceId: text(v.workspaceId ?? launch.workspaceId, 'workspaceId', false, 300),
                            workspacePath: ctx.workspace,
                        },
                    );
                    const { sourcePaths: _sourcePaths, ...snapshot } = imported;
                    return json({ ok: true, imported: [snapshot], launch: { ...saved, missingFiles: recovery.missingFiles } });
                }
                const targetSession = text(v.sessionId ?? v.session, 'sessionId', true);
                const existingRun = await this.runs.read(targetSession).catch(() => null);
                const ctx = existingRun
                    ? { sessionId: targetSession, workspace: existingRun.workspace }
                    : await this.nativeContext(targetSession, request.signal);
                await this.ensureRun(ctx);
                const rawEntries = Array.isArray(v.files)
                    ? array(v.files, '资料库文件列表', 100)
                    : Array.isArray(v.paths)
                        ? array(v.paths, '资料库文件路径列表', 100).map(p => ({ path: p }))
                        : [{ path: v.path, name: v.name, role: v.role }];
                if (!rawEntries.length) throw new AuditError('INVALID_INPUT', '请至少选择一个个人资料库文件');
                const importedList = [];
                for (const rawEntry of rawEntries) {
                    const entry = object(rawEntry, '资料库文件');
                    const resolved = await this.resolveLibraryFile(libraryRoot, entry.path);
                    const displayName = entry.name !== undefined ? text(entry.name, '文件名', true, 500) : resolved.name;
                    const role = entry.role !== undefined
                        ? text(entry.role, '资料类型', false, 64)
                        : (/\.(xlsx?|csv)$/i.test(displayName) ? 'items' : 'materials');
                    const imported = await this.runs.importFile(ctx, resolved.fullPath, displayName, role);
                    const { sourcePaths: _sourcePaths, ...snapshot } = imported;
                    importedList.push(snapshot);
                }
                return json({ ok: true, imported: importedList });
            }
            if (action === 'deleteRun') return json(await this.deleteRun(text(v.sessionId, 'sessionId', true), text(v.createdAt, 'createdAt', true)));
            if(action==='launchBegin') {
                const recovery=await this.launchRecovery();
                if(recovery?.sent&&!((await this.launches.read())?.sent))await this.launches.update(recovery.requestId,recovery.revision,{sent:true});
                return json({launch:await this.launches.begin(v)});
            }
            if(action==='launchSave') {
                const launch=await this.launches.read();
                if(!launch||launch.requestId!==v.requestId)throw new AuditError('LAUNCH_NOT_FOUND','待继续任务已变更',404);
                const ctx=await this.nativeContext(launch.sessionId,request.signal);
                const run=await this.ensureRun(ctx,launch.title);
                const files=structuredClone(launch.files);
                if(v.fileIndex!==undefined){
                    const index=int(v.fileIndex,0,files.length-1),receiptId=text(v.receiptId,'上传收据',true,200);
                    const receipt=this.resolveLaunchReceipt(launch.sessionId,receiptId);
                    if(receipt?.type!=='file')throw new AuditError('ATTACHMENT_NOT_LOCAL','本会话上传收据不可用，请重新选择该文件');
                    const ref=receipt.attachment;
                    if(ref.name!==files[index]!.name||ref.bytes!==files[index]!.bytes)throw new AuditError('ATTACHMENT_NOT_LOCAL','本会话上传收据不可用，请重新选择该文件');
                    if(files[index]!.attachmentId&&files[index]!.attachmentId!==ref.attachmentId)throw new AuditError('ATTACHMENT_CHANGED','补选文件与本次原附件不同，请选择原文件；更换资料请另起任务');
                    files[index]!.receiptId=receiptId;
                    files[index]!.attachmentId=String(ref.attachmentId);
                }
                // Flush the native log before persisting acknowledgement of its admission.
                await this.ctx.get('sessionPersistence')?.flush();
                const recovery=await recoverLaunch({...launch,files},{events:await this.launchEvents(launch.sessionId),resolveReceipt:id=>this.resolveLaunchReceipt(launch.sessionId,id),verifyImported:file=>file.importedPath?this.verifyLaunchImported(launch.sessionId,file.importedPath):false});
                const saved=await this.launches.update(launch.requestId,int(v.revision,0,Number.MAX_SAFE_INTEGER),{files:recovery.files,sent:recovery.sent,prepared:Boolean(run),workspaceId:text(v.workspaceId??launch.workspaceId,'workspaceId',false,300),workspacePath:ctx.workspace,...(v.model===undefined?{}:{model:v.model as Launch['model']})});
                return json({launch:{...saved,missingFiles:recovery.missingFiles}});
            }
            if(action==='launchRevise'){
                const admission=await this.launchAdmission();
                if(admission.sent)throw new AuditError('LAUNCH_ACCEPTED','任务已进入对话执行，请从审计历史继续',409);
                return json({launch:await this.launches.revise(text(v.requestId,'requestId',true,200),int(v.revision,0,Number.MAX_SAFE_INTEGER),v)});
            }
            if(action==='launchAbandon'){
                const admission=await this.launchAdmission();
                if(admission.launch.requestId!==text(v.requestId,'requestId',true,200))throw new AuditError('LAUNCH_NOT_FOUND','待继续任务已变更',404);
                if(admission.sent)throw new AuditError('LAUNCH_ACCEPTED','任务已进入对话执行，请从审计历史继续；不能放弃已提交任务',409);
                await this.launches.abandon(admission.launch.requestId,int(v.revision,0,Number.MAX_SAFE_INTEGER));
                return json({abandoned:true});
            }
            if (action === 'createProject') {
                const name = text(v.name, '项目名称', true, 500);
                const containerWs = await this.singleContainerWorkspace();
                if (containerWs) {
                    if (v.requestId) {
                        const launch = await this.launches.read();
                        if (!launch || launch.requestId !== v.requestId || launch.title !== name)
                            throw new AuditError('LAUNCH_NOT_FOUND', '待继续任务与项目不匹配');
                        if (launch.workspacePath) return json({ workspacePath: launch.workspacePath, launch });
                        const saved = await this.launches.update(launch.requestId, launch.revision, { workspacePath: containerWs });
                        return json({ workspacePath: containerWs, launch: saved });
                    }
                    return json({ workspacePath: containerWs });
                }
                const base = join(homedir(), 'Documents', '审计工作区');
                await mkdir(base, { recursive: true });
                const workspacePath = join(base, safeName(name));
                if(v.requestId){
                    const launch=await this.launches.read();
                    if(!launch||launch.requestId!==v.requestId||launch.title!==name)throw new AuditError('LAUNCH_NOT_FOUND','待继续任务与项目不匹配');
                    if(launch.workspacePath){await mkdir(launch.workspacePath,{recursive:true});return json({workspacePath:launch.workspacePath,launch});}
                    try{await stat(workspacePath);throw new AuditError('PROJECT_EXISTS','同名项目工作区已存在，请选择该工作区或使用其他名称',409);}catch(error){if(!isMissing(error))throw error;}
                    const saved=await this.launches.update(launch.requestId,launch.revision,{workspacePath});
                    await mkdir(workspacePath,{recursive:true});return json({workspacePath,launch:saved});
                }
                try { await mkdir(workspacePath); }
                catch (e) {
                    if (e && typeof e === 'object' && 'code' in e && e.code === 'EEXIST') throw new AuditError('PROJECT_EXISTS', '同名项目工作区已存在，请选择该工作区或使用其他名称', 409);
                    throw e;
                }
                return json({ workspacePath });
            }
            if (action === 'prepareRun') {
                const ctx = await this.nativeContext(text(v.session ?? v.sessionId, 'session', true), request.signal);
                return json({ run: await this.ensureRun(ctx, text(v.projectName, '项目名称')) });
            }
            if (action === 'referenceImport' || action === 'referenceUpsert' || action === 'referenceRemove' || action === 'updateReferences') {
                if (this.shared?.enabled) {
                    throw new AuditError(
                        'SHARED_REFERENCES_READONLY',
                        '当前已启用公共参考库模式，本地参考副本保持只读；请通过公共审计素材服务维护参考库',
                        403,
                    );
                }
            }
            if (action === 'referenceImport') return json({ status: await this.refs.importCsv(referenceKind(v.kind), text(v.csv, 'CSV内容', true, 10000000), text(v.digest, '参考版本', true)) });
            if (action === 'referenceUpsert') return json(await this.refs.upsert(referenceKind(v.kind), v.entry, text(v.digest, '参考版本', true)));
            if (action === 'referenceRemove') return json({ status: await this.refs.remove(referenceKind(v.kind), text(v.id, '参考ID', true), text(v.digest, '参考版本', true)) });
            if (action === 'updateReferences') {
                if (v.kind !== 'policy' && v.kind !== 'classification')
                    throw new AuditError('INVALID_KIND', '参考资料种类无效');
                await this.refs.update(v.kind, text(v.path, '本地CSV路径', true), v.digest === undefined ? undefined : text(v.digest, '参考版本', true));
                return json({ digest: this.refs.digest });
            }
            const sid = text(v.sessionId, 'sessionId', true), revision = int(v.revision, 0, Number.MAX_SAFE_INTEGER);
            if (action === 'previewOFD' || action === 'previewOffice') {
                request.signal.throwIfAborted();
                const header = await nativeHeaderOf(this.ctx, sid, request.signal);
                if (!header?.cwd)
                    throw new AuditError('NO_WORKSPACE', '请先在工作台为原对话选择工作目录');
                const workspace = await realpath(header.cwd);
                const path = text(v.path, '原件路径', true);
                if (action === 'previewOffice') {
                    return json(await this.runs.withRun(sid, async run => {
                        if (await realpath(run.workspace) !== workspace)
                            throw new AuditError('RUN_WORKSPACE_CONFLICT', '关联对话记录与审计任务不属于同一工作区');
                        const owner = await existingInside(workspace, run.inputDirectory);
                        const result = await this.reader.previewOffice(workspace, path, request.signal, owner);
                        const pdf = await existingInside(workspace, result.path);
                        inside(owner, pdf);
                        request.signal.throwIfAborted();
                        return { ...result, path: relative(workspace, pdf) };
                    }));
                }
                if (extname(path).toLowerCase() !== '.ofd')
                    throw new AuditError('INVALID_INPUT', 'OFD页图预览需要OFD原件');
                const result = await this.reader.read(workspace, path, { mode: 'image', page: int(v.page, 1, 10000, 1) }, request.signal);
                if (!result.imagePath)
                    throw new AuditError('OFD_FAILED', 'OFD组件未返回页图');
                const image = await existingInside(workspace, result.imagePath);
                request.signal.throwIfAborted();
                return json({ path: relative(workspace, image), originalPath: path, page: result.page, pageCount: result.pageCount });
            }
            if (action === 'save') {
                const result = await this.service.save(sid, revision, v.result);
                return json({ result, warnings: qualityWarnings(result) });
            }
            if (action === 'export')
                return json(await this.exporter.export(sid, revision));
            if(action==='createWordVersion'){
                if(v.kind!=='record'&&v.kind!=='workpaper')throw new AuditError('INVALID_KIND','文稿类型无效');
                const document=await this.exporter.createNewDocument(sid,v.kind,revision,text(v.digest,'Word版本',true));
                return json({digest:document.digest,edited:document.edited,sourceRevision:document.sourceRevision,analysisChanged:document.analysisChanged});
            }
            throw new AuditError('UNKNOWN_ACTION', '未知操作');
        }
        catch (e) {
            if (e instanceof AuditError) return json({ error: { code: e.code, message: e.message } }, e.status);
            const message = e instanceof Error ? e.message : String(e);
            // Native session-manager wording is an implementation detail; surface the
            // durable-run truth instead of a raw UUID-bearing exception.
            if (/unknown session|no such session|sessions\.retain/i.test(message))
                return json({ error: { code: 'SESSION_UNAVAILABLE', message: '原对话记录已不存在（可能已被清理）；仍可查看审计成果。' } }, 404);
            return json({ error: { code: 'IO_ERROR', message } }, 500);
        }
    }
}
/** Shared live-or-persisted header lookup; host fixtures may call the route directly. */
async function nativeHeaderOf(ctx: Context, sessionId: string, signal?: AbortSignal) {
    const id = sessionId as SessionId;
    const live = ctx.sessions?.get?.(id)?.header;
    if (live) return live;
    return (await ctx.get('sessionPersistence')?.stat(id, { signal }))?.header;
}
function referenceKind(value: unknown): 'policy' | 'classification' {
    if (value !== 'policy' && value !== 'classification') throw new AuditError('INVALID_KIND', '参考资料种类无效');
    return value;
}
function numericParam(value: string | null, fallback: number, max: number, min = 0): number {
    return value === null ? fallback : int(Number(value), fallback, max, min);
}
function evidenceMimeType(filePath: string): string {
    const ext = extname(filePath).toLowerCase();
    const map: Record<string, string> = {
        '.pdf': 'application/pdf',
        '.ofd': 'application/ofd',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.doc': 'application/msword',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.xls': 'application/vnd.ms-excel',
        '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        '.ppt': 'application/vnd.ms-powerpoint',
        '.csv': 'text/csv; charset=utf-8',
        '.tsv': 'text/tab-separated-values; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8',
        '.md': 'text/markdown; charset=utf-8',
    };
    return map[ext] || 'application/octet-stream';
}
/** Slim UI projection for polling `action=session`: strip giant read payloads & full reference arrays. */
export const projectSlimRun = (run: Run): Record<string, unknown> => {
    const slimReads = run.reads.map(read => {
        const {
            text: _text,
            cells: _cells,
            rows: _rows,
            matches: _matches,
            headerCells: _headerCells,
            emptyTextPages: _emptyTextPages,
            recoveryCandidates: _recoveryCandidates,
            ...summary
        } = read as Record<string, unknown>;
        return summary;
    });
    const slimSnapshot = run.referenceSnapshot
        ? {
            digest: run.referenceSnapshot.digest,
            policyCount: Array.isArray(run.referenceSnapshot.policies) ? run.referenceSnapshot.policies.length : 0,
            classificationCount: Array.isArray(run.referenceSnapshot.classifications) ? run.referenceSnapshot.classifications.length : 0,
            ...(run.referenceSnapshot.status ? { status: run.referenceSnapshot.status } : {}),
        }
        : undefined;
    const { referenceSnapshot: _fullSnapshot, ...rest } = run;
    return {
        ...rest,
        reads: slimReads,
        ...(slimSnapshot ? { referenceSnapshot: slimSnapshot } : {}),
    };
};
function json(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } }); }
export const name = 'audit-desktop';
export const inject = AuditDesktop.inject;
export default AuditDesktop;
