import { AuditError, int, text } from './util.js';
import { workbook, type Cell, type Sheet } from '../io/ooxml.js';

export interface ExpressionEvalResult {
    expression: string;
    value: number;
    rounded2: number;
    rounded4: number;
    percentage2: string;
    baseline?: number;
    delta?: number;
    deltaRounded2?: number;
    deltaRatioPercent?: string | null;
}

export interface RangeNumericCell {
    ref: string;
    value: number;
    display: string;
    formula?: string;
}

export interface RangeAggregationResult {
    path: string;
    sheet: string;
    range: string;
    matchedCellCount: number;
    numericCount: number;
    sum: number;
    sumRounded2: number;
    sumRounded4: number;
    min: number | null;
    max: number | null;
    averageRounded2: number | null;
    numericCells: RangeNumericCell[];
    numericCellsTruncated: boolean;
    percentCells: { ref: string; display: string; value: number }[];
    dateCells: { ref: string; display: string }[];
    skippedNonNumericCells: { ref: string; display: string }[];
    formulaCacheMissingRefs: string[];
    note: string;
}

function roundDecimal(num: number, digits = 2): number {
    if (!Number.isFinite(num)) throw new AuditError('COMPUTE_NON_FINITE', '计算结果超出有限数值范围');
    const safeDigits = Math.max(0, Math.min(8, Math.trunc(digits)));
    const sign = num < 0 ? -1 : 1;
    const abs = Math.abs(num);
    const shifted = Number(`${Math.round(Number(`${abs}e+${safeDigits}`))}e-${safeDigits}`);
    if (Number.isFinite(shifted)) return sign * shifted + 0;
    const factor = 10 ** safeDigits;
    return sign * (Math.round((abs + Number.EPSILON) * factor) / factor) + 0;
}

type Token =
    | { kind: 'num'; value: number }
    | { kind: 'ident'; name: string }
    | { kind: 'op'; op: '+' | '-' | '*' | '/' | '%' }
    | { kind: 'lparen' }
    | { kind: 'rparen' }
    | { kind: 'comma' };

function tokenizeExpression(raw: string): Token[] {
    const normalized = raw
        .normalize('NFKC')
        .replace(/[＋]/g, '+')
        .replace(/[－—–]/g, '-')
        .replace(/[×✕]/g, '*')
        .replace(/[÷]/g, '/')
        .replace(/[％]/g, '%')
        .replace(/[¥￥]/g, '');
    const tokens: Token[] = [];
    let i = 0;
    while (i < normalized.length) {
        const ch = normalized[i]!;
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (ch === '(') {
            tokens.push({ kind: 'lparen' });
            i++;
            continue;
        }
        if (ch === ')') {
            tokens.push({ kind: 'rparen' });
            i++;
            continue;
        }
        if (ch === ',') {
            tokens.push({ kind: 'comma' });
            i++;
            continue;
        }
        if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') {
            tokens.push({ kind: 'op', op: ch });
            i++;
            continue;
        }
        if (/[0-9.]/.test(ch)) {
            let end = i;
            let dots = 0;
            while (end < normalized.length && /[0-9.]/.test(normalized[end]!)) {
                if (normalized[end] === '.') dots++;
                end++;
            }
            if (dots > 1) {
                throw new AuditError('COMPUTE_SYNTAX', `算式数字格式无效：${normalized.slice(i, end)}`);
            }
            const parsed = Number(normalized.slice(i, end));
            if (!Number.isFinite(parsed)) {
                throw new AuditError('COMPUTE_SYNTAX', `算式数字无效：${normalized.slice(i, end)}`);
            }
            tokens.push({ kind: 'num', value: parsed });
            i = end;
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            let end = i;
            while (end < normalized.length && /[A-Za-z0-9_]/.test(normalized[end]!)) end++;
            tokens.push({ kind: 'ident', name: normalized.slice(i, end).toLowerCase() });
            i = end;
            continue;
        }
        throw new AuditError('COMPUTE_SYNTAX', `算式包含不支持的字符“${ch}”（算式内数字请勿带千分位逗号，函数参数用英文逗号分隔）`);
    }
    if (!tokens.length) throw new AuditError('COMPUTE_EMPTY', '请提供要复算的数学表达式');
    return tokens;
}

function kahanSum(values: readonly number[]): number {
    let sum = 0;
    let c = 0;
    for (const val of values) {
        const y = val - c;
        const t = sum + y;
        c = (t - sum) - y;
        sum = t;
    }
    return sum;
}

function callBuiltin(name: string, args: number[]): number {
    const requireCount = (min: number, max = min) => {
        if (args.length < min || args.length > max) {
            throw new AuditError('COMPUTE_ARGS', `函数 ${name} 需要 ${min === max ? min : `${min}–${max}`} 个参数`);
        }
    };
    switch (name) {
        case 'sum':
            requireCount(1, 500);
            return kahanSum(args);
        case 'avg':
        case 'mean':
            requireCount(1, 500);
            return kahanSum(args) / args.length;
        case 'min':
            requireCount(1, 500);
            return Math.min(...args);
        case 'max':
            requireCount(1, 500);
            return Math.max(...args);
        case 'abs':
            requireCount(1);
            return Math.abs(args[0]!);
        case 'round':
            requireCount(1, 2);
            return roundDecimal(args[0]!, args[1] ?? 2);
        case 'diff':
            requireCount(2);
            return args[0]! - args[1]!;
        case 'ratio':
            requireCount(2);
            if (args[1] === 0) throw new AuditError('COMPUTE_DIV_ZERO', 'ratio(part, whole) 分母不能为 0');
            return args[0]! / args[1]!;
        case 'tax_excl':
            requireCount(2);
            if (1 + args[1]! === 0) throw new AuditError('COMPUTE_DIV_ZERO', '税率换算分母不能为 0');
            return args[0]! / (1 + args[1]!);
        case 'tax_incl':
            requireCount(2);
            return args[0]! * (1 + args[1]!);
        default:
            throw new AuditError('COMPUTE_UNKNOWN_FN', `不支持的计算函数：${name}（支持 sum/avg/min/max/abs/round/diff/ratio/tax_excl/tax_incl）`);
    }
}

export function evaluateAuditExpression(rawExpression: string, baseline?: number): ExpressionEvalResult {
    const expr = text(rawExpression, '复算表达式', true, 4000);
    const tokens = tokenizeExpression(expr);
    let pos = 0;
    let depth = 0;
    const enterDepth = () => {
        if (++depth > 64) throw new AuditError('COMPUTE_SYNTAX', '算式括号或运算符嵌套层级过深');
    };
    const leaveDepth = () => { depth--; };
    const peek = (): Token | undefined => tokens[pos];
    const consume = (): Token => tokens[pos++]!;

    function parseAddSub(): number {
        let left = parseMulDiv();
        while (true) {
            const t = peek();
            if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
                consume();
                const right = parseMulDiv();
                left = t.op === '+' ? left + right : left - right;
            } else {
                break;
            }
        }
        return left;
    }

    function parseMulDiv(): number {
        let left = parseUnary();
        while (true) {
            const t = peek();
            if (t?.kind === 'op' && (t.op === '*' || t.op === '/')) {
                consume();
                const right = parseUnary();
                if (t.op === '/') {
                    if (right === 0) throw new AuditError('COMPUTE_DIV_ZERO', '算式中存在除以 0');
                    left = left / right;
                } else {
                    left = left * right;
                }
            } else {
                break;
            }
        }
        return left;
    }

    function parseUnary(): number {
        const t = peek();
        if (t?.kind === 'op' && (t.op === '+' || t.op === '-')) {
            enterDepth();
            try {
                consume();
                const val = parseUnary();
                return t.op === '-' ? -val : val;
            } finally {
                leaveDepth();
            }
        }
        return parsePostfix();
    }

    function parsePostfix(): number {
        let val = parsePrimary();
        while (peek()?.kind === 'op' && (peek() as { kind: 'op'; op: string }).op === '%') {
            consume();
            val = val / 100;
        }
        return val;
    }

    function parsePrimary(): number {
        const t = peek();
        if (!t) throw new AuditError('COMPUTE_SYNTAX', '算式未闭合，缺少操作数');
        if (t.kind === 'num') {
            consume();
            return t.value;
        }
        if (t.kind === 'lparen') {
            enterDepth();
            try {
                consume();
                const val = parseAddSub();
                if (peek()?.kind !== 'rparen') throw new AuditError('COMPUTE_SYNTAX', '算式括号未闭合');
                consume();
                return val;
            } finally {
                leaveDepth();
            }
        }
        if (t.kind === 'ident') {
            enterDepth();
            try {
                consume();
                if (peek()?.kind !== 'lparen') {
                    throw new AuditError('COMPUTE_SYNTAX', `函数 ${t.name} 后缺少括号参数`);
                }
                consume();
                const args: number[] = [];
                if (peek()?.kind !== 'rparen') {
                    args.push(parseAddSub());
                    while (peek()?.kind === 'comma') {
                        consume();
                        args.push(parseAddSub());
                    }
                }
                if (peek()?.kind !== 'rparen') throw new AuditError('COMPUTE_SYNTAX', `函数 ${t.name} 括号未闭合`);
                consume();
                return callBuiltin(t.name, args);
            } finally {
                leaveDepth();
            }
        }
        throw new AuditError('COMPUTE_SYNTAX', '算式语法无效，请检查运算符与括号位置');
    }

    const value = parseAddSub();
    if (pos < tokens.length) {
        throw new AuditError('COMPUTE_SYNTAX', '算式存在多余尾部内容，请检查括号与逗号（注意千分位数字请直接写纯数字如 585000.00）');
    }
    if (!Number.isFinite(value)) {
        throw new AuditError('COMPUTE_NON_FINITE', '算式结果非有限数值');
    }
    const out: ExpressionEvalResult = {
        expression: expr,
        value: roundDecimal(value, 8),
        rounded2: roundDecimal(value, 2),
        rounded4: roundDecimal(value, 4),
        percentage2: `${roundDecimal(value * 100, 2).toFixed(2)}%`,
    };
    if (baseline !== undefined && Number.isFinite(baseline)) {
        const delta = value - baseline;
        out.baseline = roundDecimal(baseline, 8);
        out.delta = roundDecimal(delta, 8);
        out.deltaRounded2 = roundDecimal(delta, 2);
        out.deltaRatioPercent = baseline === 0
            ? null
            : `${delta >= 0 ? '+' : ''}${roundDecimal((delta / baseline) * 100, 2).toFixed(2)}%`;
    }
    return out;
}

function parseCoord(ref: string): { col: number; row: number } | null {
    const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim());
    if (!m) return null;
    let col = 0;
    for (const c of m[1]!.toUpperCase()) col = col * 26 + c.charCodeAt(0) - 64;
    const row = int(Number(m[2]), 0, 10_000_000);
    return row >= 1 ? { col, row } : null;
}

function parseCellAmount(cell: Cell): { kind: 'amount'; value: number } | { kind: 'percent'; value: number } | { kind: 'date' } | { kind: 'other' } {
    const disp = String(cell.display ?? '').trim();
    const fmt = String(cell.numberFormat ?? '');
    if (/^\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?/.test(disp) || disp.includes('Excel序列')) {
        return { kind: 'date' };
    }
    if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
        if (fmt.includes('%') || disp.endsWith('%')) {
            return { kind: 'percent', value: cell.value };
        }
        return { kind: 'amount', value: cell.value };
    }
    if (!disp) return { kind: 'other' };
    const norm = disp.normalize('NFKC').replace(/\s+/g, '');
    if (norm.endsWith('%')) {
        const numPart = norm.slice(0, -1).replace(/^[¥￥]/, '').replace(/,/g, '');
        if (/^[+-]?\d+(?:\.\d+)?$/.test(numPart)) {
            return { kind: 'percent', value: Number(numPart) / 100 };
        }
    }
    let clean = norm.replace(/^[¥￥]/, '').replace(/(?:元|万元|千元)$/u, '');
    let negative = false;
    if (/^\([0-9,.]+\)$/.test(clean)) {
        negative = true;
        clean = clean.slice(1, -1);
    }
    if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(clean) || /^[+-]?\d+(?:\.\d+)?$/.test(clean)) {
        const numeric = Number(clean.replace(/,/g, ''));
        if (Number.isFinite(numeric) && !(norm.endsWith('万元') || norm.endsWith('千元'))) {
            return { kind: 'amount', value: negative ? -numeric : numeric };
        }
    }
    return { kind: 'other' };
}

export async function aggregateWorkbookRange(
    bytes: Uint8Array,
    options: { path: string; sheet?: string; range: string },
): Promise<RangeAggregationResult> {
    const grid = await workbook(bytes);
    let requestedSheet = (options.sheet || '').trim();
    let requestedRange = text(options.range, '单元格范围', true, 200).trim();
    if (!requestedSheet && requestedRange.includes('!')) {
        const bang = requestedRange.lastIndexOf('!');
        requestedSheet = requestedRange.slice(0, bang).trim().replace(/^'|'$/g, '');
        requestedRange = requestedRange.slice(bang + 1).trim();
    }
    const targetSheet: Sheet | undefined = requestedSheet
        ? grid.sheets.find(s => s.name === requestedSheet)
        : grid.sheets[0];
    if (!targetSheet) {
        throw new AuditError(
            'SHEET_NOT_FOUND',
            `找不到工作表“${requestedSheet || '默认表'}”；可用工作表：${grid.sheets.map(s => s.name).join('、') || '无'}`,
        );
    }
    const rangeParts = requestedRange.split(':');
    if (rangeParts.length > 2) {
        throw new AuditError('INVALID_POSITION', `Excel聚合范围须为 A1 或 E3:E20 形式（当前：${requestedRange}）`);
    }
    const [startRef, endRef = startRef] = rangeParts;
    const a = parseCoord(startRef || '');
    const b = parseCoord(endRef || '');
    if (!a || !b) {
        throw new AuditError('INVALID_POSITION', `Excel聚合范围须为 A1 或 E3:E20 形式（当前：${requestedRange}）`);
    }
    const minCol = Math.min(a.col, b.col), maxCol = Math.max(a.col, b.col);
    const minRow = Math.min(a.row, b.row), maxRow = Math.max(a.row, b.row);

    const numericCells: RangeNumericCell[] = [];
    const percentCells: { ref: string; display: string; value: number }[] = [];
    const dateCells: { ref: string; display: string }[] = [];
    const skippedNonNumericCells: { ref: string; display: string }[] = [];
    const formulaCacheMissingRefs: string[] = [];
    let matchedCellCount = 0;

    for (const cell of targetSheet.cells) {
        const p = parseCoord(cell.ref);
        if (!p || p.col < minCol || p.col > maxCol || p.row < minRow || p.row > maxRow) continue;
        matchedCellCount++;
        if (cell.cachedMissing) {
            formulaCacheMissingRefs.push(cell.ref);
            continue;
        }
        const classified = parseCellAmount(cell);
        if (classified.kind === 'amount') {
            numericCells.push({
                ref: cell.ref,
                value: classified.value,
                display: cell.display,
                ...(cell.formula ? { formula: cell.formula } : {}),
            });
        } else if (classified.kind === 'percent') {
            percentCells.push({ ref: cell.ref, display: cell.display, value: roundDecimal(classified.value, 6) });
        } else if (classified.kind === 'date') {
            dateCells.push({ ref: cell.ref, display: cell.display });
        } else if (String(cell.display ?? '').trim() !== '') {
            skippedNonNumericCells.push({ ref: cell.ref, display: String(cell.display).slice(0, 80) });
        }
    }

    const values = numericCells.map(c => c.value);
    const rawSum = values.length ? kahanSum(values) : 0;
    return {
        path: options.path,
        sheet: targetSheet.name,
        range: `${startRef!.toUpperCase()}${endRef && endRef !== startRef ? ':' + endRef.toUpperCase() : ''}`,
        matchedCellCount,
        numericCount: numericCells.length,
        sum: roundDecimal(rawSum, 8),
        sumRounded2: roundDecimal(rawSum, 2),
        sumRounded4: roundDecimal(rawSum, 4),
        min: values.length ? roundDecimal(Math.min(...values), 8) : null,
        max: values.length ? roundDecimal(Math.max(...values), 8) : null,
        averageRounded2: values.length ? roundDecimal(rawSum / values.length, 2) : null,
        numericCells: numericCells.slice(0, 60),
        numericCellsTruncated: numericCells.length > 60,
        percentCells: percentCells.slice(0, 30),
        dateCells: dateCells.slice(0, 20),
        skippedNonNumericCells: skippedNonNumericCells.slice(0, 20),
        formulaCacheMissingRefs,
        note: '仅聚合所选区间内具有明确数值的单元格（百分比、日期序列、表头文本及无缓存公式已自动拆出，避免误计入金额合计）。若区间同时包含明细行与原表“合计/小计”行，请只框选明细行以防翻倍。本结果仅作算术核对辅助，仍须调用 audit_read 读取原文并核实含税口径与条款适用条件。',
    };
}
