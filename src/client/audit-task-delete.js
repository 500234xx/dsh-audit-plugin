/** Audit-only destructive action; native DSH owns the dialog and focus lifetime. */
export function createAuditTaskDelete(React,{Modal}) {
  const h=React.createElement;
  return function AuditTaskDelete({task,busy=false,error='',useTrash=false,onClose,onConfirm}) {
    if(!task)return null;
    return h(Modal,{open:true,headless:true,title:'删除审计任务',className:'ad-delete-dialog',onClose:()=>{if(!busy)onClose();}},
      h('h2',null,'删除审计任务？'),
      h('div',{className:'ad-delete-task'},h('strong',null,task.title||'本次审计'),h('p',null,new Date(task.createdAt).toLocaleString('zh-CN'))),
      useTrash
        ? h('p',null,'本任务的审计资料、审计记录和审计成果（含人工编辑的 Word）将移入个人「资料库 → 回收站」（保留 7 天，期间可在资料库回收站还原或彻底清除）。')
        : h('p',null,'将永久删除本任务的审计资料、审计记录和审计成果（含人工编辑的 Word），无法恢复。'),
      h('p',{className:'ad-muted'},'如原会话仍存在，将一并归档；原会话已不存在时不影响删除。工作区目录及本任务以外的文件、外部原件保留。'),
      error?h('p',{role:'alert',className:'ad-error'},error):null,
      h('div',{className:'ad-actions'},
        h('button',{type:'button',className:'ad-btn','data-modal-autofocus':true,disabled:busy,onClick:onClose},'取消'),
        h('button',{type:'button',className:'ad-btn ad-danger',disabled:busy,onClick:onConfirm},busy?'正在删除…':'删除审计任务')));
  };
}
