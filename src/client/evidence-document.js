import {
  mountOfficeBuffer as defaultMountOfficeBuffer,
  renderOfficeBufferPages as defaultRenderOfficeBufferPages,
} from '@dsh-web/ui/office-buffer';
import { isHtmlPayload, readSafeJsonResponse } from './errors.js';
import { evidenceFileApiUrl, isWebSubpathMode, stripSnapshotHashPrefix } from './urls.js';

/**
 * 证据原文预览文档视图（同源复用平台 @dsh-web/ui 与 dsh-univer-office@0.6.2）：
 * - .xlsx / .csv / .tsv / .docx：挂载严格只读（readOnly: true）Univer 缓冲画布，自动定位工作表（sheet）与单元格选区（range）；
 * - .pdf / .ofd / .pptx / .doc / .xls / .ppt：调用公共文档服务渲染免 PDFium 高清可缩放逐页版式图，自动滚动定位引用页码；
 * - 优先或回退经宿主快照直读通道 `/api/audit-desktop/evidence-file` 读取，即使原对话已被清理仍可完整查看原文。
 */
const UNIVER_OFFICE = /\.(?:xlsx|csv|tsv|docx)$/i;
const PAGE_PREVIEW = /\.(?:pdf|ofd|pptx|doc|xls|ppt)$/i;
const IMAGE = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const ZOOM_STEPS = [75, 100, 125, 150, 200];

const describe = error => (error instanceof Error ? error.message : String(error));

const remoteValue = value => {
  if (!value?.ok) throw new Error(value?.error?.message || '原生文件服务未返回有效结果');
  return value.value;
};

const bytesOf = value => {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error('原生文件服务返回的内容不是文件字节');
};

const mimeOf = path => {
  if (/\.svg$/i.test(path)) return 'image/svg+xml';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  const parts = String(path || '').split('.');
  return 'image/' + (parts[parts.length - 1] || 'png').toLowerCase();
};

const baseNameOf = path => {
  const parts = String(path || '').split(/[\\/]/);
  return stripSnapshotHashPrefix(parts[parts.length - 1] || '原件') || '原件';
};

export function resolveEvidencePage(evidence = {}) {
  const posPage = Number(evidence?.position?.page);
  if (Number.isInteger(posPage) && posPage >= 1) return posPage;
  const match = /第\s*([1-9]\d*)\s*页/i.exec(String(evidence?.locator || '').trim());
  return match ? Number(match[1]) : 1;
}

export function createEvidenceDocument(React, { ctx, bridge = {} }) {
  const h = React.createElement;
  const mountBuffer = bridge.mountOfficeBuffer || defaultMountOfficeBuffer;
  const renderPages = bridge.renderOfficeBufferPages || defaultRenderOfficeBufferPages;

  function UniverEvidenceDocument({ source, evidence }) {
    const hostRef = React.useRef(null);
    const [mountError, setMountError] = React.useState('');

    React.useEffect(() => {
      const container = hostRef.current;
      if (!container) return undefined;
      let cancelled = false;
      let activeHandle = null;
      setMountError('');
      void mountBuffer(container, {
        bytes: source.data,
        name: baseNameOf(evidence.path),
        readOnly: true,
        sheet: evidence.position?.sheet || '',
        range: evidence.position?.range || '',
        onError: err => {
          if (!cancelled) setMountError(describe(err));
        },
      })
        .then(handle => {
          if (cancelled || source.signal.aborted) {
            handle?.destroy?.();
            return;
          }
          activeHandle = handle;
        })
        .catch(cause => {
          if (!cancelled && !source.signal.aborted) {
            setMountError(describe(cause));
          }
        });
      return () => {
        cancelled = true;
        activeHandle?.destroy?.();
      };
    }, [source, evidence]);

    if (mountError) {
      return h('p', { role: 'alert', className: 'ad-evidence-status ad-evidence-error' }, '在线文档预览失败：' + mountError);
    }
    return h('section', {
      ref: hostRef,
      className: 'ad-evidence-univer',
      'data-univer-evidence': 'true',
    });
  }

  function PageEvidenceDocument({ source, evidence }) {
    const bundle = source.pageBundle;
    const requestedPage = resolveEvidencePage(evidence);
    const clampedPage = Math.min(Math.max(1, requestedPage), Math.max(1, bundle.pageCount || 1));
    const [zoom, setZoom] = React.useState(100);
    const listRef = React.useRef(null);

    React.useEffect(() => {
      const container = listRef.current;
      if (!container || clampedPage <= 1) return;
      const target = container.querySelector(`[data-page-no="${clampedPage}"]`);
      target?.scrollIntoView?.({ block: 'start', inline: 'nearest' });
    }, [bundle, clampedPage]);

    const pages = Array.isArray(bundle.pages) && bundle.pages.length
      ? bundle.pages
      : Array.from({ length: Math.max(1, bundle.pageCount || 1) }, (_, idx) => ({ page: idx + 1 }));

    return h('section', { className: 'ad-evidence-pages-shell', 'data-page-evidence': 'true' },
      h('div', { className: 'ad-evidence-pages-bar' },
        h('span', null,
          /\.ofd$/i.test(evidence.path)
            ? `OFD原件第${clampedPage}/${bundle.pageCount}页。请核对所示页与引用位置。`
            : `共 ${bundle.pageCount} 页 · 定位第 ${clampedPage} 页`),
        h('div', { className: 'ad-evidence-zoom', role: 'group', 'aria-label': '页面缩放' },
          ...ZOOM_STEPS.map(step =>
            h('button', {
              key: step,
              type: 'button',
              'aria-pressed': zoom === step,
              onClick: () => setZoom(step),
            }, `${step}%`)))),
      h('div', { ref: listRef, className: 'ad-evidence-pages-list' },
        ...pages.map(item => {
          const pageNo = Number(item?.page ?? item) || 1;
          return h('figure', {
            key: pageNo,
            className: 'ad-evidence-page-card' + (pageNo === clampedPage ? ' is-target' : ''),
            'data-page-no': pageNo,
          },
            h('figcaption', null, `第 ${pageNo} / ${bundle.pageCount} 页`),
            h('img', {
              src: bundle.pageImageUrl(pageNo),
              alt: `${baseNameOf(evidence.path)} 第${pageNo}页`,
              loading: Math.abs(pageNo - clampedPage) <= 1 ? 'eager' : 'lazy',
              style: { width: `${zoom}%`, maxWidth: zoom > 100 ? 'none' : '100%' },
            }));
        })));
  }

  async function fetchSnapshotBytes(sessionId, path, signal, fetchImpl) {
    const fn = fetchImpl || globalThis.fetch;
    if (typeof fn !== 'function') throw new Error('当前环境不支持快照原文直读');
    const url = evidenceFileApiUrl({ session: sessionId, path });
    const response = await fn(url, { method: 'GET', credentials: 'same-origin', signal });
    if (!response.ok || isHtmlPayload(response.headers?.get?.('content-type') || '', '')) {
      const parsed = await readSafeJsonResponse(response, '读取证据原文快照失败');
      throw new Error(parsed.message);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async function fetchSnapshotText(sessionId, path, offset, limit, signal, fetchImpl) {
    const fn = fetchImpl || globalThis.fetch;
    if (typeof fn !== 'function') throw new Error('当前环境不支持快照原文直读');
    const url = evidenceFileApiUrl({ session: sessionId, path, mode: 'text', offset: String(offset), limit: String(limit) });
    const response = await fn(url, { method: 'GET', credentials: 'same-origin', signal });
    const parsed = await readSafeJsonResponse(response, '读取证据原文快照失败');
    if (!parsed.ok || !parsed.data) throw new Error(parsed.message);
    return parsed.data;
  }

  async function readEvidenceBytes(sessionId, path, signal, preferSnapshot) {
    if (preferSnapshot) {
      return { data: await fetchSnapshotBytes(sessionId, path, signal, bridge.fetchImpl) };
    }
    if (ctx?.remote?.workspaceFiles?.readBytes) {
      try {
        const value = remoteValue(await ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, signal));
        return { ...value, data: bytesOf(value.data) };
      } catch (nativeErr) {
        if (signal?.aborted) throw nativeErr;
        try {
          return { data: await fetchSnapshotBytes(sessionId, path, signal, bridge.fetchImpl) };
        } catch {
          throw nativeErr;
        }
      }
    }
    return { data: await fetchSnapshotBytes(sessionId, path, signal, bridge.fetchImpl) };
  }

  async function readEvidenceText(sessionId, path, offset, limit, signal, preferSnapshot) {
    if (preferSnapshot) {
      return fetchSnapshotText(sessionId, path, offset, limit, signal, bridge.fetchImpl);
    }
    if (ctx?.remote?.workspaceFiles?.read) {
      try {
        return remoteValue(await ctx.remote.workspaceFiles.read(sessionId, path, { offset, limit }, signal));
      } catch (nativeErr) {
        if (signal?.aborted) throw nativeErr;
        try {
          return await fetchSnapshotText(sessionId, path, offset, limit, signal, bridge.fetchImpl);
        } catch {
          throw nativeErr;
        }
      }
    }
    return fetchSnapshotText(sessionId, path, offset, limit, signal, bridge.fetchImpl);
  }

  return function EvidenceDocument({ evidence, sessionId, directSnapshot = false, retainError = '' }) {
    const [source, setSource] = React.useState(null);
    const [error, setError] = React.useState('');
    const [attempt, setAttempt] = React.useState(0);
    const [offset, setOffset] = React.useState(evidence.position?.line || 1);

    React.useEffect(() => {
      const lifetime = new AbortController();
      let imageUrl;
      setSource(null);
      setError('');
      const preferSnapshot = Boolean(directSnapshot || isWebSubpathMode());
      void (async () => {
        const path = evidence.path;
        if (UNIVER_OFFICE.test(path)) {
          const value = await readEvidenceBytes(sessionId, path, lifetime.signal, preferSnapshot);
          lifetime.signal.throwIfAborted();
          setSource({ ...value, kind: 'univer', data: value.data, signal: lifetime.signal });
          return;
        }
        if (PAGE_PREVIEW.test(path)) {
          const value = await readEvidenceBytes(sessionId, path, lifetime.signal, preferSnapshot);
          lifetime.signal.throwIfAborted();
          const data = value.data;
          const pageBundle = await renderPages(data, { name: baseNameOf(path), signal: lifetime.signal });
          lifetime.signal.throwIfAborted();
          setSource({ ...value, kind: 'pages', data, pageBundle, signal: lifetime.signal });
          return;
        }
        if (IMAGE.test(path)) {
          const value = await readEvidenceBytes(sessionId, path, lifetime.signal, preferSnapshot);
          lifetime.signal.throwIfAborted();
          const data = value.data;
          imageUrl = URL.createObjectURL(new Blob([data], { type: mimeOf(path) }));
          setSource({ ...value, kind: 'image', data, imageUrl, signal: lifetime.signal });
          return;
        }
        const value = await readEvidenceText(sessionId, path, offset, 200, lifetime.signal, preferSnapshot);
        lifetime.signal.throwIfAborted();
        setSource({ ...value, kind: 'text', signal: lifetime.signal });
      })().catch(cause => {
        if (!lifetime.signal.aborted) {
          setError(retainError ? `原会话不可用：${retainError}` : describe(cause));
        }
      });
      return () => {
        lifetime.abort();
        if (imageUrl) URL.revokeObjectURL(imageUrl);
      };
    }, [evidence, sessionId, directSnapshot, retainError, attempt, offset]);

    return h('div', { className: 'ad-evidence-body' },
      error
        ? h('div', { role: 'alert', className: 'ad-evidence-status ad-evidence-error' }, error,
          h('button', { type: 'button', onClick: () => setAttempt(value => value + 1) }, '重试'))
        : !source
          ? h('p', { role: 'status', className: 'ad-evidence-status' }, '正在准备原文…')
          : source.kind === 'univer'
            ? h(UniverEvidenceDocument, { source, evidence })
            : source.kind === 'pages'
              ? h(PageEvidenceDocument, { source, evidence })
              : source.kind === 'image'
                ? h('div', { className: 'ad-evidence-image' }, h('img', { src: source.imageUrl, alt: evidence.path }))
                : h('div', { className: 'ad-evidence-text' },
                  h('p', { className: 'ad-evidence-status' }, '原文第' + source.offset + '行起'),
                  h('pre', null, source.text),
                  h('div', { className: 'ad-evidence-text-pages' },
                    h('button', { type: 'button', disabled: offset <= 1, onClick: () => setOffset(value => Math.max(1, value - 200)) }, '上一段'),
                    h('button', { type: 'button', disabled: source.eof, onClick: () => setOffset(value => value + source.lines) }, '下一段'))));
  };
}
