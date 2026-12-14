/** Uploaded rows own item identity; frozen checkpoints own requirement/evidence correspondence. */
const verified = evidence => Boolean(evidence?.path && evidence.receiptId && ['text', 'visual'].includes(evidence.origin)
  && evidence.support?.trim() && (evidence.quote?.trim() || evidence.observation?.trim()));
export function verifiedItemEvidence(record) {
  const seen = new Set();
  return [...(record?.evidence || []), ...(record?.findings || []).flatMap(f => f.evidence || [])].filter(e => {
    if (!verified(e)) return false;
    const key = JSON.stringify([e.path, e.position, e.quote, e.observation, e.support]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
const pointLabels = { supported: '有支持证据', contradicted: '发现反证', missing: '证据不足', blocked: '读取受阻', pending: '待核查' };
const filterLabels = [
  ['all', '全部'],
  ['issue', '发现问题'],
  ['insufficient', '证据不足'],
  ['blocked', '读取受阻'],
  ['no_issue', '未发现异常'],
  ['pending', '待核查'],
];
const PROCESS_PAGE_SIZE = 20;
const redundantField = field => /^(序号|编号|事项编号|事项序号)$/.test(field.label.replace(/[\s：:]/gu, ''));
const normalizedText = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
/** Hide an original field only when its exact source and complete contents are represented below. */
function representedRequirement(field, points, sheetName) {
  if (!field.sourceRef || !normalizedText(field.value)) return false;
  const fragments = points.filter(point => point.source?.field === field.label && point.source?.ref === `${sheetName}!${field.sourceRef}`)
    .map(point => point.source.fragment);
  return fragments.length > 0 && normalizedText(fragments.join('\n')) === normalizedText(field.value);
}

function classifyItemRow(row, record, points, checks) {
  const findings = Array.isArray(record?.findings) ? record.findings : [];
  const isInsufficient = f => f?.kind === 'insufficient' || f?.status === 'insufficient_evidence';
  const hasConfirmedFinding = findings.some(f => f && !isInsufficient(f));
  const hasInsufficientFinding = findings.some(f => f && isInsufficient(f));
  const statuses = points.map(p => checks.get(p.id)?.status || 'pending');
  if (record?.outcome === 'issue' || hasConfirmedFinding || statuses.includes('contradicted')) {
    return { category: 'issue', tone: 'ad-tone-danger' };
  }
  if (statuses.includes('blocked')) {
    return { category: 'blocked', tone: 'ad-tone-warning' };
  }
  if (record?.outcome === 'insufficient' || hasInsufficientFinding || statuses.includes('missing')) {
    return { category: 'insufficient', tone: 'ad-tone-warning' };
  }
  if ((points.length > 0 && statuses.every(s => s === 'supported')) || (!points.length && record?.outcome === 'no_issue')) {
    return { category: 'no_issue', tone: 'ad-tone-success' };
  }
  return { category: 'pending', tone: 'ad-tone-neutral' };
}

export function createAuditProcess(React, { FileTypeIcon, IconChevronRightOutlineRegular }, fileName) {
  const h = React.createElement;
  function ProcessSearchInput({ value, disabled, onChange }) {
    const [draft, setDraft] = React.useState(value || '');
    const composing = React.useRef(false);
    React.useEffect(() => {
      if (!composing.current) setDraft(value || '');
    }, [value]);
    return h('input', {
      type: 'search',
      className: 'ad-process-search',
      value: draft,
      disabled,
      placeholder: '按事项名称、序号或要求筛选…',
      'aria-label': '筛选审计事项',
      onCompositionStart: () => { composing.current = true; },
      onCompositionEnd: event => {
        composing.current = false;
        const next = event.target.value;
        setDraft(next);
        onChange(next);
      },
      onChange: event => {
        const next = event.target.value;
        setDraft(next);
        if (!composing.current && !event.nativeEvent?.isComposing) onChange(next);
      },
    });
  }
  function findingsView(findings) {
    if (!Array.isArray(findings) || !findings.length) return null;
    return h('div', { className: 'ad-findings', 'aria-label': '发现问题与待补事项' },
      ...findings.map((finding, idx) => {
        const insufficient = finding?.kind === 'insufficient' || finding?.status === 'insufficient_evidence';
        const classLevels = Array.isArray(finding?.classification) ? finding.classification.filter(Boolean) : [];
        const policies = Array.isArray(finding?.policies) ? finding.policies.filter(Boolean) : [];
        const missingList = Array.isArray(finding?.missingEvidence)
          ? finding.missingEvidence.map(v => String(v || '').trim()).filter(Boolean)
          : (typeof finding?.missingEvidence === 'string' && finding.missingEvidence.trim() ? [finding.missingEvidence.trim()] : []);
        return h('article', { key: finding?.id || idx, className: 'ad-finding-card ' + (insufficient ? 'ad-finding-warn' : 'ad-finding-issue') },
          h('div', { className: 'ad-finding-head' },
            h('span', { className: 'ad-finding-badge ' + (insufficient ? 'ad-tone-warning' : 'ad-tone-danger') }, insufficient ? '证据不足待核' : '已确认问题'),
            finding?.summary ? h('strong', null, finding.summary) : null),
          finding?.body ? h('p', { className: 'ad-finding-body' }, finding.body) : null,
          classLevels.length ? h('p', { className: 'ad-finding-meta' }, h('span', null, '定性分类：'), classLevels.join(' — ')) : null,
          policies.length ? h('p', { className: 'ad-finding-meta' }, h('span', null, '法规依据：'),
            policies.map(p => [p.name, p.documentNumber ? `（${p.documentNumber}）` : '', p.article].filter(Boolean).join('')).join('；')) : null,
          missingList.length ? h('p', { className: 'ad-finding-meta ad-gap' }, h('span', null, '待补资料：'), missingList.join('；')) : null,
          finding?.suggestion ? h('p', { className: 'ad-finding-meta' }, h('span', null, '审计建议：'), finding.suggestion) : null);
      }));
  }
  function checkpointView(point, check, record, itemTitle, onEvidence, busy) {
    const status = pointLabels[check?.status] ? check.status : 'pending';
    const links = (check?.evidenceLinks || []).flatMap(link => {
      const evidence = record?.evidence?.[link.evidenceIndex];
      return verified(evidence) && ['support', 'contradict'].includes(link.relation) ? [{ ...link, evidence }] : [];
    });
    const pointRelation = status === 'supported' ? 'support' : status === 'contradicted' ? 'contradict' : null;
    const showRelations = links.some(link => link.relation !== pointRelation);
    function note(text, className, scope) {
      return h('tr', null, h('td', { colSpan: 2, className: 'ad-checkpoint-analysis' },
        h('p', { className }, text, scope ? h('span', { className: 'ad-muted' }, '（本次核查范围：' + scope + '）') : null)));
    }
    return h('tbody', { key: point.id, className: 'ad-checkpoint', 'aria-label': point.requirement },
      h('tr', null, h('th', { colSpan: 2, scope: 'rowgroup', className: 'ad-checkpoint-requirement' },
        h('div', null, h('h3', { title: [point.source?.field, point.source?.ref].filter(Boolean).join(' · ') }, point.requirement),
          h('span', { className: 'ad-checkpoint-status ad-checkpoint-' + status }, pointLabels[status])))),
      ...links.map((link, index) => {
        const source = [fileName(link.evidence.path), link.evidence.locator].filter(Boolean).join(' · ');
        return h('tr', { key: index, className: 'ad-checkpoint-citation' },
          h('td', { className: 'ad-checkpoint-analysis' }, h('p', null,
            showRelations ? h('span', { className: 'ad-evidence-relation ad-evidence-' + link.relation }, link.relation === 'contradict' ? '反证' : '支持') : null,
            link.reason?.trim() ? link.reason : link.evidence.support)),
          h('td', { className: 'ad-citation-source' }, h('button', { type: 'button', className: 'ad-btn', title: source, 'aria-label': '查看原文：' + source, disabled: busy,
            onClick: () => onEvidence({ itemTitle, checkpointTitle: point.requirement, evidence: [link.evidence], relation: link.relation, reason: link.reason }) }, h(FileTypeIcon,{path:link.evidence.path,size:16}), '查看原文')));
      }),
      status === 'missing' || status === 'blocked' ? note(check?.gap || (status === 'blocked' ? '相关资料读取受阻，尚不能核实此要求。' : '缺口说明尚待补充，不能确认此要求已满足。'), status === 'blocked' ? 'ad-error' : 'ad-gap', check?.checkedScope) : null,
      status === 'pending' ? note('尚未完成此项要求的核查。', 'ad-muted') : null,
      ['supported', 'contradicted'].includes(status) && !links.length ? note('对应引用待核对，当前不能展示已验证的原文。', 'ad-warning') : null);
  }
  return function AuditProcess({
    checklist,
    result,
    onEvidence,
    onFollowUpItem,
    filter = 'all',
    query = '',
    page = 0,
    onFilterChange,
    onQueryChange,
    onPageChange,
    helpTip = null,
    busy,
    pending = 'empty',
  }) {
    const records = new Map((result?.records || []).map(record => [record.itemId, record]));
    const items = new Map((result?.items || []).map(item => [item.id, item]));
    const total = (checklist?.sheets || []).reduce((count, sheet) => count + sheet.rows.length, 0);
    const unidentified = checklist?.sheets?.some(sheet => sheet.headerRow === null);
    if (!checklist) {
      const message = pending === 'loading' ? '正在读取审计过程…' : pending === 'error' ? '' : '等待读取上传的事项库 Excel。';
      return h('section', { className: 'ad-process' }, message ? h('p', { role: 'status', className: 'ad-muted' }, message) : null);
    }
    const counts = { all: 0, issue: 0, insufficient: 0, blocked: 0, no_issue: 0, pending: 0 };
    const normalizedQuery = String(query || '').trim().toLowerCase();
    const preparedSheets = checklist.sheets.map(sheet => {
      const rows = [];
      for (const row of sheet.rows) {
        const record = row.itemId ? records.get(row.itemId) : null;
        const points = items.get(row.itemId)?.checkpoints || [];
        const checks = new Map((record?.checks || []).map(check => [check.checkpointId, check]));
        const { category, tone } = classifyItemRow(row, record, points, checks);
        counts.all += 1;
        counts[category] += 1;
        if (filter !== 'all' && category !== filter) continue;
        if (normalizedQuery) {
          const hay = [
            row.sequence,
            row.title,
            ...row.fields.map(f => f.value),
            ...points.map(p => p.requirement),
          ].filter(Boolean).join('\n').toLowerCase();
          if (!hay.includes(normalizedQuery)) continue;
        }
        rows.push({ row, record, points, checks, category, tone });
      }
      return { sheet, rows };
    });
    const matchedTotal = preparedSheets.reduce((sum, entry) => sum + entry.rows.length, 0);
    const canPaginate = typeof onPageChange === 'function' && matchedTotal > PROCESS_PAGE_SIZE;
    const totalPages = canPaginate ? Math.max(1, Math.ceil(matchedTotal / PROCESS_PAGE_SIZE)) : 1;
    const safePage = canPaginate ? Math.min(Math.max(0, Number(page) || 0), totalPages - 1) : 0;
    const sliceStart = safePage * PROCESS_PAGE_SIZE;
    const sliceEnd = canPaginate ? sliceStart + PROCESS_PAGE_SIZE : Number.POSITIVE_INFINITY;
    let cursor = 0;
    const pagedSheets = preparedSheets.map(({ sheet, rows }) => {
      const visible = [];
      for (const item of rows) {
        if (cursor >= sliceStart && cursor < sliceEnd) visible.push({ ...item, globalIndex: cursor });
        cursor += 1;
      }
      return { sheet, rows: visible };
    });
    const inspectActive = Boolean(globalThis.__dshInspectContext?.active);
    const showFilters = typeof onFilterChange === 'function' && total > 1;
    const showSearch = typeof onQueryChange === 'function' && (total >= 6 || Boolean(query));
    return h('section', { className: 'ad-process', 'aria-label': '上传事项库明细' },
      h('div', { className: 'ad-process-head' },
        h('div', { className: 'ad-process-source' },
          h(FileTypeIcon, { kind: 'excel', size: 22 }),
          h('strong', null, checklist.name),
          h('span', { className: 'ad-muted' }, `${total} ${unidentified ? '行原表明细 · 事项范围待核对' : '个事项'}`),
          helpTip),
        showFilters || showSearch ? h('div', { className: 'ad-process-controls' },
          showFilters ? h('div', { className: 'ad-filter-pills', role: 'group', 'aria-label': '按核查状态筛选' },
            ...filterLabels
              .filter(([key]) => key === 'all' || filter === key || counts[key] > 0)
              .map(([key, labelText]) => h('button', {
                key,
                type: 'button',
                className: 'ad-filter-pill' + (filter === key ? ' active' : ''),
                'aria-pressed': filter === key,
                disabled: busy,
                onClick: () => onFilterChange(key),
              }, `${labelText} ${counts[key]}`))) : null,
          showSearch ? h(ProcessSearchInput, { value: query, disabled: busy, onChange: onQueryChange }) : null) : null),
      matchedTotal === 0 && (filter !== 'all' || normalizedQuery)
        ? h('p', { role: 'status', className: 'ad-muted' }, '当前筛选条件下没有匹配的审计事项。')
        : null,
      ...pagedSheets.map(({ sheet, rows }) => {
        if (!rows.length && !sheet.note && (filter !== 'all' || normalizedQuery || canPaginate)) return null;
        return h('section', { key: sheet.name, className: 'ad-process-sheet' },
          checklist.sheets.length > 1 ? h('h2', null, sheet.name) : null,
          sheet.note ? h('p', { className: 'ad-warning', role: 'status' }, sheet.note) : null,
          ...rows.map(({ row, record, points, checks, category, tone, globalIndex }) => {
            const evidence = verifiedItemEvidence(record);
            const status = points.length ? `已核查 ${points.filter(point => ['supported', 'contradicted', 'missing'].includes(checks.get(point.id)?.status)).length}/${points.length} 点`
              : record ? ({ no_issue: '已核查', issue: '已形成问题', insufficient: '待补充' })[record.outcome] || '已核查' : row.itemId ? '待核查' : '待登记';
            const fields = row.fields.filter(field => !redundantField(field) && !representedRequirement(field, points, sheet.name));
            return h('details', { key: row.key, className: 'ad-process-item', open: globalIndex === sliceStart },
              h('summary', { className: 'ad-process-item-heading' },
                h(IconChevronRightOutlineRegular, { size: 15, className: 'ad-disclosure-icon' }),
                row.sequence ? h('span', { className: 'ad-process-number' }, row.sequence) : null,
                h('strong', { className: 'ad-process-title' }, row.title),
                h('span', { className: 'ad-process-status ' + tone }, status)),
              h('div', { className: 'ad-process-item-body' },
                findingsView(record?.findings),
                points.length ? h('table', { className: 'ad-checkpoints', 'aria-label': row.title + '的核查要点与证据' },
                  h('colgroup', null, h('col', null), h('col', { className: 'ad-col-source' })),
                  h('thead', { className: 'ad-checkpoints-head' }, h('tr', null, h('th', { scope: 'col' }, '核查解读'), h('th', { scope: 'col' }, '原文'))),
                  ...points.map(point => checkpointView(point, checks.get(point.id), record, row.title, onEvidence, busy)))
                  : record ? h('div', { className: 'ad-process-legacy' }, h('p', { className: 'ad-muted' }, '历史成果未建立逐点对照，以下为已保存的事项引用。'),
                    evidence.length ? h('button', { type: 'button', className: 'ad-btn', disabled: busy, onClick: () => onEvidence({ itemTitle: row.title, evidence }) }, `查看证据（${evidence.length}）`) : h('p', { className: 'ad-muted' }, '暂无可核对的原文引用。'))
                    : h('p', { className: 'ad-muted' }, '登记原表事项后，将按核查要求逐点展示对应证据。'),
                typeof onFollowUpItem === 'function' && !inspectActive && row.itemId
                  ? h('div', { className: 'ad-process-item-actions' },
                    h('button', {
                      type: 'button',
                      className: 'ad-btn ad-btn-sm',
                      disabled: busy,
                      onClick: () => onFollowUpItem({ itemId: row.itemId, title: row.title, sequence: row.sequence, sheet: sheet.name, row: row.row, outcome: category }),
                    }, '追问 / 重新核查本项'))
                  : null,
                h('details', { className: 'ad-process-details' }, h('summary', null, '原表明细'),
                  h('small', { className: 'ad-muted' }, `${sheet.name} · 第 ${row.row} 行`),
                  h('dl', null, ...fields.flatMap(field => [h('dt', { key: field.column + '-label' }, field.label), h('dd', { key: field.column + '-value' }, field.value || '—')])))));
          }));
      }),
      canPaginate ? h('div', { className: 'ad-reference-pager ad-process-pager' },
        h('button', { type: 'button', className: 'ad-btn ad-btn-sm', disabled: busy || safePage === 0, onClick: () => onPageChange(safePage - 1) }, '上一页'),
        h('span', null, `第 ${safePage + 1} / ${totalPages} 页（共 ${matchedTotal} 项）`),
        h('button', { type: 'button', className: 'ad-btn ad-btn-sm', disabled: busy || safePage >= totalPages - 1, onClick: () => onPageChange(safePage + 1) }, '下一页')) : null);
  };
}
