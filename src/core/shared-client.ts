import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { AuditError, object, text } from './util.js';
import type { References } from './references.js';

const HOST_TOKEN_SYMBOL = Symbol.for('dsh.hostHubToken');

function looksLikeHtml(contentType: string, rawBody: string): boolean {
    const ct = contentType.toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) return true;
    const trimmed = rawBody.trimStart();
    if (!trimmed) return false;
    return /^<(?:!doctype\b|html\b|head\b|body\b|meta\b|title\b|style\b|script\b|div\b|h[1-6]\b|p\b|\?xml\b)/i.test(trimmed);
}

export function readHostHubToken(): string {
    const holder = globalThis as Record<symbol, unknown>;
    if (typeof holder[HOST_TOKEN_SYMBOL] === 'string' && holder[HOST_TOKEN_SYMBOL]) {
        return holder[HOST_TOKEN_SYMBOL] as string;
    }
    let token = '';
    const tokenFile = process.env.DSH_HOST_HUB_TOKEN_FILE || '/tmp/.dsh-host-hub.tok';
    try {
        if (existsSync(tokenFile)) {
            token = readFileSync(tokenFile, 'utf8').trim();
            try { unlinkSync(tokenFile); } catch { /* token file may be read-only in tests */ }
        }
    } catch { /* fall back to environment variable */ }
    if (!token && process.env.JUPYTERHUB_API_TOKEN) {
        token = String(process.env.JUPYTERHUB_API_TOKEN).trim();
    }
    if (token) {
        try {
            Object.defineProperty(globalThis, HOST_TOKEN_SYMBOL, {
                value: token,
                writable: false,
                enumerable: false,
                configurable: false,
            });
        } catch { /* already defined */ }
    }
    return token;
}

export interface SharedClientOptions {
    platformUrl?: string;
    serviceName?: string;
    token?: string;
}

/** Read-only instance-side synchronizer for shared standard reference libraries on DSH Web. */
export class SharedAssetsClient {
    private readonly baseUrls: string[];
    private readonly token: string;
    private cachedBaseUrl = '';
    private cachedAt = 0;

    constructor(options: SharedClientOptions = {}) {
        const platform = (options.platformUrl ?? process.env.DSH_PLATFORM_URL ?? '').trim().replace(/\/+$/, '');
        const serviceName = (options.serviceName ?? process.env.DSH_AUDIT_SERVICE_NAME ?? 'audit').trim();
        this.token = (options.token ?? readHostHubToken()).trim();
        this.baseUrls = this.token ? SharedAssetsClient.resolveCandidateUrls(platform, serviceName) : [];
    }

    private static resolveCandidateUrls(platform: string, serviceName: string): string[] {
        const candidates: string[] = [];
        const pushUnique = (raw: string | undefined) => {
            const clean = String(raw || '').trim().replace(/\/+$/, '');
            if (clean && !candidates.includes(clean)) candidates.push(clean);
        };
        const explicit = (process.env.DSH_AUDIT_URL || process.env.DSH_AUDIT_SERVICE_URL || '').trim();
        if (explicit) {
            pushUnique(explicit);
            return candidates;
        }
        try {
            const parsed = JSON.parse(process.env.DSH_SERVICE_URLS || '{}') as Record<string, unknown>;
            if (parsed && typeof parsed[serviceName] === 'string') {
                pushUnique(parsed[serviceName] as string);
            }
        } catch { /* ignore invalid DSH_SERVICE_URLS JSON */ }
        if (platform) {
            pushUnique(`${platform}/apps/${encodeURIComponent(serviceName)}`);
        }
        const overlayEnv = (process.env.DSH_AUDIT_OVERLAY_URL || '').trim();
        if (overlayEnv && overlayEnv.toLowerCase() !== 'off') {
            pushUnique(overlayEnv);
        } else if (platform && process.env.JUPYTERHUB_USER) {
            pushUnique(`http://${encodeURIComponent(serviceName)}:8000`);
        }
        return candidates;
    }

    get enabled(): boolean {
        return Boolean(this.baseUrls.length > 0 && this.token);
    }

    async syncReferences(refs: References, signal?: AbortSignal): Promise<boolean> {
        if (!this.enabled) return false;
        const now = Date.now();
        const ordered = this.cachedBaseUrl && now - this.cachedAt < 60_000 && this.baseUrls.includes(this.cachedBaseUrl)
            ? [this.cachedBaseUrl, ...this.baseUrls.filter(u => u !== this.cachedBaseUrl)]
            : this.baseUrls;

        let sawNotFound = false;
        let lastFailure: AuditError | null = null;

        for (const baseUrl of ordered) {
            const timeout = AbortSignal.timeout(4000);
            const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
            let response: Response;
            try {
                response = await fetch(`${baseUrl}/api/shared/references/bundle`, {
                    method: 'GET',
                    headers: {
                        Authorization: `token ${this.token}`,
                        Accept: 'application/json',
                    },
                    signal: combined,
                });
            } catch (error) {
                if (signal?.aborted) throw error;
                if (this.cachedBaseUrl === baseUrl) this.cachedBaseUrl = '';
                lastFailure = new AuditError(
                    'SHARED_SYNC_FAILED',
                    `连接公共标准参考库失败：${error instanceof Error ? error.message : String(error)}`,
                    503,
                );
                continue;
            }

            const contentType = response.headers.get('content-type') || '';
            const rawBody = await response.text().catch(() => '');
            const isHtml = looksLikeHtml(contentType, rawBody);

            if (response.status === 404) {
                if (this.cachedBaseUrl === baseUrl) this.cachedBaseUrl = '';
                sawNotFound = true;
                continue;
            }
            if (isHtml || response.status === 401 || response.status === 502 || response.status === 503 || response.status === 504) {
                if (this.cachedBaseUrl === baseUrl) this.cachedBaseUrl = '';
                lastFailure = new AuditError(
                    'SHARED_SYNC_FAILED',
                    `同步公共标准参考库失败（HTTP ${response.status}）`,
                    response.status >= 400 ? response.status : 502,
                );
                continue;
            }
            if (!response.ok) {
                throw new AuditError('SHARED_SYNC_FAILED', `同步公共标准参考库失败（HTTP ${response.status}）`, response.status);
            }

            let parsedJson: unknown;
            try {
                parsedJson = JSON.parse(rawBody);
            } catch {
                lastFailure = new AuditError('SHARED_SYNC_FAILED', '公共标准参考库返回了非 JSON 内容', 502);
                continue;
            }
            const payload = object(parsedJson, '公共参考库响应');
            const policyCsv = text(payload.policyCsv, '公共政策CSV', true, 10_000_000);
            const classificationCsv = text(payload.classificationCsv, '公共分类CSV', true, 10_000_000);
            refs.applySharedBundle(policyCsv, classificationCsv);
            this.cachedBaseUrl = baseUrl;
            this.cachedAt = Date.now();
            return true;
        }

        if (sawNotFound && !lastFailure) {
            return false;
        }
        if (lastFailure) {
            throw lastFailure;
        }
        return false;
    }
}
