import { formatBytes } from '@dsh-web/ui/office-buffer';
import { describeError, isHtmlPayload, readSafeJsonResponse } from './errors.js';

export { formatBytes };

export const CHECKLIST_EXTENSIONS = ['.xlsx', '.xls'];
export const MATERIALS_EXTENSIONS = [
  '.zip', '.rar', '.7z', '.tar.gz', '.tgz',
  '.pdf', '.ofd', '.docx', '.doc', '.xlsx', '.xls',
];

const HIDDEN_SEGMENTS = new Set(['.trash', '.Trash', '回收站', '__MACOSX', '.ipynb_checkpoints']);

export function isAllowedLibraryFile(name, mode = 'materials') {
  const low = String(name || '').trim().toLowerCase();
  if (!low) return false;
  const allowed = mode === 'checklist' ? CHECKLIST_EXTENSIONS : MATERIALS_EXTENSIONS;
  return allowed.some(ext => low.endsWith(ext));
}

export function mergeStagedFiles(existing = [], incoming = []) {
  const list = Array.isArray(existing) ? [...existing] : [];
  for (const file of incoming || []) {
    if (!file || !file.name) continue;
    const idx = list.findIndex(item => item?.name === file.name);
    if (idx >= 0) list[idx] = file;
    else list.push(file);
  }
  return list;
}

export function formatLibraryTimestamp(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isHiddenPath(rawPath, name) {
  if (!name || name.startsWith('.') || name === '回收站') return true;
  const parts = String(rawPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.some(seg => seg.startsWith('.') || HIDDEN_SEGMENTS.has(seg));
}

function extractRawArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (payload.root && typeof payload.root === 'object' && Array.isArray(payload.root.children)) {
    if (payload.root.children.length > 0) return payload.root.children;
  }
  for (const key of ['tree', 'items', 'entries', 'nodes', 'children', 'flatFiles', 'files', 'data']) {
    const candidate = payload[key];
    if (Array.isArray(candidate) && candidate.length > 0) return candidate;
    if (candidate && typeof candidate === 'object' && Array.isArray(candidate.children) && candidate.children.length > 0) {
      return candidate.children;
    }
  }
  return [];
}

function sortLibraryNodes(nodes) {
  return [...nodes].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

function resolveUpdatedMs(item) {
  const parsedIso = item.updated_at ? Date.parse(item.updated_at) : 0;
  const isoMs = Number.isFinite(parsedIso) && parsedIso > 0 ? parsedIso : null;
  const raw = Number(item.updated_ms ?? item.mtime ?? isoMs ?? item.updatedAt ?? 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function normalizeNodeList(rawList) {
  const out = [];
  for (const item of rawList || []) {
    if (!item || typeof item !== 'object') continue;
    const rawPath = String(item.path ?? item.relPath ?? item.rel_path ?? item.name ?? '').trim();
    const cleanSegments = rawPath.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean);
    const name = String(item.name || cleanSegments[cleanSegments.length - 1] || '').trim();
    if (!rawPath || isHiddenPath(rawPath, name)) continue;
    const kindText = String(item.type ?? item.kind ?? '').toLowerCase();
    const hasInlineChildren = Array.isArray(item.children);
    const isDir = Boolean(
      item.is_folder === true ||
      item.isDir === true ||
      item.is_dir === true ||
      item.isDirectory === true ||
      kindText === 'dir' ||
      kindText === 'directory' ||
      kindText === 'folder' ||
      hasInlineChildren,
    );
    const size = Number(item.size_bytes ?? item.size ?? item.bytes ?? 0);
    const children = hasInlineChildren ? normalizeNodeList(item.children) : [];
    const selfUpdatedMs = resolveUpdatedMs(item);
    const latestChildMs = children.reduce((max, child) => Math.max(max, child.updatedMs || 0), 0);
    out.push({
      name,
      path: rawPath,
      isDir,
      size: Number.isFinite(size) && size > 0 ? size : 0,
      updatedMs: Math.max(selfUpdatedMs, latestChildMs),
      hasInlineChildren,
      children,
    });
  }
  return sortLibraryNodes(out);
}

function buildHierarchyFromFlatFiles(nodes) {
  const rootMap = new Map();
  const rootFiles = [];
  const ensureFolder = (map, segName, folderPath) => {
    let folder = map.get(segName);
    if (!folder) {
      folder = {
        name: segName,
        path: folderPath,
        isDir: true,
        size: 0,
        updatedMs: 0,
        hasInlineChildren: true,
        _childMap: new Map(),
        _files: [],
      };
      map.set(segName, folder);
    }
    return folder;
  };
  for (const node of nodes) {
    const normalized = node.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length <= 1) {
      rootFiles.push(node);
      continue;
    }
    let currentMap = rootMap;
    let prefix = node.path.startsWith('/') ? '/' : '';
    let parentFolder = null;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      prefix = prefix && prefix !== '/' ? `${prefix}/${seg}` : `${prefix}${seg}`;
      parentFolder = ensureFolder(currentMap, seg, prefix);
      if (node.updatedMs > parentFolder.updatedMs) parentFolder.updatedMs = node.updatedMs;
      currentMap = parentFolder._childMap;
    }
    parentFolder._files.push(node);
  }
  const finalize = (folderMap, files) => {
    const dirs = Array.from(folderMap.values()).map(f => {
      const children = finalize(f._childMap, f._files);
      const latestMs = children.reduce((max, child) => Math.max(max, child.updatedMs || 0), f.updatedMs || 0);
      return {
        name: f.name,
        path: f.path,
        isDir: true,
        size: 0,
        updatedMs: latestMs,
        hasInlineChildren: true,
        children,
      };
    });
    return sortLibraryNodes([...dirs, ...files]);
  };
  return finalize(rootMap, rootFiles);
}

export function normalizeLibraryNodes(payload) {
  const normalized = normalizeNodeList(extractRawArray(payload));
  const hasDir = normalized.some(n => n.isDir);
  const hasNestedSlash = normalized.some(n => {
    const clean = n.path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return clean.includes('/');
  });
  if (!hasDir && hasNestedSlash) {
    return buildHierarchyFromFlatFiles(normalized);
  }
  return normalized;
}

function collectMatchingFiles(nodes, queryLower, mode, acc = []) {
  for (const node of nodes || []) {
    if (node.isDir) {
      if (node.hasInlineChildren && node.children?.length) {
        collectMatchingFiles(node.children, queryLower, mode, acc);
      }
    } else if (isAllowedLibraryFile(node.name, mode)) {
      if (!queryLower || node.name.toLowerCase().includes(queryLower) || node.path.toLowerCase().includes(queryLower)) {
        acc.push(node);
      }
    }
  }
  return acc;
}

function inferFileIconKind(fileName) {
  const low = String(fileName || '').toLowerCase();
  if (/\.xlsx?$/.test(low)) return 'excel';
  if (/\.docx?$/.test(low)) return 'word';
  if (low.endsWith('.pdf')) return 'pdf';
  if (/\.(?:zip|rar|7z|tar\.gz|tgz)$/.test(low)) return 'archive';
  return 'file';
}

function inferMimeType(fileName) {
  const low = String(fileName || '').toLowerCase();
  if (low.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (low.endsWith('.xls')) return 'application/vnd.ms-excel';
  if (low.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (low.endsWith('.doc')) return 'application/msword';
  if (low.endsWith('.pdf')) return 'application/pdf';
  if (low.endsWith('.zip')) return 'application/zip';
  return 'application/octet-stream';
}

export async function fetchLibraryFile(entry, { libraryApiUrl, fetchFn = fetch, getLocation = () => globalThis.location, signal } = {}) {
  const url = libraryApiUrl('download', getLocation()) + '?' + new URLSearchParams({ path: entry.path });
  const response = await fetchFn(url, { method: 'GET', credentials: 'same-origin', ...(signal ? { signal } : {}) });
  const rawMime = response.headers?.get?.('content-type') || '';
  if (!response.ok || isHtmlPayload(rawMime, '')) {
    const parsed = await readSafeJsonResponse(response, `下载资料库文件失败：${entry.name}`);
    throw new Error(parsed.message);
  }
  const buffer = await response.arrayBuffer();
  const mime = rawMime && rawMime !== 'application/octet-stream' ? rawMime : inferMimeType(entry.name);
  return typeof File === 'function'
    ? new File([buffer], entry.name, { type: mime })
    : { name: entry.name, size: buffer.byteLength, type: mime, arrayBuffer: async () => buffer };
}

export function createLibraryPickerModal(React, { Modal, ui, libraryApiUrl, hostApiUrl, fetchFn = fetch, getLocation = () => globalThis.location }) {
  const h = React.createElement;
  const closeGlyph = () => h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round' }));
  const folderGlyph = () => h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('path', { d: 'M2 4.2A1.2 1.2 0 0 1 3.2 3h3.1l1.4 1.5h5.1A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z', stroke: 'currentColor', strokeWidth: '1.3', strokeLinejoin: 'round' }));

  return function LibraryPickerModal({ mode = 'materials', onClose, onSelect }) {
    const isChecklist = mode === 'checklist';
    const [loading, setLoading] = React.useState(true);
    const [downloading, setDownloading] = React.useState(false);
    const [error, setError] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [queryInput, setQueryInput] = React.useState('');
    const queryComposing = React.useRef(false);
    const [rootNodes, setRootNodes] = React.useState([]);
    const [folderStack, setFolderStack] = React.useState([]);
    const [selectedMap, setSelectedMap] = React.useState({});

    React.useEffect(() => {
      const controller = new AbortController();
      let active = true;
      setLoading(true);
      setError('');
      setFolderStack([]);
      setSelectedMap({});
      void (async () => {
        try {
          const response = await fetchFn(libraryApiUrl('tree', getLocation()), {
            method: 'GET',
            credentials: 'same-origin',
            signal: controller.signal,
          });
          const parsed = await readSafeJsonResponse(response, '读取个人资料库失败');
          if (!parsed.ok) {
            throw new Error(parsed.message);
          }
          if (!active) return;
          setRootNodes(normalizeLibraryNodes(parsed.data));
          setLoading(false);
        } catch (cause) {
          if (!active || controller.signal.aborted) return;
          setError(describeError(cause));
          setLoading(false);
        }
      })();
      return () => {
        active = false;
        controller.abort();
      };
    }, [mode]);

    async function openFolder(dirNode) {
      if (loading || downloading) return;
      setQuery('');
      setQueryInput('');
      setError('');
      if (dirNode.hasInlineChildren) {
        setFolderStack(prev => [...prev, { name: dirNode.name, path: dirNode.path, nodes: dirNode.children || [] }]);
        return;
      }
      setLoading(true);
      try {
        const url = libraryApiUrl('tree', getLocation()) + '?' + new URLSearchParams({ path: dirNode.path });
        const response = await fetchFn(url, { method: 'GET', credentials: 'same-origin' });
        const parsed = await readSafeJsonResponse(response, '读取目录失败');
        if (!parsed.ok) throw new Error(parsed.message);
        const children = normalizeLibraryNodes(parsed.data);
        dirNode.children = children;
        dirNode.hasInlineChildren = true;
        setFolderStack(prev => [...prev, { name: dirNode.name, path: dirNode.path, nodes: children }]);
      } catch (cause) {
        setError(describeError(cause));
      } finally {
        setLoading(false);
      }
    }

    function toggleFile(fileNode) {
      if (downloading) return;
      if (isChecklist) {
        setSelectedMap({ [fileNode.path]: fileNode });
        return;
      }
      setSelectedMap(prev => {
        const next = { ...prev };
        if (next[fileNode.path]) delete next[fileNode.path];
        else next[fileNode.path] = fileNode;
        return next;
      });
    }

    const currentNodes = folderStack.length ? folderStack[folderStack.length - 1].nodes : rootNodes;
    const trimmedQuery = query.trim().toLowerCase();
    const visibleEntries = trimmedQuery
      ? collectMatchingFiles(currentNodes, trimmedQuery, mode)
      : currentNodes.filter(entry => entry.isDir || isAllowedLibraryFile(entry.name, mode));
    const currentSelectableFiles = visibleEntries.filter(entry => !entry.isDir);
    const selectedList = Object.values(selectedMap);

    async function confirmEntries(entriesToLoad = selectedList) {
      if (!entriesToLoad.length || loading || downloading) return;
      setDownloading(true);
      setError('');
      try {
        if (typeof hostApiUrl === 'function') {
          const importUrl = hostApiUrl('data', getLocation()) + '?action=import-library';
          const probe = await fetchFn(importUrl, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'import-library',
              dryRun: true,
              paths: entriesToLoad.map(entry => entry.path),
            }),
          });
          const parsedProbe = await readSafeJsonResponse(probe, '校验个人资料库文件路径失败');
          if (parsedProbe.ok && Array.isArray(parsedProbe.data?.files)) {
            const stagedLocal = parsedProbe.data.files.map((item, idx) => {
              const fallback = entriesToLoad[idx];
              const name = String(item?.name || fallback?.name || '');
              const size = Number(item?.bytes ?? fallback?.size ?? 0);
              const libraryPath = String(item?.path || fallback?.path || '');
              return {
                name,
                size: Number.isFinite(size) && size >= 0 ? size : 0,
                type: inferMimeType(name),
                libraryPath,
                source: 'library',
              };
            });
            onSelect(stagedLocal);
            onClose();
            return;
          }
          const fallbackToDownload =
            parsedProbe.status === 404
            || parsedProbe.code === 'UNKNOWN_ACTION'
            || parsedProbe.code === 'LIBRARY_UNAVAILABLE';
          if (!fallbackToDownload) {
            throw new Error(parsedProbe.message);
          }
        }
        const staged = [];
        for (const entry of entriesToLoad) {
          staged.push(await fetchLibraryFile(entry, { libraryApiUrl, fetchFn, getLocation }));
        }
        onSelect(staged);
        onClose();
      } catch (cause) {
        setError(describeError(cause));
        setDownloading(false);
      }
    }

    const titleText = isChecklist
      ? '从个人资料库选择审计事项库'
      : mode === 'supplement'
        ? '从个人资料库选择补充送审资料'
        : '从个人资料库选择送审资料包';
    const formatHint = isChecklist
      ? '支持选用 .xlsx / .xls 表格文件（单选，双击可直接确认）'
      : '支持多选 .zip / .rar / .7z / .tar.gz / .pdf / .ofd / .docx / .xlsx 文件';

    return h(Modal, {
      open: true,
      headless: true,
      title: titleText,
      className: 'ad-library-dialog',
      onClose: () => { if (!downloading) onClose(); },
    },
      h('header', { className: 'ad-library-head' },
        h('div', null,
          h('h2', null, titleText),
          h('p', { className: 'ad-muted' }, formatHint)),
        h('button', {
          type: 'button',
          className: 'ad-icon-btn',
          disabled: downloading,
          'aria-label': '关闭个人资料库选择窗口',
          title: '关闭',
          onClick: onClose,
        }, closeGlyph())),
      h('div', { className: 'ad-library-toolbar' },
        h('div', { className: 'ad-library-crumbs', role: 'navigation', 'aria-label': '个人资料库目录路径' },
          h('button', {
            type: 'button',
            className: 'ad-crumb-btn',
            disabled: !folderStack.length || loading || downloading,
            onClick: () => { setQuery(''); setQueryInput(''); setFolderStack([]); },
          }, '个人资料库'),
          ...folderStack.flatMap((crumb, idx) => [
            h('span', { key: 'sep-' + idx, className: 'ad-muted', 'aria-hidden': true }, '/'),
            h('button', {
              key: 'crumb-' + crumb.path,
              type: 'button',
              className: 'ad-crumb-btn',
              disabled: idx === folderStack.length - 1 || loading || downloading,
              onClick: () => { setQuery(''); setQueryInput(''); setFolderStack(folderStack.slice(0, idx + 1)); },
            }, crumb.name),
          ]),
          folderStack.length
            ? h('button', {
              type: 'button',
              className: 'ad-btn ad-btn-sm',
              disabled: loading || downloading,
              onClick: () => { setQuery(''); setQueryInput(''); setFolderStack(folderStack.slice(0, -1)); },
            }, '返回上一级')
            : null),
        h('div', { className: 'ad-library-search' },
          h('input', {
            type: 'search',
            value: queryInput,
            disabled: loading || downloading,
            placeholder: '按文件名或目录筛选…',
            'aria-label': '搜索个人资料库文件',
            onCompositionStart: () => { queryComposing.current = true; },
            onCompositionEnd: event => {
              queryComposing.current = false;
              const next = event.target.value;
              setQueryInput(next);
              setQuery(next);
            },
            onChange: event => {
              const next = event.target.value;
              setQueryInput(next);
              if (!queryComposing.current && !event.nativeEvent?.isComposing) setQuery(next);
            },
          }),
          !isChecklist && currentSelectableFiles.length > 1
            ? h('button', {
              type: 'button',
              className: 'ad-btn ad-btn-sm',
              disabled: loading || downloading,
              onClick: () => {
                setSelectedMap(prev => {
                  const next = { ...prev };
                  for (const item of currentSelectableFiles) next[item.path] = item;
                  return next;
                });
              },
            }, '全选本页')
            : null)),
      error ? h('p', { role: 'alert', className: 'ad-error' }, error) : null,
      h('div', { className: 'ad-library-list', role: 'listbox', 'aria-multiselectable': !isChecklist || undefined },
        loading
          ? h('p', { role: 'status', className: 'ad-muted ad-library-empty' }, '正在读取个人资料库目录…')
          : !visibleEntries.length
            ? h('p', { className: 'ad-muted ad-library-empty' }, trimmedQuery ? '未找到匹配的可用文件。' : '当前目录下暂无符合格式要求的文件，可切换文件夹或从本地选择。')
            : visibleEntries.map(entry => {
              const selected = Boolean(selectedMap[entry.path]);
              const updatedText = formatLibraryTimestamp(entry.updatedMs);
              const folderMatchCount = entry.isDir && entry.hasInlineChildren
                ? collectMatchingFiles(entry.children, '', mode).length
                : null;
              const metaText = entry.isDir
                ? [
                  folderMatchCount !== null ? `${folderMatchCount} 个可用文件` : '',
                  updatedText,
                  '进入目录',
                ].filter(Boolean).join(' · ')
                : [
                  entry.size > 0 ? formatBytes(entry.size) : '0 B',
                  updatedText,
                  selected ? '已选' : '',
                ].filter(Boolean).join(' · ');
              return h('button', {
                key: entry.path,
                type: 'button',
                role: entry.isDir ? undefined : 'option',
                'aria-label': entry.name,
                'aria-selected': entry.isDir ? undefined : selected,
                className: 'ad-library-row' + (selected ? ' selected' : ''),
                disabled: downloading,
                onClick: () => (entry.isDir ? void openFolder(entry) : toggleFile(entry)),
                onDoubleClick: () => {
                  if (!entry.isDir && isChecklist && !downloading) {
                    setSelectedMap({ [entry.path]: entry });
                    void confirmEntries([entry]);
                  }
                },
              },
                h('span', { className: 'ad-library-row-main' },
                  entry.isDir
                    ? folderGlyph()
                    : ui?.FileTypeIcon
                      ? h(ui.FileTypeIcon, { kind: inferFileIconKind(entry.name), size: 16 })
                      : null,
                  h('strong', null, entry.name),
                  trimmedQuery ? h('small', { className: 'ad-muted' }, entry.path) : null),
                h('span', { className: 'ad-library-row-meta' }, metaText));
            })),
      h('footer', { className: 'ad-library-foot' },
        h('span', { className: 'ad-muted' },
          selectedList.length
            ? `已选 ${selectedList.length} 个文件（${formatBytes(selectedList.reduce((sum, item) => sum + (item.size || 0), 0))}）`
            : '请选择要载入的文件'),
        h('div', { className: 'ad-actions' },
          h('button', { type: 'button', className: 'ad-btn', disabled: downloading, onClick: onClose }, '取消'),
          h('button', {
            type: 'button',
            className: 'ad-btn ad-primary',
            disabled: !selectedList.length || loading || downloading,
            onClick: () => void confirmEntries(selectedList),
          }, downloading ? '正在载入文件…' : selectedList.length > 1 ? `确认选择（${selectedList.length}）` : '确认选择'))));
  };
}
