import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { auditExecutionState, buildAuditNavigation, currentManuscriptReadOnly, getWorkspaceIdentity, sessionViewTarget } from '../src/client/audit-navigation.js';
import { createAuditSidebar } from '../src/client/audit-sidebar.js';
import { createAuditTaskActions } from '../src/client/audit-task-actions.js';

// Explicit RED probe against the old client source; no legacy implementation ships.
if(process.argv.includes('--legacy-source')) {
  const source=readFileSync(process.argv[process.argv.indexOf('--legacy-source')+1],'utf8');
  const implementation=source.match(/function executionState\(status, live, stopping = false\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(implementation,'Old executionState implementation must be present.');
  const oldState=runInNewContext(`(${implementation})`);
  const run={status:'preparing',recordCount:10,workpaperCount:5};
  assert.equal(oldState(run.status,{running:false},false,run).label,'已有成果 · 待确认');
  process.exit(0);
}

const a={workspaceId:'a',name:'实际短名',path:'C:\\Audit\\A'},b={workspaceId:'b',name:'实际短名',path:'C:\\Audit\\B'};
// RED: archival must filter every source, including missing catalog rows and runs.
const historyWorkspaces={items:[{...a,sessionIds:['archived','live']},{...b,sessionIds:['archived']}],archivedSessionIds:['archived']};
const historyRuns=[{sessionId:'archived',workspace:a.path},{sessionId:'live',workspace:a.path}];
const activeHistory=buildAuditNavigation({workspaces:historyWorkspaces,runs:historyRuns});
assert.deepEqual([...new Set(activeHistory.flatMap(project=>project.sessions.map(row=>row.sessionId)))].sort(),['archived','live'],'Native archiving does not hide audit records');
assert.equal(activeHistory.length,2,'Native memberships remain intact');
const removedHistory=buildAuditNavigation({workspaces:historyWorkspaces,runs:historyRuns,historyMode:'archived'});
assert.deepEqual(removedHistory.flatMap(project=>project.runs.map(row=>row.sessionId)),['archived','live'],'All undeleted audit runs remain reachable');
assert.equal(removedHistory.length,2,'Archived membership remains associated with each native workspace');
assert.deepEqual(buildAuditNavigation({workspaces:{items:[a,b],archivedSessionIds:[]}}),[],'Empty native workspaces are retained by the native store, not listed as audit history');
assert.equal(historyWorkspaces.items.length,2,'History filtering must not mutate native project choices');
const sessions=[{sessionId:'chat',workspaceId:'a',createdAt:'2026-01-01'},{sessionId:'old',workspaceId:'a',createdAt:'2026-01-02'},{sessionId:'new',workspaceId:'a',createdAt:'2026-01-03'},{sessionId:'other',workspaceId:'b'},{sessionId:'loose'}];
const runs=[{sessionId:'old',workspace:'C:/Audit/A',projectName:'资料包超长名称',createdAt:'2026-01-02',updatedAt:'2026-12-31',status:'completed',recordCount:10},{sessionId:'new',workspace:'C:/Audit/A',createdAt:'2026-01-03',updatedAt:'2026-01-03',status:'preparing',recordCount:1},{sessionId:'other',workspace:'C:/Audit/B',createdAt:'2026-01-04',status:'running'}];
const original=JSON.stringify({workspaces:[a,b],sessions,runs});
const projects=buildAuditNavigation({workspaces:[a,b],sessions,runs,liveBySession:{other:{running:true}}});
assert.notEqual(getWorkspaceIdentity(a),getWorkspaceIdentity(b));
assert.equal(projects.length,3);
assert.equal(projects[0].nativeWorkspace,a);
assert.equal(projects[0].title,'实际短名');
assert.deepEqual(projects[0].runs.map(r=>r.sessionId),['new','old']);
assert.deepEqual(projects[0].sessions.map(s=>s.sessionId),['new','old','chat']);
assert.equal(projects.flatMap(p=>p.sessions).length,5);
assert.equal(projects[0].runs[0].execution.label,'已有成果 · 待确认');
assert.equal(projects[1].runs[0].execution.label,'审计中');
assert.equal(JSON.stringify({workspaces:[a,b],sessions,runs}),original);
assert.equal(auditExecutionState({status:'preparing',recordCount:10,workpaperCount:5},{running:false}).label,'已有成果 · 待确认');
assert.equal(auditExecutionState({status:'running'},{running:false}).label,'当前未执行 · 待继续');
assert.equal(auditExecutionState({status:'completed',recordCount:1}).label,'已完成');
assert.equal(currentManuscriptReadOnly({status:'completed',recordCount:1}, {running:false}), false);
assert.equal(currentManuscriptReadOnly({status:'completed'}, {running:true}), false);
assert.equal(currentManuscriptReadOnly({status:'completed'}, {running:false, pendingInbox:{'next-turn':[{}]}}), false);
assert.equal(currentManuscriptReadOnly({status:'running'}, {running:false}), false);
assert.equal(auditExecutionState({status:'preparing'},{pendingInbox:{'next-turn':[{}]}}).label,'等待执行 · 1 条待执行消息');
assert.equal(auditExecutionState({status:'running'},{running:true},true).label,'正在停止执行');
assert.deepEqual(sessionViewTarget('old','word'),{sessionId:'old',view:'word'});
assert.deepEqual(sessionViewTarget('old','chat'),{sessionId:'old',view:'chat'});
const noRuns=buildAuditNavigation({workspaces:[a,b],sessions,runs:[]});
assert.equal(noRuns.flatMap(p=>p.sessions).length,5);
const ambiguous=buildAuditNavigation({workspaces:[{...a,path:'C:/same'},{...b,path:'C:/same'}],runs:[{sessionId:'unresolved',workspace:'C:/same'}]});
assert.equal(ambiguous.length,1);
assert.equal(ambiguous[0].runs[0].sessionId,'unresolved');
const orphanSameName=buildAuditNavigation({runs:[{sessionId:'x',workspace:'C:/X',projectName:'同名'},{sessionId:'y',workspace:'C:/Y',projectName:'同名'}]});
assert.equal(orphanSameName.length,2);
assert.equal(buildAuditNavigation({workspaces:{ids:['a','b'],byId:{a,b}},sessions:{ids:['chat'],byId:{chat:sessions[0]}}}).length,1);
assert.equal(buildAuditNavigation({workspaces:[{workspaceId:'a',path:a.path,title:'包装的长名称',nativeWorkspace:a,sessionIds:['chat']}]} )[0].title,'实际短名');
const explicitOtherId=buildAuditNavigation({workspaces:[a],runs:[{sessionId:'z',workspaceId:'unknown',workspace:a.path,projectName:a.name}]});
assert.equal(explicitOtherId.length,1);
assert.equal(explicitOtherId[0].workspaceId,'unknown');
const nativeShape=buildAuditNavigation({workspaces:[{workspaceId:'a',path:a.path,title:'原生工作区短名',sessionIds:['native-chat']}],sessions:{ids:['native-chat'],byId:{'native-chat':{sessionId:'native-chat',title:'聊天'}}}});
assert.equal(nativeShape.length,1);
assert.equal(nativeShape[0].title,'原生工作区短名');
assert.equal(nativeShape[0].sessions[0].sessionId,'native-chat');
assert.equal(buildAuditNavigation({workspaces:[{workspaceId:'a',path:a.path,title:'原生项目',sessionIds:['waiting-catalog']}]} )[0].sessions[0].sessionId,'waiting-catalog');

// Render business navigation against native snapshot identities. Native ordinary
// conversations remain owned by DSH rather than being duplicated in audit history.
const sidebarReact={
  createElement(type,props,...children){return {type,props:props||{},children:children.flat(Infinity).filter(value=>value!==null&&value!==undefined&&value!==false)};},
  useState(initial){return [initial,()=>{}];},
};
const Sidebar=createAuditSidebar(sidebarReact,null,{IconProjectAddOutlineRegular:'svg',IconClockOutlineRegular:'svg',IconDatabaseOutlineRegular:'svg',IconChevronRightOutlineRegular:'svg'});
const sidebarWorkspace={workspaceId:'a',path:a.path,title:'原生项目',sessionIds:['old','blank-chat']};
const sidebarRun={sessionId:'old',workspace:a.path,createdAt:'2026-01-02',status:'completed',recordCount:10,workpaperCount:2};
function renderedSidebar(activePanelId,nativeSessionId,actions={}){
  const catalog={phase:'ready',ids:['old','blank-chat'],byId:{
    old:{id:'old',sessionId:'old',workspaceId:'a',title:'旧审计轮次',retainedBy:{mainView:nativeSessionId==='old'?1:0}},
    'blank-chat':{id:'blank-chat',sessionId:'blank-chat',workspaceId:'a',title:'新的原生会话',retainedBy:{mainView:nativeSessionId==='blank-chat'?1:0}},
  }};
  const audit={sessionId:'old',page:'results',view:'review',busy:'',loaded:true,list:[sidebarRun],listWarnings:[],expandedProjects:{},historyMode:actions.historyMode};
  const noop=()=>{};
  return Sidebar({wide:true,expandSidebar:noop,useAudit:selector=>selector(audit),
    useWorkspaces:selector=>selector({items:[sidebarWorkspace],archivedSessionIds:actions.archivedSessionIds||[]}),useSessions:selector=>selector(catalog),
    usePanelInfo:selector=>selector({activePanelId}),onNavigate:actions.onNavigate||noop,onOpen:actions.onOpen||noop,onChat:noop,onNewChat:noop,
    onRenameProject:noop,onToggleProject:noop,onRefresh:noop,onHistoryMode:actions.onHistoryMode,
    onMoveHistory:actions.onMoveHistory,onRestoreHistory:actions.onRestoreHistory,onClearHistory:actions.onClearHistory,onDeleteTask:actions.onDeleteTask,blockedLive:actions.blockedLive});
}
function findSidebarButton(tree,label){
  const found=[];
  function walk(node){if(!node||typeof node!=='object')return;if(node.type==='button'&&node.children.filter(v=>typeof v==='string').join('')===label)found.push(node);for(const child of node.children||[])walk(child);}
  walk(tree);assert.equal(found.length,1,`Expected exactly one sidebar button ${label}`);return found[0];
}
function findAuditTask(tree){
  const found=[];
  function walk(node){if(!node||typeof node!=='object')return;if(node.type==='button'&&node.props.className?.startsWith('ad-project'))found.push(node);for(const child of node.children||[])walk(child);}
  walk(tree);assert.equal(found.length,1);return found[0];
}
const sidebarFailures=[];
for(const check of [
  {name:'native blank chat does not change retained audit selection',panel:null,native:'blank-chat'},
  {name:'other native panel does not change retained audit selection',panel:'settings',native:'old'},
  {name:'same audit native chat retains audit selection',panel:null,native:'old'},
]){
  const tree=renderedSidebar(check.panel,check.native);
  const button=findAuditTask(tree);
  if(button.props['aria-current']!=='page')sidebarFailures.push(check.name);
}
assert.deepEqual(sidebarFailures,[],'Audit panel preserves its own selection while native navigation remains independent');
const taskActions=[],viewActions=[];
const taskTree=renderedSidebar('audit-desktop','old',{onOpen:id=>taskActions.push(id),onNavigate:target=>viewActions.push(target)});
findAuditTask(taskTree).props.onClick();
findSidebarButton(taskTree,'审计过程').props.onClick();
findSidebarButton(taskTree,'审计成果').props.onClick();
assert.deepEqual(taskActions,['old'],'任务行复用同原生会话入口');
assert.deepEqual(viewActions,[{page:'results',view:'review'},{page:'results',view:'word'}]);
assert.ok(findSidebarButton(taskTree,'审计历史'));
const labels=[];
function buttonLabels(node){if(!node||typeof node!=='object')return;if(node.type==='button')labels.push(node.children.filter(v=>typeof v==='string').join(''));for(const child of node.children||[])buttonLabels(child);}
buttonLabels(taskTree);
assert.equal(labels.includes('审计会话'),false,'任务不保留重复会话子入口');
assert.equal(labels.includes('项目资料'),false,'任务不保留独立资料页');
for(const label of ['新的原生会话','新会话','修改项目名称'])assert.equal(labels.includes(label),false,'原生功能不重复放入审计导航：'+label);

for(const archived of [false,true]){
  const tree=renderedSidebar('audit-desktop','old',{archivedSessionIds:archived?['old']:[]});
  for(const label of ['移出历史','恢复','全部移出历史','已移出历史'])assert.equal(JSON.stringify(tree).includes('"'+label+'"'),false);
  assert.ok(findSidebarButton(tree,'审计过程'));assert.ok(findSidebarButton(tree,'审计成果'));
}
const historyRoutes=[];
const overview=renderedSidebar('audit-desktop','old',{onNavigate:route=>historyRoutes.push(route)});
findSidebarButton(overview,'审计历史').props.onClick();
assert.deepEqual(historyRoutes,[{page:'results',sessionId:null}],'History is a real overview, not the previous selected task');
const actionRows=[];
const Actions=createAuditTaskActions(sidebarReact,{Tooltip:()=>null,ReferenceIconRegular:()=>null,IconTrashOutlineRegular:()=>null});
const actions=Actions({task:sidebarRun,busy:false,onChat:id=>actionRows.push(['chat',id]),onDelete:task=>actionRows.push(['delete',task.sessionId,task.createdAt])});
function actionButton(tree,label){if(!tree||typeof tree!=='object')return;return tree.type==='button'&&tree.props['aria-label']===label?tree:tree.children?.map(child=>actionButton(child,label)).find(Boolean);}
for(const label of ['打开会话','删除任务']){
  const node=actionButton(actions,label);assert.ok(node);assert.equal(node.children.some(child=>typeof child==='string'),false,'Actions show artwork; explanations belong to native tooltips');
  node.props.onClick();
}
assert.deepEqual(actionRows,[['chat',sidebarRun.sessionId],['delete',sidebarRun.sessionId,sidebarRun.createdAt]]);
const busy=Actions({task:sidebarRun,busy:true,onChat(){},onDelete(){}});
assert.equal(actionButton(busy,'删除任务').props.disabled,true);
const unknown=Actions({task:{sessionId:'unknown'},onChat(){},onDelete(){}});
assert.equal(actionButton(unknown,'缺少任务开始时间，暂不能删除').props.disabled,true);
console.log('PASS audit navigation: native workspace identity, stable run ordering, audit-only controls, same-session views, native history unmodified.');
