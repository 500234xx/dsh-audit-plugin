import { buildMinimalXlsx, buildMultiSheetXlsx } from '../io/xlsx-writer.js';
import { safeName } from './util.js';
import { AUDIT_EMPLOYEE_DIR, AUDIT_INPUTS_SUBDIR, type Run } from './runs.js';
import type { Evidence, Result } from './types.js';

const SNAPSHOT_HASH_PREFIX_RE = /^[0-9a-f]{16}_/i;
const UNPACK_DIR_HASH_RE = /-[0-9a-f]{12}$/i;

/**
 * Strip internal snapshot directories and 16-char SHA256 prefixes from a snapshot path,
 * preferring the verified original display name from `run.inputs` whenever matched.
 */
export function cleanEvidencePathParts(rawPath: string, run?: Pick<Run, 'inputs'> | null): string[] {
    const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (run?.inputs?.length) {
        const matched = run.inputs.find(inp => inp.path.replace(/\\/g, '/').replace(/^\/+/, '') === normalized);
        if (matched?.name?.trim()) {
            return [matched.name.trim()];
        }
    }
    const rawParts = normalized.split('/').filter(p => p && !/^[A-Za-z]:$/.test(p));
    if (!rawParts.length) return ['资料'];

    let start = 0;
    if (
        rawParts[0] === AUDIT_EMPLOYEE_DIR
        && rawParts[1] === AUDIT_INPUTS_SUBDIR
        && rawParts.length >= 4
    ) {
        start = 3;
    }
    let trimmed = rawParts.slice(start);
    if (trimmed[0] === '解压' && trimmed.length >= 3) {
        const archiveDir = trimmed[1]!.replace(UNPACK_DIR_HASH_RE, '');
        trimmed = archiveDir ? [archiveDir, ...trimmed.slice(2)] : trimmed.slice(2);
    }
    return trimmed.map((part, idx) => (idx === trimmed.length - 1 ? part.replace(SNAPSHOT_HASH_PREFIX_RE, '') : part));
}

export function cleanEvidenceDisplayName(rawPath: string, run?: Pick<Run, 'inputs'> | null): string {
    const parts = cleanEvidencePathParts(rawPath, run);
    return parts.at(-1) || '资料';
}

export function formatEvidencePosition(e: Pick<Evidence, 'position' | 'locator'>): string {
    const p = e.position;
    if (p?.page !== undefined && Number.isInteger(p.page) && p.page > 0) return `第${p.page}页`;
    if (p?.sheet) return p.sheet + (p.range ? '!' + p.range : '');
    if (p?.range) return '单元格' + p.range;
    if (p?.line !== undefined && Number.isInteger(p.line) && p.line > 0) return `第${p.line}行`;
    return e.locator.trim() || '定位待核实';
}

/**
 * Generate a standard blank checklist Excel workbook with deterministic column headers
 * recognized 1:1 by `checklist.ts` (`fieldRoles` & numbered `核查要点` checkpoints).
 */
export async function buildStandardChecklistTemplateXlsx(): Promise<Buffer> {
    return buildMinimalXlsx('审计事项清单', [
        ['序号', '审计事项', '审计问题', '审计标准', '所需资料', '核查要点', '风险提示'],
        [
            '01',
            '项目立项批复与建设范围一致性核查',
            '实际实施与结算内容是否超出立项可研批复范围',
            '竣工结算范围须与立项批复、可研批复及有效变更文件严格一致，严禁无批复超范围结算',
            '立项批复文件、可研批复、竣工结算汇总表、设计变更审批单',
            '1. 核对竣工结算子项是否全部在立项及可研批复范围内\n2. 涉及范围调整的是否具备有权部门正式变更批复',
            '关注将非本项目建设内容混入结算或未批先建风险',
        ],
        [
            '02',
            '合同价款、工程量签证与竣工结算勾稽核查',
            '结算审定金额、签证变更与合同约定口径是否一致，票据签章是否完备',
            '结算单价、税率与计价方式须符合合同条款，现场签证须经建设及监理单位双签章确认',
            '施工或采购合同正文及报价明细、工程量签证单、竣工结算审定单、数电发票（OFD/PDF）',
            '1. 复算合同金额、变更签证金额与竣工结算审定总额勾稽关系\n2. 核验关键结算审定单与发票签章及含税口径一致性',
            '关注重复计列签证费用、税率口径不一或缺少有效签章风险',
        ],
    ]);
}

const OUTCOME_LABELS: Record<string, string> = {
    issue: '发现问题',
    insufficient: '证据不足/待补件',
    no_issue: '未发现异常',
};

const CHECK_STATUS_LABELS: Record<string, string> = {
    supported: '有支持证据',
    contradicted: '发现反证',
    missing: '待补充资料',
    blocked: '读取受阻',
    pending: '待核查',
};

/**
 * Build a multi-sheet `.xlsx` audit verification & missing-materials follow-up ledger
 * directly from structured `Result` and `Run` facts (zero fabricated fields).
 */
export async function buildAuditLedgerXlsx(
    result: Result,
    run?: Pick<Run, 'inputs' | 'name'> | null,
): Promise<{ bytes: Buffer; fileName: string }> {
    const projectTitle = (result.project.name || run?.name || '审计项目').trim();
    const recordByItem = new Map(result.records.map(r => [r.itemId, r]));

    // Sheet 1: 事项核查结论总表
    const summaryRows: string[][] = [
        [
            '序号',
            '记录索引号',
            '审计事项',
            '核查结论',
            '核查点通过/总数',
            '核查事实与结论摘要',
            '依据原文及定位',
            '待补资料或核查缺口',
        ],
    ];
    for (let idx = 0; idx < result.items.length; idx++) {
        const item = result.items[idx]!;
        const rec = recordByItem.get(item.id);
        const totalPts = item.checkpoints?.length ?? rec?.checks?.length ?? 0;
        const supportedPts = rec?.checks?.filter(c => c.status === 'supported').length ?? 0;
        const ptsText = totalPts > 0 ? `${supportedPts} / ${totalPts}` : rec ? '已核查' : '0 / 0';
        const outcomeText = rec ? (OUTCOME_LABELS[rec.outcome] ?? rec.outcome) : '待核查';
        const allEv = rec ? [...rec.evidence, ...rec.findings.flatMap(f => f.evidence)] : [];
        const dedupEv = [...new Map(allEv.map(e => [`${e.path}#${formatEvidencePosition(e)}`, e])).values()];
        const evText = dedupEv
            .map((e, i) => `${i + 1}. ${cleanEvidenceDisplayName(e.path, run)}（${formatEvidencePosition(e)}）`)
            .join('\n');
        const gaps: string[] = [];
        if (rec) {
            for (const f of rec.findings) {
                if (f.missingEvidence.length) gaps.push(...f.missingEvidence);
            }
            for (const chk of rec.checks ?? []) {
                if (chk.gap.trim()) gaps.push(chk.gap.trim());
            }
        } else if (item.materials.trim()) {
            gaps.push(`尚未完成核查（需查资料：${item.materials.trim()}）`);
        }
        summaryRows.push([
            String(idx + 1).padStart(2, '0'),
            rec?.index ?? '—',
            item.title,
            outcomeText,
            ptsText,
            rec?.body ?? '尚未生成核查记录',
            evText || '—',
            [...new Set(gaps)].join('\n') || '—',
        ]);
    }

    // Sheet 2: 发现问题与定性依据
    const findingRows: string[][] = [
        [
            '序号',
            '对应事项',
            '问题性质',
            '问题摘要',
            '问题事实与差异明细',
            '问题三级分类',
            '适用政策法规依据',
            '审计意见或整改建议',
        ],
    ];
    let fSeq = 0;
    for (const rec of result.records) {
        for (const f of rec.findings) {
            fSeq++;
            const policyText = f.policies
                .map(p => `${p.name}（${p.documentNumber}）${p.article}：${p.text}`)
                .join('\n');
            findingRows.push([
                String(fSeq).padStart(2, '0'),
                `${rec.index} ${rec.title}`,
                f.kind === 'confirmed' ? '已确认问题' : '证据不足待核',
                f.summary,
                f.body,
                f.classification ? f.classification.join(' — ') : '—',
                policyText || f.applicability || '按合同原条款核定',
                f.suggestion || '—',
            ]);
        }
    }
    if (findingRows.length === 1) {
        findingRows.push(['01', '—', '未发现异常', '当前已核查事项均未登记异常问题或待核缺口', '—', '—', '—', '—']);
    }

    // Sheet 3: 待补充资料清单（可直接发被审计单位补件）
    const missingRows: string[][] = [
        ['序号', '对应审计事项', '关联核查要点', '待补充资料或待核实内容', '已核查资料范围', '当前状态'],
    ];
    let mSeq = 0;
    for (const item of result.items) {
        const rec = recordByItem.get(item.id);
        const pointMap = new Map((item.checkpoints ?? []).map(p => [p.id, p.requirement]));
        if (!rec) {
            mSeq++;
            missingRows.push([
                String(mSeq).padStart(2, '0'),
                item.title,
                item.checks || item.standard || item.title,
                item.materials || '请提供本事项对应送审资料',
                '尚未核查',
                '待核查',
            ]);
            continue;
        }
        let itemAdded = false;
        for (const chk of rec.checks ?? []) {
            if (chk.status === 'missing' || chk.status === 'blocked' || chk.status === 'pending') {
                mSeq++;
                itemAdded = true;
                missingRows.push([
                    String(mSeq).padStart(2, '0'),
                    `${rec.index} ${item.title}`,
                    pointMap.get(chk.checkpointId) ?? chk.checkpointId,
                    chk.gap || item.materials || '需补充对应支撑证明材料',
                    chk.checkedScope || '本轮已上传资料包',
                    CHECK_STATUS_LABELS[chk.status] ?? chk.status,
                ]);
            }
        }
        for (const f of rec.findings) {
            if (f.kind === 'insufficient' && f.missingEvidence.length && !itemAdded) {
                mSeq++;
                missingRows.push([
                    String(mSeq).padStart(2, '0'),
                    `${rec.index} ${item.title}`,
                    f.summary,
                    f.missingEvidence.join('；'),
                    '本轮已核查资料范围',
                    '待补充资料',
                ]);
            }
        }
    }
    if (missingRows.length === 1) {
        missingRows.push(['01', '全部已登记事项', '—', '当前无待补充资料项', '本轮送审资料已覆盖', '已齐备']);
    }

    const bytes = await buildMultiSheetXlsx([
        { name: '事项核查结论总表', rows: summaryRows },
        { name: '发现问题与定性依据', rows: findingRows },
        { name: '待补充资料清单', rows: missingRows },
    ]);
    const cleanPrefix = safeName(projectTitle, 60) || '审计项目';
    return {
        bytes,
        fileName: `${cleanPrefix}-审计核查与待补资料台账.xlsx`,
    };
}
