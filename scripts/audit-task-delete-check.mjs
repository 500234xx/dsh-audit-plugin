import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuditTaskDelete } from '../src/client/audit-task-delete.js';
import { createConfirmModal } from '../src/client/confirm-modal.js';

const React={createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(value=>value!=null&&value!==false)}),useEffect:()=>{}};
const Modal=()=>{};
const Dialog=createAuditTaskDelete(React,{Modal});
const task={sessionId:'synthetic-task',createdAt:'2026-11-11T08:00:00Z',title:'合成测试项目'};
function nodes(tree,predicate){const values=[];function visit(node){if(!node||typeof node!=='object')return;if(predicate(node))values.push(node);for(const child of node.children||[])visit(child);}visit(tree);return values;}
const text=tree=>nodes(tree,()=>true).flatMap(node=>node.children.filter(value=>typeof value==='string')).join('\n');
const actions=[];
let tree=Dialog({task,busy:false,error:'',onClose:()=>actions.push('cancel'),onConfirm:()=>actions.push('delete')});
assert.equal(tree.type,Modal,'The confirmation must use the official DSH Modal');
assert.equal(tree.props.open,true);
assert.match(text(tree),/合成测试项目/);
for(const fact of ['审计资料','审计记录','审计成果','人工编辑的 Word','无法恢复','如原会话仍存在','原会话已不存在时不影响删除','工作区目录','外部原件'])assert.ok(text(tree).includes(fact),'Deletion scope must explicitly include '+fact);
let cancel=nodes(tree,node=>node.type==='button'&&node.children.includes('取消'))[0];
let confirm=nodes(tree,node=>node.type==='button'&&node.children.includes('删除审计任务'))[0];
assert.equal(cancel.props['data-modal-autofocus'],true,'Safe cancellation is focused initially');
confirm.props.onClick();cancel.props.onClick();assert.deepEqual(actions,['delete','cancel']);
tree=Dialog({task,busy:true,error:'',onClose(){throw Error('Busy dialog must not close');},onConfirm(){}});
assert.ok(nodes(tree,node=>node.type==='button').every(node=>node.props.disabled));
tree.props.onClose();
tree=Dialog({task,busy:false,error:'合成失败：文件被占用',onClose(){},onConfirm(){}});
assert.match(text(tree),/合成失败：文件被占用/);
assert.equal(nodes(tree,node=>node.props.role==='alert').length,1);
assert.equal(Dialog({task:null}),null);
const trashTree=Dialog({task,busy:false,error:'',useTrash:true,onClose(){},onConfirm(){}});
assert.match(text(trashTree),/资料库 → 回收站/);
assert.match(text(trashTree),/7 天/);

const Confirm=createConfirmModal(React,{Modal});
const confirmEvents=[];
let confirmTree=Confirm({
  dialog:{title:'放弃未保存的修改？',message:'当前有未保存修改，放弃修改并离开？',confirmLabel:'放弃并离开',danger:true},
  onClose:()=>confirmEvents.push(false),
  onConfirm:()=>confirmEvents.push(true),
});
assert.equal(confirmTree.type,Modal,'ConfirmModal uses native Modal when provided');
const closeX=nodes(confirmTree,node=>node.type==='button'&&node.props['aria-label']==='关闭确认窗口')[0];
const cancelBtn=nodes(confirmTree,node=>node.type==='button'&&node.children.includes('取消'))[0];
const okBtn=nodes(confirmTree,node=>node.type==='button'&&node.children.includes('放弃并离开'))[0];
assert.ok(closeX&&cancelBtn&&okBtn);
assert.equal(cancelBtn.props['data-modal-autofocus'],true);
assert.ok(String(okBtn.props.className||'').includes('ad-danger'));
confirmTree.props.onClose();
closeX.props.onClick();
cancelBtn.props.onClick();
okBtn.props.onClick();
assert.deepEqual(confirmEvents,[false,false,false,true],'Escape/scrim onClose, ×, Cancel all resolve false; Confirm resolves true');

const clientDir=fileURLToPath(new URL('../src/client',import.meta.url));
for(const entry of await readdir(clientDir)){
  if(!entry.endsWith('.js'))continue;
  const src=await readFile(join(clientDir,entry),'utf8');
  assert.ok(!/\b(?:window|globalThis)\.confirm\s*\(/.test(src),`${entry} must not use blocking native confirm()`);
}
console.log('PASS audit task deletion & ConfirmModal confirmation: official Modal, Escape/scrim/× safe cancel, zero native confirm().');
