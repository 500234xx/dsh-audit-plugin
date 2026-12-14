import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { AuditError } from '../core/util.js';
import { readHostHubToken } from '../core/shared-client.js';

const FILE_BASE64_CACHE_MAX = 4;
const OFD_PAGE_CACHE_MAX = 24;
const fileBase64Cache = new Map<string, { sig: string; base64: string }>();
const ofdPageRenderCache = new Map<string, { page: number; pageCount: number; pngBytes: Buffer }>();

async function readFileBase64Cached(filePath: string): Promise<{ sig: string; base64: string }> {
    const info = await stat(filePath);
    const sig = `${info.mtimeMs}:${info.size}:${info.ino}`;
    const cached = fileBase64Cache.get(filePath);
    if (cached && cached.sig === sig) {
        return cached;
    }
    const bytes = await readFile(filePath);
    const base64 = Buffer.from(bytes).toString('base64');
    if (fileBase64Cache.size >= FILE_BASE64_CACHE_MAX) {
        const oldestKey = fileBase64Cache.keys().next().value;
        if (oldestKey !== undefined) fileBase64Cache.delete(oldestKey);
    }
    const entry = { sig, base64 };
    fileBase64Cache.set(filePath, entry);
    return entry;
}

export interface OpenGatewayEndpoint {
    baseUrl: string;
    explicit: boolean;
}

export interface OpenGatewayOcrInput {
    filePath: string;
    filename?: string;
    pageNumber: number;
    /** Local single-page PNG renderer (preferred to avoid uploading full multi-page files per page). */
    renderPagePng?: () => Promise<Uint8Array | Buffer | null>;
}

function envTimeoutMs(name: string, fallbackMs: number): number {
    const raw = (process.env[name] || '').trim();
    if (!raw) return fallbackMs;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 1000 ? Math.floor(parsed) : fallbackMs;
}

/**
 * Resolve DSH Intranet Open Gateway (`/api/open/v1`) in Web mode while keeping
 * Windows / Desktop standalone mode (`@dsh-audit/desktop-plugin`) 100% offline untouched.
 */
export function resolveOpenGatewayEndpoint(): OpenGatewayEndpoint | null {
    const explicit = (process.env.DSH_OPEN_API_URL || '').trim().replace(/\/+$/, '');
    if (explicit) {
        return { baseUrl: explicit, explicit: true };
    }
    const inWebContainer = Boolean(
        process.env.JUPYTERHUB_USER
        || process.env.DSH_PLATFORM_URL
        || process.env.JUPYTERHUB_API_TOKEN
        || process.env.DSH_HOST_HUB_TOKEN_FILE,
    );
    const inLinuxWebRuntime =
        process.platform === 'linux'
        && !process.versions.electron
        && process.env.DSH_AUDIT_HOST_MODE !== 'source';

    if (!inWebContainer && !inLinuxWebRuntime) {
        return null;
    }

    const host = (process.env.DSH_OPEN_API_HOST || '127.0.0.1').trim();
    const port = (process.env.DSH_OPEN_API_PORT || '18935').trim();
    const rawPath = (process.env.DSH_OPEN_API_PATH || '/api/open/v1').trim();
    const normPath = (rawPath.startsWith('/') ? rawPath : `/${rawPath}`).replace(/\/+$/, '');
    return {
        baseUrl: `http://${host}:${port}${normPath}`,
        explicit: false,
    };
}

export function buildOpenGatewayAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const explicitKey = (process.env.DSH_OPEN_API_KEY || '').trim();
    if (explicitKey) {
        headers.authorization = `Bearer ${explicitKey}`;
        return headers;
    }
    const hubToken = (readHostHubToken() || '').trim();
    if (hubToken) {
        headers.authorization = `token ${hubToken}`;
    }
    return headers;
}

async function readErrorDetail(response: Response): Promise<string> {
    let rawText = '';
    try {
        rawText = (await response.text()).trim();
    } catch {
        return '';
    }
    if (!rawText) return '';
    try {
        const body = JSON.parse(rawText) as Record<string, unknown>;
        const raw = body?.error ?? body?.detail ?? body?.message;
        if (typeof raw === 'string' && raw.trim()) return raw.trim();
        if (raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).message === 'string') {
            return String((raw as Record<string, unknown>).message).trim();
        }
    } catch {
        // Non-JSON error body; fall through to raw text excerpt.
    }
    return rawText.slice(0, 200);
}

function stripDataUrlBase64(val: string): string {
    return (val.startsWith('data:') && val.includes(',') ? val.split(',', 2)[1]! : val).trim();
}

/**
 * Parse canonical DSH Open Gateway `/api/open/v1/doc/convert` (`target_format: "png_pages"`,
 * `response_mode: "json"`) response: `{ ok: true, pages: [{ page, content_base64, ... }] }`.
 */
function extractConvertedPagePng(payload: Record<string, unknown>, pageNumber: number): string {
    if (!Array.isArray(payload.pages) || payload.pages.length === 0) return '';
    const byPage = payload.pages.find(
        item => item && typeof item === 'object' && (item as Record<string, unknown>).page === pageNumber,
    );
    const chosen = byPage ?? (payload.pages.length === 1 ? payload.pages[0] : payload.pages[pageNumber - 1]);
    if (!chosen || typeof chosen !== 'object') return '';
    const raw = (chosen as Record<string, unknown>).content_base64;
    return typeof raw === 'string' && raw.trim() ? stripDataUrlBase64(raw) : '';
}

function extractOcrText(payload: Record<string, unknown>): string {
    if (typeof payload.text === 'string' && payload.text.trim()) {
        return payload.text.trim();
    }
    if (typeof payload.markdown === 'string' && payload.markdown.trim()) {
        return payload.markdown.trim();
    }
    if (typeof payload.content === 'string' && payload.content.trim()) {
        return payload.content.trim();
    }
    if (Array.isArray(payload.lines)) {
        const joined = payload.lines
            .map(item => (typeof item === 'string' ? item.trim() : ''))
            .filter(Boolean)
            .join('\n');
        if (joined) return joined;
    }
    return '';
}

/**
 * Extract text for a scanned image-only PDF page or image-based `.ofd` page via
 * DSH Open Gateway (`POST /vision/ocr`, falling back to `POST /doc/convert` only when
 * local single-page PNG rendering is unavailable).
 * - Prioritizes local single-page PNG so multi-page files are never re-uploaded whole per page.
 * - Returns `null` when running in Desktop standalone mode or when implicit loopback gateway is absent.
 * - Throws Fail-Loud `AuditError('VISION_OCR_UNAVAILABLE', ..., 503)` when external OCR is unconfigured (`503`).
 * - Never fabricates recognition text.
 */
export async function ocrPageViaOpenGateway(
    input: OpenGatewayOcrInput,
    signal?: AbortSignal,
): Promise<string | null> {
    const endpoint = resolveOpenGatewayEndpoint();
    if (!endpoint) return null;

    signal?.throwIfAborted();
    const headers = buildOpenGatewayAuthHeaders();
    let pagePngBase64 = '';

    // 1. Prefer local single-page PNG render (PDF.js canvas / OFD renderer) to avoid full-file upload per page.
    if (input.renderPagePng) {
        try {
            const localPng = await input.renderPagePng();
            if (localPng && localPng.byteLength > 0) {
                pagePngBase64 = Buffer.from(localPng).toString('base64');
            }
        } catch (error) {
            if (signal?.aborted) throw error;
            // Local single-page render failed; fall back to remote /doc/convert below.
        }
    }

    // 2. Fallback to Open Gateway `/doc/convert` only when local PNG rendering was unavailable.
    if (!pagePngBase64) {
        signal?.throwIfAborted();
        const safeFilename = input.filename || basename(input.filePath);
        const { base64: fileBase64 } = await readFileBase64Cached(input.filePath);
        const convTimeout = AbortSignal.timeout(envTimeoutMs('DSH_OPEN_CONVERT_TIMEOUT_MS', 60_000));
        const convSignal = signal ? AbortSignal.any([signal, convTimeout]) : convTimeout;

        let convResp: Response;
        try {
            convResp = await fetch(`${endpoint.baseUrl}/doc/convert`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    filename: safeFilename,
                    content_base64: fileBase64,
                    target_format: 'png_pages',
                    pages: String(input.pageNumber),
                    response_mode: 'json',
                }),
                signal: convSignal,
            });
        } catch (error) {
            if (signal?.aborted) throw error;
            if (!endpoint.explicit) {
                return null;
            }
            throw new AuditError(
                'VISION_OCR_UNAVAILABLE',
                `无法连接平台开放网关（${endpoint.baseUrl}）执行扫描件转换与文字识别：${error instanceof Error ? error.message : String(error)}`,
                503,
            );
        }

        if (convResp.status === 503) {
            const detail = await readErrorDetail(convResp);
            throw new AuditError(
                'VISION_OCR_UNAVAILABLE',
                `平台文档转换服务（doc/convert）暂未就绪（503），无法转换扫描件 PDF 或影印版 OFD${detail ? `（${detail}）` : ''}；请改用 image 模式配合 read_image 核查。`,
                503,
            );
        }

        if (!convResp.ok) {
            if (!endpoint.explicit && convResp.status === 404) {
                return null;
            }
            const detail = await readErrorDetail(convResp);
            throw new AuditError(
                'VISION_OCR_UNAVAILABLE',
                `未能获取第${input.pageNumber}页扫描件图像以执行 OCR（doc/convert HTTP ${convResp.status}${detail ? `：${detail}` : ''}）；请改用 image 模式配合 read_image 核查。`,
                503,
            );
        }

        const convJson = (await convResp.json().catch(() => ({}))) as Record<string, unknown>;
        pagePngBase64 = extractConvertedPagePng(convJson, input.pageNumber);
        if (!pagePngBase64) {
            throw new AuditError(
                'VISION_OCR_UNAVAILABLE',
                `平台文档转换服务（doc/convert）未返回第${input.pageNumber}页图像数据；请改用 image 模式配合 read_image 核查。`,
                503,
            );
        }
    }

    signal?.throwIfAborted();
    const ocrTimeout = AbortSignal.timeout(envTimeoutMs('DSH_OPEN_OCR_TIMEOUT_MS', 60_000));
    const ocrSignal = signal ? AbortSignal.any([signal, ocrTimeout]) : ocrTimeout;

    let ocrResp: Response;
    try {
        ocrResp = await fetch(`${endpoint.baseUrl}/vision/ocr`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                filename: `page_${input.pageNumber}.png`,
                image_base64: pagePngBase64,
                content_base64: pagePngBase64,
            }),
            signal: ocrSignal,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        if (!endpoint.explicit) {
            return null;
        }
        throw new AuditError(
            'VISION_OCR_UNAVAILABLE',
            `调用平台视觉识别服务（vision/ocr）网络异常：${error instanceof Error ? error.message : String(error)}`,
            503,
        );
    }

    if (ocrResp.status === 503) {
        const detail = await readErrorDetail(ocrResp);
        throw new AuditError(
            'VISION_OCR_UNAVAILABLE',
            `平台外部视觉识别服务（vision/ocr）暂未配置或不可用（503），无法自动提取纯扫描件 PDF 或影印版 OFD 文字${detail ? `（${detail}）` : ''}；请改用 image 模式配合 read_image 视觉核查，或联系平台管理员在后台配置视觉识别节点。`,
            503,
        );
    }

    if (!ocrResp.ok) {
        if (!endpoint.explicit && ocrResp.status === 404) {
            return null;
        }
        const detail = await readErrorDetail(ocrResp);
        throw new AuditError(
            'VISION_OCR_FAILED',
            `平台视觉识别服务（vision/ocr）返回错误（HTTP ${ocrResp.status}）${detail ? `：${detail}` : ''}`,
            ocrResp.status >= 400 ? ocrResp.status : 502,
        );
    }

    const ocrPayload = (await ocrResp.json().catch(() => ({}))) as Record<string, unknown>;
    return extractOcrText(ocrPayload);
}

export async function renderOfdPageViaOpenGateway(
    filePath: string,
    pageNumber: number,
    signal?: AbortSignal,
): Promise<{ page: number; pageCount: number; pngBytes: Buffer } | null> {
    const endpoint = resolveOpenGatewayEndpoint();
    if (!endpoint) return null;
    signal?.throwIfAborted();
    const { sig, base64: fileBase64 } = await readFileBase64Cached(filePath);
    const pageCacheKey = `${filePath}\0${sig}\0${pageNumber}`;
    const cachedPage = ofdPageRenderCache.get(pageCacheKey);
    if (cachedPage) {
        return {
            page: cachedPage.page,
            pageCount: cachedPage.pageCount,
            pngBytes: Buffer.from(cachedPage.pngBytes),
        };
    }
    const headers = buildOpenGatewayAuthHeaders();
    const convTimeout = AbortSignal.timeout(envTimeoutMs('DSH_OPEN_CONVERT_TIMEOUT_MS', 90_000));
    const convSignal = signal ? AbortSignal.any([signal, convTimeout]) : convTimeout;
    let resp: Response;
    try {
        resp = await fetch(`${endpoint.baseUrl}/doc/convert`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                filename: basename(filePath),
                content_base64: fileBase64,
                target_format: 'png_pages',
                pages: String(pageNumber),
                dpi: 200,
                response_mode: 'json',
            }),
            signal: convSignal,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        if (!endpoint.explicit) return null;
        throw new AuditError(
            'OFD_FAILED',
            `无法连接平台开放网关（${endpoint.baseUrl}）渲染 OFD 页图：${error instanceof Error ? error.message : String(error)}`,
            503,
        );
    }
    if (!resp.ok) {
        if (!endpoint.explicit && resp.status === 404) return null;
        const detail = await readErrorDetail(resp);
        if (detail.includes('页码') || resp.status === 400) {
            throw new AuditError('PAGE_RANGE', detail || `OFD 请求页码超出物理页数范围（第${pageNumber}页）`, 400);
        }
        throw new AuditError(
            'OFD_FAILED',
            `平台文档服务渲染 OFD 第${pageNumber}页失败（HTTP ${resp.status}${detail ? `：${detail}` : ''}）`,
            resp.status === 503 ? 503 : 502,
        );
    }
    const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    const pngB64 = extractConvertedPagePng(payload, pageNumber);
    if (!pngB64) {
        throw new AuditError('OFD_FAILED', `平台文档服务未返回 OFD 第${pageNumber}页图像数据`, 502);
    }
    const pageCount = Number(payload.page_count) || 1;
    const pngBytes = Buffer.from(pngB64, 'base64');
    if (ofdPageRenderCache.size >= OFD_PAGE_CACHE_MAX) {
        const oldestKey = ofdPageRenderCache.keys().next().value;
        if (oldestKey !== undefined) ofdPageRenderCache.delete(oldestKey);
    }
    ofdPageRenderCache.set(pageCacheKey, { page: pageNumber, pageCount, pngBytes });
    return {
        page: pageNumber,
        pageCount,
        pngBytes: Buffer.from(pngBytes),
    };
}

export async function convertDocViaOpenGateway(
    filePath: string,
    targetFormat: 'pdf' | 'docx' | 'xlsx' | 'pptx',
    signal?: AbortSignal,
): Promise<Buffer | null> {
    const endpoint = resolveOpenGatewayEndpoint();
    if (!endpoint) return null;
    signal?.throwIfAborted();
    const headers = buildOpenGatewayAuthHeaders();
    const { base64: fileBase64 } = await readFileBase64Cached(filePath);
    const convTimeout = AbortSignal.timeout(envTimeoutMs('DSH_OPEN_CONVERT_TIMEOUT_MS', 90_000));
    const convSignal = signal ? AbortSignal.any([signal, convTimeout]) : convTimeout;
    let resp: Response;
    try {
        resp = await fetch(`${endpoint.baseUrl}/doc/convert`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                filename: basename(filePath),
                content_base64: fileBase64,
                target_format: targetFormat,
                response_mode: 'binary',
            }),
            signal: convSignal,
        });
    } catch (error) {
        if (signal?.aborted) throw error;
        if (!endpoint.explicit) return null;
        throw new AuditError(
            'CONVERSION_FAILED',
            `无法连接平台开放网关（${endpoint.baseUrl}）执行文档转换：${error instanceof Error ? error.message : String(error)}`,
            503,
        );
    }
    if (!resp.ok) {
        if (!endpoint.explicit && resp.status === 404) return null;
        const detail = await readErrorDetail(resp);
        throw new AuditError(
            'CONVERSION_FAILED',
            `平台文档转换服务返回错误（HTTP ${resp.status}${detail ? `：${detail}` : ''}）`,
            resp.status === 503 ? 503 : 502,
        );
    }
    const ctype = (resp.headers.get('content-type') || '').toLowerCase();
    if (ctype.includes('application/json')) {
        const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof data.content_base64 === 'string' && data.content_base64.trim()) {
            return Buffer.from(stripDataUrlBase64(data.content_base64), 'base64');
        }
        throw new AuditError('CONVERSION_FAILED', String(data.error || '平台文档转换未返回有效二进制载荷'));
    }
    return Buffer.from(await resp.arrayBuffer());
}
