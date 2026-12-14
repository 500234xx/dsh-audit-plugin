import { formatBytes } from '@dsh-web/ui/office-buffer';
import { createConfirmModal } from './confirm-modal.js';
import { describeError } from './errors.js';
import { safeClone } from './state.js';
import { hostApiUrl } from './urls.js';

/** Reference maintenance stays inside the audit page; existing runs retain their snapshots. */
export function createReferencePanel(React, {
  api,
  sharedRequest,
  saveFile,
  confirmModal: externalConfirmModal,
  Modal,
  onNotice = () => {},
  onEditState = () => {},
  registerLeaveGuard = () => {},
  onSelectChecklist = () => {},
  onSharedRefresh = () => {},
}) {
  const h = React.createElement;
  const InternalConfirmModal = createConfirmModal(React, { Modal });
  const empty = kind => kind === 'policy'
    ? { documentNumber: '', name: '', article: '', text: '' }
    : { levels: ['', '', ''], examples: [] };
  const snapshot = (kind, entry) => !entry ? '' : JSON.stringify(kind === 'policy'
    ? [entry.documentNumber || '', entry.name || '', entry.article || '', entry.text || '']
    : [entry.levels, entry.examples]);

  function ReferenceLibrary({ kind, canManage = true, exportUrl, askConfirm }) {
    const [query, setQuery] = React.useState('');
    const [page, setPage] = React.useState({ results: [], total: 0, offset: 0, nextOffset: null });
    const [status, setStatus] = React.useState(null);
    const [entry, setEntry] = React.useState(null);
    const [busy, setBusy] = React.useState('');
    const [error, setError] = React.useState('');
    const [searched, setSearched] = React.useState('');
    const [phase, setPhase] = React.useState('loading');
    const ticket = React.useRef(0), active = React.useRef(true), writing = React.useRef(false);
    const original = React.useRef(null), editState = React.useRef({ dirty: false, busy: false });
    const editorRef = React.useRef(null), importRef = React.useRef(null);
    const entryKey = entry ? entry.id || 'new' : null;
    React.useEffect(() => {
      const editor = editorRef.current;
      if (editor && editor.parentElement?.clientWidth > 0 && editor.parentElement.clientWidth <= 680) {
        editor.focus({ preventScroll: true });
        editor.scrollIntoView({ block: 'nearest' });
      }
    }, [entryKey]);
    const dirty = Boolean(canManage) && snapshot(kind, entry) !== snapshot(kind, original.current);
    editState.current = { dirty, busy: Boolean(busy) || writing.current };
    function select(value) {
      original.current = value ? safeClone(value) : null;
      setEntry(value ? safeClone(value) : null);
    }
    function discard() {
      if (writing.current) return false;
      setEntry(original.current ? safeClone(original.current) : null);
      editState.current = { dirty: false, busy: false };
      setError('');
      return true;
    }
    async function leave(work) {
      if (writing.current) return false;
      if (editState.current.dirty) {
        const confirmed = await askConfirm({
          title: '放弃未保存的修改？',
          message: '参考条目有未保存的修改，放弃修改并继续？',
          confirmLabel: '放弃修改',
          danger: true,
        });
        if (!confirmed || writing.current || !active.current) return false;
        discard();
      }
      work();
      return true;
    }
    React.useEffect(() => {
      // Parent navigation consults this guard before changing kind or leaving the page.
      // The returned disposer owns parent cleanup; do not emit state during unmount.
      const unregister = registerLeaveGuard({ getState: () => ({ ...editState.current, busy: writing.current || editState.current.busy }), discard });
      return () => { if (typeof unregister === 'function') unregister(); };
    }, []);
    React.useEffect(() => { onEditState({ dirty, busy: Boolean(busy) }); }, [dirty, busy]);
    async function load(selectedKind = kind, q = searched, offset = 0) {
      const id = ++ticket.current;
      setPhase('loading');
      try {
        const value = await api({ action: 'references', kind: selectedKind, q, offset, limit: 12 });
        if (!active.current || id !== ticket.current) return;
        setPage({ results: value.results || [], total: value.total || 0, offset: value.offset || 0, nextOffset: value.nextOffset ?? null });
        setStatus(value.status || { digest: value.digest });
        setPhase('ready');
      } catch (cause) {
        if (active.current && id === ticket.current) {
          setError(describeError(cause));
          setPhase('error');
        }
      }
    }
    React.useEffect(() => {
      active.current = true;
      return () => { active.current = false; ticket.current++; };
    }, []);
    React.useEffect(() => {
      select(null); setQuery(''); setSearched(''); setError(''); setStatus(null);
      setPage({ results: [], total: 0, offset: 0, nextOffset: null });
      void load(kind, '', 0);
    }, [kind]);
    async function perform(label, work) {
      if (writing.current) return;
      writing.current = true; setBusy(label); setError(''); ticket.current++;
      try { await work(); }
      catch (cause) { if (active.current) setError(describeError(cause)); }
      finally { writing.current = false; if (active.current) setBusy(''); }
    }
    const digest = status?.digest;
    const version = () => { if (!digest) throw new Error('参考库尚未读取，请稍后重试'); return digest; };
    const edit = (key, value) => { if (canManage) setEntry(old => ({ ...old, [key]: value })); };
    const field = (label, key, multiline = false) => h('label', { className: 'ad-field', key },
      h('span', null, label), h(multiline ? 'textarea' : 'input', {
        value: entry?.[key] || '', rows: multiline ? 8 : undefined, disabled: Boolean(busy), readOnly: !canManage,
        onChange: event => edit(key, event.target.value),
      }));
    async function save() {
      return perform('保存中', async () => {
        const value = await api('referenceUpsert', { kind, entry, digest: version() });
        if (!active.current) return;
        select(value.entry); setStatus(value.status); await load();
        onSharedRefresh();
        if (active.current) onNotice('参考条目已保存；已启动的审计继续使用原参考版本。');
      });
    }
    async function remove() {
      if (!entry?.id) return;
      const targetId = entry.id;
      const confirmed = await askConfirm({
        title: '删除参考条目？',
        message: '确认删除这条参考内容？已启动的审计任务不受影响。',
        confirmLabel: '删除',
        danger: true,
      });
      if (!confirmed || !active.current) return;
      return perform('删除中', async () => {
        const value = await api('referenceRemove', { kind, id: targetId, digest: version() });
        if (!active.current) return;
        select(null); setStatus(value.status || value); await load();
        onSharedRefresh();
        if (active.current) onNotice('参考条目已删除。');
      });
    }
    async function importCsv(event) {
      const file = event.target.files?.[0]; event.target.value = '';
      if (!file) return;
      if (!(await leave(() => {}))) return;
      return perform('导入中', async () => {
        const value = await api('referenceImport', { kind, csv: await file.text(), digest: version() });
        if (!active.current) return;
        select(null); setStatus(value.status || value); await load(kind, '', 0); setQuery(''); setSearched('');
        onSharedRefresh();
        if (active.current) onNotice('参考库CSV已导入；已启动的审计继续使用原参考版本。');
      });
    }
    async function exportCsv() {
      return perform('导出中', async () => {
        const value = await api({ action: 'referenceExport', kind });
        const blob = new Blob(['\uFEFF' + value.csv], { type: 'text/csv;charset=utf-8' });
        const targetUrl = typeof exportUrl === 'function'
          ? exportUrl(kind)
          : hostApiUrl('data') + '?' + new URLSearchParams({ action: 'referenceExport', kind });
        const saved = await saveFile(blob, kind === 'policy' ? '政策依据.csv' : '问题分类.csv', targetUrl);
        onNotice(saved.status === 'saved' ? 'CSV已导出到：' + saved.path : saved.status === 'cancelled' ? '已取消导出。' : '已提交CSV下载，请查看下载列表。');
      });
    }
    function search(event) { event?.preventDefault(); void leave(() => { setError(''); setSearched(query.trim()); select(null); void load(kind, query.trim(), 0); }); }
    const library = status?.[kind];
    const footerError = error || (library?.valid === false ? library.error : '');
    const emptyLabel = phase === 'loading' ? '正在读取参考库…' : phase === 'ready' ? (searched ? '暂无匹配条目' : '当前还没有条目。') : '';
    const countLabel = phase === 'loading' ? '读取中' : phase !== 'ready' ? '' : page.total
      ? `${page.offset + 1}–${page.offset + page.results.length} / ${page.total} 条${searched ? '匹配' : ''}`
      : searched ? '0 条匹配' : '暂无条目';
    return h('section', { className: 'ad-reference-panel' },
      h('div', { className: 'ad-reference-tools' }, h('form', { className: 'ad-reference-search', onSubmit: search },
        h('input', {
          value: query,
          disabled: Boolean(busy),
          'aria-label': '搜索参考库',
          placeholder: kind === 'policy' ? '搜索文号、名称、条号或原文' : '搜索三级分类或示例',
          onKeyDown: event => { if (event.key === 'Enter' && (event.nativeEvent?.isComposing || event.isComposing)) event.preventDefault(); },
          onChange: event => setQuery(event.target.value),
        }),
        h('button', { type: 'submit', disabled: Boolean(busy) }, '搜索')),
      h('div', { className: 'ad-actions ad-reference-toolbar', 'aria-label': '参考库维护' },
        !canManage ? h('span', { className: 'ad-badge' }, '只读 · 审计管理员统一维护') : null,
        canManage ? h('button', { type: 'button', disabled: Boolean(busy) || !digest || library?.valid === false, onClick: () => void leave(() => select(empty(kind))) }, '新增') : null,
        canManage ? h('input', { ref: importRef, type: 'file', hidden: true, tabIndex: -1, 'aria-label': '导入 CSV', accept: '.csv,text/csv', disabled: Boolean(busy) || !digest, onChange: importCsv }) : null,
        canManage ? h('button', { type: 'button', disabled: Boolean(busy) || !digest, onClick: () => importRef.current?.click() }, '导入 CSV') : null,
        h('button', { type: 'button', disabled: Boolean(busy) || !digest || library?.valid === false, onClick: exportCsv }, '导出 CSV'))),
      h('div', { className: 'ad-reference-content' + (entry ? ' has-editor' : '') },
        h('div', { className: 'ad-list' }, ...page.results.map(value => h('button', {
          key: value.id, type: 'button', className: 'ad-project' + (value.id === entry?.id ? ' selected' : ''), 'aria-pressed': value.id === entry?.id, disabled: Boolean(busy),
          onClick: () => { if (value.id !== entry?.id) void leave(() => select(value)); },
        }, kind === 'policy' ? `${value.name} · ${value.article}` : value.levels.join(' — '))),
        !page.results.length && emptyLabel ? h('p', { className: 'ad-muted', role: 'status' }, emptyLabel) : null,
        h('div', { className: 'ad-reference-pager' },
          h('button', { type: 'button', disabled: Boolean(busy) || page.offset === 0, onClick: () => void leave(() => { select(null); void load(kind, searched, Math.max(0, page.offset - 12)); }) }, '上一页'),
          h('span', null, countLabel),
          h('button', { type: 'button', disabled: Boolean(busy) || page.nextOffset === null, onClick: () => void leave(() => { select(null); void load(kind, searched, page.nextOffset); }) }, '下一页'))),
        entry ? h('div', { className: 'ad-card ad-reference-editor', ref: editorRef, tabIndex: -1, 'aria-label': canManage ? '编辑参考条目' : '查看参考条目' },
          kind === 'policy' ? h('div', null, field('文号', 'documentNumber'), field('政策名称', 'name'), field('条号', 'article'), field('政策原文', 'text', true))
            : h('div', null,
              ...entry.levels.map((value, i) => h('label', { key: `level-${i}`, className: 'ad-field' }, h('span', null, ['一级分类', '二级分类', '三级分类'][i]), h('input', { value, disabled: Boolean(busy), readOnly: !canManage, onChange: event => edit('levels', entry.levels.map((old, index) => index === i ? event.target.value : old)) }))),
              h('p', null, '分类示例'), ...entry.examples.map((value, i) => h('div', { key: `example-${i}`, className: 'ad-field' },
                h('textarea', { value, rows: 3, 'aria-label': `分类示例 ${i + 1}`, disabled: Boolean(busy), readOnly: !canManage, onChange: event => edit('examples', entry.examples.map((old, index) => index === i ? event.target.value : old)) }),
                canManage ? h('button', { type: 'button', disabled: Boolean(busy), onClick: () => edit('examples', entry.examples.filter((_, index) => index !== i)) }, '移除示例') : null)),
              canManage ? h('button', { type: 'button', disabled: Boolean(busy), onClick: () => edit('examples', [...entry.examples, '']) }, '添加示例') : null),
          canManage ? h('div', { className: 'ad-actions' }, h('button', { type: 'button', className: 'ad-primary', disabled: Boolean(busy) || !digest, onClick: save }, '保存'),
            dirty ? h('span', { className: 'ad-reference-edit-state', role: 'status' }, '未保存修改') : null,
            entry.id ? h('button', { type: 'button', className: 'ad-btn ad-danger', disabled: Boolean(busy), onClick: remove }, '删除') : null) : null)
          : null),
      h('div', { className: footerError ? 'ad-error' : 'ad-muted', role: footerError ? 'alert' : 'status', 'aria-live': 'polite' }, footerError || busy || ''));
  }

  function SharedChecklistsPanel({ canManage = false, checklists: initialChecklists = [], askConfirm }) {
    const [items, setItems] = React.useState(initialChecklists);
    const [title, setTitle] = React.useState('');
    const [description, setDescription] = React.useState('');
    const [busy, setBusy] = React.useState('');
    const [error, setError] = React.useState('');
    const uploadRef = React.useRef(null);
    React.useEffect(() => { setItems(initialChecklists); }, [initialChecklists]);
    React.useEffect(() => { onEditState({ dirty: false, busy: Boolean(busy) }); }, [busy]);
    async function run(label, work) {
      if (busy || typeof sharedRequest !== 'function') return;
      setBusy(label); setError('');
      try { await work(); }
      catch (cause) { setError(describeError(cause)); }
      finally { setBusy(''); }
    }
    async function handleUpload(event) {
      const file = event.target.files?.[0]; event.target.value = '';
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const doUpload = async (overwrite = false) => {
        const query = new URLSearchParams({
          fileName: file.name,
          name: title.trim(),
          description: description.trim(),
          ...(overwrite ? { overwrite: 'true' } : {}),
        });
        const value = await sharedRequest('checklists?' + query, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: bytes,
        });
        setItems(value.checklists || []);
        setTitle(''); setDescription('');
        onSharedRefresh();
        onNotice(overwrite ? '同名公共标准事项库已更新覆盖。' : '公共标准事项库已上传，全体审计人员可在发起审计时直接选用。');
      };
      if (busy || typeof sharedRequest !== 'function') return;
      setBusy('正在上传标准事项库'); setError('');
      try {
        await doUpload(false);
      } catch (cause) {
        if (cause?.status === 409) {
          setBusy('');
          const confirmed = await askConfirm({
            title: '覆盖同名公共事项库？',
            message: `${describeError(cause)} 确认覆盖原模板？已启动的审计任务不受影响。`,
            confirmLabel: '确认覆盖',
            danger: true,
          });
          if (!confirmed) return;
          setBusy('正在覆盖标准事项库');
          try { await doUpload(true); }
          catch (retryCause) { setError(describeError(retryCause)); }
          finally { setBusy(''); }
          return;
        }
        setError(describeError(cause));
      } finally {
        setBusy('');
      }
    }
    async function handleUse(item) {
      await run('正在读取标准事项库', async () => {
        const { bytes, mediaType } = await sharedRequest('checklists/' + encodeURIComponent(item.id) + '/bytes', { raw: true });
        const file = new File([bytes], item.fileName, { type: mediaType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        onSelectChecklist(file, item.id);
      });
    }
    async function handleDownload(item) {
      await run('正在下载标准事项库', async () => {
        const { bytes, mediaType, url } = await sharedRequest('checklists/' + encodeURIComponent(item.id) + '/bytes', { raw: true });
        const saved = await saveFile(new Blob([bytes], { type: mediaType }), item.fileName, url);
        onNotice(saved.status === 'saved' ? '事项库模板已导出到：' + saved.path : saved.status === 'cancelled' ? '已取消下载。' : '已提交事项库模板下载。');
      });
    }
    async function handleDelete(item) {
      const confirmed = await askConfirm({
        title: '删除公共事项库？',
        message: `确认删除公共事项库「${item.name}」？已启动的审计任务不受影响。`,
        confirmLabel: '删除',
        danger: true,
      });
      if (!confirmed) return;
      await run('正在删除标准事项库', async () => {
        const value = await sharedRequest('checklists/' + encodeURIComponent(item.id), { method: 'DELETE' });
        setItems(value.checklists || []);
        onSharedRefresh();
        onNotice('公共标准事项库已删除。');
      });
    }
    return h('section', { className: 'ad-reference-panel' },
      h('div', { className: 'ad-reference-tools' },
        h('span', { className: 'ad-badge' }, canManage ? '可维护 · 上传后全员发起审计可直接选用' : '只读 · 审计管理员维护公共标准事项库')),
      canManage ? h('div', { className: 'ad-card ad-upload-card' },
        h('div', { className: 'ad-start-fields ad-checklist-meta' },
          h('label', { className: 'ad-field' }, h('span', null, '模板名称（选填）'),
            h('input', { value: title, disabled: Boolean(busy), placeholder: '默认使用 Excel 文件名', onChange: event => setTitle(event.target.value) })),
          h('label', { className: 'ad-field' }, h('span', null, '适用范围说明（选填）'),
            h('input', { value: description, disabled: Boolean(busy), placeholder: '例如：物资采购专项审计通用事项表', onChange: event => setDescription(event.target.value) }))),
        h('div', { className: 'ad-actions' },
          h('input', { ref: uploadRef, type: 'file', hidden: true, tabIndex: -1, accept: '.xlsx,.xls', 'aria-label': '上传标准事项库 Excel', disabled: Boolean(busy), onChange: handleUpload }),
          h('button', { type: 'button', className: 'ad-primary', disabled: Boolean(busy), onClick: () => uploadRef.current?.click() }, '上传标准事项库'))) : null,
      items.length ? h('div', { className: 'ad-checklist-list' }, ...items.map(item => h('article', { key: item.id, className: 'ad-card ad-checklist-card' },
        h('div', { className: 'ad-checklist-info' },
          h('strong', null, item.name),
          h('small', { className: 'ad-muted' }, `${item.fileName} · ${formatBytes(item.bytes)} · 维护人 ${item.updatedBy || '系统'}`),
          item.description ? h('p', { className: 'ad-muted' }, item.description) : null),
        h('div', { className: 'ad-actions' },
          h('button', { type: 'button', className: 'ad-primary', disabled: Boolean(busy), onClick: () => handleUse(item) }, '用于发起审计'),
          h('button', { type: 'button', disabled: Boolean(busy), onClick: () => handleDownload(item) }, '下载模板'),
          canManage ? h('button', { type: 'button', className: 'ad-btn ad-danger', disabled: Boolean(busy), onClick: () => handleDelete(item) }, '删除') : null))))
        : h('p', { className: 'ad-muted' }, canManage ? '尚未上传公共标准事项库，点击「上传标准事项库」添加 XLSX 或 XLS 模板。' : '当前暂无公共标准事项库模板，发起审计时可直接上传本地 Excel。'),
      h('div', { className: error ? 'ad-error' : 'ad-muted', role: error ? 'alert' : 'status', 'aria-live': 'polite' }, error || busy || ''));
  }

  function SharedAdminsPanel() {
    const [savedAdmins, setSavedAdmins] = React.useState([]);
    const [selected, setSelected] = React.useState([]);
    const [canAssign, setCanAssign] = React.useState(false);
    const [directory, setDirectory] = React.useState([]);
    const [filter, setFilter] = React.useState('');
    const [filterInput, setFilterInput] = React.useState('');
    const [manualAccount, setManualAccount] = React.useState('');
    const [busy, setBusy] = React.useState('');
    const [error, setError] = React.useState('');
    const filterComposing = React.useRef(false);
    const inspectActive = Boolean(globalThis.__dshInspectContext?.active);
    const effectiveCanAssign = canAssign && !inspectActive;
    const dirty = effectiveCanAssign && JSON.stringify(selected) !== JSON.stringify(savedAdmins);
    const editState = React.useRef({ dirty: false, busy: false });
    editState.current = { dirty, busy: Boolean(busy) };
    React.useEffect(() => { onEditState({ dirty, busy: Boolean(busy) }); }, [dirty, busy]);
    React.useEffect(() => {
      const unregister = registerLeaveGuard({
        getState: () => editState.current,
        discard: () => { if (editState.current.busy) return false; setSelected(savedAdmins); setError(''); return true; },
      });
      return () => { if (typeof unregister === 'function') unregister(); };
    }, [savedAdmins]);
    React.useEffect(() => {
      if (typeof sharedRequest !== 'function') return;
      let active = true;
      setBusy('正在读取管理员配置');
      void sharedRequest('admins').then(value => {
        if (!active) return;
        const list = [...(value.admins || [])].sort();
        setSavedAdmins(list); setSelected(list);
        setCanAssign(Boolean(value.canAssign));
        setDirectory(value.directory || []);
      }).catch(cause => {
        if (active) setError(describeError(cause));
      }).finally(() => { if (active) setBusy(''); });
      return () => { active = false; };
    }, []);
    const byUsername = new Map(directory.map(item => [item.username, item]));
    const toggle = username => {
      if (!effectiveCanAssign) return;
      const clean = String(username || '').trim();
      if (!clean) return;
      setSelected(prev => prev.includes(clean) ? prev.filter(u => u !== clean) : [...prev, clean].sort());
    };
    const addManual = event => {
      event?.preventDefault();
      const clean = manualAccount.trim();
      if (!clean) return;
      toggle(clean);
      setManualAccount('');
    };
    async function saveAdmins() {
      if (!effectiveCanAssign || busy || typeof sharedRequest !== 'function') return;
      setBusy('正在保存管理员配置'); setError('');
      try {
        const value = await sharedRequest('admins', { method: 'PUT', body: { usernames: selected } });
        const next = [...(value.admins || [])].sort();
        setSavedAdmins(next); setSelected(next);
        onSharedRefresh();
        onNotice('审计管理员名单已保存。');
      } catch (cause) {
        setError(describeError(cause));
      } finally {
        setBusy('');
      }
    }
    const keyword = filter.trim().toLowerCase();
    const allMatches = directory.filter(item => !keyword
      || String(item.username || '').toLowerCase().includes(keyword)
      || String(item.realName || '').toLowerCase().includes(keyword)
      || String(item.deptPath || '').toLowerCase().includes(keyword));
    const candidates = allMatches.slice(0, 20);
    return h('section', { className: 'ad-reference-panel' },
      h('div', { className: 'ad-reference-tools' },
        h('span', { className: 'ad-badge' }, effectiveCanAssign ? '平台管理员 · 可指派审计场景管理员' : '审计管理员 · 名单由平台管理员指派'),
        effectiveCanAssign ? h('div', { className: 'ad-actions' },
          dirty ? h('span', { className: 'ad-reference-edit-state', role: 'status' }, '未保存修改') : null,
          h('button', { type: 'button', className: 'ad-primary', disabled: Boolean(busy) || !dirty, onClick: saveAdmins }, '保存管理员配置')) : null),
      h('div', { className: 'ad-card ad-admin-section' },
        h('h2', null, `当前审计管理员（${selected.length}）`),
        selected.length ? h('div', { className: 'ad-checklist-list' }, ...selected.map(username => {
          const info = byUsername.get(username);
          const label = info?.realName && info.realName !== username ? `${info.realName}（${username}）` : username;
          return h('div', { key: username, className: 'ad-admin-row' },
            h('div', null, h('strong', null, label), info?.deptPath ? h('small', { className: 'ad-muted' }, ' · ' + info.deptPath) : null),
            effectiveCanAssign ? h('button', { type: 'button', disabled: Boolean(busy), onClick: () => toggle(username) }, '移除') : null);
        })) : h('p', { className: 'ad-muted' }, '当前尚未指派专职审计管理员（默认仅平台管理员可维护公共审计素材）。')),
      effectiveCanAssign ? h('div', { className: 'ad-card ad-admin-section' },
        h('h2', null, '添加审计管理员'),
        h('div', { className: 'ad-start-fields' },
          h('label', { className: 'ad-field' }, h('span', null, '筛选平台通讯录'),
            h('input', {
              value: filterInput,
              disabled: Boolean(busy),
              placeholder: '按姓名、账号或部门搜索',
              onCompositionStart: () => { filterComposing.current = true; },
              onCompositionEnd: event => {
                filterComposing.current = false;
                const next = event.target.value;
                setFilterInput(next);
                setFilter(next);
              },
              onChange: event => {
                const next = event.target.value;
                setFilterInput(next);
                if (!filterComposing.current && !event.nativeEvent?.isComposing) setFilter(next);
              },
            })),
          h('form', { className: 'ad-field', onSubmit: addManual }, h('span', null, '按账号直接添加'),
            h('div', { className: 'ad-reference-search' },
              h('input', { value: manualAccount, disabled: Boolean(busy), placeholder: '输入平台账号用户名', onChange: event => setManualAccount(event.target.value) }),
              h('button', { type: 'submit', disabled: Boolean(busy) || !manualAccount.trim() }, '添加')))),
        allMatches.length > 20 ? h('p', { className: 'ad-muted' }, `已显示前 20 / 共 ${allMatches.length} 名匹配人员，请输入姓名、账号或部门进一步筛选。`) : null,
        candidates.length ? h('div', { className: 'ad-checklist-list' }, ...candidates.map(item => {
          const activeAdmin = selected.includes(item.username);
          const itemLabel = item.realName && item.realName !== item.username ? `${item.realName}（${item.username}）` : item.username;
          return h('div', { key: item.username, className: 'ad-admin-row' },
            h('div', null, h('strong', null, itemLabel), item.deptPath ? h('small', { className: 'ad-muted' }, ' · ' + item.deptPath) : null),
            h('button', { type: 'button', className: activeAdmin ? 'ad-primary' : undefined, disabled: Boolean(busy), onClick: () => toggle(item.username) }, activeAdmin ? '已授权' : '设为审计管理员'));
        })) : directory.length ? h('p', { className: 'ad-muted' }, '通讯录中无匹配账号，可直接输入用户名添加。') : null) : null,
      h('div', { className: error ? 'ad-error' : 'ad-muted', role: error ? 'alert' : 'status', 'aria-live': 'polite' }, error || busy || ''));
  }

  return function ReferencePanel({ kind = 'policy', canManage = true, checklists = [], exportUrl }) {
    const [localDialog, setLocalDialog] = React.useState(null);
    const localResolver = React.useRef(null);
    const settleLocal = React.useCallback(value => {
      const resolve = localResolver.current;
      localResolver.current = null;
      setLocalDialog(null);
      if (resolve) resolve(Boolean(value));
    }, []);
    React.useEffect(() => () => {
      if (localResolver.current) {
        const resolve = localResolver.current;
        localResolver.current = null;
        resolve(false);
      }
    }, []);
    const askConfirm = React.useCallback(dialog => {
      if (typeof externalConfirmModal === 'function') return externalConfirmModal(dialog);
      if (localResolver.current) settleLocal(false);
      return new Promise(resolve => {
        localResolver.current = resolve;
        setLocalDialog(dialog);
      });
    }, [settleLocal]);

    const effectiveCanManage = Boolean(canManage) && !globalThis.__dshInspectContext?.active;
    const content = kind === 'checklists'
      ? h(SharedChecklistsPanel, { key: 'checklists', canManage: effectiveCanManage, checklists, askConfirm })
      : kind === 'admins'
        ? h(SharedAdminsPanel, { key: 'admins' })
        : h(ReferenceLibrary, { key: kind, kind, canManage: effectiveCanManage, exportUrl, askConfirm });
    return h(React.Fragment, null,
      content,
      localDialog ? h(InternalConfirmModal, { dialog: localDialog, onClose: () => settleLocal(false), onConfirm: () => settleLocal(true) }) : null);
  };
}
