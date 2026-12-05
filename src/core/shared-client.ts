import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { AuditError, object, text } from './util.js';
import type { References } from './references.js';

const HOST_TOKEN_SYMBOL = Symbol.for('dsh.hostHubToken');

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
    private readonly baseUrl: string;
    private readonly token: string;

    constructor(options: SharedClientOptions = {}) {
        const platform = (options.platformUrl ?? process.env.DSH_PLATFORM_URL ?? '').trim().replace(/\/+$/, '');
        const serviceName = (options.serviceName ?? process.env.DSH_AUDIT_SERVICE_NAME ?? 'audit').trim();
        this.token = (options.token ?? readHostHubToken()).trim();
        this.baseUrl = platform && this.token ? `${platform}/apps/${encodeURIComponent(serviceName)}` : '';
    }

    get enabled(): boolean {
        return Boolean(this.baseUrl && this.token);
    }

    async syncReferences(refs: References, signal?: AbortSignal): Promise<boolean> {
        if (!this.enabled) return false;
        const timeout = AbortSignal.timeout(4000);
        const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
        let response: Response;
        try {
            response = await fetch(`${this.baseUrl}/api/shared/references/bundle`, {
                method: 'GET',
                headers: { Authorization: `token ${this.token}` },
                signal: combined,
            });
        } catch (error) {
            if (signal?.aborted) throw error;
            throw new AuditError('SHARED_SYNC_FAILED', `连接公共标准参考库失败：${error instanceof Error ? error.message : String(error)}`, 503);
        }
        if (response.status === 404) {
            return false;
        }
        if (!response.ok) {
            throw new AuditError('SHARED_SYNC_FAILED', `同步公共标准参考库失败（HTTP ${response.status}）`, response.status);
        }
        const payload = object(await response.json(), '公共参考库响应');
        const policyCsv = text(payload.policyCsv, '公共政策CSV', true, 10_000_000);
        const classificationCsv = text(payload.classificationCsv, '公共分类CSV', true, 10_000_000);
        refs.applySharedBundle(policyCsv, classificationCsv);
        return true;
    }
}
