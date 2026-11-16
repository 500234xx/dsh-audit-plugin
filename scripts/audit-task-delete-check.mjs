import assert from 'node:assert/strict';
import { createAuditTaskDelete } from '../src/client/audit-task-delete.js';

const React={createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity).filter(value=>value!=null&&value!==false)})};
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
console.log('PASS audit task deletion confirmation: official Modal, explicit physical scope, safe focus, busy lock, recoverable error.');
