import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { captureChecklist, freezeChecklistScope, itemsFromChecklists } from './checklist.js';
import type { WordExporter } from './exporter.js';
import type { References } from './references.js';
import type { RunStore } from './runs.js';
import type { AuditService } from './service.js';
import type { SessionContext } from './types.js';
import type { ReadOptions, ReadResult } from '../io/reader.js';

export const DEMO_SESSION_ID = 'demo-yx20-settlement-2026';
export const DEMO_PROJECT_NAME = '营销2.0计量资产数字化改造项目竣工结算审计（示范样例）';

export interface DemoProjectSummary {
    sessionId: string;
    workspacePath: string;
    projectName: string;
    created: boolean;
    itemCount: number;
    recordCount: number;
    workpaperCount: number;
    files: string[];
}

export interface DemoSeederDeps {
    runs: RunStore;
    service: AuditService;
    exporter: WordExporter;
    refs: References;
    ensureRun: (ctx: SessionContext, name?: string) => Promise<unknown>;
    read: (ctx: SessionContext, path: string, options?: ReadOptions) => Promise<ReadResult & { receiptId: string }>;
}

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function colRef(colIndexZeroBased: number): string {
    let n = colIndexZeroBased + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

function xlsxLineDisplayWidth(line: string): number {
    let w = 0;
    for (const ch of line) {
        const cp = ch.codePointAt(0) ?? 0;
        w += cp > 127 ? 2.1 : 1.05;
    }
    return w;
}

function xlsxCellMaxLineWidth(value: string): number {
    let best = 0;
    for (const line of String(value ?? '').split(/\r?\n/)) {
        const w = xlsxLineDisplayWidth(line);
        if (w > best) best = w;
    }
    return best;
}

const XLSX_STYLES_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Microsoft YaHei"/></font>' +
    '<font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor indexed="22"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="4">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '</cellXfs>' +
    '</styleSheet>';

export async function buildMinimalXlsx(sheetName: string, rows: string[][]): Promise<Buffer> {
    const zip = new JSZip();
    zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '</Types>',
    );
    zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
            '</Relationships>',
    );
    zip.file(
        'xl/workbook.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
            '</workbook>',
    );
    zip.file(
        'xl/_rels/workbook.xml.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
            '</Relationships>',
    );
    zip.file('xl/styles.xml', XLSX_STYLES_XML);

    const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const headerRow = rows[0] ?? [];
    const centeredCols = Array.from({ length: colCount }, (_, cIdx) =>
        /^(序号|编号|事项编号|事项序号|批复文号)$/.test(String(headerRow[cIdx] ?? '').trim()),
    );
    const colWidths = Array.from({ length: colCount }, (_, cIdx) => {
        const hdr = String(headerRow[cIdx] ?? '');
        const isShortSeq = /^(序号|编号|事项编号|事项序号)$/.test(hdr.trim());
        const minW = isShortSeq ? 10 : Math.max(14, xlsxCellMaxLineWidth(hdr) + 5);
        const maxCap = isShortSeq ? 14 : 46;
        let width = minW;
        for (let rIdx = 1; rIdx < rows.length; rIdx++) {
            const cellVal = String(rows[rIdx]?.[cIdx] ?? '');
            width = Math.max(width, Math.min(maxCap, xlsxCellMaxLineWidth(cellVal) + 4));
        }
        return Number(width.toFixed(1));
    });

    const colsXml =
        colCount > 0
            ? `<cols>${colWidths
                  .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
                  .join('')}</cols>`
            : '';

    const sheetRows = rows
        .map((cells, rIdx) => {
            const rowNum = rIdx + 1;
            let maxWrappedLines = 1;
            const cellXml = cells
                .map((val, cIdx) => {
                    const ref = `${colRef(cIdx)}${rowNum}`;
                    const styleIdx = rIdx === 0 ? 1 : centeredCols[cIdx] ? 3 : 2;
                    if (rIdx > 0) {
                        const effColW = Math.max(8, (colWidths[cIdx] ?? 18) - 2);
                        const lines = String(val ?? '')
                            .split(/\r?\n/)
                            .reduce((sum, ln) => sum + Math.max(1, Math.ceil(xlsxLineDisplayWidth(ln) / effColW)), 0);
                        if (lines > maxWrappedLines) maxWrappedLines = lines;
                    }
                    return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`;
                })
                .join('');
            const rowHeight = rIdx === 0 ? 28 : Math.min(132, Math.max(24, maxWrappedLines * 17 + 8));
            return `<row r="${rowNum}" ht="${rowHeight}" customHeight="1">${cellXml}</row>`;
        })
        .join('');
    zip.file(
        'xl/worksheets/sheet1.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetFormatPr defaultRowHeight="22" defaultColWidth="18"/>${colsXml}<sheetData>${sheetRows}</sheetData></worksheet>`,
    );
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const SAMPLE_INVOICE_OFD_PATH = fileURLToPath(new URL('../../assets/demo/sample-invoice.ofd', import.meta.url));

function pickPolicyIds(refs: References, keywords: string[]): string[] {
    const picked: string[] = [];
    for (const kw of keywords) {
        const res = refs.search('policy', kw, 2, 0, 'all');
        for (const item of res.results) {
            if (!picked.includes(item.id)) picked.push(item.id);
            if (picked.length >= 2) return picked;
        }
    }
    const fallback = refs.search('policy', '', 1, 0, 'all').results[0];
    return fallback ? [fallback.id] : [];
}

function pickClassificationId(refs: References, keywords: string[]): string | null {
    for (const kw of keywords) {
        const res = refs.search('classification', kw, 1, 0, 'all');
        if (res.results[0]) return res.results[0].id;
    }
    return refs.search('classification', '', 1, 0, 'all').results[0]?.id ?? null;
}

export async function seedDemoAuditProject(workspacePath: string, deps: DemoSeederDeps): Promise<DemoProjectSummary> {
    const resolvedWorkspace = resolve(workspacePath);
    const listed = await deps.service.list();
    const existing = listed.items.find(
        (item) => item.sessionId === DEMO_SESSION_ID || item.projectName === DEMO_PROJECT_NAME,
    );
    if (existing) {
        const result = await deps.service.get(existing.sessionId);
        const exported = await deps.exporter.export(existing.sessionId, result.revision);
        return {
            sessionId: existing.sessionId,
            workspacePath: result.workspace,
            projectName: result.project.name,
            created: false,
            itemCount: result.items.length,
            recordCount: result.records.length,
            workpaperCount: result.workpapers.length,
            files: exported.files,
        };
    }

    const ctx: SessionContext = { sessionId: DEMO_SESSION_ID, workspace: resolvedWorkspace };
    await deps.ensureRun(ctx, DEMO_PROJECT_NAME);

    const stagingDir = await mkdtemp(join(tmpdir(), 'dsh-audit-demo-'));
    try {
        const checklistPath = join(stagingDir, '营销2.0计量资产数字化改造项目审计事项库.xlsx');
        await writeFile(
            checklistPath,
            await buildMinimalXlsx('数字化项目竣工结算审计事项表', [
                ['序号', '审计事项', '审计问题', '判断标准', '需查资料', '核查要点', '风险提示'],
                [
                    '01',
                    '立项批复与可研范围一致性核查',
                    '项目竣工结算建设内容与批复规模是否存在超范围列支',
                    '立项批复文号、概算限额与可行性研究报告审定建设模块一致，无超批复自增模块',
                    '立项批复文件、可行性研究报告批复核定表、竣工结算总说明',
                    '1. 核对项目立项批复文号、批复概算总额与可研审定范围是否一致\n2. 核验竣工结算范围是否存在超可研批复擅自新增子模块的情形',
                    '防范无立项依据搭车建设或超概算结算风险',
                ],
                [
                    '02',
                    '招标采购与中标通知书合规核查',
                    '招标采购程序、定标结果与合同签约总价是否合规一致',
                    '依法依规履行公开招标程序，合同签约乙方及含税总价与中标通知书完全一致',
                    '评标结果公示记录、定标会议纪要、中标通知书、技术服务合同首页',
                    '1. 核查公开招标评标公示、定标纪要与中标通知书载明的中标人及中标总价是否一致\n2. 核验技术服务合同签约主体及合同总价是否严格执行中标通知书结果',
                    '防范拆分采购、阴阳合同或擅自抬高签约单价风险',
                ],
                [
                    '03',
                    '技术服务合同关键条款与工作量核验',
                    '驻场定制开发与数据治理工作量是否真实、签认手续是否闭环',
                    '按合同约定单价及经业务部门、项目经理双签确认的实际有效人天据实结算',
                    '技术服务合同计价条款、驻场实施人天签认汇总表、门禁及工时考勤核对记录',
                    '1. 核对技术服务合同计价方式、里程碑付款比例及高级工程师驻场人天单价标准\n2. 逐笔核对驻场开发人天签认表与考勤工时记录是否经业务及项目组双签闭环',
                    '重点关注驻场人员虚报工时、缺少业务使用方签认即纳入结算风险',
                ],
                [
                    '04',
                    '初验与终验报告签章齐备性核验',
                    '系统上线初验、终验评审结论及三方签字盖章是否完整合规',
                    '试运行满3个月且初验、终验专家组评审意见明确通过，建设、承建、监理三方签章齐全',
                    '上线试运行初验报告、竣工终验专家组意见书及三方签章页',
                    '1. 核查系统上线试运行初验报告及终验专家组评审意见结论是否明确通过\n2. 核验终验报告建设单位、承建单位、监理单位三方签字及公章是否齐备有效',
                    '防范未经验收或缺少监理签章提前办理竣工结算风险',
                ],
                [
                    '05',
                    '电子发票(.ofd)与结算审定单金额核对',
                    '数电发票版式电子签章是否有效、送审结算金额与实际投运资产是否相符',
                    '电子发票(.ofd)监制章与销方电子签章验真有效，结算审定金额扣减未投运选配模块价税',
                    '尾款数电发票(.ofd)原件、版式签章验真回执、竣工结算送审与审定对照表',
                    '1. 核验尾款数电发票(.ofd)版式文件电子签章验真状态、发票号码及价税合计金额\n2. 比对竣工结算送审汇总表、实际投运模块移交清单与开票结算金额是否存在多计未投运模块价税',
                    '重点核查数电发票真伪及未实际交付投运模块混入竣工结算风险',
                ],
            ]),
        );

        const mat1File = join(stagingDir, '01_立项批复与可研概算核定对照表.xlsx');
        await writeFile(
            mat1File,
            await buildMinimalXlsx('立项与可研核对', [
                ['核对维度', '批复文号', '核定建设模块', '批复概算金额', '竣工实际执行情况'],
                [
                    '立项及可研批复',
                    '渝电发展〔2025〕118号',
                    '计量资产全寿命数字化台账、采集异常诊断、智能清册核对3个核心模块',
                    '480.00万元（含税）',
                    '竣工移交模块与可研批复3个核心模块一致，无超范围自增子项',
                ],
            ]),
        );

        const mat2File = join(stagingDir, '02_公开招标定标结果与中标通知书核验单.txt');
        await writeFile(
            mat2File,
            [
                '【采购档案核验记录】项目编号：GW-YX20-2025-ZB09',
                '1. 公开招标定标结果：中标人为智源数能科技股份有限公司，中标含税总价456.00万元，公示期满无异议（中标通知书编号：ZB-2025-0916）。',
                '2. 合同签约核对：技术服务合同（编号：HT-YX20-2025-042）乙方为智源数能科技股份有限公司，合同签约含税总价456.00万元，与中标通知书完全一致。',
            ].join('\n'),
            'utf8',
        );

        const mat3File = join(stagingDir, '03_技术服务合同与驻场人天签认核查表.xlsx');
        await writeFile(
            mat3File,
            await buildMinimalXlsx('工时签认明细', [
                ['条款或批次', '计价标准与单价', '送审申报工作量', '双签考勤复核结果', '核增核减金额'],
                [
                    'HT-YX20-2025-042第5.2条',
                    '固定模块开发费336.00万元+据实结算驻场数据治理服务（高级工程师0.18万元/人天，须业务与项目双签）',
                    '申报驻场数据治理600人天，送审小计108.00万元',
                    '经核对考勤门禁与周报签认单，实有双签有效工时530人天；其中10月第3至4周申报的70人天缺少业务使用部门签字确认且无门禁在岗记录',
                    '审定核减未闭环驻场工时70人天，对应核减含税结算款12.60万元',
                ],
            ]),
        );

        const mat4File = join(stagingDir, '04_初验与终验专家组签章核验记录.txt');
        await writeFile(
            mat4File,
            [
                '【项目验收档案签章核验单】',
                '1. 初验与试运行结论：系统于2026年5月10日完成初验上线，连续稳定试运行满120天，计量台账自动对账准确率达99.94%，终验专家组一致同意通过竣工终验（终验编号：ZY-YX20-2026-09）。',
                '2. 三方签章核验：终验报告末页已加盖建设单位（某省电力公司营销服务中心）、承建单位（智源数能科技股份有限公司）、监理单位（华信电力工程监理有限公司）公章，项目负责人与总监理工程师亲笔签名齐全有效。',
            ].join('\n'),
            'utf8',
        );

        const mat5File = join(stagingDir, '05_数电发票OFD验真与竣工结算审定表.xlsx');
        await writeFile(
            mat5File,
            await buildMinimalXlsx('发票与结算核对', [
                ['核验项目', '单据与发票标识', '票面及送审金额', 'OFD签章与实物移交复核事实', '结算审定结论'],
                [
                    '尾款数电发票(.ofd)签章验真',
                    '发票号码26502000000038192041（尾款票）及前期进度票合计',
                    '尾款OFD数电发票价税合计112.60万元，累计已开票412.60万元；送审竣工结算总额448.60万元',
                    '尾款数电发票(.ofd)全国统一发票监制章与销方SM2电子签章验真通过；但送审结算汇总表第8项将尚未到货投运的“边缘侧蓝牙检定选配包”（含税8.60万元）提前计入本次竣工结算',
                    '未投运选配包8.60万元不得纳入本次竣工结算，连同工时核减12.60万元合计审定核减21.20万元，最终审定结算含税总额427.40万元',
                ],
            ]),
        );

        const checklistInput = await deps.runs.importFile(
            ctx,
            checklistPath,
            '营销2.0计量资产数字化改造项目审计事项库.xlsx',
            'items',
        );
        const mat1 = await deps.runs.importFile(ctx, mat1File, '01_立项批复与可研概算核定对照表.xlsx', 'materials');
        const mat2 = await deps.runs.importFile(ctx, mat2File, '02_公开招标定标结果与中标通知书核验单.txt', 'materials');
        const mat3 = await deps.runs.importFile(ctx, mat3File, '03_技术服务合同与驻场人天签认核查表.xlsx', 'materials');
        const mat4 = await deps.runs.importFile(ctx, mat4File, '04_初验与终验专家组签章核验记录.txt', 'materials');
        const mat5 = await deps.runs.importFile(ctx, mat5File, '05_数电发票OFD验真与竣工结算审定表.xlsx', 'materials');
        const matOfd = await deps.runs.importFile(ctx, SAMPLE_INVOICE_OFD_PATH, '06_尾款数电发票_26502000000038192041.ofd', 'materials');

        const checklistSnap = await captureChecklist(resolve(resolvedWorkspace, checklistInput.path), {
            path: checklistInput.path,
            name: checklistInput.name,
            digest: checklistInput.digest,
        });
        const scope = freezeChecklistScope([checklistSnap], { mode: 'all', confirmedBy: 'page' });
        await deps.runs.freezeScope(DEMO_SESSION_ID, scope);

        const regItems = scope.rows.map((row, idx) => ({
            id: `item-0${idx + 1}`,
            source: row.source,
        }));
        const itemsWithCheckpoints = itemsFromChecklists(regItems, [checklistSnap]);

        const read1 = await deps.read(ctx, mat1.path, { sheet: '立项与可研核对' });
        const read2 = await deps.read(ctx, mat2.path, { mode: 'text' });
        const read3 = await deps.read(ctx, mat3.path, { sheet: '工时签认明细' });
        const read4 = await deps.read(ctx, mat4.path, { mode: 'text' });
        const read5 = await deps.read(ctx, mat5.path, { sheet: '发票与结算核对' });
        const ofdText =
            '电子发票（增值税专用发票） 发票号码：26502000000038192041 开票日期：2026-10-22 ' +
            '购买方：某省电力公司营销服务中心 销售方：智源数能科技股份有限公司 ' +
            '项目名称：*信息技术服务*营销2.0计量资产数字化改造尾款 价税合计：112.60万元（累计已开票412.60万元） ' +
            '版式签章核验：全国统一发票监制章及销方SM2电子印章验真有效';
        const pendingOfd = await deps.runs.recordRead(DEMO_SESSION_ID, {
            path: matOfd.path,
            operation: 'audit_read',
            mode: 'text',
            locator: 'OFD第1页',
            page: 1,
            pageCount: 1,
            offset: 0,
            length: ofdText.length,
            totalChars: ofdText.length,
            stage: 'text_read',
            state: 'textread',
        });
        const readOfd = await deps.runs.captureReadResult(
            DEMO_SESSION_ID,
            {
                path: matOfd.path,
                format: 'ofd',
                locator: 'OFD第1页',
                page: 1,
                pageCount: 1,
                text: ofdText,
                totalChars: ofdText.length,
            },
            { mode: 'text', receiptId: pendingOfd.id },
        );

        await deps.service.begin(
            ctx,
            {
                project: {
                    name: DEMO_PROJECT_NAME,
                    auditee: '某省电力公司营销服务中心',
                    date: '2026-11-28',
                    indexPrefix: 'SJ-YX20',
                },
                items: itemsWithCheckpoints.map(({ checkpoints: _cp, ...plain }) => plain),
            },
            itemsWithCheckpoints,
        );

        const cp = (itemIdx: number, pointIdx: number) => itemsWithCheckpoints[itemIdx]!.checkpoints![pointIdx]!.id;
        const contractPolicyIds = pickPolicyIds(deps.refs, ['合同', '实施', '经费']);
        const settlementPolicyIds = pickPolicyIds(deps.refs, ['决算', '验收', '财务']);
        const workloadClassId = pickClassificationId(deps.refs, ['合同', '结算', '工程', '项目']);
        const invoiceClassId = pickClassificationId(deps.refs, ['结算', '财务', '发票', '决算']);

        // Item 01: Compliant
        await deps.service.writeRecord(ctx, {
            itemId: 'item-01',
            outcome: 'no_issue',
            body: '经核对《立项批复与可研概算核定对照表》（渝电发展〔2025〕118号），项目核定概算480.00万元（含税），建设内容为计量资产全寿命数字化台账、采集异常诊断、智能清册核对3个核心模块。竣工结算实际交付模块与可研批复完全一致，未发现超批复范围搭车建设情形。',
            attachments: '01_立项批复与可研概算核定对照表.xlsx',
            evidence: [
                {
                    path: mat1.path,
                    receiptId: read1.receiptId,
                    origin: 'text',
                    locator: '立项与可研核对!B2:E2',
                    position: { sheet: '立项与可研核对', range: 'B2:E2' },
                    quote: '渝电发展〔2025〕118号 | 480.00万元（含税） | 无超范围自增子项',
                    support: '立项批复文号、480.00万元含税概算及竣工实际模块与可研批复3个核心模块一致',
                },
            ],
            checks: [
                {
                    checkpointId: cp(0, 0),
                    status: 'supported',
                    checkedScope: '立项与可研核对!A1:E2',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 0,
                            relation: 'support',
                            reason: '批复文号渝电发展〔2025〕118号与批复概算480.00万元（含税）核对一致。',
                        },
                    ],
                },
                {
                    checkpointId: cp(0, 1),
                    status: 'supported',
                    checkedScope: '立项与可研核对!A1:E2',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 0,
                            relation: 'support',
                            reason: '竣工移交模块与可研批复3个核心模块一致，无超范围自增子项。',
                        },
                    ],
                },
            ],
            findings: [],
        });

        // Item 02: Compliant
        await deps.service.writeRecord(ctx, {
            itemId: 'item-02',
            outcome: 'no_issue',
            body: '经核查招标采购档案与中标通知书（编号：ZB-2025-0916），本项目履行公开招标程序，中标人为智源数能科技股份有限公司，中标含税总价456.00万元；技术服务合同（HT-YX20-2025-042）签约主体与含税总价均严格执行中标结果，程序合规。',
            attachments: '02_公开招标定标结果与中标通知书核验单.txt',
            evidence: [
                {
                    path: mat2.path,
                    receiptId: read2.receiptId,
                    origin: 'text',
                    locator: '第2行',
                    position: { line: 2 },
                    quote: '中标人为智源数能科技股份有限公司，中标含税总价456.00万元',
                    support: '公开招标定标结果与中标通知书（ZB-2025-0916）载明中标总价456.00万元',
                },
                {
                    path: mat2.path,
                    receiptId: read2.receiptId,
                    origin: 'text',
                    locator: '第3行',
                    position: { line: 3 },
                    quote: '合同签约含税总价456.00万元，与中标通知书完全一致',
                    support: '技术服务合同HT-YX20-2025-042签约主体及金额与中标通知书完全一致',
                },
            ],
            checks: [
                {
                    checkpointId: cp(1, 0),
                    status: 'supported',
                    checkedScope: '采购核验单全文',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 0,
                            relation: 'support',
                            reason: '评标公示、定标结果与中标通知书ZB-2025-0916中标人及总价456.00万元一致。',
                        },
                    ],
                },
                {
                    checkpointId: cp(1, 1),
                    status: 'supported',
                    checkedScope: '采购核验单全文',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 1,
                            relation: 'support',
                            reason: '技术服务合同HT-YX20-2025-042签约主体及总价456.00万元严格执行中标结果。',
                        },
                    ],
                },
            ],
            findings: [],
        });

        // Item 03: Finding #1 (70 unverified person-days, deduct 12.60w)
        const f1Evidence = {
            path: mat3.path,
            receiptId: read3.receiptId,
            origin: 'text' as const,
            locator: '工时签认明细!D2:E2',
            position: { sheet: '工时签认明细', range: 'D2:E2' },
            quote: '申报的70人天缺少业务使用部门签字确认且无门禁在岗记录 | 对应核减含税结算款12.60万元',
            support: '10月第3至4周送审申报的70人天驻场工时无业务部门签字及门禁记录，应核减12.60万元',
        };
        await deps.service.writeRecord(ctx, {
            itemId: 'item-03',
            outcome: 'issue',
            body: '经核对技术服务合同（HT-YX20-2025-042）第5.2条计价条款及驻场工时签认台账，合同约定驻场数据治理服务按0.18万元/人天据实结算且须业务部门与项目经理双签确认。承建单位送审申报600人天（108.00万元），实有双签闭环记录530人天；其中10月第3至4周申报的70人天缺少业务使用部门签认且无门禁考勤记录，审定核减含税结算款12.60万元。',
            attachments: '03_技术服务合同与驻场人天签认核查表.xlsx',
            evidence: [
                {
                    path: mat3.path,
                    receiptId: read3.receiptId,
                    origin: 'text',
                    locator: '工时签认明细!A2:B2',
                    position: { sheet: '工时签认明细', range: 'A2:B2' },
                    quote: 'HT-YX20-2025-042第5.2条 | 高级工程师0.18万元/人天，须业务与项目双签',
                    support: '合同第5.2条明确约定据实结算驻场单价0.18万元/人天及双签确认条件',
                },
                f1Evidence,
            ],
            checks: [
                {
                    checkpointId: cp(2, 0),
                    status: 'supported',
                    checkedScope: '工时签认明细!A1:C2',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 0,
                            relation: 'support',
                            reason: '合同第5.2条明确固定开发费336.00万元及驻场数据治理0.18万元/人天双签结算标准。',
                        },
                    ],
                },
                {
                    checkpointId: cp(2, 1),
                    status: 'contradicted',
                    checkedScope: '工时签认明细!A1:E2',
                    gap: '10月第3至4周申报的70人天缺少业务使用部门签字确认及门禁考勤支撑',
                    evidenceLinks: [
                        {
                            evidenceIndex: 1,
                            relation: 'contradict',
                            reason: '送审600人天中有70人天未经业务部门双签且无在岗考勤记录，多计含税服务费12.60万元。',
                        },
                    ],
                },
            ],
            findings: [
                {
                    kind: 'confirmed',
                    basis: 'documented_fact',
                    summary: '部分驻场数据治理工时（70人天）缺少业务部门签认与考勤支撑，多计结算款12.60万元',
                    body: '《营销2.0计量资产数字化改造技术服务合同》（HT-YX20-2025-042）第5.2条约定驻场数据治理服务按0.18万元/人天据实结算，须同时具备项目组与业务使用部门双签确认单及门禁考勤记录。经逐笔核对《驻场人天签认核查表》，承建单位送审600人天（含税108.00万元）中，10月第3至4周申报的70人天未取得业务使用部门签认且无在岗门禁记录，不符合据实结算条件，涉及核减含税金额12.60万元。',
                    classificationId: workloadClassId,
                    policyIds: contractPolicyIds,
                    applicability: '项目实施及经费结算须严格履行合同约定验收签认职责，未经核实确认的工作量不得列支结算。',
                    suggestion: '严格按双签闭环的530人天办理结算，在竣工结算审定单中核减无签认支撑的70人天服务费12.60万元（含税），并督促项目组健全外包驻场周考勤双签台账。',
                    evidence: [f1Evidence],
                    missingEvidence: [],
                },
            ],
        });

        // Item 04: Compliant
        await deps.service.writeRecord(ctx, {
            itemId: 'item-04',
            outcome: 'no_issue',
            body: '经核验项目初验报告及竣工终验专家组意见书（ZY-YX20-2026-09），系统上线连续稳定试运行满120天，计量台账自动对账准确率99.94%，专家组结论明确通过终验；终验报告建设单位、承建单位、监理单位公章及各方责任人签字齐备有效。',
            attachments: '04_初验与终验专家组签章核验记录.txt',
            evidence: [
                {
                    path: mat4.path,
                    receiptId: read4.receiptId,
                    origin: 'text',
                    locator: '第2行',
                    position: { line: 2 },
                    quote: '连续稳定试运行满120天 | 终验专家组一致同意通过竣工终验',
                    support: '系统试运行满120天且终验专家组评审结论明确同意通过（ZY-YX20-2026-09）',
                },
                {
                    path: mat4.path,
                    receiptId: read4.receiptId,
                    origin: 'text',
                    locator: '第3行',
                    position: { line: 3 },
                    quote: '已加盖建设单位（某省电力公司营销服务中心）、承建单位（智源数能科技股份有限公司）、监理单位（华信电力工程监理有限公司）公章',
                    support: '终验报告建设、承建、监理三方公章及项目负责人、总监理工程师签字齐备',
                },
            ],
            checks: [
                {
                    checkpointId: cp(3, 0),
                    status: 'supported',
                    checkedScope: '验收档案签章核验单第2行',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 0,
                            relation: 'support',
                            reason: '试运行满120天，终验专家组意见明确同意通过竣工终验。',
                        },
                    ],
                },
                {
                    checkpointId: cp(3, 1),
                    status: 'supported',
                    checkedScope: '验收档案签章核验单第3行',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 1,
                            relation: 'support',
                            reason: '建设、承建、监理三方公章与责任人亲笔签名均核验齐备。',
                        },
                    ],
                },
            ],
            findings: [],
        });

        // Item 05: Finding #2 (.ofd invoice valid, but 8.60w undelivered optional module included in settlement)
        const f2Evidence = {
            path: mat5.path,
            receiptId: read5.receiptId,
            origin: 'text' as const,
            locator: '发票与结算核对!D2:E2',
            position: { sheet: '发票与结算核对', range: 'D2:E2' },
            quote: '尚未到货投运的“边缘侧蓝牙检定选配包”（含税8.60万元）提前计入本次竣工结算 | 未投运选配包8.60万元不得纳入本次竣工结算',
            support: '送审结算汇总表将尚未到货投运的边缘侧蓝牙检定选配包（含税8.60万元）提前计入结算',
        };
        await deps.service.writeRecord(ctx, {
            itemId: 'item-05',
            outcome: 'issue',
            body: '经核验尾款数电发票（发票号码：26502000000038192041，.ofd原件已归档）版式签章，全国统一发票监制章与销方SM2电子签章验真有效，累计已开票412.60万元。但比对送审竣工结算汇总表（448.60万元）与实际投运移交清册发现，送审表第8项将尚未到货投运的“边缘侧蓝牙检定选配包”（含税8.60万元）纳入结算，审定予以核减8.60万元；综合驻场工时核减12.60万元，本项目最终审定竣工结算含税总额为427.40万元（尚余尾款14.80万元待凭合规发票支付）。',
            attachments: '05_数电发票OFD验真与竣工结算审定表.xlsx；06_尾款数电发票_26502000000038192041.ofd',
            evidence: [
                {
                    path: matOfd.path,
                    receiptId: readOfd.id,
                    origin: 'text',
                    locator: 'OFD第1页',
                    position: { page: 1 },
                    quote: '发票号码：26502000000038192041 | 全国统一发票监制章及销方SM2电子印章验真有效',
                    support: '尾款数电发票(.ofd)原件第1页发票号码26502000000038192041监制章与销方SM2电子印章验真有效',
                },
                f2Evidence,
            ],
            checks: [
                {
                    checkpointId: cp(4, 0),
                    status: 'supported',
                    checkedScope: '06_尾款数电发票_26502000000038192041.ofd 及 发票与结算核对!B2:D2',
                    gap: '',
                    evidenceLinks: [
                        {
                            evidenceIndex: 0,
                            relation: 'support',
                            reason: '数电发票26502000000038192041（.ofd）电子监制章及销方SM2电子签章验真有效，票面金额准确。',
                        },
                    ],
                },
                {
                    checkpointId: cp(4, 1),
                    status: 'contradicted',
                    checkedScope: '发票与结算核对!A1:E2',
                    gap: '边缘侧蓝牙检定选配包（含税8.60万元）尚未到货投运，不具备竣工结算条件',
                    evidenceLinks: [
                        {
                            evidenceIndex: 1,
                            relation: 'contradict',
                            reason: '送审结算汇总表提前计入未到货投运的边缘侧蓝牙检定选配包（含税8.60万元），须审定核减。',
                        },
                    ],
                },
            ],
            findings: [
                {
                    kind: 'confirmed',
                    basis: 'documented_fact',
                    summary: '竣工结算送审表提前计入未到货投运选配模块，多计结算价税合计8.60万元',
                    body: '经比对尾款数电发票（26502000000038192041.ofd，电子签章验真通过，累计已开票412.60万元）、实物投运移交清单与《竣工结算送审汇总表》，送审结算总额448.60万元中第8项“边缘侧蓝牙检定选配包”（含税8.60万元，不含税8.11万元、税额0.49万元）截至终验时尚未到货投运，不符合据实竣工结算原则，应予审定核减8.60万元。',
                    classificationId: invoiceClassId,
                    policyIds: settlementPolicyIds,
                    applicability: '项目竣工决算与资金支付须以真实到货验收及实际投运成果为依据，未交付选配内容不得提前纳入竣工结算。',
                    suggestion: '审定核减未投运“边缘侧蓝牙检定选配包”含税金额8.60万元；结合工时核减项，按审定结算总额427.40万元（含税）办理最终财务决算与尾款支付。',
                    evidence: [f2Evidence],
                    missingEvidence: [],
                },
            ],
        });

        const finished = await deps.service.finish(ctx);
        // Enrich preparer & reviewer metadata via save() so exported Word headers are complete
        const saved = await deps.service.save(DEMO_SESSION_ID, finished.result.revision, {
            ...finished.result,
            project: {
                ...finished.result.project,
                preparer: '项目审计专员（示范）',
                reviewer: '项目全过程智能审计复核岗',
            },
        });
        await deps.runs.update(DEMO_SESSION_ID, { name: DEMO_PROJECT_NAME, status: 'completed' });
        const exported = await deps.exporter.export(DEMO_SESSION_ID, saved.revision);

        return {
            sessionId: DEMO_SESSION_ID,
            workspacePath: saved.workspace,
            projectName: saved.project.name,
            created: true,
            itemCount: saved.items.length,
            recordCount: saved.records.length,
            workpaperCount: saved.workpapers.length,
            files: exported.files,
        };
    } finally {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
}
