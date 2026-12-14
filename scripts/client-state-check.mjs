/**
 * Pure client state/error vocabulary. No DOM, no React, no host: this is the seam
 * that prevents illegal task/page combinations before any render code sees them.
 */
import assert from 'node:assert/strict';
import {
  createInitialState, defaultStart, taskOpenPatch, clearTaskPatch,
  navigatedPatch, canStartAudit, startPatch, safeRandomUuid, safeClone,
} from '../src/client/state.js';
import { describeError, sessionFailure, displayError, deleteFailure } from '../src/client/errors.js';
import {
  hostApiUrl,
  checklistPreviewApiUrl,
  checklistTemplateDownloadUrl,
  evidenceFileApiUrl,
  supplementUploadApiUrl,
  libraryApiUrl,
  sharedApiUrl,
  isWebSubpathMode,
  userSubpathPrefix,
} from '../src/client/urls.js';
import { isAllowedLibraryFile, formatBytes, formatLibraryTimestamp, mergeStagedFiles, normalizeLibraryNodes } from '../src/client/library-picker.js';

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
assert.equal(navigated.page, 'references'); assert.equal(navigated.preview, null); assert.equal(navigated.libraryPicker, null); assert.equal(navigated.error, ''); assert.equal(navigated.notice, '');
assert.equal(navigatedPatch({ page: 'results', view: 'word' }).preview, null, 'task-scoped overlays close on every page/view switch');

const files = { name: '事项库.xlsx' }, pack = { name: '资料.zip' };
assert.equal(canStartAudit({ ...state.start }), false);
assert.equal(canStartAudit({ ...state.start, library: files }), false);
assert.equal(canStartAudit({ ...state.start, library: files, packages: [pack], scopeMode: 'subset', selectedSources: [] }), false, 'subset mode requires at least 1 selected checklist row');
assert.equal(canStartAudit({ ...state.start, library: files, packages: [pack], scopeMode: 'subset', selectedSources: ['事项.xlsx#Sheet1!A2:G2'] }), true);
assert.equal(canStartAudit({ ...state.start, library: files, packages: [pack], started: true }), false);
assert.equal(canStartAudit({ ...state.start, library: files, packages: [pack], attempt: { sessionId: 'x' } }), false);
assert.equal(canStartAudit({ ...state.start, library: files, packages: [pack], started: true, attempt: null }), false, 'a started attempt cannot restart without explicit reset');

const model = { provider: 'intranet', model: 'ark' };
const defaults = defaultStart({ ...state, start: { ...state.start, model } });
assert.deepEqual(defaults.model, model); assert.equal(defaults.started, false); assert.equal(defaults.attempt, null);
const patched = startPatch(state, { name: '项目' });
assert.equal(patched.start.name, '项目'); assert.equal(state.start.name, '', 'startPatch is pure');

assert.equal(describeError(new Error('boom')), 'boom'); assert.equal(describeError('raw'), 'raw');
assert.match(sessionFailure(new Error('sessions.retain: unknown session session-73ac')), /原对话记录已不存在/);
assert.match(sessionFailure(new Error('sessions.retain: unknown session session-73ac')), /仍可查看审计成果/);
assert.ok(!sessionFailure(new Error('sessions.retain: unknown session session-73ac')).includes('本机审计成果'));
assert.ok(!sessionFailure(new Error('sessions.retain: unknown session session-73ac')).includes('session-73ac'));
assert.match(sessionFailure(new Error('temporary failure')), /原对话记录暂时不可用.*temporary failure/);
assert.match(displayError(Object.assign(new Error('x'), { code: 'NO_WORKSPACE' })), /未绑定项目工作区/);
assert.match(displayError(Object.assign(new Error('x'), { code: 'SESSION_UNAVAILABLE' })), /原对话记录已不存在/);
assert.match(deleteFailure(Object.assign(new Error('x'), { code: 'NATIVE_UNAVAILABLE' })), /对话记录服务暂不可用/);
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
assert.equal(checklistPreviewApiUrl({ pathname: '/' }), '/api/audit-desktop/checklist-preview');
assert.equal(checklistPreviewApiUrl({ pathname: '/user/zhangsan/' }), '/user/zhangsan/api/audit-desktop/checklist-preview');
assert.equal(checklistTemplateDownloadUrl({ pathname: '/user/zhangsan/' }), '/user/zhangsan/api/audit-desktop/download?kind=template');
assert.equal(evidenceFileApiUrl({ session: 's1', path: 'a.pdf' }, { pathname: '/user/zhangsan/' }), '/user/zhangsan/api/audit-desktop/evidence-file?session=s1&path=a.pdf');
assert.equal(supplementUploadApiUrl({ session: 's1', name: '补件.pdf' }, { pathname: '/user/zhangsan/' }), '/user/zhangsan/api/audit-desktop/supplement?session=s1&name=%E8%A1%A5%E4%BB%B6.pdf');
assert.equal(libraryApiUrl('tree', { pathname: '/' }), '/api/dsh-web-library/tree');
assert.equal(libraryApiUrl('download', { pathname: '/user/zhangsan/' }), '/user/zhangsan/api/dsh-web-library/download');
assert.equal(sharedApiUrl('bootstrap'), '/services/platform/apps/audit/api/shared/bootstrap');

assert.equal(isAllowedLibraryFile('审计事项表.xlsx', 'checklist'), true);
assert.equal(isAllowedLibraryFile('送审资料包.zip', 'checklist'), false);
assert.equal(isAllowedLibraryFile('送审资料包.tar.gz', 'materials'), true);
assert.equal(isAllowedLibraryFile('数电发票.OFD', 'materials'), true);
assert.equal(formatBytes(512), '512 B');
assert.equal(formatBytes(2048), '2.0 KB');
assert.deepEqual(
  mergeStagedFiles([{ name: 'a.zip', size: 10 }, { name: 'b.ofd', size: 20 }], [{ name: 'b.ofd', size: 25 }, { name: 'c.pdf', size: 30 }]),
  [{ name: 'a.zip', size: 10 }, { name: 'b.ofd', size: 25 }, { name: 'c.pdf', size: 30 }],
);
const flatTree = normalizeLibraryNodes({ items: [{ path: '2026审计/事项库.xlsx', size: 120 }, { path: '.trash/废弃.xlsx', size: 50 }] });
assert.equal(flatTree.length, 1);
assert.equal(flatTree[0].isDir, true);
assert.equal(flatTree[0].name, '2026审计');
assert.equal(flatTree[0].children[0].name, '事项库.xlsx');

const tsSample = Date.UTC(2026, 11, 7, 2, 30, 0);
assert.match(formatLibraryTimestamp(tsSample), /^2026-12-07 \d{2}:\d{2}$/);
assert.equal(formatLibraryTimestamp(0), '');

const realLibraryPayload = {
  root: {
    id: '',
    name: '全部资料',
    title: '全部资料',
    relPath: '',
    parentPath: '',
    is_folder: true,
    depth: 0,
    fileCount: 3,
    directCount: 2,
    children: [
      {
        id: '2026竣工资料',
        name: '2026竣工资料',
        relPath: '2026竣工资料',
        parentPath: '',
        is_folder: true,
        depth: 1,
        fileCount: 2,
        size_bytes: 0,
        updated_ms: tsSample,
        children: [
          {
            id: '2026竣工资料/计量事项库.xlsx',
            name: '计量事项库.xlsx',
            relPath: '2026竣工资料/计量事项库.xlsx',
            parentPath: '2026竣工资料',
            is_folder: false,
            ext: '.xlsx',
            size_bytes: 39936,
            updated_ms: tsSample,
          },
          {
            id: '2026竣工资料/票据分册',
            name: '票据分册',
            relPath: '2026竣工资料/票据分册',
            parentPath: '2026竣工资料',
            is_folder: true,
            depth: 2,
            fileCount: 1,
            size_bytes: 0,
            updated_ms: tsSample + 60000,
            children: [
              {
                id: '2026竣工资料/票据分册/尾款发票.ofd',
                name: '尾款发票.ofd',
                relPath: '2026竣工资料/票据分册/尾款发票.ofd',
                parentPath: '2026竣工资料/票据分册',
                is_folder: false,
                ext: '.ofd',
                size_bytes: 62873,
                updated_ms: tsSample + 60000,
              },
            ],
          },
        ],
      },
      {
        id: '回收站',
        name: '回收站',
        relPath: '回收站',
        is_folder: true,
        children: [{ name: '旧文件.xlsx', relPath: '回收站/旧文件.xlsx', is_folder: false, size_bytes: 100 }],
      },
    ],
  },
  folders: [{ relPath: '2026竣工资料', parentPath: '', name: '2026竣工资料', depth: 1, fileCount: 2 }],
  flatFiles: [
    { name: '计量事项库.xlsx', relPath: '2026竣工资料/计量事项库.xlsx', is_folder: false, size_bytes: 39936, updated_ms: tsSample },
    { name: '尾款发票.ofd', relPath: '2026竣工资料/票据分册/尾款发票.ofd', is_folder: false, size_bytes: 62873, updated_ms: tsSample + 60000 },
  ],
};
const realTree = normalizeLibraryNodes(realLibraryPayload);
assert.equal(realTree.length, 1, '回收站等隐藏目录必须过滤，真实 root.children 正常解析');
assert.equal(realTree[0].name, '2026竣工资料');
assert.equal(realTree[0].isDir, true);
assert.equal(realTree[0].updatedMs, tsSample + 60000);
assert.equal(realTree[0].children.length, 2);
assert.equal(realTree[0].children[0].name, '票据分册');
assert.equal(realTree[0].children[0].isDir, true);
assert.equal(realTree[0].children[0].children[0].path, '2026竣工资料/票据分册/尾款发票.ofd');
assert.equal(realTree[0].children[0].children[0].size, 62873);
assert.equal(realTree[0].children[1].name, '计量事项库.xlsx');
assert.equal(realTree[0].children[1].size, 39936);

const flatFallbackTree = normalizeLibraryNodes({ root: { is_folder: true, children: [] }, flatFiles: realLibraryPayload.flatFiles });
assert.equal(flatFallbackTree.length, 1);
assert.equal(flatFallbackTree[0].name, '2026竣工资料');
assert.equal(flatFallbackTree[0].children[0].name, '票据分册');
assert.equal(flatFallbackTree[0].children[1].name, '计量事项库.xlsx');

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
assert.match(safeRandomUuid(), uuidRe);
const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const origStructuredCloneDesc = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone');
try {
  // Plain HTTP origin: crypto.getRandomValues present, crypto.randomUUID undefined
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { getRandomValues: arr => { for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 17 + 3) & 0xff; return arr; } },
  });
  assert.match(safeRandomUuid(), uuidRe);
  // Legacy environment without crypto
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  assert.match(safeRandomUuid(), uuidRe);
  // Chromium < 98 without structuredClone
  Object.defineProperty(globalThis, 'structuredClone', { configurable: true, value: undefined });
  const sample = { id: 'p1', levels: ['一级', '二级', '三级'], nested: { ok: true } };
  const cloned = safeClone(sample);
  assert.deepEqual(cloned, sample);
  assert.notEqual(cloned, sample);
  assert.notEqual(cloned.nested, sample.nested);
  assert.equal(safeClone(null), null);
} finally {
  if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  if (origStructuredCloneDesc) Object.defineProperty(globalThis, 'structuredClone', origStructuredCloneDesc);
}

console.log(JSON.stringify({ kind: 'client-state', fields: Object.keys(state).length, checks: 51 }));
