import assert from 'node:assert/strict';
import { createAuditSidebar } from '../src/client/audit-sidebar.js';
import { createAuditProcess, verifiedItemEvidence } from '../src/client/audit-process.js';

const React = {
  createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter(v => v !== null && v !== undefined && v !== false) }; },
  useState(value) { return [value, () => {}]; },
};
const calls = [];
const sessionId = 'audit-existing';
const icons = {IconProjectAddOutlineRegular:'svg',IconClockOutlineRegular:'svg',IconDatabaseOutlineRegular:'svg',IconChevronRightOutlineRegular:'svg',FileTypeIcon:'svg'};
const Sidebar = createAuditSidebar(React,null,icons);
const sidebar = Sidebar({ wide: true, expandSidebar() {},
  useAudit: select => select({ sessionId, page: 'results', view: 'review', loaded: true, busy: '', listWarnings: [], expandedProjects: {}, list: [{ sessionId, workspace: 'C:/audit', createdAt: '2026-10-06T00:00:00Z', status: 'completed', recordCount: 10, workpaperCount: 1 }] }),
  useWorkspaces: select => select({ items: [{ workspaceId: 'project', path: 'C:/audit', title: '人脸项目', sessionIds: [sessionId] },{workspaceId:'ordinary-project',path:'C:/ordinary',title:'普通DSH项目',sessionIds:['ordinary-chat']}] }),
  useSessions: select => select({ phase: 'ready', ids: [sessionId,'ordinary-chat'], byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 }, running: false },'ordinary-chat':{id:'ordinary-chat',title:'普通DSH会话',running:false} } }),
  usePanelInfo: select => select({ activePanelId: null }),
  onOpen: id => calls.push(['task', id]), onNavigate: value => calls.push(['navigate', value]),
  onChat: id => calls.push(['chat', id]), onNewChat() {}, onRenameProject() {}, onToggleProject() {},
});
function nodes(node, predicate) { return node && typeof node === 'object' ? [...(predicate(node) ? [node] : []), ...(node.children || []).flatMap(v => nodes(v, predicate))] : []; }
const buttons = nodes(sidebar, node => node.type === 'button');
const label = node => (node.children || []).filter(v => typeof v === 'string').join('');
assert.equal(buttons.filter(node => label(node) === '审计历史').length, 1, 'one history entrance');
assert.equal(buttons.filter(node => label(node) === '审计过程').length, 1, 'one process entrance');
assert.equal(buttons.filter(node => ['审计项目', '审计事项', '项目资料', '审计会话'].includes(label(node))).length, 0, 'replaced entrances removed');
const task = buttons.find(node => node.props.className?.startsWith('ad-project'));
assert.equal(task.props['aria-current'], 'page', 'native selected audit task is highlighted');
task.props.onClick();
assert.deepEqual(calls, [['task', sessionId]], 'task opens existing native audit chat through task callback');
assert.equal(buttons.some(node=>label(node).includes('普通DSH项目')),false,'审计历史只列审计任务，普通DSH历史由原生导航保留');
console.log('PASS history sidebar: labels, direct task navigation, native active task, no duplicate children.');

const evidence = { path: '合同.pdf', receiptId: 'read-1', origin: 'text', quote: '金额100元', support: '合同约定的金额', position: { page: 3 } };
const checklist = { name: '原事项.xlsx', sheets: [{ name: '清单', rows: [{ key: 'row-2', row: 2, title: '原表的审计事项', sequence: '7', itemId: 'i1', fields: [{ column: 'A', label: '审计事项', value: '原表的审计事项' }, { column: 'B', label: '核查要点', value: '核对金额\n保留原换行' }] }, { key: 'row-3', row: 3, title: '尚未执行的原事项', fields: [] }] }] };
const result = { records: [{ itemId: 'i1', title: '模型重新命名', body: '大量分析全文不应进入过程页', outcome: 'no_issue', evidence: [evidence, evidence, { path: '目录.pdf', quote: 'matchCount=0', support: '一般相关' }], findings: [] }] };
assert.deepEqual(verifiedItemEvidence(result.records[0]), [evidence]);
const Process = createAuditProcess(React,icons,path=>path.split(/[\\/]/).at(-1));
const process = Process({ checklist, result, onEvidence: value => calls.push(['evidence', value]), busy: false });
const allText = node => node && typeof node === 'object' ? node.children.map(allText).join('') : String(node ?? '');
const rendered = allText(process);
assert.ok(rendered.includes('原表的审计事项'));
assert.ok(rendered.includes('核对金额\n保留原换行'));
assert.ok(rendered.includes('尚未执行的原事项'));
assert.ok(!rendered.includes('模型重新命名') && !rendered.includes('大量分析全文'));
const evidenceButtons = nodes(process, node => node.type === 'button');
assert.equal(evidenceButtons.length, 1);
evidenceButtons[0].props.onClick();
assert.deepEqual(calls.at(-1), ['evidence', { itemTitle: '原表的审计事项', evidence: [evidence] }]);
console.log('PASS process view: original fields and order, unregistered rows, concise state, verified direct evidence only.');

const pointResult = {items:[{id:'i1',checkpoints:[
  {id:'amount',requirement:'合同与结算金额应一致',source:{field:'核查要求',ref:'B2',fragment:'合同与结算金额应一致'}},
  {id:'approval',requirement:'验收手续应有批准记录',source:{field:'核查要求',ref:'B2',fragment:'验收手续应有批准记录'}},
  {id:'readable',requirement:'核查培训记录',source:{field:'核查要求',ref:'B2',fragment:'核查培训记录'}},
  {id:'pending',requirement:'核查版本覆盖',source:{field:'核查要求',ref:'B2',fragment:'核查版本覆盖'}},
]}],records:[{itemId:'i1',outcome:'insufficient',evidence:[evidence,{...evidence,quote:'结算金额120元',support:'结算金额与合同有差异'}],findings:[],checks:[
  {checkpointId:'amount',status:'contradicted',evidenceLinks:[{evidenceIndex:0,relation:'support',reason:'原合同金额'},{evidenceIndex:1,relation:'contradict',reason:'结算金额有差异'}],gap:'',checkedScope:'合同与结算原件'},
  {checkpointId:'approval',status:'missing',evidenceLinks:[],gap:'未找到验收批准记录，因此验收是否获批尚不能确认',checkedScope:'验收资料'},
  {checkpointId:'readable',status:'blocked',evidenceLinks:[],gap:'培训记录读取失败，尚不能核实',checkedScope:'培训记录.pdf'},
]}]};
const pointTree=Process({checklist,result:pointResult,onEvidence:value=>calls.push(['point-evidence',value]),busy:false});
const pointText=allText(pointTree);
for(const expected of ['合同与结算金额应一致','原合同金额','结算金额有差异','未找到验收批准记录，因此验收是否获批尚不能确认','培训记录读取失败，尚不能核实','核查版本覆盖','待核查'])assert.ok(pointText.includes(expected),'逐点对照应展示 '+expected);
assert.ok(!pointText.includes('金额100元')&&!pointText.includes('结算金额120元'),'主表保留一段核查解读，原文摘录在原文弹窗核对');
const table=nodes(pointTree,node=>node.type==='table');
assert.equal(table.length,1,'事项逐点证据以表格展示');
const colgroups=nodes(table[0],node=>node.type==='colgroup');
assert.equal(colgroups.length,1,'核查表包含显式 colgroup 锁定双列对齐');
assert.equal(nodes(colgroups[0],node=>node.type==='col'&&node.props.className==='ad-col-source').length,1,'原文列设置固定列宽类 ad-col-source');
for(const heading of ['核查解读','原文'])assert.ok(nodes(table[0],node=>node.type==='th'&&allText(node)===heading).length,'表格应标明 '+heading);
const pointButtons=nodes(pointTree,node=>node.type==='button'&&label(node)==='查看原文');
assert.equal(pointButtons.length,2,'两条引用各有一个原文按钮，缺证/受阻/待核查不伪造证据');
const citationRows=nodes(table[0],node=>node.type==='tr'&&nodes(node,child=>child.type==='button'&&label(child)==='查看原文').length);
assert.equal(citationRows.length,2);
for(const [index,relation,reason] of [[0,'支持','原合同金额'],[1,'反证','结算金额有差异']]){
  const cells=nodes(citationRows[index],node=>node.type==='td');
  assert.equal(cells.length,2,'一行只有解读和原文两个栏目');
  assert.ok(allText(cells[0]).includes(relation)&&allText(cells[0]).includes(reason),'同点支持与反证各自保持明确关系');
  assert.equal(nodes(cells[0],node=>node.type==='p').length,1,'每条引用只展示一段核查解读');
  assert.equal(nodes(cells[1],node=>node.type==='button').length,1,'原文栏仅一个查看按钮');
}
assert.ok(pointButtons.every(button=>!button.props.disabled),'空闲时原文按钮可用');
pointButtons[1].props.onClick();
assert.equal(calls.at(-1)[1].checkpointTitle,'合同与结算金额应一致');
assert.deepEqual(calls.at(-1)[1].evidence,[pointResult.records[0].evidence[1]],'只打开该点所选引用');
assert.equal(calls.at(-1)[1].relation,'contradict');
assert.equal(calls.at(-1)[1].reason,'结算金额有差异');
const busyTree=Process({checklist,result:pointResult,onEvidence(){},busy:true});
assert.ok(nodes(busyTree,node=>node.type==='button'&&label(node)==='查看原文').every(button=>button.props.disabled),'处理中不可重复打开原文');
const originalDetails=nodes(pointTree,node=>node.type==='details'&&node.props.className==='ad-process-details');
assert.equal(allText(originalDetails[0]).includes('序号'),false,'来源详情不重复显示业务编号');
for(const [gap,scope] of [['未找到验收批准记录，因此验收是否获批尚不能确认','验收资料'],['培训记录读取失败，尚不能核实','培训记录.pdf']]){
  assert.ok(nodes(pointTree,node=>node.type==='p'&&allText(node).includes(gap)&&allText(node).includes(scope)).length,'缺证或受阻以一段说明保留核查范围及有限结论');
}
const legacyText=allText(process);
assert.ok(legacyText.includes('历史成果未建立逐点对照'),'旧成果保留并明确未关联，不按旧描述猜逐点结果');
console.log('PASS checkpoint process: frozen requirements, exact support/counter links, missing versus blocked, pending and legacy states.');

const visual={path:'验收签章.pdf',receiptId:'read-visual',origin:'visual',quote:'',observation:'原页有验收签章，无法据此确认批准日期',support:'原页可见签章',visualCallId:'read-image-1',position:{page:4},locator:'第4页'};
const visualResult={items:[{id:'i1',checkpoints:[pointResult.items[0].checkpoints[0]]}],records:[{itemId:'i1',evidence:[visual],findings:[],checks:[{checkpointId:'amount',status:'supported',evidenceLinks:[{evidenceIndex:0,relation:'support',reason:''}],gap:'',checkedScope:'验收签章.pdf'}]}]};
const visualTree=Process({checklist,result:visualResult,onEvidence:value=>calls.push(['visual',value]),busy:false});
assert.equal(nodes(visualTree,node=>node.props.className?.startsWith('ad-evidence-relation')).length,0,'同一核查点下的同向证据由核查状态标明一次');
assert.ok(allText(visualTree).includes(visual.support),'历史关联解读为空时保留已验证的直接支撑说明');
assert.ok(!allText(visualTree).includes(visual.observation),'视觉观察同原文摘录一起留在原文弹窗，不再叠加一段');
const visualButton=nodes(visualTree,node=>node.type==='button'&&label(node)==='查看原文');
assert.equal(visualButton.length,1);visualButton[0].props.onClick();
assert.deepEqual(calls.at(-1)[1].evidence,[visual],'原文弹窗仍取得完整视觉观察、定位及视觉调用身份');
const broken=structuredClone(visualResult);broken.records[0].checks[0].evidenceLinks[0].evidenceIndex=50;
const brokenTree=Process({checklist,result:broken,onEvidence(){},busy:false});
assert.equal(nodes(brokenTree,node=>node.type==='button'&&label(node)==='查看原文').length,0,'坏引用不从其他资料猜配按钮');
assert.ok(allText(brokenTree).includes('当前不能展示已验证的原文'),'坏引用明确保留待核对状态');
console.log('PASS concise citations: one interpretation, exact original payload, visual fallback, busy and unavailable evidence.');

// A field may be omitted only when frozen, same-cell fragments cover its entire original value.
const requirements=['核对合同金额','核对验收批准'];
const coveredFields=[
  {column:'B',label:'核查要点',value:'  1、核对合同金额\r\n  2、核对验收批准  ',sourceRef:'B2'},
  {column:'C',label:'核查要点',value:'1、核对合同金额\n2、核对验收批准',sourceRef:'C2'},
  {column:'D',label:'核查要求',value:'1、核对合同金额\n2、核对验收批准',sourceRef:'D2'},
  {column:'E',label:'风险提示',value:'保留审批责任与金额口径风险提示',sourceRef:'E2'},
];
const coveredChecklist={name:'来源完整.xlsx',sheets:[{name:'清单',rows:[{key:'covered-row',row:2,title:'来源去重事项',itemId:'i1',fields:coveredFields}]}]};
const coveredPoints=requirements.map((requirement,index)=>({id:'covered-'+index,requirement,source:{field:'核查要点',ref:'清单!B2',fragment:(index+1)+'、'+requirement}}));
function coverageTree(points=coveredPoints,fields=coveredFields){return Process({checklist:{...coveredChecklist,sheets:[{...coveredChecklist.sheets[0],rows:[{...coveredChecklist.sheets[0].rows[0],fields}]}]},result:{items:[{id:'i1',checkpoints:points}],records:[]},onEvidence(){},busy:false});}
function sourceValues(tree){return nodes(tree,node=>node.type==='details'&&node.props.className==='ad-process-details').flatMap(detail=>nodes(detail,node=>node.type==='dd').map(allText));}
const coveredTree=coverageTree();
assert.deepEqual(sourceValues(coveredTree),coveredFields.slice(1).map(field=>field.value),'只移除同字段、同单元格且全部片段完整覆盖的重复值；相似其他列和无关字段保留');
for(const requirement of requirements)assert.equal(nodes(coveredTree,node=>node.type==='th'&&allText(node).includes(requirement)).length,1,'被精简的完整要求仍在核查点标题保留一次');
assert.deepEqual(sourceValues(coverageTree(coveredPoints.slice(0,1))),coveredFields.map(field=>field.value),'仅部分片段覆盖时保留完整原字段');
assert.deepEqual(sourceValues(coverageTree([...coveredPoints].reverse())),coveredFields.map(field=>field.value),'片段顺序不符不能当作完整重复');
assert.deepEqual(sourceValues(coverageTree(coveredPoints.map(point=>({...point,source:{...point.source,ref:'清单!B3'}})))),coveredFields.map(field=>field.value),'来源行不同不能隐藏原字段');
assert.deepEqual(sourceValues(coverageTree(coveredPoints.map(point=>({...point,source:{...point.source,ref:'其他表!B2'}})))),coveredFields.map(field=>field.value),'其他工作表的同坐标不能隐藏原字段');
assert.deepEqual(sourceValues(coverageTree(coveredPoints.map(point=>({...point,source:{...point.source,field:'核查要求'}})))),coveredFields.map(field=>field.value),'字段名称不同不能仅按文本相似合并');
assert.deepEqual(sourceValues(coverageTree(coveredPoints,coveredFields.map(field=>{const {sourceRef,...historical}=field;return historical;}))),coveredFields.map(field=>field.value),'缺少单元格来源身份时保留原字段');
assert.deepEqual(sourceValues(coverageTree([])),coveredFields.map(field=>field.value),'旧成果未冻结核查点时完整保留原字段');
console.log('PASS original-field deduplication: same-cell full ordered coverage only; partial, mismatched and historical input preserved.');
