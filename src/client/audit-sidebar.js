import { auditExecutionState, buildAuditNavigation } from './audit-navigation.js';

/** Audit history belongs to saved runs; native conversation archiving stays in DSH. */
export function createAuditSidebar(React, TaskActions, icons) {
  const h = React.createElement;
  const date = value => {
    const time = new Date(value);
    return Number.isNaN(time.getTime()) ? {day:'未记录开始时间',time:''} : {
      day:time.toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'}),
      time:time.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}),
    };
  };
  return function AuditSidebar({useAudit,useWorkspaces,useSessions,onNavigate,onOpen,onChat,onDeleteTask,onToggleProject}) {
    const s=useAudit(value=>value),workspaces=useWorkspaces(value=>value),sessions=useSessions(value=>value);
    const liveBySession={};
    for(const id of sessions.ids||[]){const row=sessions.byId[id];liveBySession[id]={running:row?.running,pendingInbox:row?.projectionValues?.inbox||sessions.projectionsBySession?.[id]?.values?.inbox};}
    if(sessions.phase==='ready')for(const run of s.list)if(!sessions.byId[run.sessionId])liveBySession[run.sessionId]={unavailable:true};
    if(s.sessionId&&s.live)liveBySession[s.sessionId]=s.live;
    const projects=buildAuditNavigation({workspaces,sessions,runs:s.list,liveBySession}).filter(project=>project.runs.length);
    const selectedProject=projects.find(project=>project.runs.some(run=>run.sessionId===s.sessionId));
    const button = (label, onClick, active = false, props = {}, Icon) => h('button', {
      type:'button', className:'ad-sidebar-link' + (active ? ' selected' : ''),
      'aria-current':active ? 'page' : undefined, disabled:Boolean(s.busy) || s.referenceBusy,
      onClick, ...props,
    }, Icon ? h(Icon,{size:18,className:'ad-nav-icon'}) : null, label);
    return h('nav',{className:'ad-sidebar','aria-label':'审计导航'},
      h('div',{className:'ad-sidebar-nav'},
        button('发起审计',()=>onNavigate({page:'start'}),s.page==='start',{},icons.IconProjectAddOutlineRegular),
        button('审计历史',()=>onNavigate({page:'results',sessionId:null}),s.page==='results'&&!s.sessionId,{'data-active-section':s.page==='results'||undefined},icons.IconClockOutlineRegular),
        button('参考库',()=>onNavigate({page:'references'}),false,{'data-active-section':s.page==='references'||undefined},icons.IconDatabaseOutlineRegular),
        s.page==='references'?h('div',{className:'ad-sidebar-context'},
          button('政策依据',()=>onNavigate({page:'references',referenceKind:'policy'}),s.referenceKind==='policy'),
          button('问题分类',()=>onNavigate({page:'references',referenceKind:'classification'}),s.referenceKind==='classification'),
          s.sharedBootstrap?button('公共事项库',()=>onNavigate({page:'references',referenceKind:'checklists'}),s.referenceKind==='checklists'):null,
          s.sharedBootstrap?.user?.canManage?button('审计管理员',()=>onNavigate({page:'references',referenceKind:'admins'}),s.referenceKind==='admins'):null):null),
      h('div',{className:'ad-sidebar-projects','aria-label':'审计任务列表'},
        !s.loaded?h('p',{className:'ad-muted'},'读取项目…'):null,
        projects.length?h('div',{className:'ad-sidebar-section-label'},'审计任务'):null,
        ...projects.map((project,index)=>{
          const expanded=s.expandedProjects?.[project.key]??(selectedProject?selectedProject.key===project.key:index===0);
          const groupTitle=String(project.title||'').trim()||'个人工作空间';
          return h('section',{key:project.key,className:'ad-sidebar-project'},
            button(h('span',{className:'ad-sidebar-project-title'},groupTitle),()=>onToggleProject(project.key,!expanded),false,{'aria-expanded':expanded,title:groupTitle},icons.IconChevronRightOutlineRegular),
            expanded?h('div',{className:'ad-sidebar-rounds'},...project.runs.map(run=>{
              const timestamp=date(run.createdAt),selected=s.sessionId===run.sessionId;
              const result = selected && s.result?.sessionId === run.sessionId ? s.result : null;
              const recordCount = result?.records.length ?? run.recordCount;
              const workpaperCount = result?.workpapers.length ?? run.workpaperCount;
              const total = result?.items.length;
              const counts = '记录 ' + recordCount + (total ? '/' + total : '') + ' · 底稿 ' + workpaperCount;
              const execution = selected && s.run ? auditExecutionState(
                {status:s.run.status,recordCount}, liveBySession[run.sessionId], s.stoppingSession===run.sessionId,
              ) : run.execution;
              return h('div',{key:run.sessionId,className:'ad-sidebar-round'},
                h('div',{className:'ad-sidebar-task'+(selected?' selected':''),'data-session-id':run.sessionId},
                  h('button',{type:'button',className:'ad-project','aria-current':selected?'page':undefined,disabled:Boolean(s.busy)||s.referenceBusy,onClick:()=>onOpen(run.sessionId),title:'查看本次审计'},
                    run.projectName&&run.projectName!==project.title?h('strong',{className:'ad-task-name'},run.projectName):null,
                    h('strong',{className:'ad-task-date'},timestamp.day,timestamp.time?h('time',{dateTime:run.createdAt},timestamp.time):null),
                    h('span',{className:'ad-task-counts',title:total ? recordCount+'/'+total+' 个登记事项有记录，'+workpaperCount+' 份底稿' : undefined},counts),
                    h('small',{className:'ad-task-state','data-running':execution.canStop||undefined},execution.label)),
                  TaskActions&&!globalThis.__dshInspectContext?.active?h(TaskActions,{task:{...run,projectName:run.projectName||groupTitle,
                    chatUnavailable:sessions.phase==='ready'&&!(sessions.ids||[]).includes(run.sessionId)&&!(selected&&s.live)},
                    busy:s.busy||s.referenceBusy,onChat,onDelete:onDeleteTask}):null),
                selected?h('div',{className:'ad-sidebar-context','aria-label':'本次审计功能'},
                  button('审计过程',()=>onNavigate({page:'results',view:'review'}),s.page==='results'&&s.view==='review'),
                  button('审计成果',()=>onNavigate({page:'results',view:'word'}),s.page==='results'&&s.view==='word')):null);
            })):null);
        }),
        ...s.listWarnings.map((warning,i)=>h('p',{key:i,className:'ad-muted'},warning))));
  };
}
