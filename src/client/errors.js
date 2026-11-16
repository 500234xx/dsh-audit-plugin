// @ts-check
/**
 * One place maps host/native failures to user-facing copy. Error codes are the
 * agent contract and are never renamed here; only messages are rewritten.
 */

/** @typedef {{ code?:string, message?:string }} ErrorLike */

/** @param {unknown} error @returns {string} */
export function describeError(error) {
  return error instanceof Error ? error.message : String(error);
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
    return '原会话记录已不存在（可能已被清理）；仍可查看本机审计成果。';
  return '原会话暂时不可用；仍可查看本机审计成果。' + (text && !/sessions\.retain/i.test(text) ? '（' + text + '）' : '');
}

/** @param {unknown} error */
export function displayError(error) {
  const code = /** @type {ErrorLike} */ (error)?.code;
  if (code === 'NO_WORKSPACE') return '原会话未绑定项目工作区；请先在 DSH 会话中选择工作区后重试。';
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
  if (code === 'NATIVE_UNAVAILABLE') return '原生会话服务暂不可用，请稍后重试删除。';
  if (/EPERM|EBUSY|EACCES|resource busy|being used by another process/i.test(text))
    return '部分文件正被其他程序占用（例如打开的 Word），请关闭后重试删除。';
  return '删除未完成：' + text;
}
