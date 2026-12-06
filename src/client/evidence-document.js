/** Evidence document lifetime and navigation over official DSH readers and renderers. */
const PDF = /\.pdf$/i;
const OFFICE = /\.(?:docx?|pptx?)$/i;
const EXCEL = /\.(xlsx?|csv|tsv)$/i;
const IMAGE = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const describe = error => error instanceof Error ? error.message : String(error);
const remoteValue = value => {
  if (!value?.ok) throw new Error(value?.error?.message || '原生文件服务未返回有效结果');
  return value.value;
};
const addressOf = (sessionId, path) => 'dsh-resource://file/session/' + encodeURIComponent(sessionId) + '/' + path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').split('/').map(part => encodeURIComponent(part).replace(/%3A/gi, ':')).join('/');
const bytesOf = value => {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error('原生文件服务返回的内容不是文件字节');
};
const mimeOf = path => /\.svg$/i.test(path) ? 'image/svg+xml' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : 'image/' + path.split('.').at(-1).toLowerCase();

/** Preserve parsed workbook values; only choose the referenced sheet and selection. */
export function selectWorkbookEvidence(sheets, position = {}) {
  const selected = position.sheet ? sheets.findIndex(sheet => sheet.name === position.sheet) : 0;
  if (selected < 0) throw new Error('原文中未找到引用的工作表：' + position.sheet);
  let selection;
  if (position.range) {
    const range = /^\$?([A-Z]+)\$?([1-9]\d*)(?::\$?([A-Z]+)\$?([1-9]\d*))?$/i.exec(position.range);
    if (!range) throw new Error('无法定位引用的单元格区域：' + position.range);
    const column = letters => [...letters.toUpperCase()].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
    const firstRow = Number(range[2]) - 1, lastRow = Number(range[4] || range[2]) - 1;
    const firstColumn = column(range[1]), lastColumn = column(range[3] || range[1]);
    selection = { row: [Math.min(firstRow,lastRow),Math.max(firstRow,lastRow)], column: [Math.min(firstColumn,lastColumn),Math.max(firstColumn,lastColumn)], row_focus: firstRow, column_focus: firstColumn };
  }
  return sheets.map((sheet,index) => ({
    ...sheet,
    defaultRowHeight: Number.isFinite(sheet.defaultRowHeight) && sheet.defaultRowHeight > 0 ? sheet.defaultRowHeight : 24,
    defaultColWidth: Number.isFinite(sheet.defaultColWidth) && sheet.defaultColWidth > 0 ? sheet.defaultColWidth : 120,
    row: Math.max(20, Number.isFinite(sheet.row) && sheet.row > 0 ? sheet.row : 1),
    column: Math.max(10, Number.isFinite(sheet.column) && sheet.column > 0 ? sheet.column : 1),
    status: index === selected ? 1 : 0,
    ...(index === selected && selection ? { luckysheet_select_save: [selection] } : {}),
  }));
}

/** Build the audit-owned host; parsing and document drawing stay in official modules. */
export function createEvidenceDocument(React, { ctx, api, renderers }) {
  const h = React.createElement;
  const retainTab = () => {};
  const scrollportRef = () => {};

  function PdfDocument({ source, evidence, sessionId }) {
    const native = source.renderers;
    const translatePdf = React.useCallback((key,parameters = {}) => String(native.pdfLocale?.[key] || key).replace(/\{(\w+)\}/g,(_match,name) => String(parameters[name] ?? '')),[native]);
    const tabId = React.useMemo(() => 'audit-evidence-' + crypto.randomUUID(), []);
    const [view,setView] = React.useState(() => ({ page: evidence.position?.page || 1 }));
    const host = React.useRef(null);
    const tab = React.useMemo(() => ({ id: tabId, signal: source.signal,
      contentId: addressOf(sessionId,evidence.path), navigation: { params: evidence.position || {} },
    }), [tabId,source.signal,sessionId,evidence]);
    const useTabInfo = React.useCallback(() => ({ tab }), [tab]);
    const useStore = selector => selector({ byTab: { [tabId]: view } });
    const actions = React.useMemo(() => ({
      page: (_id,page) => setView(previous => previous.page === page ? previous : { ...previous,page }),
      zoom: (_id,zoom) => setView(previous => ({ ...previous,zoom })),
    }), []);
    React.useEffect(() => {
      const element = host.current, page = evidence.position?.page;
      if (!element || !page || typeof MutationObserver === 'undefined') return;
      const locate = () => {
        const target = element.querySelector('[data-pdf-page="' + page + '"]');
        const surface = target?.querySelector('[data-document-zoom-surface]');
        if (!target || !surface || surface.hidden) return;
        target.scrollIntoView?.({ block: 'start',inline: 'nearest' });observer.disconnect();
      };
      const observer = new MutationObserver(locate);observer.observe(element,{ childList: true,subtree: true,attributes: true,attributeFilter: ['hidden'] });locate();
      return () => observer.disconnect();
    }, [source,evidence.position?.page]);
    return h('div',{ ref: host,className: 'ad-evidence-native-pdf' },h(native.PdfBody,{
      content: { kind: 'bytes',data: source.data },resourceAddress: addressOf(sessionId,evidence.path),
      useTabInfo,useStore,actions,retainTab,scrollportRef,t: translatePdf,
      ZoomViewport: native.ZoomViewport,zoomSurfaceClass: native.zoomSurfaceClass,
      loading: h('p',{ className: 'ad-evidence-status',role: 'status' },'正在渲染 PDF…'),
    }));
  }

  function ExcelDocument({ source,evidence }) {
    const native = source.renderers;
    const [loaded,setLoaded] = React.useState(null), [error,setError] = React.useState('');
    const host = React.useRef(null);
    React.useEffect(() => {
      const controller = new AbortController(), signal = AbortSignal.any([controller.signal,source.signal]);
      setLoaded(null);setError('');
      void native.parseExcel(source.data,source.format,native.excelLimits,signal).then(value => {
        if (!signal.aborted) setLoaded({ ...value,sheets: selectWorkbookEvidence(value.sheets,evidence.position) });
      }).catch(cause => { if (!signal.aborted) setError(describe(cause)); });
      return () => controller.abort();
    }, [source,evidence]);
    React.useEffect(() => {
      if (!loaded || !host.current || typeof ResizeObserver === 'undefined') return;
      const triggerResize = () => window.dispatchEvent(new Event('resize'));
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(triggerResize) : 0;
      const timer = setTimeout(triggerResize, 60);
      const observer = new ResizeObserver(triggerResize);observer.observe(host.current);
      return () => {
        if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        clearTimeout(timer);
        observer.disconnect();
      };
    }, [loaded]);
    if (error) return h('p',{ role: 'alert',className: 'ad-evidence-status ad-evidence-error' },'表格预览失败：'+error);
    if (!loaded) return h('p',{ role: 'status',className: 'ad-evidence-status' },'正在解析原始工作簿…');
    const unsupported = { charts: '图表',images: '图片',shapes: '形状',conditionalFormatting: '条件格式' };
    const notices = loaded.unsupportedFeatures?.map(name => unsupported[name] || name) || [];
    return h('section',{ className: 'ad-evidence-excel','data-audit-excel': true },
      h('style',null,'@scope ([data-audit-excel]) { '+native.fortuneCss+' }'),
      notices.length ? h('p',{ className: 'ad-evidence-status',role: 'note' },'原生表格预览不显示：'+notices.join('、')+'。请结合原件复核。') : null,
      loaded.missingResults ? h('p',{ className: 'ad-evidence-status',role: 'note' },'部分公式没有已保存的结果，预览不重新计算公式。') : null,
      h('div',{ ref: host,className: 'ad-evidence-workbook' },h(native.Workbook,{
        data: loaded.sheets,lang: native.excelLocale?.language || 'zh',allowEdit: false,
        showToolbar: false,showFormulaBar: true,showSheetTabs: true,forceCalculation: false,
        cellContextMenu: ['copy'],headerContextMenu: [],sheetTabContextMenu: [],filterContextMenu: [],
      })));
  }

  return function EvidenceDocument({ evidence,sessionId }) {
    const [source,setSource] = React.useState(null), [error,setError] = React.useState('');
    const [attempt,setAttempt] = React.useState(0), [offset,setOffset] = React.useState(evidence.position?.line || 1);
    React.useEffect(() => {
      const lifetime = new AbortController();let imageUrl;
      setSource(null);setError('');
      void (async () => {
        let path = evidence.path, conversion;
        if (/\.ofd$/i.test(path)) {
          const match = /^(?:OFD\s*)?第\s*([1-9]\d*)\s*页$/i.exec((evidence.locator || '').trim());
          conversion = await api('previewOFD',{ sessionId,path,page: evidence.position?.page || (match ? Number(match[1]) : 1) },lifetime.signal);
          lifetime.signal.throwIfAborted();path = conversion.path;
        }
        if (OFFICE.test(path)) {
          conversion = await api('previewOffice',{ sessionId,path },lifetime.signal);
          lifetime.signal.throwIfAborted();path = conversion.path;
        }
        let value, kind;
        if (PDF.test(path) || IMAGE.test(path) || EXCEL.test(path)) {
          value = remoteValue(await ctx.remote.workspaceFiles.readBytes(sessionId,path,{},lifetime.signal));
          kind = PDF.test(path) ? 'pdf' : EXCEL.test(path) ? 'excel' : 'image';
        } else {
          value = remoteValue(await ctx.remote.workspaceFiles.read(sessionId,path,{ offset,limit: 200 },lifetime.signal));kind = 'text';
        }
        lifetime.signal.throwIfAborted();
        const data = kind === 'text' ? undefined : bytesOf(value.data);
        if (kind === 'image') imageUrl = URL.createObjectURL(new Blob([data],{ type: mimeOf(path) }));
        const native = kind === 'pdf' || kind === 'excel' ? await (typeof renderers.load === 'function' ? renderers.load() : renderers) : undefined;
        lifetime.signal.throwIfAborted();
        setSource({ ...value,kind,data,imageUrl,conversion,renderers: native,signal: lifetime.signal,format: path.split('.').at(-1).toLowerCase() });
      })().catch(cause => { if (!lifetime.signal.aborted) setError(describe(cause)); });
      return () => { lifetime.abort();if (imageUrl) URL.revokeObjectURL(imageUrl); };
    }, [evidence,sessionId,attempt,offset]);
    return h('div',{ className: 'ad-evidence-body' },
      source?.conversion && /\.ofd$/i.test(evidence.path) ? h('p',{ className: 'ad-evidence-status' },`OFD原件第${source.conversion.page}/${source.conversion.pageCount}页。请核对所示页与引用位置。`) : null,
      OFFICE.test(evidence.path) ? h('p',{ className: 'ad-evidence-status' },'Word/PPT使用本地转换PDF预览；转换页码不代表原件页码，请按引用内容核对。') : null,
      error ? h('div',{ role: 'alert',className: 'ad-evidence-status ad-evidence-error' },error,h('button',{ onClick: () => setAttempt(value => value + 1) },'重试')) :
        !source ? h('p',{ role: 'status',className: 'ad-evidence-status' },'正在准备原文…') :
          source.kind === 'pdf' ? h(PdfDocument,{ source,evidence,sessionId }) :
            source.kind === 'excel' ? h(ExcelDocument,{ source,evidence }) :
              source.kind === 'image' ? h('div',{ className: 'ad-evidence-image' },h('img',{ src: source.imageUrl,alt: evidence.path })) :
                h('div',{ className: 'ad-evidence-text' },h('p',{ className: 'ad-evidence-status' },'原文第'+source.offset+'行起'),h('pre',null,source.text),
                  h('div',{ className: 'ad-evidence-text-pages' },h('button',{ disabled: offset <= 1,onClick: () => setOffset(value => Math.max(1,value-200)) },'上一段'),h('button',{ disabled: source.eof,onClick: () => setOffset(value => value+source.lines) },'下一段'))));
  };
}
