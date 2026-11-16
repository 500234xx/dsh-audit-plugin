/** Always visible native artwork; native Tooltip handles pointer and keyboard focus. */
export function createAuditTaskActions(React,{Tooltip,ReferenceIconRegular,IconTrashOutlineRegular}) {
  const h=React.createElement;
  return function AuditTaskActions({task,busy,onChat,onDelete}) {
    if(!task)return null;
    const action=(label,artwork,callback,disabled=false,danger=false,disabledHint='')=>h(Tooltip,{label:disabled?disabledHint||label:danger?'删除本任务的审计资料和成果，点击后确认':'打开本任务会话，继续对话或核查',portal:true,side:'right'},
      h('button',{type:'button',className:'ad-icon-btn'+(danger?' ad-task-delete':''),'aria-label':label,disabled:Boolean(busy)||disabled,onClick:callback},artwork));
    const identity=[task.projectName,task.createdAt?new Date(task.createdAt).toLocaleString('zh-CN'):'未记录开始时间'].filter(Boolean).join(' · ');
    return h('div',{className:'ad-task-actions',role:'group','aria-label':identity+'的任务操作'},
      action('打开会话',h(ReferenceIconRegular,{kind:'session',size:18}),()=>onChat(task.sessionId),task.chatUnavailable===true,false,'原会话记录已不存在，无法打开'),
      action(task.createdAt?'删除任务':'缺少任务开始时间，暂不能删除',h(IconTrashOutlineRegular,{size:18}),()=>onDelete(task),!task.createdAt,true));
  };
}
