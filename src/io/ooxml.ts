import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { posix } from 'node:path';
import { AuditError } from '../core/util.js';
export function xml(raw: string): Document {
    // Some Office producers prefix XML parts with a Unicode BOM. It is harmless and
    // should not make a readable workbook fail before audit work even begins.
    raw = raw.replace(/^\uFEFF/, '');
    if (/<!DOCTYPE|<!ENTITY/i.test(raw))
        throw new AuditError('INVALID_XML', '文档包含不支持的外部XML声明');
    const d = new DOMParser({ onError: (level, message) => { if (level === 'fatalError' || level === 'error')
            throw new AuditError('INVALID_XML', message); } }).parseFromString(raw, 'text/xml');
    return d as unknown as Document;
}
export const elements = (root: Document | Element, local: string): Element[] => Array.from(root.getElementsByTagName('*')).filter(e => e.localName === local);
export const txt = (root: Document | Element, local: string) => elements(root, local).map(n => n.textContent ?? '').join('');
export async function part(z: JSZip, path: string, optional = false): Promise<string> { const f = z.file(path); if (!f) {
    if (optional)
        return '';
    throw new AuditError('BAD_OFFICE', '文档缺少部件：' + path);
} return f.async('string'); }
function relTarget(base: string, target: string): string { const p = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(base, target)); if (p.startsWith('../'))
    throw new AuditError('BAD_OFFICE', '部件路径无效'); return p; }
export interface Cell {
    ref: string;
    value: string | number | boolean | null;
    display: string;
    formula?: string;
    cachedMissing?: boolean;
    numberFormat?: string;
}
export interface Sheet {
    name: string;
    cells: Cell[];
    merges: string[];
}
export async function workbook(bytes: Uint8Array): Promise<{
    sheets: Sheet[];
}> {
    const z = await JSZip.loadAsync(bytes);
    const w = xml(await part(z, 'xl/workbook.xml')), rels = xml(await part(z, 'xl/_rels/workbook.xml.rels'));
    const sharedRaw = await part(z, 'xl/sharedStrings.xml', true);
    const shared = sharedRaw ? elements(xml(sharedRaw), 'si').map(e => txt(e, 't')) : [];
    const stylesRaw = await part(z, 'xl/styles.xml', true);
    const formats = new Map<number, string>([[14, 'yyyy-mm-dd'], [15, 'd-mmm-yy'], [16, 'd-mmm'], [17, 'mmm-yy'], [18, 'h:mm AM/PM'], [19, 'h:mm:ss AM/PM'], [20, 'h:mm'], [21, 'h:mm:ss'], [22, 'yyyy-mm-dd h:mm']]);
    let styleIds: number[] = [];
    if (stylesRaw) {
        const s = xml(stylesRaw);
        for (const e of elements(s, 'numFmt'))
            formats.set(Number(e.getAttribute('numFmtId')), e.getAttribute('formatCode') ?? '');
        const c = elements(s, 'cellXfs')[0];
        if (c)
            styleIds = elements(c, 'xf').map(e => Number(e.getAttribute('numFmtId')));
    }
    const date1904 = elements(w, 'workbookPr')[0]?.getAttribute('date1904') === '1';
    const map = new Map(elements(rels, 'Relationship').filter(e => e.getAttribute('TargetMode') !== 'External').map(e => [e.getAttribute('Id'), relTarget('xl', e.getAttribute('Target') ?? '')]));
    const sheets: Sheet[] = [];
    for (const sheet of elements(w, 'sheet')) {
        const target = map.get((sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id')));
        if (!target)
            throw new AuditError('BAD_OFFICE', '工作表关系不存在');
        const document = xml(await part(z, target));
        const cells: Cell[] = [];
        for (const c of elements(document, 'c')) {
            const ref = c.getAttribute('r') ?? '', t = c.getAttribute('t') ?? 'n', v = txt(c, 'v'), f = txt(c, 'f');
            let value: Cell['value'] = null;
            if (t === 's')
                value = shared[Number(v)] ?? null;
            else if (t === 'inlineStr')
                value = txt(c, 't');
            else if (t === 'b')
                value = v === '1';
            else if (t === 'str' || t === 'e' || t === 'd')
                value = v;
            else if (v.trim() && Number.isFinite(Number(v)))
                value = Number(v);
            const format = formats.get(styleIds[Number(c.getAttribute('s') ?? 0)] ?? 0);
            let display = value === null ? '' : String(value);
            // Expose exact raw/cached values. Only format unambiguous date styles; do not calculate formulas.
            if (typeof value === 'number' && format && /[yd]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) {
                if (!date1904 && Math.floor(value) === 60)
                    display = '1900-02-29（Excel序列60）';
                else {
                    const ms = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + Math.round((!date1904 && value < 60 ? value + 1 : value) * 86400000);
                    display = new Date(ms).toISOString().replace('T', ' ').slice(0, format.toLowerCase().includes('h') ? 19 : 10);
                }
            }
            if (value !== null || f)
                cells.push({ ref, value, display, ...(f ? { formula: f, cachedMissing: value === null } : {}), ...(format ? { numberFormat: format } : {}) });
        }
        sheets.push({ name: sheet.getAttribute('name') ?? '', cells, merges: elements(document, 'mergeCell').map(e => e.getAttribute('ref') ?? '') });
    }
    return { sheets };
}
export async function wordText(bytes: Uint8Array): Promise<string> {
    const z = await JSZip.loadAsync(bytes);
    const doc = xml(await part(z, 'word/document.xml'));
    const p = elements(doc, 'p').map(n => txt(n, 't')).filter(Boolean);
    for (const k of ['word/footnotes.xml', 'word/endnotes.xml']) {
        const s = await part(z, k, true);
        if (s)
            p.push(...elements(xml(s), 'p').map(n => txt(n, 't')).filter(Boolean));
    }
    return p.join('\n');
}
export async function slides(bytes: Uint8Array): Promise<string[]> {
    const z = await JSZip.loadAsync(bytes), p = xml(await part(z, 'ppt/presentation.xml')), r = xml(await part(z, 'ppt/_rels/presentation.xml.rels'));
    const map = new Map(elements(r, 'Relationship').map(e => [e.getAttribute('Id'), relTarget('ppt', e.getAttribute('Target') ?? '')]));
    const pages: string[] = [];
    for (const e of elements(p, 'sldId')) {
        const target = map.get((e.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || e.getAttribute('r:id')));
        if (!target)
            throw new AuditError('BAD_OFFICE', '幻灯片关系缺失');
        pages.push(elements(xml(await part(z, target)), 'p').map(n => txt(n, 't')).filter(Boolean).join('\n'));
    }
    return pages;
}
