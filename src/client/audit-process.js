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
const redundantField = field => /^(序号|编号|事项编号|事项序号)$/.test(field.label.replace(/[\s：:]/gu, ''));
const normalizedText = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
/** Hide an original field only when its exact source and complete contents are represented below. */
function representedRequirement(field, points, sheetName) {
  if (!field.sourceRef || !normalizedText(field.value)) return false;
  const fragments = points.filter(point => point.source?.field === field.label && point.source?.ref === `${sheetName}!${field.sourceRef}`)
    .map(point => point.source.fragment);
  return fragments.length > 0 && normalizedText(fragments.join('\n')) === normalizedText(field.value);
}

export function createAuditProcess(React, { FileTypeIcon, IconChevronRightOutlineRegular }, fileName) {
  const h = React.createElement;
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
  return function AuditProcess({ checklist, result, onEvidence, busy, pending = 'empty' }) {
    const records = new Map((result?.records || []).map(record => [record.itemId, record]));
    const items = new Map((result?.items || []).map(item => [item.id, item]));
    const total = (checklist?.sheets || []).reduce((count, sheet) => count + sheet.rows.length, 0);
    const unidentified = checklist?.sheets?.some(sheet => sheet.headerRow === null);
    if (!checklist) {
      const message = pending === 'loading' ? '正在读取审计过程…' : pending === 'error' ? '' : '等待读取上传的事项库 Excel。';
      return h('section', { className: 'ad-process' }, message ? h('p', { role: 'status', className: 'ad-muted' }, message) : null);
    }
    return h('section', { className: 'ad-process', 'aria-label': '上传事项库明细' },
      h('p', { className: 'ad-view-guide' }, '点击事项展开逐点证据链，点右侧「查看原文」定位原件页码或工作表单元格；核实无误后可在左侧切换至「审计成果」审阅导出 Word。'),
      h('div', { className: 'ad-process-source' }, h(FileTypeIcon,{kind:'excel',size:24}), h('strong', null, checklist.name), h('span', { className: 'ad-muted' }, `${total} ${unidentified ? '行原表明细 · 事项范围待核对' : '个事项'}`)),
      ...checklist.sheets.map(sheet => h('section', { key: sheet.name, className: 'ad-process-sheet' },
        checklist.sheets.length > 1 ? h('h2', null, sheet.name) : null,
        sheet.note ? h('p', { className: 'ad-warning', role: 'status' }, sheet.note) : null,
        ...sheet.rows.map((row, index) => {
            const record = row.itemId ? records.get(row.itemId) : null;
            const points = items.get(row.itemId)?.checkpoints || [];
            const checks = new Map((record?.checks || []).map(check => [check.checkpointId, check]));
            const evidence = verifiedItemEvidence(record);
            const status = points.length ? `已核查 ${points.filter(point => ['supported', 'contradicted', 'missing'].includes(checks.get(point.id)?.status)).length}/${points.length} 点`
              : record ? ({ no_issue: '已核查', issue: '已形成问题', insufficient: '待补充' })[record.outcome] || '已核查' : row.itemId ? '待核查' : '待登记';
            const fields = row.fields.filter(field => !redundantField(field) && !representedRequirement(field, points, sheet.name));
            return h('details', { key: row.key, className: 'ad-process-item', open: index === 0 },
              h('summary', { className: 'ad-process-item-heading' },
                h(IconChevronRightOutlineRegular,{size:15,className:'ad-disclosure-icon'}),
                row.sequence ? h('span', { className: 'ad-process-number' }, row.sequence) : null,
                h('strong', { className: 'ad-process-title' }, row.title),
                h('span', { className: 'ad-process-status' }, status)),
              h('div', { className: 'ad-process-item-body' },
                points.length ? h('table', { className: 'ad-checkpoints', 'aria-label':row.title+'的核查要点与证据' },
                  h('colgroup', null, h('col', null), h('col', { className: 'ad-col-source' })),
                  h('thead', { className: 'ad-checkpoints-head' }, h('tr', null, h('th', { scope: 'col' }, '核查解读'), h('th', { scope: 'col' }, '原文'))),
                  ...points.map(point => checkpointView(point, checks.get(point.id), record, row.title, onEvidence, busy)))
                  : record ? h('div', { className: 'ad-process-legacy' }, h('p', { className: 'ad-muted' }, '历史成果未建立逐点对照，以下为已保存的事项引用。'),
                    evidence.length ? h('button', { type: 'button', className: 'ad-btn', disabled: busy, onClick: () => onEvidence({ itemTitle: row.title, evidence }) }, `查看证据（${evidence.length}）`) : h('p', { className: 'ad-muted' }, '暂无可核对的原文引用。'))
                    : h('p', { className: 'ad-muted' }, '登记原表事项后，将按核查要求逐点展示对应证据。'),
                h('details', { className: 'ad-process-details' }, h('summary', null, '原表明细'),
                  h('small', { className: 'ad-muted' }, `${sheet.name} · 第 ${row.row} 行`),
                  h('dl', null, ...fields.flatMap(field => [h('dt', { key: field.column + '-label' }, field.label), h('dd', { key: field.column + '-value' }, field.value || '—')])))));
          }))));
  };
}
