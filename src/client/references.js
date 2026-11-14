/** Reference maintenance stays inside the audit page; existing runs retain their snapshots. */
export function createReferencePanel(React, { api, saveFile, onNotice = () => {}, onEditState = () => {}, registerLeaveGuard = () => {} }) {
  const h = React.createElement;
  const empty = kind => kind === 'policy'
    ? { documentNumber: '', name: '', article: '', text: '' }
    : { levels: ['', '', ''], examples: [] };
  const snapshot = (kind, entry) => !entry ? '' : JSON.stringify(kind === 'policy'
    ? [entry.documentNumber || '', entry.name || '', entry.article || '', entry.text || '']
    : [entry.levels, entry.examples]);
  function ReferenceLibrary({kind}) {
    const [query, setQuery] = React.useState('');
    const [page, setPage] = React.useState({ results: [], total: 0, offset: 0, nextOffset: null });
    const [status, setStatus] = React.useState(null);
    const [entry, setEntry] = React.useState(null);
    const [busy, setBusy] = React.useState('');
    const [error, setError] = React.useState('');
    const [searched, setSearched] = React.useState('');
    const ticket = React.useRef(0), active = React.useRef(true), writing = React.useRef(false);
    const original = React.useRef(null), editState = React.useRef({ dirty: false, busy: false });
    const editorRef = React.useRef(null),importRef=React.useRef(null);
    const entryKey = entry ? entry.id || 'new' : null;
    React.useEffect(() => {
      const editor = editorRef.current;
      if (editor && editor.parentElement?.clientWidth > 0 && editor.parentElement.clientWidth <= 680) {
        editor.focus({ preventScroll: true });
        editor.scrollIntoView({ block: 'nearest' });
      }
    }, [entryKey]);
    const dirty = snapshot(kind, entry) !== snapshot(kind, original.current);
    editState.current = { dirty, busy: Boolean(busy) || writing.current };
    function select(value) {
      original.current = value ? structuredClone(value) : null;
      setEntry(value ? structuredClone(value) : null);
    }
    function discard() {
      if (writing.current) return false;
      setEntry(original.current ? structuredClone(original.current) : null);
      editState.current = { dirty: false, busy: false };
      setError('');
      return true;
    }
    function leave(work) {
      if (writing.current) return false;
      if (editState.current.dirty) {
        if (!globalThis.confirm('参考条目有未保存的修改，放弃修改并继续？')) return false;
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
      try {
        const value = await api({ action: 'references', kind: selectedKind, q, offset, limit: 12 });
        if (!active.current || id !== ticket.current) return;
        setPage({ results: value.results || [], total: value.total || 0, offset: value.offset || 0, nextOffset: value.nextOffset ?? null });
        setStatus(value.status || { digest: value.digest });
      } catch (cause) {
        if (active.current && id === ticket.current) setError(cause instanceof Error ? cause.message : String(cause));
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
      catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : String(cause)); }
      finally { writing.current = false; if (active.current) setBusy(''); }
    }
    const digest = status?.digest;
    const version = () => { if (!digest) throw new Error('参考库尚未读取，请稍后重试'); return digest; };
    const edit = (key, value) => setEntry(old => ({ ...old, [key]: value }));
    const field = (label, key, multiline = false) => h('label', { className: 'ad-field', key },
      h('span', null, label), h(multiline ? 'textarea' : 'input', {
        value: entry?.[key] || '', rows: multiline ? 8 : undefined, disabled: Boolean(busy),
        onChange: event => edit(key, event.target.value),
      }));
    async function save() {
      return perform('保存中', async () => {
        const value = await api('referenceUpsert', { kind, entry, digest: version() });
        if (!active.current) return;
        select(value.entry); setStatus(value.status); await load(); if (active.current) onNotice('参考条目已保存；已启动的审计继续使用原参考版本。');
      });
    }
    async function remove() {
      if (!entry?.id || !globalThis.confirm('删除这条参考内容？')) return;
      return perform('删除中', async () => {
        const value = await api('referenceRemove', { kind, id: entry.id, digest: version() });
        if (!active.current) return;
        select(null); setStatus(value.status || value); await load(); if (active.current) onNotice('参考条目已删除。');
      });
    }
    async function importCsv(event) {
      const file = event.target.files?.[0]; event.target.value = '';
      if (!file) return;
      if (!leave(() => {})) return;
      return perform('导入中', async () => {
        const value = await api('referenceImport', { kind, csv: await file.text(), digest: version() });
        if (!active.current) return;
        select(null); setStatus(value.status || value); await load(kind, '', 0); setQuery(''); setSearched('');
        if (active.current) onNotice('参考库CSV已导入；已启动的审计继续使用原参考版本。');
      });
    }
    async function exportCsv() {
      return perform('导出中', async () => {
        const value = await api({ action: 'referenceExport', kind });
        const blob=new Blob(['\uFEFF'+value.csv],{type:'text/csv;charset=utf-8'});
        const saved=await saveFile(blob,kind==='policy'?'政策依据.csv':'问题分类.csv','/api/audit-desktop/data?'+new URLSearchParams({action:'referenceExport',kind}));
        onNotice(saved.status==='saved'?'CSV已导出到：'+saved.path:saved.status==='cancelled'?'已取消导出。':'已提交CSV下载，请查看下载列表。');
      });
    }
    function search(event) { event?.preventDefault(); leave(() => { setError(''); setSearched(query.trim()); select(null); void load(kind, query.trim(), 0); }); }
    const library = status?.[kind];
    const footerError = error || (library?.valid === false ? library.error : '');
    return h('section', { className: 'ad-reference-panel' },
      h('div', { className: 'ad-reference-tools' }, h('form', { className: 'ad-reference-search', onSubmit: search },
        h('input', { value: query, disabled: Boolean(busy), 'aria-label': '搜索参考库', placeholder: kind === 'policy' ? '搜索文号、名称、条号或原文' : '搜索三级分类或示例', onChange: event => setQuery(event.target.value) }),
        h('button', { type: 'submit', disabled: Boolean(busy) }, '搜索')),
      h('div', { className: 'ad-actions ad-reference-toolbar', 'aria-label':'参考库维护' },
        h('button', { type: 'button', disabled: Boolean(busy) || !digest || library?.valid === false, onClick: () => leave(() => select(empty(kind))) }, '新增'),
        h('input', { ref:importRef,type:'file',hidden:true,tabIndex:-1,'aria-label':'导入 CSV',accept:'.csv,text/csv',disabled:Boolean(busy)||!digest,onChange:importCsv }),
        h('button', { type:'button',disabled:Boolean(busy)||!digest,onClick:()=>importRef.current?.click() },'导入 CSV'),
        h('button', { type: 'button', disabled: Boolean(busy) || !digest || library?.valid === false, onClick: exportCsv }, '导出 CSV'))),
      h('div', { className: 'ad-reference-content' + (entry ? ' has-editor' : '') },
        h('div', { className: 'ad-list' }, ...page.results.map(value => h('button', {
          key: value.id, type: 'button', className: 'ad-project' + (value.id === entry?.id ? ' selected' : ''), 'aria-pressed':value.id === entry?.id, disabled: Boolean(busy),
          onClick: () => { if (value.id !== entry?.id) leave(() => select(value)); },
        }, kind === 'policy' ? `${value.name} · ${value.article}` : value.levels.join(' — '))),
        !page.results.length ? h('p', { className: 'ad-muted' }, '暂无匹配条目') : null,
        h('div', { className: 'ad-reference-pager' },
          h('button', { type: 'button', disabled: Boolean(busy) || page.offset === 0, onClick: () => leave(() => { select(null); void load(kind, searched, Math.max(0, page.offset - 12)); }) }, '上一页'),
          h('span', null, page.total ? `${page.offset + 1}–${page.offset + page.results.length} / ${page.total} 条${searched ? '匹配' : ''}` : '0 条'),
          h('button', { type: 'button', disabled: Boolean(busy) || page.nextOffset === null, onClick: () => leave(() => { select(null); void load(kind, searched, page.nextOffset); }) }, '下一页'))),
        entry ? h('div', { className: 'ad-card ad-reference-editor', ref:editorRef, tabIndex:-1, 'aria-label':'编辑参考条目' },
          kind === 'policy' ? h('div', null, field('文号', 'documentNumber'), field('政策名称', 'name'), field('条号', 'article'), field('政策原文', 'text', true))
            : h('div', null,
              ...entry.levels.map((value, i) => h('label', { key: `level-${i}`, className: 'ad-field' }, h('span', null, ['一级分类', '二级分类', '三级分类'][i]), h('input', { value, disabled: Boolean(busy), onChange: event => edit('levels', entry.levels.map((old, index) => index === i ? event.target.value : old)) }))),
              h('p', null, '分类示例'), ...entry.examples.map((value, i) => h('div', { key: `example-${i}`, className: 'ad-field' },
                h('textarea', { value, rows: 3, 'aria-label': `分类示例 ${i + 1}`, disabled: Boolean(busy), onChange: event => edit('examples', entry.examples.map((old, index) => index === i ? event.target.value : old)) }),
                h('button', { type: 'button', disabled: Boolean(busy), onClick: () => edit('examples', entry.examples.filter((_, index) => index !== i)) }, '移除示例'))),
              h('button', { type: 'button', disabled: Boolean(busy), onClick: () => edit('examples', [...entry.examples, '']) }, '添加示例')),
          h('div', { className: 'ad-actions' }, h('button', { type: 'button', className: 'ad-primary', disabled: Boolean(busy) || !digest, onClick: save }, '保存'),
            dirty ? h('span', { className: 'ad-reference-edit-state', role: 'status' }, '未保存修改') : null,
            entry.id ? h('button', { type: 'button', disabled: Boolean(busy), onClick: remove }, '删除') : null))
          : null),
      h('div', { className: footerError ? 'ad-error' : 'ad-muted', role: footerError ? 'alert' : 'status', 'aria-live': 'polite' }, footerError || busy || ''));
  }
  return function ReferencePanel({kind = 'policy'}) {
    // The selected library owns its rows, edit buffer and pending requests.
    return h(ReferenceLibrary, { key: kind, kind });
  };
}
