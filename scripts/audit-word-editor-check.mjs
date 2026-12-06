import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mount } from '../src/client/audit-word-editor.js';

function createFakeDom() {
  const makeEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      title: '',
      textContent: '',
      style: {},
      parentNode: null,
      ownerDocument: null,
      children,
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type) {
        for (const fn of listeners.get(type) || []) fn();
      },
    };
    Object.defineProperty(el, 'src', {
      get() {
        return el._src || '';
      },
      set(val) {
        el._src = String(val);
        queueMicrotask(() => el.dispatch('load'));
      },
    });
    return el;
  };
  const doc = {
    createElement(tag) {
      const n = makeEl(tag);
      n.ownerDocument = doc;
      return n;
    },
  };
  const container = doc.createElement('div');
  return { doc, container };
}

const origWindow = globalThis.window;
globalThis.window = { location: { pathname: '/user/wanyy2610/' } };

try {
  // 1) 编辑模式：挂载 -> headRev 递增触发 dirty -> save() 调 buffer-export 回传新字节 -> destroy() 调 buffer-close
  const { container } = createFakeDom();
  const initialBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22]);
  const editedBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x99, 0x88, 0x77]);
  let serverRev = 3;
  const calls = [];
  const dirtyEvents = [];
  const savedPayloads = [];

  const fetchMock = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    if (String(url).includes('/univer-api/buffer-open')) {
      assert.ok(String(url).startsWith('/user/wanyy2610/univer-api/buffer-open?'));
      assert.ok(String(url).includes('editable=true'));
      return new Response(
        JSON.stringify({
          ok: true,
          bufferId: 'buf-101',
          unitId: 'u-1',
          headRev: serverRev,
          editable: true,
          viewerUrl: '/univer-viewer/?file=abc&mode=embedded&scope=trunk&editable=true&unit=u-1&sessionId=__buffer__',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (String(url).includes('/univer-api/buffer-state')) {
      return new Response(
        JSON.stringify({
          ok: true,
          bufferId: 'buf-101',
          headRev: serverRev,
          initialHeadRev: 3,
          dirty: serverRev > 3,
          editable: true,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (String(url).includes('/univer-api/buffer-export')) {
      return new Response(editedBytes, {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'x-univer-head-rev': String(serverRev),
        },
      });
    }
    if (String(url).includes('/univer-api/buffer-close')) {
      return new Response(JSON.stringify({ ok: true, closed: true }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const handle = await mount(container, {
    bytes: initialBytes,
    name: '审计记录.docx',
    readOnly: false,
    pollIntervalMs: 0,
    fetchImpl: fetchMock,
    onDirty: (d) => dirtyEvents.push(d),
    onSave: async (b) => {
      savedPayloads.push(Array.from(b));
    },
  });

  assert.equal(container.children.length, 1);
  const iframe = container.children[0].children[1];
  assert.ok(iframe.src.startsWith('/user/wanyy2610/univer-viewer/?'));
  assert.ok(iframe.src.includes('lang=zh-CN'));
  assert.equal(handle.dirty, false);

  // 未改动时 flush 直接返回原字节，不请求 buffer-export
  const unchanged = await handle.flush();
  assert.deepEqual(Array.from(unchanged), Array.from(initialBytes));
  assert.equal(calls.filter((c) => c.url.includes('buffer-export')).length, 0);

  // 模拟在 Univer 内编辑后 headRev 增加
  serverRev = 5;
  const savedOut = await handle.save();
  assert.deepEqual(Array.from(savedOut), Array.from(editedBytes));
  assert.deepEqual(savedPayloads, [Array.from(editedBytes)]);
  assert.deepEqual(dirtyEvents, [true, false]);
  assert.equal(handle.dirty, false);

  handle.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(calls.filter((c) => c.url.includes('buffer-close')).length, 1);

  // 2) 只读模式：editable=false 且 save() 显式拒绝
  const { container: roContainer } = createFakeDom();
  const roHandle = await mount(roContainer, {
    bytes: initialBytes,
    name: '历史记录.docx',
    readOnly: true,
    pollIntervalMs: 0,
    fetchImpl: async (url) => {
      if (String(url).includes('/univer-api/buffer-open')) {
        assert.ok(String(url).includes('editable=false'));
        return new Response(
          JSON.stringify({
            ok: true,
            bufferId: 'buf-ro',
            unitId: 'u-ro',
            headRev: 1,
            editable: false,
            viewerUrl: '/univer-viewer/?file=ro&editable=false&sessionId=__buffer__',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  await assert.rejects(() => roHandle.save(), /仅供查看/);
  roHandle.destroy();

  // 3) 确认客户端产物与源码已彻底清退 SuperDoc
  const pkgRaw = await readFile(new URL('../package.json', import.meta.url), 'utf8');
  assert.ok(!pkgRaw.includes('superdoc'), 'package.json must not depend on superdoc');
  const clientBundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(!clientBundle.toLowerCase().includes('superdoc'), 'lib/client.js must not bundle SuperDoc');

  console.log(JSON.stringify({ kind: 'audit-word-editor-check', status: 'passed' }));
} finally {
  globalThis.window = origWindow;
}
