/**
 * Pure client state/error vocabulary. No DOM, no React, no host: this is the seam
 * that prevents illegal task/page combinations before any render code sees them.
 */
import assert from 'node:assert/strict';
import {
  createInitialState, defaultStart, taskOpenPatch, clearTaskPatch,
  navigatedPatch, canAutoStart, startPatch,
} from '../src/client/state.js';
import { describeError, sessionFailure, displayError, deleteFailure } from '../src/client/errors.js';
import { hostApiUrl, sharedApiUrl, isWebSubpathMode, userSubpathPrefix } from '../src/client/urls.js';

const state = createInitialState();
for (const field of ['page', 'sessionId', 'run', 'result', 'preview', 'error', 'syncError', 'busy', 'busyId', 'deleteTask', 'deleteError', 'nativeSessionError', 'wordVersion', 'start']) {
  assert.ok(Object.hasOwn(state, field), 'initial state owns ' + field);
}
assert.equal(state.page, 'start'); assert.equal(state.sessionId, null); assert.equal(state.error, ''); assert.equal(state.syncError, '');
assert.equal(state.busyId, 0); assert.equal(state.start.started, false); assert.equal(state.start.attempt, null);

assert.throws(() => taskOpenPatch('', { view: 'review', wordKind: 'record' }), /session id/);
const opened = taskOpenPatch('session-1', { view: 'word', wordKind: 'workpaper', wordVersion: 'v2' });
assert.equal(opened.sessionId, 'session-1'); assert.equal(opened.page, 'results'); assert.equal(opened.view, 'word');
assert.equal(opened.wordKind, 'workpaper'); assert.equal(opened.wordVersion, 'v2');
assert.equal(opened.preview, null); assert.equal(opened.run, null); assert.equal(opened.result, null);

const cleared = clearTaskPatch('references');
assert.equal(cleared.page, 'references'); assert.equal(cleared.sessionId, null); assert.equal(cleared.wordDirty, false);

const navigated = navigatedPatch({ page: 'references', referenceKind: 'policy' });
assert.equal(navigated.page, 'references'); assert.equal(navigated.preview, null); assert.equal(navigated.error, ''); assert.equal(navigated.notice, '');
assert.equal(navigatedPatch({ page: 'results', view: 'word' }).preview, null, 'task-scoped overlays close on every page/view switch');

const files = { name: '事项库.xlsx' }, pack = { name: '资料.zip' };
assert.equal(canAutoStart({ ...state.start }), false);
assert.equal(canAutoStart({ ...state.start, library: files }), false);
assert.equal(canAutoStart({ ...state.start, library: files, packages: [pack] }), true);
assert.equal(canAutoStart({ ...state.start, library: files, packages: [pack], started: true }), false);
assert.equal(canAutoStart({ ...state.start, library: files, packages: [pack], attempt: { sessionId: 'x' } }), false);
assert.equal(canAutoStart({ ...state.start, library: files, packages: [pack], started: true, attempt: null }), false, 'a started attempt never auto-restarts');

const model = { provider: 'intranet', model: 'ark' };
const defaults = defaultStart({ ...state, start: { ...state.start, model } });
assert.deepEqual(defaults.model, model); assert.equal(defaults.started, false); assert.equal(defaults.attempt, null);
const patched = startPatch(state, { name: '项目' });
assert.equal(patched.start.name, '项目'); assert.equal(state.start.name, '', 'startPatch is pure');

assert.equal(describeError(new Error('boom')), 'boom'); assert.equal(describeError('raw'), 'raw');
assert.match(sessionFailure(new Error('sessions.retain: unknown session session-73ac')), /原会话记录已不存在/);
assert.ok(!sessionFailure(new Error('sessions.retain: unknown session session-73ac')).includes('session-73ac'));
assert.match(sessionFailure(new Error('temporary failure')), /原会话暂时不可用.*temporary failure/);
assert.match(displayError(Object.assign(new Error('x'), { code: 'NO_WORKSPACE' })), /未绑定项目工作区/);
assert.match(displayError(Object.assign(new Error('x'), { code: 'SESSION_UNAVAILABLE' })), /原会话记录已不存在/);
assert.equal(displayError(new Error('other')), 'other');
assert.match(deleteFailure(Object.assign(new Error('x'), { code: 'RUN_WORKSPACE_CONFLICT' })), /工作区记录不一致/);
assert.match(deleteFailure(new Error('EPERM: operation not permitted')), /文件正被其他程序占用/);
assert.match(deleteFailure(new Error('DELETE_FAILED: 合成文件占用')), /删除未完成：DELETE_FAILED/);
assert.equal(userSubpathPrefix({ pathname: '/' }), '');
assert.equal(userSubpathPrefix({ pathname: '/user/zhangsan/' }), '/user/zhangsan');
assert.equal(isWebSubpathMode({ pathname: '/' }), false);
assert.equal(isWebSubpathMode({ pathname: '/user/zhangsan/workbench' }), true);
assert.equal(hostApiUrl('data', { pathname: '/' }), '/api/audit-desktop/data');
assert.equal(hostApiUrl('document', { pathname: '/user/zhangsan/' }), '/user/zhangsan/api/audit-desktop/document');
assert.equal(sharedApiUrl('bootstrap'), '/services/platform/apps/audit/api/shared/bootstrap');
console.log(JSON.stringify({ kind: 'client-state', fields: Object.keys(state).length, checks: 29 }));
