import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The legacy probe executes the current production opener, not a copied implementation.
if (process.argv.includes('--legacy')) {
  const source = await readFile(new URL('../src/client/client.js', import.meta.url), 'utf8');
  const start = source.indexOf('    async function previewOriginal(evidence) {');
  const end = source.indexOf('    function exportDocuments()', start);
  assert.ok(start >= 0 && end > start);
  const moves = [];
  const scope = {
    state: { sessionId: 'existing-session' },
    action: async (_name, work) => work(),
    lifetime: new AbortController(),
    commit() {},
    ctx: {
      uiWorkspace: { openSession: id => moves.push(id) },
      sidebarRight: { mounted: { getSnapshot: () => 'existing-session' }, openResource() {} },
      layout: { selectPanel() {} },
    },
    PANEL: 'audit-desktop',
    Date,
    setTimeout,
    api() {
      throw new Error('Unexpected conversion');
    },
  };
  vm.runInNewContext(source.slice(start, end) + ';globalThis.open=previewOriginal;', scope);
  await scope.open({ path: 'source.pdf', position: { page: 3 }, locator: '第3页' });
  assert.deepEqual(moves, [], '证据本页弹窗不能切换到原生会话');
  process.exit(0);
}

const flag = process.argv.indexOf('--react-root');
const dependencyRoot = flag >= 0 ? process.argv[flag + 1] : process.env.AUDIT_REACT_TEST_ROOT;
const require = createRequire(dependencyRoot ? join(resolve(dependencyRoot), 'package.json') : import.meta.url);
const dependency = name => {
  try {
    return require(name);
  } catch (error) {
    if (!dependencyRoot || error.code !== 'MODULE_NOT_FOUND') throw error;
    return createRequire(join(resolve(dependencyRoot), 'node_modules/.pnpm/node_modules/package.json'))(name);
  }
};
const React = dependency('react');
const { JSDOM } = dependency('jsdom');
const previewFlag = process.argv.indexOf('--preview-source');
const previewSource = previewFlag >= 0 ? pathToFileURL(resolve(process.argv[previewFlag + 1])) : new URL('../src/client/evidence-preview.js', import.meta.url);
const checkFlag = process.argv.indexOf('--check');
const selectedCheck = checkFlag >= 0 ? process.argv[checkFlag + 1] : null;
const { createEvidencePreview, EVIDENCE_PREVIEW_SLOT } = await import(previewSource.href);

const dom = new JSDOM('<button id="opener">证据原文</button><div id="root"></div>', { url: 'http://audit.test/' });
const saved = new Map();
for (const [key, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = dependency('react-dom/client');
const act = React.act || dependency('react-dom/test-utils').act;
const { createPortal } = dependency('react-dom');
const ts = dependency('typescript');
const nativeFlag = process.argv.indexOf('--native-root');
const nativeRoot = nativeFlag >= 0 ? resolve(process.argv[nativeFlag + 1]) : process.env.DSH_CARRIER_ROOT;
assert.ok(nativeRoot, 'Pass --native-root or DSH_CARRIER_ROOT for the same-version official Modal source');
const primitiveRoot = join(nativeRoot, 'packages/client/ui-primitives/src');
const nativeModules = new Map();
const nativeSourceRequire = createRequire(join(primitiveRoot, 'Modal.tsx'));

function nativeModule(file) {
  if (nativeModules.has(file)) return nativeModules.get(file);
  const exports = {};
  nativeModules.set(file, exports);
  const raw = readFileSync(join(primitiveRoot, file), 'utf8');
  const code = ts.transpileModule(raw, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
  }).outputText;
  const nativeRequire = name => {
    if (name === 'react') return React;
    if (name === 'react/jsx-runtime') return dependency(name);
    if (name === 'react-dom') return { createPortal };
    if (name === 'clsx') {
      try {
        return nativeSourceRequire(name);
      } catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND') throw error;
        return dependency(name);
      }
    }
    if (name.endsWith('.module.css')) return { __esModule: true, default: new Proxy({}, { get: (_target, key) => 'native-' + String(key) }) };
    if (name === './icons/index.tsx') return { IconCloseOutlineRegular: () => null };
    if (name.startsWith('./') && name.endsWith('.ts')) return nativeModule(name.slice(2));
    throw new Error('Unexpected native Modal dependency ' + name);
  };
  Function('require', 'exports', code)(nativeRequire, exports);
  return exports;
}

const OfficialModal = nativeModule('Modal.tsx').Modal;
let nativeModalRenders = 0;
function NativeModal(props) {
  nativeModalRenders++;
  return React.createElement(OfficialModal, props);
}

const registrations = new Map();
const reads = [];
const refs = [];
const univerMounts = [];
const pageRenders = [];
const scrolledPages = [];
let pageWait = null;
let retainFailure = null;
let readFailure = null;
let checks = 0;
let failures = 0;

dom.window.HTMLElement.prototype.scrollIntoView = function () {
  scrolledPages.push(Number(this.getAttribute('data-page-no') || 0));
};

const readBytes = async (...args) => {
  reads.push(args);
  if (readFailure) return { ok: false, error: { message: readFailure } };
  return { ok: true, value: { absolutePath: args[1], version: 'fixture-v1', data: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), offset: 0, eof: true } };
};
const ctx = {
  remote: {
    workspaceFiles: {
      readBytes,
      read: async (...args) => {
        reads.push(args);
        return { ok: true, value: { text: 'first\nsecond\nthird', offset: args[2].offset, lines: 3, eof: true } };
      },
    },
  },
  sessions: {
    retain(id, { signal }) {
      const ref = {
        id,
        released: false,
        ready: retainFailure ? Promise.reject(new Error(retainFailure)) : Promise.resolve(),
        release() {
          this.released = true;
        },
      };
      refs.push({ ref, signal });
      return ref;
    },
  },
  slots: {
    inject(_name, work) {
      return work();
    },
    register(spec, component) {
      registrations.set(spec.name, { spec, component });
      return () => registrations.delete(spec.name);
    },
  },
  effect: work => work(),
};

const bridge = {
  async mountOfficeBuffer(container, opts) {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-univer-iframe', 'buffer');
    container.appendChild(iframe);
    const record = {
      name: opts.name,
      readOnly: opts.readOnly,
      sheet: opts.sheet,
      range: opts.range,
      destroyed: false,
      destroy() {
        this.destroyed = true;
        iframe.remove();
      },
    };
    univerMounts.push(record);
    return record;
  },
  async renderOfficeBufferPages(_bytes, opts) {
    const rec = { name: opts.name, signal: opts.signal };
    pageRenders.push(rec);
    if (pageWait) await pageWait;
    opts.signal?.throwIfAborted?.();
    return {
      cacheKey: 'abc123def456abc123def456',
      pageCount: 5,
      pages: [{ page: 1 }, { page: 2 }, { page: 3 }, { page: 4 }, { page: 5 }],
      pageImageUrl: pageNo => `/univer-api/buffer-page-image?key=abc123def456abc123def456&page=${pageNo}`,
    };
  },
};

const kit = createEvidencePreview(React, {
  ctx,
  fileName: path => path.split(/[\\/]/).at(-1),
  Modal: NativeModal,
  bridge,
});
kit.register();

function renderSlot(name, owner) {
  assert.equal(name, EVIDENCE_PREVIEW_SLOT);
  const { component } = registrations.get(name);
  return React.createElement(component, owner);
}
const SessionProvider = ({ session, children }) => {
  assert.ok(session);
  return children;
};
const root = createRoot(document.getElementById('root'));

async function show(evidence, strict = false) {
  await act(async () => {
    const modal = React.createElement(kit.EvidencePreviewModal, {
      evidence,
      sessionId: 'existing-session',
      SessionProvider,
      renderSlot,
      onClose: () => root.render(null),
    });
    root.render(strict ? React.createElement(React.StrictMode, null, modal) : modal);
  });
}
async function close() {
  await act(async () => document.querySelector('[aria-label="关闭原文预览"]')?.click());
}
async function check(name, work) {
  if (selectedCheck && selectedCheck !== name) return;
  try {
    await work();
    checks++;
    console.log('PASS ' + name);
  } catch (error) {
    failures++;
    process.exitCode = 1;
    console.error('FAIL ' + name + ': ' + error.stack);
  }
}

try {
  await check('original preview delegates body layer to the official Modal without HTML dialog', async () => {
    await show({ path: 'native-modal.pdf', position: { page: 1 } });
    assert.ok(nativeModalRenders > 0);
    const dialog = document.querySelector('[role=dialog]');
    assert.equal(dialog.tagName, 'DIV');
    assert.equal(dialog.parentElement.parentElement, document.body);
    assert.equal(document.querySelector('dialog'), null);
    await close();
  });

  await check('PDF uses native byte reads and renders high-DPI page cards scrolled to requested page', async () => {
    scrolledPages.length = 0;
    document.getElementById('opener').focus();
    await show({ path: '资料\\source #.pdf', position: { page: 3 }, locator: '第3页' });
    assert.ok(document.querySelector('[data-page-evidence="true"]'));
    assert.deepEqual(reads.at(-1).slice(0, 3), ['existing-session', '资料\\source #.pdf', {}]);
    assert.ok(scrolledPages.includes(3), 'must scroll to requested page 3');
    assert.ok(document.querySelector('[data-page-no="3"].is-target'));
    await close();
    assert.equal(document.activeElement.id, 'opener');
    assert.ok(refs.at(-1).ref.released);
  });

  await check('Excel and Word mount unified read-only Univer buffer with worksheet and range anchor', async () => {
    await show({ path: '金额.xlsx', position: { sheet: '明细表', range: 'B7:B9' }, locator: '明细表B7:B9' });
    assert.ok(document.querySelector('[data-univer-evidence="true"]'));
    const excelMount = univerMounts.at(-1);
    assert.equal(excelMount.name, '金额.xlsx');
    assert.equal(excelMount.readOnly, true, 'Original evidence Excel preview must be strictly read-only');
    assert.equal(excelMount.sheet, '明细表');
    assert.equal(excelMount.range, 'B7:B9');
    await close();
    assert.equal(excelMount.destroyed, true);

    await show({ path: '9f8e7d6c5b4a3210_合同.docx', position: { page: 2 }, locator: '原件第2页' });
    const docxMount = univerMounts.at(-1);
    assert.equal(docxMount.name, '合同.docx', '16-char snapshot hex hash stripped in evidence modal title');
    assert.equal(docxMount.readOnly, true, 'Original evidence Word preview must be strictly read-only');
    await close();
    assert.equal(docxMount.destroyed, true);

    scrolledPages.length = 0;
    await show({ path: '汇报材料.pptx', position: { page: 2 }, locator: '第2页' });
    assert.ok(document.querySelector('[data-page-evidence="true"]'));
    assert.equal(pageRenders.at(-1).name, '汇报材料.pptx');
    assert.ok(scrolledPages.includes(2));
    await close();
  });

  await check('text reads use the original session and requested line', async () => {
    await show({ path: 'readme.txt', position: { line: 42 }, locator: '第42行' });
    assert.equal(reads.at(-1)[0], 'existing-session');
    assert.equal(reads.at(-1)[2].offset, 42);
    assert.ok(document.querySelector('pre').textContent.includes('first'));
    await close();
  });

  await check('OFD renders page cards via unified buffer-pages and scrolls to original page with notice', async () => {
    scrolledPages.length = 0;
    await show({ path: '批复.ofd', position: { page: 4 }, locator: '第4页' });
    assert.equal(pageRenders.at(-1).name, '批复.ofd');
    assert.ok(scrolledPages.includes(4));
    assert.ok(document.querySelector('[role=dialog]').textContent.includes('OFD原件第4/5页'));
    await close();
  });

  await check('single modal changes evidence and destroys the previous Univer buffer cleanly', async () => {
    const evidence = [
      { path: 'two.xlsx', position: { sheet: '明细表', range: 'C2' }, support: '直接证明事实' },
      { path: 'one.pdf', position: { page: 3 } },
    ];
    await show(evidence);
    assert.ok(document.querySelector('[role=dialog]').textContent.includes('直接证明事实'));
    const oldMount = univerMounts.at(-1);
    await act(async () => {
      const select = document.querySelector('[aria-label="选择证据"]');
      select.value = '1';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.equal(oldMount.destroyed, true);
    assert.ok(document.querySelector('[data-page-evidence="true"]'));
    assert.equal(document.querySelectorAll('[role=dialog]').length, 1);
    await close();
  });

  await check('Escape closes modal and destroys active Univer buffer', async () => {
    await show({ path: 'source.docx' });
    const active = univerMounts.at(-1);
    await act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.equal(active.destroyed, true);
    assert.equal(document.querySelector('[role=dialog]'), null);
  });

  await check('closing a pending OFD page render cancels its signal and ignores late result', async () => {
    let release;
    pageWait = new Promise(r => {
      release = r;
    });
    await show({ path: 'slow.ofd', position: { page: 2 } });
    const pending = pageRenders.at(-1);
    await close();
    assert.equal(pending.signal.aborted, true);
    await act(async () => release());
    assert.equal(document.querySelector('[role=dialog]'), null);
    pageWait = null;
  });

  await check('unavailable original session is visible without starting another session', async () => {
    retainFailure = '原会话读取失败';
    await show({ path: 'missing.pdf' });
    assert.ok(document.querySelector('[role=alert]').textContent.includes(retainFailure));
    await close();
    retainFailure = null;
  });

  await check('native file failures remain visible instead of presenting the quote as original content', async () => {
    readFailure = '资料文件不可读取';
    await show({ path: 'failed.pdf', quote: '这只是引用摘要' });
    assert.ok(document.querySelector('[role=alert]').textContent.includes(readFailure));
    assert.equal(document.querySelector('[data-page-evidence]'), null);
    await close();
    readFailure = null;
  });

  await check('deleted native session falls back cleanly to host evidence-file snapshot endpoint', async () => {
    retainFailure = '原对话已清理';
    bridge.fetchImpl = async url => {
      assert.ok(String(url).includes('/api/audit-desktop/evidence-file?'));
      return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      });
    };
    try {
      await show({ path: '历史结算表.xlsx', position: { sheet: '汇总', range: 'A1:C3' } });
      assert.ok(document.querySelector('[data-univer-evidence="true"]'));
      assert.equal(univerMounts.at(-1).name, '历史结算表.xlsx');
      assert.equal(univerMounts.at(-1).readOnly, true);
      await close();
    } finally {
      delete bridge.fetchImpl;
      retainFailure = null;
    }
  });

  await check('StrictMode effect replay keeps a live Univer buffer until close', async () => {
    await show({ path: 'strict.xlsx', position: { sheet: '明细表' } }, true);
    assert.equal(univerMounts.at(-1).destroyed, false);
    await close();
    assert.equal(univerMounts.at(-1).destroyed, true);
  });
} finally {
  await act(async () => root.unmount());
  dom.window.close();
  for (const [key, value] of saved) {
    if (value) Object.defineProperty(globalThis, key, value);
    else delete globalThis[key];
  }
  console.log(
    JSON.stringify({
      checks,
      failures,
      renderer: 'ReactDOM',
      boundary: 'official Modal + unified @dsh-web/ui/office-buffer contract doubles',
    }),
  );
}
