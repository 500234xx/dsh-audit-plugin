import { relative, resolve, isAbsolute, sep } from 'node:path';
import { hash } from './util.js';
import type { Run, RunError } from './runs.js';

const record = (v: unknown): Record<string, unknown> | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const key = (p: string) => process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
const stamp = (value: unknown): string | undefined => {
    if (typeof value !== 'string' && typeof value !== 'number') return;
    const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
};
interface Call { id: string; seq: number; path: string; page: number; }

/** Reconcile trusted native tool history without reading temporary images or changing audit conclusions.
 * Failure identities are per call; recovery requires a later successful call for the exact source/page.
 * Unknown calls, malformed results and ambiguous image receipts establish neither failure nor recovery.
 */
export function reconcileNativeVisualErrors(run: Readonly<Run>, events: readonly unknown[]): RunError[] {
    const errors = structuredClone(run.errors), calls = new Map<string, Call>();
    const sorted = events.map(record).filter((e): e is Record<string, unknown> => !!e && Number.isSafeInteger(e.seq) && (e.seq as number) > 0).sort((a, b) => (a.seq as number) - (b.seq as number));
    for (const event of sorted) {
        const data = record(event.data); if (!data) continue;
        if (event.type === 'tool/call') {
            if (data.name !== 'read_image' || typeof data.callId !== 'string' || calls.has(data.callId)) continue;
            let args: Record<string, unknown> | undefined;
            try { args = record(typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments); } catch { continue; }
            if (typeof args?.file_path !== 'string' || !args.file_path.trim()) continue;
            // Native filesystem arguments are workspace-relative or absolute; never resolve against host cwd.
            const image = key(resolve(run.workspace, args.file_path));
            const matches = run.reads.filter(r => typeof r.imagePath === 'string' && key(resolve(run.workspace, r.imagePath)) === image && Number.isInteger(r.page) && (r.page as number) > 0);
            const targets = new Map<string, { path: string; page: number }>();
            for (const read of matches) {
                const absolute = resolve(run.workspace, read.path), rel = relative(key(run.inputDirectory), key(absolute));
                if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) continue;
                const path = relative(run.workspace, absolute), page = read.page as number;
                targets.set(JSON.stringify([key(absolute), page]), { path, page });
            }
            if (targets.size !== 1) continue;
            const target = [...targets.values()][0]!;
            calls.set(data.callId, { id: data.callId, seq: event.seq as number, ...target });
        } else if (event.type === 'tool/result') {
            const message = record(data.message), source = record(message?.source);
            if (source?.kind !== 'tool' || typeof source.callId !== 'string') continue;
            const call = calls.get(source.callId), at = stamp(event.time), seq = event.seq as number;
            if (!call || !at || seq <= call.seq) continue;
            if (Array.isArray(event.sourceEventSeqs) && !event.sourceEventSeqs.includes(call.seq)) continue;
            if (message?.isError !== undefined && typeof message.isError !== 'boolean') continue;
            const failed = message?.isError === true || (data.error !== undefined && data.error !== null);
            if (failed) {
                const id = hash(JSON.stringify(['native-read-image', run.sessionId, call.id]));
                if (errors.some(e => e.id === id)) continue;
                errors.push({ id, operation: 'read_image', path: call.path, page: call.page, code: 'NATIVE_IMAGE_READ_FAILED',
                    message: `临时页图读取失败（第${call.page}页），请重新生成该页并进行视觉读取。`, createdAt: at, updatedAt: at, resolved: false,
                    native: { callId: call.id, callSeq: call.seq, resultSeq: seq, at } });
            } else {
                // read_image's settled native output carries the image block. A missing/text-only
                // content array cannot prove visual success, even when isError is absent or false.
                if (!Array.isArray(message?.content) || !message.content.some(block => record(block)?.type === 'image')) continue;
                for (const error of errors) {
                    if (error.resolved || error.operation !== 'read_image' || !error.native || typeof error.path !== 'string'
                        || key(resolve(run.workspace, error.path)) !== key(resolve(run.workspace, call.path)) || error.page !== call.page
                        || seq <= error.native.resultSeq || seq <= (error.native.recoveredResultSeq ?? 0)) continue;
                    error.resolved = true; error.resolvedAt = error.updatedAt = at;
                    error.native.recoveredCallId = call.id; error.native.recoveredResultSeq = seq;
                }
            }
        }
    }
    return errors;
}
