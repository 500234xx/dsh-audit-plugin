import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { workbook, type Cell, type Sheet } from '../io/ooxml.js';
import { officeConvert, scratch, type RuntimePaths } from '../io/process.js';
import { AuditError, hash } from './util.js';
import type { Item, ChecklistScope, CheckpointDefinition } from './types.js';

export interface ChecklistColumn { column: string; label: string }
export interface ChecklistRow {
    key: string;
    sheet: string;
    row: number;
    range: string;
    title: string;
    sequence: string;
    /** Original physical cells are kept separately from merged-cell display fields. */
    cells: Cell[];
    fields: { column: string; label: string; value: string; sourceRef: string }[];
    itemId?: string;
}
export interface ChecklistSheet {
    name: string;
    headerRow: number | null;
    columns: ChecklistColumn[];
    rows: ChecklistRow[];
    merges: string[];
    /** Every original physical cell, including titles/notes before a recognized header. */
    sourceCells: Cell[];
    note?: string;
}
export interface ChecklistSnapshot {
    schemaVersion: 1;
    path: string;
    name: string;
    digest: string;
    converted: boolean;
    sheets: ChecklistSheet[];
}
const normalized = (s: string) => s.replace(/[\s：:（）()]/gu, '');
const titleScore = (s: string): number => {
    s = normalized(s);
    // Explicit item labels take precedence over detail columns such as 核查要点.
    if (/^(审计事项|审计事项名称|事项名称|事项明细|审计事项明细|审计事项内容|核查事项|检查事项|审计内容)$/.test(s)) return 4;
    if (/^(?:审计|核查|检查|核验).{0,8}(?:事项|要点|主题|内容|项目|目标|明细|问题)$/.test(s)) return 3;
    if (/^(事项|审计问题|三级事项|三级审计事项)$/.test(s)) return 2;
    if (/^(一级|二级|三级)(事项|分类|审计事项)?$/.test(s)) return 1;
    return 0;
};
const sequence = (s: string) => /^(序号|编号|事项编号|事项序号)$/.test(normalized(s));
const columnIndex = (s: string): number => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const coordinate = (ref: string) => /^([A-Z]+)([1-9]\d*)$/i.exec(ref.replace(/\$/g, ''));
const filename = (s: string) => basename(s.replace(/\\/g, '/')).normalize('NFC');
const pathIdentity = (s: string, windows = process.platform === 'win32' || /^[A-Z]:\//i.test(s.replace(/\\/g, '/')) || s.includes('\\')): string => {
    const path = s.normalize('NFC').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/');
    return windows ? path.toLowerCase() : path;
};

function table(sheet: Sheet, path: string): ChecklistSheet {
    const byRef = new Map(sheet.cells.map(c => [c.ref.toUpperCase(), c]));
    const byRow = new Map<number, Cell[]>();
    for (const c of sheet.cells) {
        const match = coordinate(c.ref); if (!match) continue;
        const n = Number(match[2]);
        byRow.set(n, [...(byRow.get(n) ?? []), c]);
    }
    const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
    const candidates = rowNumbers.map(row => {
        const cells = byRow.get(row)!;
        const ranked = cells.map(c => ({ c, score: titleScore(c.display) })).filter(x => x.score > 0);
        const hasSequence = cells.some(c => sequence(c.display));
        // A sequence header paired with short nonnumeric column labels identifies a
        // table even when users choose an unfamiliar name for the audit item column.
        if (!ranked.length && hasSequence && cells.length > 1 && cells.every(c => c.display.trim().length <= 40 && !/^\d+(?:\.\d+)?$/.test(c.display.trim()))) {
            for (const c of cells.filter(c => !sequence(c.display))) ranked.push({ c, score: 1 });
        }
        return { row, cells, ranked, score: ranked.reduce((n, x) => n + x.score, 0) + (hasSequence ? 2 : 0) };
    }).filter(x => x.ranked.length).sort((a, b) => b.score - a.score || a.row - b.row);
    const header = candidates[0];
    const sourceCells = sheet.cells.map(c => ({ ...c }));
    const dataCells = sheet.cells.filter(c => Number(coordinate(c.ref)?.[2]) >= (header?.row ?? 0));
    const usedColumns = new Set(dataCells.map(c => coordinate(c.ref)?.[1]?.toUpperCase()).filter((c): c is string => Boolean(c)));
    const headerLabels = new Map(header?.cells.map(c => [coordinate(c.ref)![1]!.toUpperCase(), c.display]) ?? []);
    const columns = [...usedColumns].sort((a, b) => columnIndex(a) - columnIndex(b)).map(column => ({ column, label: headerLabels.get(column)?.trim() ? headerLabels.get(column)! : column + '列' }));
    const titleColumn = header?.ranked.sort((a, b) => b.score - a.score || columnIndex(coordinate(b.c.ref)![1]!) - columnIndex(coordinate(a.c.ref)![1]!))[0]?.c;
    const titleCol = titleColumn ? coordinate(titleColumn.ref)![1]!.toUpperCase() : undefined;
    const seqCol = columns.find(c => sequence(c.label))?.column;
    const displayCell = (col: string, row: number): Cell | undefined => {
        const own = byRef.get(col + row); if (own) return own;
        for (const range of sheet.merges) {
            const [from, to] = range.split(':').map(coordinate);
            if (!from || !to) continue;
            if (row >= Number(from[2]) && row <= Number(to[2]) && columnIndex(col) >= columnIndex(from[1]!) && columnIndex(col) <= columnIndex(to[1]!)) return byRef.get(from[0].toUpperCase());
        }
        return undefined;
    };
    const rows: ChecklistRow[] = [];
    for (const row of rowNumbers.filter(n => !header || n > header.row)) {
        const fields = columns.map(c => { const cell = displayCell(c.column, row); return { ...c, value: cell?.display ?? '', sourceRef: cell?.ref ?? c.column + row }; });
        const primaryTitle = fields.find(f => f.column === titleCol)?.value ?? '';
        const title = primaryTitle.trim() ? primaryTitle : fields.find(f => f.column !== seqCol && f.value.trim())?.value ?? `原表第 ${row} 行`;
        rows.push({ key: `${path}#${sheet.name}!${row}`, sheet: sheet.name, row, range: `${columns[0]!.column}${row}:${columns.at(-1)!.column}${row}`, title,
            sequence: seqCol ? fields.find(f => f.column === seqCol)?.value ?? '' : '', cells: byRow.get(row)!.map(c => ({ ...c })), fields });
    }
    return { name: sheet.name, headerRow: header?.row ?? null, columns, rows, merges: [...sheet.merges], sourceCells,
        ...(!header ? { note: '未识别到事项表头，以下按原表行显示，待核对事项范围' } : {}) };
}

/** Reuses the existing OOXML parser. No model-generated title or text enters this snapshot. */
export async function checklistFromWorkbook(bytes: Uint8Array, source: { path: string; name?: string; digest?: string; converted?: boolean }): Promise<ChecklistSnapshot> {
    const parsed = await workbook(bytes);
    return { schemaVersion: 1, path: source.path, name: source.name ?? filename(source.path), digest: source.digest ?? hash(bytes), converted: source.converted ?? false, sheets: parsed.sheets.map(s => table(s, source.path)) };
}
export async function captureChecklist(path: string, source: { path: string; name?: string; digest?: string }, runtime?: RuntimePaths, signal?: AbortSignal): Promise<ChecklistSnapshot> {
    const bytes = await readFile(path);
    const originalDigest = hash(bytes);
    if (source.digest && source.digest !== originalDigest) throw new AuditError('CHECKLIST_CHANGED', '事项库原件摘要与上传快照不一致');
    const name = source.name ?? filename(path);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return checklistFromWorkbook(bytes, { ...source, name, digest: originalDigest });
    if (extname(name).toLowerCase() !== '.xls') throw new AuditError('BAD_OFFICE', '事项库不是可读取的Excel工作簿');
    if (!runtime) throw new AuditError('BUNDLED_COMPONENT_MISSING', '读取旧版xls事项库需要客户端随附Office组件');
    return scratch(async work => checklistFromWorkbook(await readFile(await officeConvert(runtime, path, 'xlsx', work, signal)), { ...source, name, digest: originalDigest, converted: true }));
}

interface ChecklistSource { path: string; name: string; digest: string }
/** Resolve against all input identities before reading content, including unreadable same-name files. */
function sourceBindings<T extends ChecklistSource>(items: readonly { id: string; source: string }[], allSources: readonly T[]) {
    const bindings: { itemId: string; target: T; sheet: string; row: number }[] = [];
    const windows = process.platform === 'win32' || allSources.some(s => /^[A-Z]:\//i.test(s.path.replace(/\\/g, '/')) || s.path.includes('\\'));
    const identity = (s: string) => pathIdentity(s, windows);
    const unique = new Map(allSources.map(s => [identity(s.path) + '\0' + s.digest, s]));
    const sources = [...unique.values()];
    const fileKey = (s: string) => windows ? filename(s).toLowerCase() : filename(s);
    for (const item of items) {
        const source = /^(.*?)#(.+)!\$?[A-Z]+\$?(\d+)(?::\$?[A-Z]+\$?(\d+))?$/i.exec(item.source.trim());
        if (!source || (source[4] && source[3] !== source[4])) continue;
        const inputPath = identity(source[1]!);
        const exact = sources.filter(s => identity(s.path) === inputPath);
        let candidates = exact;
        if (!exact.length && !inputPath.includes('/')) {
            candidates = sources.filter(s => fileKey(s.path) === fileKey(source[1]!) || fileKey(s.name) === fileKey(source[1]!));
        }
        if (candidates.length > 1) throw new AuditError('CHECKLIST_AMBIGUOUS_SOURCE', '事项来源同名或路径有歧义；请使用本轮事项库完整快照路径');
        const target = candidates[0];
        if (target) bindings.push({ itemId: item.id, target, sheet: source[2]!, row: Number(source[3]) });
    }
    return bindings;
}

export function selectedChecklistSources<T extends ChecklistSource>(items: readonly { id: string; source: string }[], allSources: readonly T[]): T[] {
    return [...new Set(sourceBindings(items, allSources).map(binding => binding.target))];
}

/** Call only with original snapshots selected by the page or an explicit human instruction. */
export function freezeChecklistScope(snapshots: readonly ChecklistSnapshot[], selection: {
    mode: 'all' | 'subset'; sources?: readonly string[]; confirmedBy: 'page' | 'human';
}): ChecklistScope {
    if (!snapshots.length || !['all', 'subset'].includes(selection.mode) || !['page', 'human'].includes(selection.confirmedBy))
        throw new AuditError('CHECKLIST_SCOPE_NOT_CONFIRMED', '先确认本轮事项库及审计范围');
    const rows: ChecklistScope['rows'] = [];
    const seen = new Set<string>();
    for (const snapshot of snapshots) for (const sheet of snapshot.sheets) {
        if (selection.mode === 'all' && sheet.rows.length && sheet.headerRow === null) throw new AuditError('CHECKLIST_FIELDS_AMBIGUOUS', `${snapshot.name} ${sheet.name} 表头未明确，请先确认有效事项范围`);
        for (const row of sheet.rows) {
            const key = pathIdentity(snapshot.path) + '\0' + snapshot.digest + '\0' + sheet.name + '\0' + row.row;
            if (seen.has(key)) continue; seen.add(key);
            rows.push({path: snapshot.path, name: snapshot.name, digest: snapshot.digest, sheet: sheet.name, row: row.row, source: `${snapshot.path}#${sheet.name}!${row.range}`});
        }
    }
    if (!rows.length) throw new AuditError('NO_ITEMS', '确认的事项库没有可登记的原表行');
    if (selection.mode === 'all') return {version: 1, mode: 'all', confirmedBy: selection.confirmedBy, rows};
    if (selection.confirmedBy !== 'human' || !selection.sources?.length) throw new AuditError('CHECKLIST_SCOPE_NOT_CONFIRMED', '子集范围须由用户明确指定原表行');
    const requested = selection.sources.map((source, i) => ({id: String(i), source}));
    const bindings = sourceBindings(requested, rows.map(row => ({...row, name: row.name ?? filename(row.path)})));
    if (bindings.length !== requested.length) throw new AuditError('CHECKLIST_SCOPE_CONFLICT', '子集范围存在无法识别的事项库原行');
    const selected = bindings.map(binding => rows.find(row => pathIdentity(row.path) === pathIdentity(binding.target.path)
        && row.digest === binding.target.digest && row.sheet === binding.sheet && row.row === binding.row));
    if (selected.some(row => !row) || new Set(selected).size !== selected.length) throw new AuditError('CHECKLIST_SCOPE_CONFLICT', '子集范围有不存在或重复的事项库原行');
    if (selected.some(row => snapshots.some(snapshot => pathIdentity(snapshot.path) === pathIdentity(row!.path)
        && snapshot.digest === row!.digest && snapshot.sheets.some(sheet => sheet.name === row!.sheet && sheet.headerRow === null))))
        throw new AuditError('CHECKLIST_FIELDS_AMBIGUOUS', '子集所选原行的表头未明确，请先确认有效事项字段');
    return {version: 1, mode: 'subset', confirmedBy: 'human', rows: rows.filter(row => selected.includes(row))};
}

/** Model registration must exactly cover the independently frozen physical row set. */
export function validateChecklistScope(items: readonly {id: string; source: string}[], scope: ChecklistScope): void {
    if (scope.version !== 1 || !scope.rows?.length) throw new AuditError('CHECKLIST_SCOPE_NOT_CONFIRMED', '本轮审计范围未有效冻结');
    const rows = scope.rows;
    const bindings = sourceBindings(items, rows.map(row => ({...row, name: row.name ?? filename(row.path)})));
    const identities = new Set<string>();
    for (const binding of bindings) {
        const row = rows.find(row => pathIdentity(row.path) === pathIdentity(binding.target.path)
            && row.digest === binding.target.digest && row.sheet === binding.sheet && row.row === binding.row);
        if (!row || identities.has(row.source)) throw new AuditError('CHECKLIST_SCOPE_CONFLICT', '登记包含范围外或重复的原表行');
        identities.add(row.source);
    }
    if (bindings.length !== items.length) throw new AuditError('CHECKLIST_SCOPE_CONFLICT', '登记包含无法关联冻结范围的原表行');
    const missing = rows.filter(row => !identities.has(row.source));
    if (missing.length) throw new AuditError('CHECKLIST_SCOPE_INCOMPLETE', `尚有 ${missing.length} 条范围内事项未登记：${missing.slice(0,20).map(row => row.source).join('；')}。请登记全部原行；用户明确调整范围须另建任务。`);
}

/** Bind only an explicit file + sheet + one physical row. Array position/title similarity cannot prove identity. */
export function bindChecklistItems(snapshot: ChecklistSnapshot, items: readonly { id: string; source: string }[], allSnapshots: readonly ChecklistSnapshot[] = [snapshot]): ChecklistSnapshot {
    const bindings = new Map<string, string>();
    for (const { itemId, target, sheet, row } of sourceBindings(items, allSnapshots)) {
        if (pathIdentity(target.path) !== pathIdentity(snapshot.path) || target.digest !== snapshot.digest) continue;
        const key = `${sheet}!${row}`;
        if (bindings.has(key) && bindings.get(key) !== itemId) throw new AuditError('CHECKLIST_DUPLICATE', '同一事项库原行被多个事项重复关联');
        bindings.set(key, itemId);
    }
    return { ...snapshot, sheets: snapshot.sheets.map(s => ({ ...s, rows: s.rows.map(row => {
        const { itemId: _oldBinding, ...original } = row;
        return { ...original, ...(bindings.has(`${s.name}!${row.row}`) ? { itemId: bindings.get(`${s.name}!${row.row}`)! } : {}) };
    }) })) };
}

const fieldRoles: Record<string, keyof Omit<Item, 'id' | 'source' | 'checkpoints'>> = {
    审计事项: 'title', 审计事项名称: 'title', 事项名称: 'title', 事项明细: 'title', 审计事项明细: 'title', 审计事项内容: 'title', 核查事项: 'title', 检查事项: 'title', 审计内容: 'title',
    审计问题: 'question', 核查问题: 'question', 检查问题: 'question',
    审计标准: 'standard', 判断标准: 'standard', 核查标准: 'standard', 检查标准: 'standard',
    所需资料: 'materials', 需查资料: 'materials', 所需材料: 'materials', 资料清单: 'materials',
    核查要点: 'checks', 核查要求: 'checks', 检查要点: 'checks', 审计要点: 'checks', 核查步骤: 'checks', 审计程序: 'checks', 核对点: 'checks',
    风险提示: 'risks', 风险点: 'risks', 审计风险: 'risks',
};

/** Only explicit numbered lines are split. Punctuation and model interpretation never create points. */
function rowCheckpoints(snapshot: ChecklistSnapshot, sheet: ChecklistSheet, row: ChecklistRow): CheckpointDefinition[] {
    const field = ['checks', 'standard', 'question', 'title'].flatMap(role => row.fields.filter(field =>
        Object.hasOwn(fieldRoles, normalized(field.label)) && fieldRoles[normalized(field.label)] === role && field.value.trim())).at(0)
        ?? { column: '', label: '审计事项', value: row.title, sourceRef: row.range };
    const raw = field.value.replace(/\r\n?/g, '\n');
    const marker = /(?:^|\n)[\t ]*(?:(?:\d+|[一二三四五六七八九十百]+)(?:[.．](?!\d)|[、）)])|[（(](?:\d+|[一二三四五六七八九十百]+)[）)])[\t ]*/gu;
    const starts = [...raw.matchAll(marker)].map(match => match.index! + (match[0].startsWith('\n') ? 1 : 0));
    const numbered = starts.length > 1 && !raw.slice(0, starts[0]).trim();
    const fragments = numbered ? starts.map((start, i) => raw.slice(start, starts[i + 1] ?? raw.length).trim()) : [raw.trim()];
    return fragments.filter(Boolean).map((fragment, index) => ({
        id: 'check-' + hash(JSON.stringify([snapshot.digest, snapshot.path, sheet.name, row.row, field.column, index, fragment])).slice(0, 24),
        requirement: fragment.replace(/^[\t ]*(?:(?:\d+|[一二三四五六七八九十百]+)(?:[.．](?!\d)|[、）)])|[（(](?:\d+|[一二三四五六七八九十百]+)[）)])[\t ]*/u, '').trim() || fragment,
        source: { field: field.label, ref: `${sheet.name}!${field.sourceRef}`, fragment },
    }));
}

/** The archived row defines the question; model parameters select only its identity and execution order. */
export function itemsFromChecklists(items: readonly { id: string; source: string }[], snapshots: readonly ChecklistSnapshot[]): Item[] {
    if (new Set(items.map(item => item.id)).size !== items.length) throw new AuditError('DUPLICATE_ITEM', '事项ID重复');
    const sources = [...new Map(snapshots.map(snapshot => [pathIdentity(snapshot.path) + '\0' + snapshot.digest, snapshot])).values()];
    const bound = sources.map(snapshot => bindChecklistItems(snapshot, items, sources));
    return items.map(item => {
        const matches = bound.flatMap(snapshot => snapshot.sheets.flatMap(sheet => sheet.rows.filter(row => row.itemId === item.id).map(row => ({ snapshot, sheet, row }))));
        if (matches.length !== 1) throw new AuditError('CHECKLIST_SOURCE_NOT_FOUND', `事项 ${item.id} 未唯一对应本轮事项库原行；请使用已返回的文件、工作表及单行source`);
        const { snapshot, sheet, row } = matches[0]!;
        if (sheet.headerRow === null) throw new AuditError('CHECKLIST_FIELDS_AMBIGUOUS', `事项 ${item.id} 的原表表头未明确，不能自动登记字段`);
        const values: Omit<Item, 'id' | 'source' | 'checkpoints'> = { title: row.title, question: '', standard: '', materials: '', checks: '', risks: '' };
        const roles = new Set<string>();
        for (const field of row.fields) {
            const label = normalized(field.label);
            const role = Object.hasOwn(fieldRoles, label) ? fieldRoles[label] : undefined;
            if (!role) continue;
            if (roles.has(role)) throw new AuditError('CHECKLIST_FIELDS_AMBIGUOUS', `事项 ${item.id} 的 ${field.label} 表头重复，不能自动选择字段`);
            roles.add(role); values[role] = field.value;
        }
        return { id: item.id, source: item.source, ...values, checkpoints: rowCheckpoints(snapshot, sheet, row) };
    });
}
