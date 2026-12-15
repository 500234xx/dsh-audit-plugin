import { Context, Service } from '@deepseek-ai/cordis';
import { defineTool, type ParameterSchemaSpec, type ToolExecution } from '@deepseek-ai/dsh-tools';
import type {} from './plugin.js';
import type {} from '@deepseek-ai/dsh-skill';
import { AuditError, int, text } from './core/util.js';
import { AUDIT_PROMPT } from './skill.js';
import { auditCoverageComplete } from './core/service.js';
import type { SessionContext } from './core/types.js';
export default class AuditScope extends Service {
    static inject = ['auditDesktop', 'tools', 'systemPrompt', 'sessions'];
    constructor(ctx: Context) { super(ctx, 'auditDesktopScope'); }
    protected [Service.init](): void {
        const runtime = this.ctx.auditDesktop;
        const ctxOf = (exec: ToolExecution): SessionContext => {
            const s = exec.agent?.session;
            if (!s?.header.cwd)
                throw new AuditError('NO_WORKSPACE', '请先在工作台为当前对话选择工作目录');
            return { sessionId: s.id, workspace: s.header.cwd };
        };
        const register = (name: string, description: string, parameters: ParameterSchemaSpec, work: (args: Record<string, any>, exec: ToolExecution, currentTurn: () => boolean) => Promise<unknown>, readOnly = true) => {
            this.ctx.tools.register(defineTool({ name, description, parameters,
                output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] },
                isConcurrencySafe: () => readOnly,
                execute: async (args, exec) => {
                    const session = exec.agent?.session;
                    const start = session ? [...session.snapshotEvents()].reverse().find(event => event.type === 'turn/start') : undefined;
                    const currentTurn = () => Boolean(session && start && this.ctx.sessions.get(session.id) === session
                        && [...session.snapshotEvents()].reverse().find(event => event.type === 'turn/start')?.seq === start.seq);
                    const activeTurn = () => Boolean(currentTurn()
                        && session && [...session.snapshotEvents()].reverse().find(event => event.type === 'turn/start' || event.type === 'turn/end')?.seq === start?.seq);
                    try {
                        exec.signal?.throwIfAborted();
                        const ctx = ctxOf(exec); await runtime.ensureRun(ctx);
                        await runtime.runs.update(ctx.sessionId, { status: 'running' }, run => activeTurn() && run.status !== 'completed' && run.status !== 'running');
                        const itemId = name === 'audit_record' && typeof args.itemId === 'string' && args.itemId.trim() ? args.itemId.trim() : undefined;
                        const previousErrors = itemId ? (await runtime.runs.read(ctx.sessionId)).errors.filter(error => !error.resolved && error.operation === name && error.itemId === itemId && !error.path) : [];
                        const result = await work(args, exec, currentTurn);
                        // A successful record write clears completedAt; mirror the latest turn under the run lock.
                        if (name === 'audit_record') await runtime.runs.update(ctx.sessionId, () => {
                            const latest = session && [...session.snapshotEvents()].reverse().find(event => event.type === 'turn/start' || event.type === 'turn/end');
                            if (latest?.type === 'turn/start') return { status: 'running' };
                            if (latest?.type === 'turn/end' && latest.data.reason.kind === 'error') return { status: 'failed' };
                            if (latest?.type === 'turn/end' && latest.data.reason.kind === 'aborted' && latest.data.reason.reason.kind === 'user') return { status: 'cancelled' };
                            return { status: 'paused' };
                        }, run => currentTurn() && run.status === 'completed');
                        if (itemId && previousErrors.length) await runtime.runs.resolveRecordErrors(ctx.sessionId, itemId, previousErrors);
                        return JSON.stringify(result);
                    }
                    catch (error) {
                        if (name !== 'audit_read' && name !== 'audit_unpack' && name !== 'audit_list' && name !== 'audit_compute') { try { await runtime.reportError(ctxOf(exec), name, error, typeof args.path === 'string' ? args.path : undefined, name === 'audit_record' && typeof args.itemId === 'string' && args.itemId.trim() ? args.itemId.trim() : undefined); } catch { /* original tool error remains authoritative */ } }
                        if (exec.signal?.aborted) { try { await runtime.runs.update(ctxOf(exec).sessionId, { status: 'cancelled' }, run => currentTurn() && (run.status === 'running' || run.status === 'preparing')); } catch { /* preserve original cancellation */ } }
                        else if (name === 'audit_finish') { try { await runtime.runs.update(ctxOf(exec).sessionId, { status: 'failed' }, run => currentTurn() && (run.status === 'running' || run.status === 'preparing' || run.status === 'completed')); } catch { /* preserve original finish error */ } }
                        throw error;
                    }
                },
            }));
        };
        register('audit_import_uploads', '把本会话原生人工上传附件快照到本轮独立审计资料目录；同名新内容按摘要分开，原件不变。返回本轮真实路径，不导入工具页图。', {}, async (_a, e) => { const c = ctxOf(e); return runtime.prepareUploads(e.agent!.session, c); }, false);
        register('audit_list', '默认只列本轮独立资料目录，directory须在本轮目录内。空query列一层；query按文件名/相对路径在directory子树递归查候选，大小写不敏感，…、...、�和空白分隔已知片段，其余字符按字面匹配。返回真实path供audit_read；不搜正文、不恢复乱码、不跟随符号链接、不建索引。零命中不证明资料缺失。offset/limit分页，按nextOffset继续。', {
            directory: { type: 'string' }, query: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' }
        }, async (a, e) => {
            return runtime.list(ctxOf(e), { directory: a.directory, query: a.query, offset: a.offset, limit: a.limit });
        });
        register('audit_unpack', '解开本轮指定ZIP/RAR/7Z/TAR.GZ/TGZ一层；原件快照不变。嵌套压缩包按需再次解开；只有原包摘要相同的已有目录可复用，摘要不同或旧无标记目录需新目录。', { path: { type: 'string', required: true }, directory: { type: 'string' } }, async (a, e) => runtime.unpack(ctxOf(e), a.path, a.directory, e.signal), false);
        register('audit_read', '按需读取原始Office、PDF、OFD、图片、文本或事项Excel。page从1起；image模式仍只生成指定页图，请立即read_image。Excel query定位原始单元格命中行；PDF/OFD仅text+query定位原生文字物理页，此时page是范围起始物理页，offset是该范围已扫描页数，length是本批页数（默认20/最多100）；nextOffset继续未扫描页，不重扫前段。返回scannedRange、rangeFinished和emptyTextPages；零命中及无文字层不证明资料缺失。searchOnly片段仅定位，随后按命中page省略query普通读取，才能登记原文证据。其他读取offset/length保持原有字符或单元格分页，不建索引/OCR。读取失败不能写成证据缺失；确认缺少附件前实际覆盖其可能页段或全部页。', {
            path: { type: 'string', required: true }, mode: { type: 'string', enum: ['text', 'image'] }, page: { type: 'integer' }, sheet: { type: 'string' }, query: { type: 'string' }, offset: { type: 'integer' }, length: { type: 'integer' }
        }, async (a, e) => {
            return runtime.read(ctxOf(e), a.path, a, e.signal);
        });
        register('audit_check_material', '递归核对事项相关directory内的全部候选及本轮读取回执。query只高亮并优先显示文件名匹配，不过滤集合；零匹配仍返回截名/改名候选和unreadCandidates。total是全候选数，matchCount是文件名匹配数；按nextOffset继续读完分页。completeListing仅说明目录枚举完整，不说明资料已读或缺失已确认。实际读取潜在报告及反证；页图仍须read_image。', {
            directory: { type: 'string' }, query: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' }
        }, async (a, e) => runtime.checkMaterials(ctxOf(e), a));
        register('audit_reference', '查询本地政策条款或三级分类候选。空query按目录列出；引用必须使用返回的ID和原文，不凭记忆补制度。没有适用条款明确待补充。', {
            kind: { type: 'string', enum: ['policy', 'classification'], required: true }, query: { type: 'string' }, id: { type: 'string' }, offset: { type: 'integer' }
        }, async (a, e) => {
            await runtime.ensureRun(ctxOf(e));
            const refs = await runtime.service.referencesFor(ctxOf(e).sessionId);
            return a.id ? (a.kind === 'policy' ? refs.policy(a.id) : refs.classification(a.id)) : refs.search(a.kind, a.query ?? '', 12, int(a.offset, 0, 100000));
        });
        register('audit_compute', '可选确定性算术复算与Excel工作表区间数值聚合辅助工具，用于精确计算金额合计、含税/不含税换算、预留比例、差额与超支幅度，消除心算误差。expression支持+ - * / ( )、百分比%及sum/avg/min/max/abs/round/diff/ratio/tax_excl/tax_incl（算式内数字勿带千分位逗号，如585000*3%或tax_excl(585000,9%)），可选填baseline自动输出差额与偏差百分比；或提供path+sheet+range（如E3:E20，注意避开原表合计行防翻倍）对工作簿区间求精确合计。只读辅助，不替代audit_read读取回执及条款适用性判断。', {
            expression: { type: 'string' }, baseline: { type: 'number' },
            path: { type: 'string' }, sheet: { type: 'string' }, range: { type: 'string' }
        }, async (a, e) => {
            if (typeof runtime.compute !== 'function') throw new AuditError('UNAVAILABLE', '当前运行实例未启用复算组件');
            return runtime.compute(ctxOf(e), { expression: a.expression, baseline: a.baseline, path: a.path, sheet: a.sheet, range: a.range }, e.signal);
        });
        const textOrList = { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } as const;
        register('audit_begin', '登记本轮准备执行的审计事项。直接填写project和items，不把整份清单包进data字符串。有本轮Excel事项库时，按ID、原名称和source选择原行，系统回填明确表头字段；来源或表头歧义会报错。source填写已返回的文件、sheet和单行范围。返回登记与已有成果概要；核查定义须用audit_checkpoints分页读取，政策和分类通过audit_reference查询本轮冻结依据。', {
            project: { type: 'object', required: true, additionalProperties: true, properties: {
                name: { type: 'string' }, auditee: { type: 'string' }, date: { type: 'string' }, indexPrefix: { type: 'string' }
            } },
            items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                id: { type: 'string', required: true }, title: { type: 'string', required: true },
                question: { type: 'string' }, standard: { type: 'string' },
                materials: textOrList, checks: textOrList, risks: textOrList,
                source: { type: 'string', required: true }
            } } }
        }, async (a, e) => {
            const items = await runtime.registrationItems(ctxOf(e), a.items, e.signal);
            const originalItems = items.some(item => item.checkpoints !== undefined) ? items : undefined;
            const result = await runtime.service.begin(ctxOf(e), { project: a.project, items }, originalItems);
            return { sessionId: result.sessionId, revision: result.revision, items: result.items.length,
                checkpointItems: result.items.filter(item => item.checkpoints).map(item => ({ itemId: item.id, title: item.title, checkpointCount: item.checkpoints!.length })),
                records: result.records.length, workpapers: result.workpapers.length, referenceDigest: result.referenceDigest,
                referenceCounts: { policies: result.referenceSnapshot?.policies.length ?? 0, classifications: result.referenceSnapshot?.classifications.length ?? 0 },
                referenceTool: 'audit_reference', checkpointTool: 'audit_checkpoints', message: '事项已登记；用audit_checkpoints分页读取各事项冻结的原表核查点，完整读取后逐点填写结果，不创建或改写要求。分类与政策通过audit_reference查询本轮冻结依据。' };
        }, false);
        register('audit_checkpoints', '只读查询本会话已冻结原Excel核查点，不是原文证据。itemId为已登记事项；offset是核查点零基索引，limit默认5。单点过长时返回同一ID的连续requirement片段，按nextOffset与nextFragmentOffset继续，完整读取全部片段后再判断；中途压缩遗忘时可从0重读，不猜ID。source保留字段和原单元格，原文另用audit_read核验。', {
            itemId: { type: 'string', required: true }, offset: { type: 'integer' }, limit: { type: 'integer' }, fragmentOffset: { type: 'integer' }
        }, async (a, e) => {
            const result = await runtime.service.get(ctxOf(e).sessionId);
            const item = result.items.find(item => item.id === a.itemId);
            if (!item) throw new AuditError('UNKNOWN_ITEM', '找不到已登记的审计事项');
            const definitions = item.checkpoints ?? [];
            const offset = int(a.offset, 0, definitions.length), limit = int(a.limit, 5, 20, 1), fragmentOffset = int(a.fragmentOffset, 0, 100000000);
            if (Number(a.offset ?? 0) !== offset || Number(a.fragmentOffset ?? 0) !== fragmentOffset
                || (offset === definitions.length && fragmentOffset !== 0))
                throw new AuditError('INVALID_CHECKPOINT_CURSOR', '核查点分页游标无效，请使用上次返回的nextOffset和nextFragmentOffset');
            const points: {id:string;requirement:string;source:{field:string;ref:string};fragmentOffset:number;totalChars:number;complete:boolean}[] = [];
            const page = { itemId: item.id, checkpointCount: definitions.length, points, nextOffset: null as number | null, nextFragmentOffset: null as number | null,
                note: '核查要求来自同一冻结原表；同ID片段按fragmentOffset连接。须读完该点后判断；定义不是资料原文证据。' };
            for (let index = offset; index < definitions.length && points.length < limit; index++) {
                const point = definitions[index]!, characters = Array.from(point.requirement), start = index === offset ? fragmentOffset : 0;
                if (start > characters.length || (start === characters.length && characters.length > 0))
                    throw new AuditError('INVALID_CHECKPOINT_CURSOR', '核查要求片段游标超出原文范围');
                const value = { id: point.id, requirement: '', source: {field:point.source.field,ref:point.source.ref}, fragmentOffset: start, totalChars: characters.length, complete: false };
                points.push(value);
                let low = 0, high = characters.length - start;
                // Budget the serialized response, including JSON escapes and next-page cursors.
                page.nextOffset = index; page.nextFragmentOffset = characters.length;
                while (low < high) {
                    const middle = Math.ceil((low + high) / 2); value.requirement = characters.slice(start, start + middle).join('');
                    if (JSON.stringify(page).length < 5900) low = middle; else high = middle - 1;
                }
                if (!low && characters.length > start) {
                    points.pop();
                    if (!points.length) throw new AuditError('CHECKPOINT_METADATA_TOO_LARGE', '原表核查点出处信息过长，无法在单次工具响应中完整显示；请核对原表字段与工作表名');
                    page.nextOffset = index; page.nextFragmentOffset = start; return page;
                }
                value.requirement = characters.slice(start, start + low).join(''); value.complete = start + low === characters.length;
                if (!value.complete) { page.nextOffset = index; page.nextFragmentOffset = start + low; return page; }
                page.nextOffset = index + 1 < definitions.length ? index + 1 : null;
                page.nextFragmentOffset = page.nextOffset === null ? null : 0;
            }
            return page;
        });
        const evidenceSpec = { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            receiptId: { type: 'string' }, origin: { type: 'string', enum: ['text', 'visual'] },
            path: { type: 'string', required: true }, locator: { type: 'string', required: true },
            support: { type: 'string', required: true, description: '只说明本条原文位置直接支撑的事实；跨页或跨区域事实拆成多条证据。' }, quote: { type: 'string', description: 'text来源：对应单一页或区域内实际已读片段的短原文摘录，禁止目录/工具输出；visual来源留空。' }, observation: { type: 'string', description: 'visual来源：仅已成功read_image对应物理页中的实际视觉观察，不要求OCR；其他页的日期、签章、里程碑必须另列证据，不能合并到本页。' },
            position: { type: 'object', additionalProperties: false, properties: { page: { type: 'integer' }, sheet: { type: 'string' }, range: { type: 'string' }, line: { type: 'integer' } } }
        } } } as const;
        register('audit_record', '保存当前事项的精简正式记录。保存前核对影响判断的正文附件、反证、主体范围及适用条件；未读必要资料先继续读取，不写成缺失。每条finding区分已证实差异与尚未证实的审批/责任/因果，必要时在同事项分别保存confirmed和insufficient。已读事实用basis=documented_fact，也可因判断条件未闭合配insufficient；已查范围未定位资料用material_not_located，只能配insufficient并填missingEvidence。outcome由全部findings决定：任一confirmed为issue，只有insufficient为insufficient，事实与条件已核且无异常才用no_issue和findings=[]。合同要求交付不证明实际未交付；材料存在不证明要求已满足。每条证据只对应实际读取的一个页/区域；位置未知可省略position保留真实locator。', {
            itemId: { type: 'string', required: true },
            outcome: { type: 'string', enum: ['no_issue', 'insufficient', 'issue'], required: true },
            body: { type: 'string', required: true, description: '正式记录正文：范围简句、关键对照短段、有限结论与缺口；不要逐文件复述、抄全部名单或重复正常背景。保留改变判断的金额日期、原条件及责任边界。正文和finding不得前文确认违规、结尾才写待核。' },
            evidence: { ...evidenceSpec, required: true },
            checks: { type: 'array', description: '事项有冻结核查点时必填且逐点完整。先用audit_checkpoints读完全部定义，只引用已冻结checkpointId；evidenceIndex为本次evidence数组的零基索引。来源真实不等于语义相关，reason说明该原文直接支持或反驳此要求的哪一事实。', items: { type: 'object', additionalProperties: false, properties: {
                checkpointId: { type: 'string', required: true },
                status: { type: 'string', enum: ['supported', 'contradicted', 'missing', 'blocked', 'pending'], required: true },
                evidenceLinks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                    evidenceIndex: { type: 'integer', required: true }, relation: { type: 'string', enum: ['support', 'contradict'], required: true },
                    reason: { type: 'string', required: true },
                } } },
                gap: { type: 'string', description: 'missing：已查范围未找到什么，因此本核查点尚不能确认；blocked：什么文件/位置读取失败，尚不能核实。pending：明确尚未核查。三者不可混用。' },
                checkedScope: { type: 'string', description: 'missing或blocked必填，简述实际已核查的资料范围或具体读取受阻位置；不得用目录命中数冒充正文核查。' },
            } } },
            attachments: { type: 'string', description: '可选必要补充说明；系统按本事项强相关证据自动生成编号短文件名及准确原文定位的附件清单，不要在此重抄。不得填写JSON、路径数组、机器绝对路径、资料包全目录或过程日志；不虚构件数、页数。' },
            findings: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                kind: { type: 'string', enum: ['confirmed', 'insufficient'], required: true, description: 'confirmed只确认原件与适用条件支持的具体异常；insufficient用于影响该命题的关键前提缺证。确定差异不因原因未知而消失，未证责任不能混入confirmed。' },
                basis: { type: 'string', enum: ['documented_fact', 'material_not_located'], required: true, description: 'documented_fact表示实际已读事实，不能单凭此值认定判断链已闭合，也可配insufficient；material_not_located只表示实际已查范围未定位必要资料，必须配insufficient。' },
                summary: { type: 'string', required: true }, body: { type: 'string', required: true, description: '正式问题事实、判断条件、差异及影响边界；分类、政策全文、适用说明与建议填专栏，不重复正常核查全文。' },
                classificationId: { type: 'string' },
                policyIds: { type: 'array', items: { type: 'string' } },
                applicability: { type: 'string', description: '说明实际条款为何适用于本主体/合同/标包，原分包、例外与批准条件属于哪一已证分支。申请或清单在列不等于批准，总体范围不自动等于本合同义务；不能用结尾待核抵消前文确定断言。' }, suggestion: { type: 'string', description: '针对已证差异核实、纠错或补证，保持原条款例外及有效变更条件，不重新规定合同义务或全部未来金额。' },
                evidence: { ...evidenceSpec, description: '仅列直接支撑本条finding具体事实或判断的已读证据；不得复制本事项全部正常核对证据。' },
                missingEvidence: { description: '说明影响该命题的未闭合前提及所需补证，包括有效审批、主体或责任映射、实际起点；正文待核的必要条件须在此对应保留。注明实际核查范围，已定位但未读的资料先读取，不冒作现实不存在。', oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] }
            } } }
        }, async (a, e) => {
            const events = e.agent!.session.snapshotEvents();
            const results = new Map(events.filter(v => v.type === 'tool/result').map(v => {
                const d = v.data as any; return [d.message?.source?.kind === 'tool' ? d.message.source.callId : undefined, d] as const;
            }));
            const visualReads: NonNullable<SessionContext['visualReads']> = [];
            for (const event of events) {
                if (event.type !== 'tool/call') continue;
                const call = event.data as any, result = results.get(call.callId);
                if (call.name !== 'read_image' || !result || result.error || result.message?.isError) continue;
                try {
                    const args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
                    const imagePath = args?.file_path;
                    if (typeof imagePath === 'string') visualReads.push({ imagePath, callId: call.callId });
                } catch { /* malformed native call cannot establish visual provenance */ }
            }
            return typeof runtime.service.writeRecordWithGuidance === 'function'
                ? runtime.service.writeRecordWithGuidance({ ...ctxOf(e), visualReads }, a)
                : runtime.service.writeRecord({ ...ctxOf(e), visualReads }, a);
        }, false);
        register('audit_finish', '保存核查成果并返回工作台入口。具有原Excel核查点的新任务须全部事项已登记结果且无pending/blocked，读取受阻先处理或保留当前记录继续；缺证可形成明确待补结论。每个有confirmed问题的事项形成自己的底稿，不跨事项归并。不要在回复中重新生成另一份版本。', {}, async (_a, e, currentTurn) => {
            const ctx = ctxOf(e);
            const previousErrors = (await runtime.runs.read(ctx.sessionId)).errors.filter(error => !error.resolved && error.operation === 'audit_finish' && !error.path && !error.itemId);
            const out = await runtime.service.finish(ctx);
            const complete = auditCoverageComplete(out.result);
            const documents = out.result.records.length ? await runtime.exporter.export(out.result.sessionId, out.result.revision) : null;
            e.signal?.throwIfAborted();
            if (currentTurn()) await runtime.runs.resolveOperationErrors(ctx.sessionId, 'audit_finish', previousErrors);
            await runtime.runs.update(out.result.sessionId, { status: complete ? 'completed' : 'paused' }, currentTurn);
            const normWs = ctx.workspace.replace(/\\/g, '/').replace(/\/+$/, '');
            const normDir = out.directory.replace(/\\/g, '/');
            const relativeDir = normDir.startsWith(normWs + '/') ? normDir.slice(normWs.length + 1) : '项目审计专员';
            return { sessionId: out.result.sessionId, records: out.result.records.length, workpapers: out.result.workpapers.length, warnings: documents?.warnings ?? out.warnings, directory: relativeDir, editor: '#audit-desktop?session=' + encodeURIComponent(out.result.sessionId), message: documents ? '当前审计成果及Word已保存至资料库/工作区（项目审计专员目录）。在左侧“审计历史”选择本轮，进入审计成果编辑或导出Word；回复中严禁输出服务器或本机底层绝对路径。' : '当前阶段已保存，尚未形成审计记录；请继续核查后生成Word。' };
        }, false);
        this.ctx.systemPrompt.section({ name: 'audit-desktop:rules', order: 10, text: AUDIT_PROMPT });
        this.ctx.get?.('skills')?.register({
            name: 'audit-project', source: 'bundled', provider: 'audit-desktop',
            description: '使用审计预设按上传Excel和项目资料包核查原事项，建立逐点证据对照，匹配问题分类与政策依据并维护Word成果。',
            whenToUse: '在审计预设中发起项目审计、继续补查或复核审计证据及成果时使用。',
            content: AUDIT_PROMPT,
        });
    }
}
