// @ts-check
/**
 * One place maps host/native and gateway HTTP failures to user-facing copy.
 * Error codes are the agent contract and are never renamed here; raw HTML portal
 * pages (`<!DOCTYPE html>...`) are strictly sanitized to human-readable Chinese guidance.
 */

/** @typedef {{ code?: string, status?: number, message?: string }} ErrorLike */
/** @typedef {{ ok: boolean, status: number, headers?: { get?: (name: string) => string | null } | null, text: () => Promise<string> }} FetchResponseLike */

/**
 * @param {string} [contentType]
 * @param {string} [rawText]
 * @returns {boolean}
 */
export function isHtmlPayload(contentType = '', rawText = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) return true;
  const trimmed = String(rawText || '').trimStart();
  if (!trimmed) return false;
  return /^<(?:!doctype\b|html\b|head\b|body\b|meta\b|title\b|style\b|script\b|div\b|section\b|main\b|h[1-6]\b|p\b|\?xml\b)/i.test(
    trimmed,
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function hasHtmlSourceLeak(text) {
  if (!text) return false;
  return (
    isHtmlPayload('', text) ||
    /<!doctype\s+html|<html[\s>]|<\/html>|<head[\s>]|<style[\s>]/i.test(text) ||
    /Unexpected token\s*['"`]?<|is not valid JSON/i.test(text)
  );
}

/**
 * @param {number} status
 * @param {string} [rawMessage]
 * @param {string} [fallback]
 * @returns {string}
 */
export function formatCleanHttpMessage(status, rawMessage = '', fallback = '服务请求未完成，请稍后重试') {
  const cleaned = String(rawMessage || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .trim();
  const safeMsg = hasHtmlSourceLeak(cleaned)
    ? ''
    : cleaned.startsWith('业务应用后端暂不可达')
      ? `审计公共服务暂时不可达或正在启动中（HTTP ${status || 502}），请稍后重试`
      : cleaned;

  if (safeMsg) {
    return safeMsg.length > 280 ? `${safeMsg.slice(0, 280)}…` : safeMsg;
  }
  if (status === 401) return '登录状态已过期或尚未完成统一身份认证（HTTP 401），请刷新页面重新登录';
  if (status === 403) return '当前账号暂无该项访问权限，或浏览器会话需重新认证（HTTP 403）';
  if (status === 404) return '请求的服务路由暂未就绪或目标内容不存在（HTTP 404）';
  if (status === 409) return '数据版本已发生变更（HTTP 409），请刷新后重试';
  if (status === 413) return '上传文件体积超出限制（HTTP 413），请精简后重试';
  if (status === 502 || status === 503 || status === 504) {
    return `后端服务暂时不可达或正在重启中（HTTP ${status}），请稍后重试`;
  }
  if (status >= 500) return `${fallback}（HTTP ${status}），请稍后重试`;
  return status ? `${fallback}（HTTP ${status}）` : fallback;
}

/**
 * Safely parse an HTTP response expected to be JSON without ever throwing raw SyntaxError
 * on HTML portal pages or leaking `<!DOCTYPE html>` into UI error state.
 * @param {FetchResponseLike} response
 * @param {string} [fallbackLabel]
 * @returns {Promise<{ ok: boolean, status: number, isHtml: boolean, contentType: string, rawText: string, data: Record<string, any> | null, message: string, code: string | undefined }>}
 */
export async function readSafeJsonResponse(response, fallbackLabel = '服务请求失败') {
  const status = Number(response?.status || 0);
  const contentType = String(response?.headers?.get?.('content-type') || '');
  const rawText = await Promise.resolve(response.text()).catch(() => '');
  const isHtml = isHtmlPayload(contentType, rawText);
  /** @type {Record<string, any> | null} */
  let data = null;
  if (!isHtml && rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object') {
        data = /** @type {Record<string, any>} */ (parsed);
      }
    } catch {
      data = null;
    }
  }
  const rawErr = data?.error;
  const code = typeof rawErr === 'object' && typeof rawErr?.code === 'string'
    ? rawErr.code
    : typeof data?.code === 'string'
      ? data.code
      : undefined;
  const detailText = typeof rawErr === 'object' && typeof rawErr?.message === 'string'
    ? rawErr.message
    : typeof rawErr === 'string'
      ? rawErr
      : typeof data?.detail === 'string'
        ? data.detail
        : typeof data?.message === 'string'
          ? data.message
          : !data && !isHtml
            ? rawText
            : '';
  const effectiveStatus = response.ok && isHtml
    ? (/登录|认证|oauth|sign\s*in/i.test(rawText.slice(0, 1200)) ? 401 : 502)
    : status;
  const message = formatCleanHttpMessage(effectiveStatus, detailText, fallbackLabel);
  return {
    ok: Boolean(response.ok && !isHtml && data !== null),
    status: effectiveStatus,
    isHtml,
    contentType,
    rawText,
    data,
    message,
    code,
  };
}

/** @param {unknown} error @returns {string} */
export function describeError(error) {
  const status = Number(/** @type {ErrorLike} */ (error)?.status || 0);
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (hasHtmlSourceLeak(raw)) {
    return formatCleanHttpMessage(status, raw);
  }
  return raw;
}

/**
 * A missing native conversation is a normal companion state, not a raw
 * session-manager message for the auditor.
 * @param {unknown} error
 */
export function sessionFailure(error) {
  const text = describeError(error);
  const code = /** @type {ErrorLike} */ (error)?.code;
  if (code === 'SESSION_UNAVAILABLE' || /unknown session|not found|不存在|no such session/i.test(text))
    return '原对话记录已不存在（可能已被清理）；仍可查看审计成果。';
  return '原对话记录暂时不可用；仍可查看审计成果。' + (text && !/sessions\.retain/i.test(text) ? '（' + text + '）' : '');
}

/** @param {unknown} error */
export function displayError(error) {
  const code = /** @type {ErrorLike} */ (error)?.code;
  if (code === 'NO_WORKSPACE') return '原对话记录未绑定项目工作区；请先在工作台对话中选择工作区后重试。';
  if (code === 'SESSION_UNAVAILABLE') return sessionFailure(error);
  return describeError(error);
}

/** @param {unknown} error */
export function deleteFailure(error) {
  const code = /** @type {ErrorLike} */ (error)?.code;
  const text = describeError(error);
  if (code === 'RUN_DELETE_CONFLICT') return '任务信息已变更，请关闭后重新选择再删除。';
  if (code === 'RUN_DELETE_PATH' || code === 'RUN_WORKSPACE_CONFLICT')
    return '任务目录与工作区记录不一致，未执行删除；请核对原项目目录后重试。';
  if (code === 'NATIVE_UNAVAILABLE') return '对话记录服务暂不可用，请稍后重试删除。';
  if (/EPERM|EBUSY|EACCES|resource busy|being used by another process/i.test(text))
    return '部分文件正被其他程序占用（例如打开的 Word），请关闭后重试删除。';
  return '删除未完成：' + text;
}
