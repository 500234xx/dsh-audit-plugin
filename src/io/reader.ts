import { readFile, mkdir, readdir, stat, lstat, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { AuditError, existingInside, int, isMissing, text } from '../core/util.js';
import { csvRows } from '../core/references.js';
import { officeConvert, run, scratch, type RuntimePaths } from './process.js';
import { slides, wordText, workbook } from './ooxml.js';
import { convertDocViaOpenGateway, ocrPageViaOpenGateway, renderOfdPageViaOpenGateway } from './open-ocr.js';
import { detectArchiveKind } from './archives.js';
import { AUDIT_EMPLOYEE_DIR, AUDIT_INPUTS_SUBDIR } from '../core/runs.js';
export const SUPPORTED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.bmp', '.gif', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.ofd', '.txt', '.md', '.markdown', '.csv', '.zip', '.rar', '.7z', '.tgz', '.tar.gz'] as const;
const DEFAULT_STALE_TEMP_TTL_MS = 24 * 60 * 60 * 1000;
function isSupportedFilename(name: string): boolean {
    const lower = name.toLowerCase();
    return SUPPORTED_EXTENSIONS.some(ext => lower.endsWith(ext));
}
function configuredTempTtlMs(): number {
    const raw = (process.env.DSH_AUDIT_TEMP_TTL_MS || '').trim();
    if (!raw) return DEFAULT_STALE_TEMP_TTL_MS;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 1000 ? Math.floor(parsed) : DEFAULT_STALE_TEMP_TTL_MS;
}
async function latestDirMtimeMs(dirPath: string, fallbackMs: number): Promise<number> {
    let latest = fallbackMs;
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        const childInfo = await lstat(join(dirPath, entry.name)).catch(() => null);
        if (childInfo && childInfo.mtimeMs > latest) latest = childInfo.mtimeMs;
    }
    return latest;
}
/** Sweep stale `.audit-temp-*` directories older than 24h on startup without touching active PID or symlinks. */
export async function sweepStaleAuditTempDirs(
    roots: readonly string[],
    options: { maxAgeMs?: number; nowMs?: number; currentPid?: number } = {},
): Promise<{ removed: string[]; errors: string[] }> {
    const maxAgeMs = options.maxAgeMs ?? configuredTempTtlMs();
    const nowMs = options.nowMs ?? Date.now();
    const currentName = `.audit-temp-${options.currentPid ?? process.pid}`;
    const removed: string[] = [];
    const errors: string[] = [];
    const scanDirs = new Set<string>();
    for (const root of roots) {
        if (!root) continue;
        scanDirs.add(root);
        const inputsRoot = join(root, AUDIT_EMPLOYEE_DIR, AUDIT_INPUTS_SUBDIR);
        const runFolders = await readdir(inputsRoot, { withFileTypes: true }).catch(err => (isMissing(err) ? [] : []));
        for (const folder of runFolders) {
            if (folder.isDirectory() && !folder.isSymbolicLink()) {
                scanDirs.add(join(inputsRoot, folder.name));
            }
        }
    }
    for (const dir of scanDirs) {
        let entries;
        try {
            entries = await readdir(dir, { withFileTypes: true });
        } catch (err) {
            if (!isMissing(err)) errors.push(`${dir}: ${err instanceof Error ? err.message : String(err)}`);
            continue;
        }
        for (const entry of entries) {
            if (!entry.name.startsWith('.audit-temp-') || entry.name === currentName) continue;
            const fullPath = join(dir, entry.name);
            try {
                const info = await lstat(fullPath);
                if (info.isSymbolicLink() || !info.isDirectory()) continue;
                const latestMtime = await latestDirMtimeMs(fullPath, info.mtimeMs);
                if (nowMs - latestMtime >= maxAgeMs) {
                    await rm(fullPath, { recursive: true, force: true });
                    removed.push(fullPath);
                }
            } catch (err) {
                if (!isMissing(err)) errors.push(`${fullPath}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    }
    return { removed, errors };
}
export interface ReadOptions {
    mode?: 'text' | 'image';
    page?: number;
    offset?: number;
    length?: number;
    sheet?: string;
    /** Optional in-document locator. No persistent index is built. */
    query?: string;
}
interface PageResult {
    locator: string;
    [key: string]: unknown;
}
export interface ReadResult {
    path: string;
    format: string;
    locator: string;
    page?: number;
    pageCount?: number;
    text?: string;
    imagePath?: string;
    note?: string;
    nextOffset?: number | null;
    totalChars?: number;
    [key: string]: unknown;
}
/** PDF.js NodeBinaryDataFactory passes these strings directly to fs.readFile, not fetch. */
export function pdfAssetPaths(packageJsonUrl: string): { standardFontDataUrl: string; cMapUrl: string; wasmUrl: string } {
    const base = new URL('./', packageJsonUrl);
    // PDF.js requires a literal trailing '/', while Node accepts '/' also on Windows.
    const directory = (name: string) => fileURLToPath(new URL(name + '/', base)).replace(/\\/g, '/');
    return { standardFontDataUrl: directory('standard_fonts'),
        cMapUrl: directory('cmaps'), wasmUrl: directory('wasm') };
}
/** Read original content on demand. No persistent parsed document database or external OCR. */
export class DocumentReader {
    private temporaryRoots = new Set<string>();
    constructor(readonly runtime: RuntimePaths) { }
    /** Retain a PDF from the same offline Office converter used by audit reads. */
    async previewOffice(workspace: string, path: string, signal?: AbortSignal, temporaryRoot?: string): Promise<{ path: string; originalPath: string }> {
        signal?.throwIfAborted();
        const absolute = await existingInside(workspace, path), info = await stat(absolute);
        if (!info.isFile()) throw new AuditError('NOT_A_FILE', '请选择具体文件');
        if (info.size > 512 * 1024 ** 2) throw new AuditError('FILE_TOO_LARGE', '单份文档超过512MB，请分范围读取');
        if (!['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'].includes(extname(absolute).toLowerCase()))
            throw new AuditError('INVALID_INPUT', 'Office预览需要Word、Excel或PowerPoint原件');
        const owner = temporaryRoot === undefined ? workspace : await existingInside(workspace, temporaryRoot);
        return this.withOfficePdf(absolute, async converted => {
            const pdf = await this.saveTemporary(owner, await readFile(converted), '.pdf');
            return { path: relative(workspace, pdf), originalPath: relative(workspace, absolute) };
        }, signal);
    }
    private async withOfficePdf<T>(absolute: string, consume: (pdf: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
        return scratch(async work => {
            const converted = await officeConvert(this.runtime, absolute, 'pdf', work, signal);
            signal?.throwIfAborted();
            return consume(converted);
        });
    }
    async list(workspace: string, directory = '.', offset = 0, limit = 300, options: { query?: string } = {}): Promise<unknown> {
        offset = int(offset, 0, 1000000);
        limit = int(limit, 300, 1000, 1);
        const base = await existingInside(workspace, directory);
        const query = text(options.query, '文件名查询', false, 1000);
        if (query) {
            // Ellipses and replacement characters denote unknown name fragments,
            // not recovered text. Other punctuation is matched literally.
            const normalizeName = (value: string) => value.normalize('NFC').replace(/\\/g, '/').toLocaleLowerCase('zh-CN');
            const fragments = normalizeName(query).split(/(?:\.{3,}|…+|�+|\s+)/u).filter(Boolean);
            if (!fragments.length) throw new AuditError('INVALID_INPUT', '请提供至少一个可识别的文件名片段');
            const matches = (path: string) => {
                const candidate = normalizeName(path);
                let after = 0;
                for (const fragment of fragments) {
                    const at = candidate.indexOf(fragment, after);
                    if (at < 0) return false;
                    after = at + fragment.length;
                }
                return true;
            };
            const items: { name: string; path: string; kind: 'file'; supported: boolean }[] = [];
            const visit = async (directoryPath: string): Promise<void> => {
                for (const entry of await readdir(directoryPath, { withFileTypes: true })) {
                    if (entry.name.startsWith('.audit-temp-') || entry.name === '.git' || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
                    const path = join(directoryPath, entry.name);
                    if (entry.isDirectory()) {
                        await visit(await existingInside(workspace, relative(workspace, path)));
                    } else if (entry.isFile() && matches(relative(base, path))) {
                        await existingInside(workspace, relative(workspace, path));
                        items.push({ name: entry.name, path: relative(workspace, path), kind: 'file', supported: isSupportedFilename(entry.name) });
                    }
                }
            };
            await visit(base);
            items.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN') || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
            return { workspace, directory, query, recursive: true, total: items.length, items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null,
                note: '仅在指定目录子树中按文件名/相对路径匹配；…、...、�和空白分隔已知片段，其余字符按字面匹配。不搜索正文、不恢复乱码、不跟随符号链接；返回完整真实路径。零命中只表示本次查询范围内没有匹配候选，不能据此认定资料缺失。' };
        }
        const entries = await readdir(base, { withFileTypes: true });
        const items = [];
        for (const e of entries) {
            if (e.name.startsWith('.audit-temp-') || e.name === '.git' || e.name === 'node_modules')
                continue;
            const path = join(base, e.name);
            items.push({ name: e.name, path: relative(workspace, path), kind: e.isDirectory() ? 'directory' : e.isSymbolicLink() ? 'link' : 'file', supported: isSupportedFilename(e.name) });
        }
        items.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'zh-CN'));
        return { workspace, directory, total: items.length, items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null };
    }
    async read(workspace: string, path: string, options: ReadOptions = {}, signal?: AbortSignal): Promise<ReadResult> {
        const absolute = await existingInside(workspace, path);
        const s = await stat(absolute);
        if (!s.isFile())
            throw new AuditError('NOT_A_FILE', '请选择具体文件');
        if (s.size > 512 * 1024 ** 2)
            throw new AuditError('FILE_TOO_LARGE', '单份文档超过512MB，请分范围读取');
        const extension = extname(absolute).toLowerCase(), page = int(options.page, 1, 10000, 1);
        const result = { path: relative(workspace, absolute), format: extension.slice(1) };
        const o = { ...options, page };
        signal?.throwIfAborted();
        if (extension === '.pdf')
            return { ...result, ...await this.pdf(workspace, absolute, o, signal) };
        if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff', '.bmp'].includes(extension))
            return { ...result, ...await this.image(workspace, absolute, page) };
        if (extension === '.ofd')
            return { ...result, ...await this.ofd(workspace, absolute, o, signal) };
        if (['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'].includes(extension)) {
            const bytes = await readFile(absolute);
            const ole = bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
            if (options.mode === 'image')
                return this.withOfficePdf(absolute, async pdf => ({ ...result, ...await this.pdf(workspace, pdf, { ...o, mode: 'image' }, signal), note: '本地Office转换版面，页码是转换件页码；不是伪造的原始页码' }), signal);
            if (['.doc', '.xls', '.ppt'].includes(extension) || ole) {
                const target = extension.startsWith('.xl') ? 'xlsx' : extension.startsWith('.ppt') ? 'pptx' : 'docx';
                return scratch(async (work) => { const converted = await officeConvert(this.runtime, absolute, target, work, signal); return { ...result, ...await this.ooxml(await readFile(converted), target, o), note: '旧Office在本地转为OOXML后读取；原始文件未修改' }; });
            }
            return { ...result, ...await this.ooxml(bytes, extension.slice(1), o) };
        }
        if (['.txt', '.md', '.markdown', '.csv'].includes(extension)) {
            const bytes = await readFile(absolute);
            let raw: string;
            if (bytes[0] === 0xff && bytes[1] === 0xfe)
                raw = new TextDecoder('utf-16le').decode(bytes);
            else {
                try {
                    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                }
                catch {
                    raw = new TextDecoder('gb18030').decode(bytes);
                }
            }
            if (extension === '.csv') {
                const rows = csvRows(raw), offset = int(o.offset, 0, 2000000), length = int(o.length, 100, 500, 1);
                return { ...result, locator: `CSV行${offset + 1}`, rows: rows.slice(offset, offset + length).map((cells, i) => ({ row: offset + i + 1, cells })), rowCount: rows.length, nextOffset: offset + length < rows.length ? offset + length : null };
            }
            return { ...result, ...windowText(raw, o, '文本字符') };
        }
        if (detectArchiveKind(absolute))
            throw new AuditError('ARCHIVE_NOT_DOCUMENT', '资料包请先调用audit_unpack解包，再读取其中的原文');
        throw new AuditError('FORMAT_UNSUPPORTED', '不支持该格式：' + extension);
    }
    private async ooxml(bytes: Uint8Array, format: string, o: ReadOptions): Promise<PageResult> {
        if (format === 'docx')
            return { ...windowText(await wordText(bytes), o, '正文字符（非页码）'), note: '只读取原生正文文本；图片、签字、印章及表格版面请使用image模式。没有文字不代表资料缺失。' };
        if (format === 'pptx') {
            const pages = await slides(bytes), page = o.page ?? 1;
            if (page > pages.length)
                throw new AuditError('PAGE_RANGE', '幻灯片页码超出范围');
            return { ...windowText(pages[page - 1]!, o, `幻灯片${page}`), page, pageCount: pages.length };
        }
        const grid = await workbook(bytes);
        const selected = o.sheet ? grid.sheets.find(s => s.name === o.sheet) : undefined;
        if (o.sheet && !selected)
            throw new AuditError('SHEET_NOT_FOUND', '找不到工作表：' + o.sheet);
        const sheets = selected ? [selected] : grid.sheets;
        const offset = int(o.offset, 0, 2000000), length = int(o.length, 800, 2500, 1);
        const all = sheets.flatMap(s => s.cells.map(cell => ({ sheet: s.name, ...cell })));
        const headerEnd = new Map(grid.sheets.map(sheet => {
            const bottoms = sheet.merges.map(range => /^(?:[A-Z]+)(\d+):(?:[A-Z]+)(\d+)$/i.exec(range)).filter((m): m is RegExpExecArray => Boolean(m)).filter(m => Number(m[1]) <= 5 && Number(m[2]) <= 10).map(m => Number(m[2]));
            return [sheet.name, bottoms.length ? Math.max(...bottoms) : Math.min(2, Math.max(1, sheet.cells.length ? 2 : 1))] as const;
        }));
        const collectHeadersFor = (sheetNames: ReadonlySet<string>) =>
            all.filter(c => sheetNames.has(c.sheet) && Number(/\d+/.exec(c.ref)?.[0] ?? 0) <= (headerEnd.get(c.sheet) ?? 1) && String(c.display || (c.value === null ? '' : c.value)).trim() !== '');
        const query = o.query?.trim();
        if (query) {
            const needle = query.toLocaleLowerCase('zh-CN');
            const hitRows = new Map<string, { sheet: string; row: number }>();
            for (const cell of all) {
                const hay = String(cell.display || (cell.value === null ? '' : cell.value)).toLocaleLowerCase('zh-CN');
                if (!hay.includes(needle)) continue;
                const row = Number(/\d+/.exec(cell.ref)?.[0] ?? 0);
                if (row) hitRows.set(cell.sheet + ':' + row, { sheet: cell.sheet, row });
            }
            const rows = [...hitRows.values()].sort((a, b) => a.sheet.localeCompare(b.sheet, 'zh-CN') || a.row - b.row);
            const pageRows = rows.slice(offset, offset + Math.min(length, 100));
            const matchedSheets = new Set(pageRows.map(hit => hit.sheet));
            const headerCells = collectHeadersFor(matchedSheets);
            return { locator: `工作簿查询“${query}”`, query, matches: pageRows.map(hit => ({ sheet: hit.sheet, row: hit.row, cells: all.filter(c => c.sheet === hit.sheet && Number(/\d+/.exec(c.ref)?.[0] ?? 0) === hit.row) })), headerCells, matchRows: rows.length, nextOffset: offset + pageRows.length < rows.length ? offset + pageRows.length : null, sheets: grid.sheets.map(s => ({ name: s.name, cellCount: s.cells.length, merges: s.merges })), note: 'query只在当前工作簿原始单元格值/显示值中定位匹配行；headerCells同时返回命中工作表顶部非空表头，结合单元格ref和merges解释列义。不建立索引、不推断未命中含义；公式只读取已保存缓存值。' };
        }
        const pageCells = all.slice(offset, offset + length);
        const activeSheets = new Set(pageCells.length ? pageCells.map(c => c.sheet) : sheets.map(s => s.name));
        const headerCells = collectHeadersFor(activeSheets);
        return { locator: o.sheet ?? '工作簿', sheets: grid.sheets.map(s => ({ name: s.name, cellCount: s.cells.length, merges: s.merges })), headerCells, cells: pageCells, totalCells: all.length, nextOffset: offset + length < all.length ? offset + length : null, note: 'headerCells随分页始终保留当前工作表顶部表头以防跨页列义错位；公式只读取已保存的缓存值，不重新计算；cachedMissing=true表示缓存缺失，不得当作0。合并单元格只在左上角有值。' };
    }
    private async pdf(workspace: string, path: string, o: ReadOptions, signal?: AbortSignal): Promise<PageResult> {
        const canvas = await bundled('@napi-rs/canvas');
        const globals = globalThis as unknown as Record<string, unknown>;
        for (const key of ['DOMMatrix', 'ImageData', 'Path2D'])
            if (globals[key] === undefined)
                globals[key] = canvas[key];
        const pdf = await bundled('pdfjs-dist/legacy/build/pdf.mjs');
        const assets = pdfAssetPaths(import.meta.resolve('pdfjs-dist/package.json'));
        const query = o.mode === 'image' ? '' : text(o.query, '正文查询', false, 1000);
        if (query) signal?.throwIfAborted();
        const loader = pdf.getDocument({ data: new Uint8Array(await readFile(path)), useSystemFonts: false, disableFontFace: true, ...assets, cMapPacked: true, maxImageSize: 50000000 });
        const abort = () => { void loader.destroy().catch(() => undefined); };
        if (query) signal?.addEventListener('abort', abort, {once: true});
        if (query && signal?.aborted) abort();
        let doc;
        try { doc = await loader.promise; }
        catch (error) { if (query) { signal?.removeEventListener('abort', abort); signal?.throwIfAborted(); } throw error; }
        try {
            if (query) {
                const window = searchWindow(o, doc.numPages), matches: {page: number; locator: string; snippet: string}[] = [], emptyTextPages: number[] = [];
                try {
                    for (let number = window.from; number <= window.to; number++) {
                        signal?.throwIfAborted();
                        const page = await doc.getPage(number), content = await page.getTextContent();
                        signal?.throwIfAborted();
                        const raw = content.items.map((i: any) => typeof i.str === 'string' ? i.str + (i.hasEOL ? '\n' : ' ') : '').join('');
                        if (!raw.trim()) emptyTextPages.push(number);
                        const snippet = locatePageText(raw, query);
                        if (snippet !== null) matches.push({page: number, locator: `物理第${number}页`, snippet});
                        page.cleanup();
                    }
                } catch (error) { signal?.throwIfAborted(); throw error; }
                return pageSearchResult(query, window, doc.numPages, matches, emptyTextPages);
            }
            const number = o.page ?? 1;
            if (number > doc.numPages)
                throw new AuditError('PAGE_RANGE', `PDF共${doc.numPages}页`);
            const page = await doc.getPage(number);
            if (o.mode === 'image') {
                const initial = page.getViewport({ scale: 1 });
                const viewport = page.getViewport({ scale: Math.min(2.5, 3200 / Math.max(initial.width, initial.height)) });
                const target = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
                await page.render({ canvas: target, canvasContext: target.getContext('2d'), viewport }).promise;
                const imagePath = await this.saveImage(workspace, target.toBuffer('image/png'));
                return { locator: `第${number}页`, page: number, pageCount: doc.numPages, imagePath, note: '请调用原生read_image读取该页图；页图生成不是OCR，也不代表已完成视觉核查' };
            }
            const content = await page.getTextContent();
            const raw = content.items.map((v: {
                str?: string;
                hasEOL?: boolean;
            }) => v.str === undefined ? '' : v.str + (v.hasEOL ? '\n' : ' ')).join('');
            if (!raw.trim()) {
                const ocrText = await ocrPageViaOpenGateway({
                    filePath: path,
                    pageNumber: number,
                    renderPagePng: async () => {
                        const initial = page.getViewport({ scale: 1 });
                        const viewport = page.getViewport({ scale: Math.min(2.5, 3200 / Math.max(initial.width, initial.height)) });
                        const target = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
                        await page.render({ canvas: target, canvasContext: target.getContext('2d'), viewport }).promise;
                        return target.toBuffer('image/png');
                    },
                }, signal);
                if (ocrText && ocrText.trim()) {
                    return {
                        ...windowText(ocrText, o, `第${number}页`),
                        page: number,
                        pageCount: doc.numPages,
                        ocrSource: 'open_gateway_vision_ocr',
                        note: '此页无原生文字层，已通过平台开放网关 vision/ocr 提取扫描文字；印章、签字、勾选或图示请再结合 image 模式与 read_image 核查',
                    };
                }
            }
            return { ...windowText(raw, o, `第${number}页`), page: number, pageCount: doc.numPages, note: raw.trim() ? '文字提取不能证明印章、签字、勾选或图示的内容；相关事项请再读页图' : '此页没有可提取文字，请使用image模式和原生read_image，不能判为缺少资料' };
        }
        finally {
            if (query) signal?.removeEventListener('abort', abort);
            await loader.destroy();
        }
    }
    private async image(workspace: string, path: string, page: number): Promise<PageResult> {
        const ext = extname(path).toLowerCase();
        let bytes: Buffer, count = 1;
        if (ext === '.bmp') {
            if (page !== 1)
                throw new AuditError('PAGE_RANGE', 'BMP只有一页');
            const canvas = await bundled('@napi-rs/canvas'), im = await canvas.loadImage(await readFile(path));
            const scale = Math.min(1, 3200 / Math.max(im.width, im.height));
            const c = canvas.createCanvas(Math.ceil(im.width * scale), Math.ceil(im.height * scale));
            c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
            bytes = c.toBuffer('image/png');
        }
        else {
            const { default: sharp } = await bundled('sharp');
            // Buffer input prevents libvips' operation cache from retaining a source-file handle.
            const source = await readFile(path);
            const metadata = await sharp(source, { limitInputPixels: 100000000 }).metadata();
            count = metadata.pages ?? 1;
            if (page > count)
                throw new AuditError('PAGE_RANGE', `图片共${count}页/帧`);
            bytes = await sharp(source, { page: page - 1, pages: 1, limitInputPixels: 100000000 }).rotate().flatten({ background: '#fff' }).resize({ width: 3200, height: 3200, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        }
        return { locator: `图片第${page}页/帧`, page, pageCount: count, imagePath: await this.saveImage(workspace, bytes), note: '图片无本地OCR；调用原生read_image，使用DSH当前会话模型' };
    }
    private async ofd(workspace: string, path: string, o: ReadOptions, signal?: AbortSignal): Promise<PageResult> {
        if (!existsSync(this.runtime.java)) {
            const pageNo = int(o.page, 1, 10000, 1);
            if (o.mode === 'image') {
                const remotePage = await renderOfdPageViaOpenGateway(path, pageNo, signal);
                if (remotePage) {
                    return {
                        locator: `OFD第${remotePage.page}页`,
                        page: remotePage.page,
                        pageCount: remotePage.pageCount,
                        imagePath: await this.saveImage(workspace, remotePage.pngBytes),
                        note: '请调用原生read_image核查签章或扫描内容；已复用平台公共文档服务含章渲染',
                    };
                }
            } else {
                const searchablePdf = await convertDocViaOpenGateway(path, 'pdf', signal);
                if (searchablePdf) {
                    return scratch(async (work) => {
                        const pdfFile = join(work, 'ofd-searchable.pdf');
                        await writeFile(pdfFile, searchablePdf);
                        const pdfRes = await this.pdf(workspace, pdfFile, o, signal);
                        const loc = typeof pdfRes.locator === 'string' ? pdfRes.locator.replace(/^PDF/, 'OFD') : `OFD第${pageNo}页`;
                        return { ...pdfRes, locator: loc };
                    });
                }
            }
        }
        const query = o.mode === 'image' ? '' : text(o.query, '正文查询', false, 1000);
        if (query) return scratch(async work => {
            signal?.throwIfAborted();
            const first = int(o.page, 1, 10000, 1), offset = int(o.offset, 0, 100000000), length = int(o.length, 20, 100, 1);
            const output = join(work, 'search.tsv'), queryPath = join(work, 'query.txt');
            await writeFile(queryPath, query, 'utf8');
            await run(this.runtime.java, ['-Djava.awt.headless=true', '-Dfile.encoding=UTF-8', '-cp', this.runtime.ofdJar,
                'cn.dsh.audit.ofd.SearchMain', path, output, queryPath, String(first + offset), String(length)], {cwd: work, signal});
            signal?.throwIfAborted();
            const lines = (await readFile(output, 'utf8')).trim().split(/\r?\n/), pageCount = Number(lines.shift()?.split('\t')[1]);
            if (!Number.isInteger(pageCount) || pageCount < 1) throw new AuditError('OFD_FAILED', 'OFD定位组件未返回总页数');
            const window = searchWindow(o, pageCount), matches: {page: number; locator: string; snippet: string}[] = [], emptyTextPages: number[] = [];
            if (lines.length !== window.to - window.from + 1) throw new AuditError('OFD_FAILED', 'OFD定位扫描范围不完整');
            for (const [index, line] of lines.entries()) {
                const [physical, found, hasText, encoded = ''] = line.split('\t'), number = Number(physical);
                if (number !== window.from + index || !['0','1'].includes(found!) || !['0','1'].includes(hasText!)) throw new AuditError('OFD_FAILED', 'OFD定位组件返回页号或状态不匹配');
                if (hasText === '0') emptyTextPages.push(number);
                if (found === '1') matches.push({page: number, locator: `物理第${number}页`, snippet: Buffer.from(encoded, 'base64').toString('utf8')});
            }
            return pageSearchResult(query, window, pageCount, matches, emptyTextPages);
        });
        return scratch(async (work) => {
            const output = join(work, 'ofd');
            await mkdir(output, { recursive: true });
            await run(this.runtime.java, ['-Djava.awt.headless=true', '-Dfile.encoding=UTF-8', '-jar', this.runtime.ofdJar, path, output, '1000', '50000000', '3200', String(o.page ?? 1)], { cwd: work, signal });
            const lines = (await readFile(join(output, 'pages.tsv'), 'utf8')).trim().split(/\r?\n/);
            const fields = lines[0]?.split('\t');
            if (!fields || fields.length < 5)
                throw new AuditError('OFD_FAILED', 'OFD组件未返回页信息');
            const number = Number(fields[0]) + 1, total = Number((await readFile(join(output, 'page-count.txt'), 'utf8')).trim());
            if (o.mode === 'image')
                return { locator: `OFD第${number}页`, page: number, pageCount: total, imagePath: await this.saveImage(workspace, await readFile(join(output, 'images', basename(fields[3]!)))), note: '请调用原生read_image核查签章或扫描内容；不安装OCR' };
            const raw = await readFile(join(output, basename(fields[4]!)), 'utf8');
            if (!raw.trim()) {
                const renderedImageFile = join(output, 'images', basename(fields[3]!));
                const ocrText = await ocrPageViaOpenGateway({
                    filePath: path,
                    pageNumber: number,
                    renderPagePng: () => readFile(renderedImageFile),
                }, signal);
                if (ocrText && ocrText.trim()) {
                    return {
                        ...windowText(ocrText, o, `OFD第${number}页`),
                        page: number,
                        pageCount: total,
                        ocrSource: 'open_gateway_vision_ocr',
                        note: 'OFD此页无原生文字层，已通过平台开放网关 vision/ocr 提取扫描文字；电子签章、印章和版面仍须使用 image 模式与 read_image 核查',
                    };
                }
            }
            return { ...windowText(raw, o, `OFD第${number}页`), page: number, pageCount: total, note: raw.trim() ? 'OFD原生文字；版面、签章和图像需使用image模式' : '无原生文字，请读取页图，不能判为资料缺失' };
        });
    }
    private async saveTemporary(owner: string, bytes: Uint8Array, extension: '.png' | '.pdf'): Promise<string> { const root = join(owner, `.audit-temp-${process.pid}`); await mkdir(root, { recursive: true }); this.temporaryRoots.add(root); const path = join(root, randomUUID() + extension); await writeFile(path, bytes); return path; }
    private async saveImage(workspace: string, bytes: Uint8Array): Promise<string> { return this.saveTemporary(workspace, bytes, '.png'); }
    async sweepStaleTemporaryDirs(
        roots: readonly string[],
        options?: { maxAgeMs?: number; nowMs?: number; currentPid?: number },
    ): Promise<{ removed: string[]; errors: string[] }> {
        return sweepStaleAuditTempDirs(roots, options);
    }
    async dispose(): Promise<void> { for (const root of this.temporaryRoots)
        await rm(root, { recursive: true, force: true }).catch(() => undefined); this.temporaryRoots.clear(); }
}
function searchWindow(o: ReadOptions, pageCount: number): {first: number; from: number; to: number} {
    const first = int(o.page, 1, 10000, 1), offset = int(o.offset, 0, 100000000), length = int(o.length, 20, 100, 1);
    const from = first + offset;
    if (from > pageCount) throw new AuditError('PAGE_RANGE', `正文定位起点超过文件物理页数${pageCount}`);
    return {first, from, to: Math.min(pageCount, from + length - 1)};
}
/** Whitespace/case normalization locates pages only; returned snippets retain extracted characters. */
function locatePageText(raw: string, query: string): string | null {
    const positions: number[] = []; let normalized = '';
    for (let i = 0; i < raw.length; i++) {
        if (/\s/u.test(raw[i]!)) continue;
        const part = raw[i]!.toLocaleLowerCase('zh-CN').replace(/ς/gu, 'σ'); normalized += part;
        for (let j = 0; j < part.length; j++) positions.push(i);
    }
    let needle = '';
    for (let i = 0; i < query.length; i++) if (!/\s/u.test(query[i]!)) needle += query[i]!.toLocaleLowerCase('zh-CN').replace(/ς/gu, 'σ');
    const at = normalized.indexOf(needle);
    if (!needle || at < 0) return null;
    const start = Math.max(0, positions[at]! - 60);
    return raw.slice(start, start + 300);
}
function pageSearchResult(query: string, window: {first: number; from: number; to: number}, pageCount: number,
    matches: {page: number; locator: string; snippet: string}[], emptyTextPages: number[]): PageResult {
    return {locator: `正文定位物理第${window.from}–${window.to}页`, page: window.first, pageCount, query, searchOnly: true,
        searchRange: {from: window.first, to: pageCount}, scannedRange: {from: window.from, to: window.to}, scannedPages: window.to - window.from + 1, matches, emptyTextPages,
        nextOffset: window.to < pageCount ? window.to - window.first + 1 : null, rangeFinished: window.to === pageCount,
        wholeFileSearched: window.from === 1 && window.to === pageCount,
        note: '仅按原生文字忽略空白及大小写定位真实物理页；片段保留提取原字符，仅供定位，不能登记为原文证据。请按matches.page再普通audit_read，无文字层用image/read_image。rangeFinished只表示本批已到查询范围末尾；wholeFileSearched只说明本次单批覆盖整文件，分批覆盖须结合各批scannedRange。零命中不等于资料缺失；有nextOffset时继续后续物理页。'};
}
function windowText(raw: string, o: ReadOptions, locator: string): PageResult { const offset = int(o.offset, 0, 100000000), length = int(o.length, 10000, 24000, 1); return { locator, text: raw.slice(offset, offset + length), totalChars: raw.length, nextOffset: offset + length < raw.length ? offset + length : null }; }
async function bundled(specifier: string): Promise<any> { try {
    return await import(specifier);
}
catch (e) {
    throw new AuditError('BUNDLED_COMPONENT_MISSING', `交付包未能加载${specifier}：${e instanceof Error ? e.message : String(e)}。不进行联网下载。`, 503);
} }
