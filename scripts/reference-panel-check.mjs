import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {createReferencePanel} from '../src/client/references.js';

// Installed React owns component identity and effect cleanup in this regression.
const rootFlag=process.argv.indexOf('--react-root');
const dependencyRoot=rootFlag>=0?process.argv[rootFlag+1]:process.env.AUDIT_REACT_TEST_ROOT;
const require=createRequire(dependencyRoot?join(resolve(dependencyRoot),'package.json'):import.meta.url);
const {JSDOM}=require('jsdom');
const dependencyRequire=name=>{try{return require(name);}catch(error){if(!dependencyRoot||error.code!=='MODULE_NOT_FOUND')throw error;return createRequire(join(resolve(dependencyRoot),'node_modules/.pnpm/node_modules/package.json'))(name);}};
const React=dependencyRequire('react');
const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:'http://audit.test/'});
const oldGlobals=new Map();
for(const [key,value]of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,HTMLElement:dom.window.HTMLElement,File:dom.window.File,IS_REACT_ACT_ENVIRONMENT:true})){
  oldGlobals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
  Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
}
const {createRoot}=dependencyRequire('react-dom/client');
const act=React.act||dependencyRequire('react-dom/test-utils').act;
const policy={id:'p1',documentNumber:'文号1',name:'制度一',article:'第一条',text:'完整政策原文'};
const classification={id:'c1',levels:['一级','二级','三级'],examples:['示例']};
const status={digest:'version-one',policy:{count:1,valid:true},classification:{count:1,valid:true}};
const requests=[],notices=[],states=[],confirmations=[];let deferredPolicy=null,checks=0,failures=0,leaveGuard=null,confirmResult=false,saveFailure=null,saveRelease=null,writePending=false;
const fileSaves=[];let fileStatus='saved',fileError='';
oldGlobals.set('confirm',Object.getOwnPropertyDescriptor(globalThis,'confirm'));
globalThis.confirm=message=>{confirmations.push(message);return confirmResult;};
async function api(action,payload){
  requests.push([action,payload]);
  if(typeof action==='object'){
    if(action.action==='referenceExport')return {csv:'id,name\np1,制度一\n'};
    if(action.kind==='policy'&&deferredPolicy){const pending=deferredPolicy;deferredPolicy=null;return pending;}
    if(action.q==='没有')return {status,digest:status.digest,results:[],total:0,offset:0,nextOffset:null};
    return {status,digest:status.digest,results:action.kind==='policy'?[policy,{...policy,id:'p2',name:'制度二'}]:[classification],total:24,offset:action.offset||0,nextOffset:action.offset?null:12};
  }
  if(action==='referenceUpsert'){
    if(saveFailure)throw new Error(saveFailure);
    if(writePending)await new Promise(resolve=>{saveRelease=resolve;});
    return {entry:{...payload.entry,id:payload.entry.id||'new'},status};
  }
  if(action==='referenceRemove'){
    return {status};
  }
  if(action==='referenceImport')throw new Error('CSV导入失败示例');
  throw new Error('Unexpected '+action);
}
const sharedRequests=[],selectedChecklists=[];
async function sharedRequest(subpath,options={}){
  sharedRequests.push([subpath,options]);
  if(subpath==='admins'&&(options.method||'GET')==='GET'){
    return {
      admins:['curator1'],
      canAssign:true,
      directory:[
        {username:'curator1',realName:'张审管',deptPath:'审计部/综合室'},
        {username:'auditor2',realName:'李稽核',deptPath:'审计部/工程审计处'},
      ],
    };
  }
  if(subpath==='admins'&&options.method==='PUT'){
    return {admins:options.body.usernames};
  }
  if(subpath.startsWith('checklists/')&&subpath.endsWith('/bytes')&&options.raw){
    return {bytes:new Uint8Array([80,75,3,4]),mediaType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',url:'/services/platform/apps/audit/api/shared/'+subpath};
  }
  if(subpath.startsWith('checklists?')&&options.method==='POST'){
    return {checklists:[{id:'chk_2',name:'新上传事项库',fileName:'事项库.xlsx',bytes:options.body.byteLength,updatedBy:'curator1'}]};
  }
  if(subpath.startsWith('checklists/')&&options.method==='DELETE'){
    return {checklists:[]};
  }
  throw new Error('Unexpected sharedRequest '+subpath);
}
const Panel=createReferencePanel(React,{api,sharedRequest,saveFile:async(blob,name)=>{fileSaves.push({name,text:await blob.text()});if(fileError)throw Error(fileError);return {status:fileStatus,...(fileStatus==='saved'?{path:'C:/synthetic/'+name}:{})};},onNotice:value=>notices.push(value),onSelectChecklist:(file,id)=>selectedChecklists.push({name:file.name,id}),onEditState:value=>states.push(value),registerLeaveGuard:guard=>{leaveGuard=guard;return()=>{if(leaveGuard===guard)leaveGuard=null;};}});
const container=document.getElementById('root'),root=createRoot(container);
async function render(kind,extra={}){await act(async()=>{root.render(React.createElement(Panel,{kind,...extra}));});}
function button(label){const result=[...container.querySelectorAll('button')].find(node=>node.textContent===label);assert.ok(result,'button '+label);return result;}
async function click(label){await act(async()=>button(label).dispatchEvent(new window.MouseEvent('click',{bubbles:true})));}
async function inputText(node,value){await act(async()=>{const prototype=node.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(node,value);node.dispatchEvent(new window.Event('input',{bubbles:true}));});}
function policyText(){return container.querySelector('textarea');}
async function freshPolicy(){await act(async()=>root.render(null));await render('policy');await click('制度一 · 第一条');}
async function parentLeave(work){const state=leaveGuard?.getState()||{dirty:false,busy:false};if(state.busy)return false;if(state.dirty&&!globalThis.confirm('放弃参考库未保存修改？'))return false;let discarded=true;if(state.dirty)await act(async()=>{discarded=leaveGuard.discard();});if(discarded===false)return false;await work();return true;}
async function check(name,work){try{await work();checks++;console.log('PASS '+name);}catch(error){failures++;process.exitCode=1;console.error('FAIL '+name+': '+error.message);}}
try{
  await check('page-size',async()=>{await render('policy');assert.equal(requests[0][0].limit,12);assert.ok(container.textContent.includes('制度一 · 第一条'));});
  await check('reference list distinguishes waiting, an empty library, and a search miss',async()=>{
    await act(async()=>root.render(null));
    let release;deferredPolicy=new Promise(resolve=>{release=resolve;});
    await render('policy');
    assert.ok(container.textContent.includes('正在读取参考库'));
    assert.ok(container.textContent.includes('读取中'));
    assert.ok(!container.textContent.includes('暂无匹配条目'));
    assert.ok(!container.textContent.includes('0 条'));
    await act(async()=>release({status,digest:status.digest,results:[],total:0,offset:0,nextOffset:null}));
    assert.ok(container.textContent.includes('当前还没有条目'));
    assert.ok(container.textContent.includes('暂无条目'));
    assert.ok(!container.textContent.includes('暂无匹配条目'));
    await render('classification');await render('policy');
    const search=container.querySelector('input[aria-label=搜索参考库]');
    await inputText(search,'没有');await click('搜索');
    assert.ok(container.textContent.includes('暂无匹配条目'));
    assert.ok(container.textContent.includes('0 条匹配'));
    await render('classification');await render('policy');
  });
  await check('reference search and maintenance actions have separate compact controls',async()=>{
    const form=container.querySelector('form');assert.ok(form);
    assert.deepEqual([...form.querySelectorAll('button')].map(node=>node.textContent),['搜索'],'Search form contains only the search action');
    const file=container.querySelector('input[type=file]');assert.ok(file);assert.equal(file.closest('form'),null,'Import is a separate maintenance action');
    assert.equal(file.getAttribute('aria-label'),'导入 CSV','Compact upload keeps an accessible native file control');
    for(const label of ['新增','导出 CSV'])assert.equal(button(label).closest('form'),null,label+' remains outside the search form');
  });
  await check('full-policy-edit',async()=>{await click('制度一 · 第一条');assert.ok([...container.querySelectorAll('textarea')].some(node=>node.value==='完整政策原文'));});
  await check('CSV import uses an explicit keyboard accessible button without a click overlay',async()=>{
    const file=container.querySelector('input[type=file]'),choose=button('导入 CSV');
    assert.equal(choose.tagName,'BUTTON');assert.equal(choose.type,'button');assert.equal(file.hidden,true);assert.equal(file.tabIndex,-1);assert.equal(file.closest('label'),null);
    let dialogs=0;const clicked=event=>{event.preventDefault();dialogs++;};file.addEventListener('click',clicked);
    try{await click('导入 CSV');assert.equal(dialogs,1);choose.focus();assert.equal(document.activeElement,choose);}finally{file.removeEventListener('click',clicked);}
  });
  await check('reference CSV delegates exact generated bytes to native file saving',async()=>{
    await click('导出 CSV');assert.equal(fileSaves.length,1);assert.equal(fileSaves[0].name,'政策依据.csv');assert.equal(fileSaves[0].text,'id,name\np1,制度一\n');assert.ok(notices.at(-1).includes('C:/synthetic/政策依据.csv'));
    fileStatus='cancelled';await click('导出 CSV');assert.ok(notices.at(-1).includes('已取消导出'));
    fileError='合成CSV保存失败';await click('导出 CSV');assert.ok(container.textContent.includes(fileError));fileError='';fileStatus='saved';
  });
  await check('versioned-save',async()=>{await click('保存');assert.equal(requests.find(([action])=>action==='referenceUpsert')[1].digest,'version-one');});
  await check('same mounted Panel switches selected policy to classification and selected classification back to policy',async()=>{
    // No key is applied by the test: production ReferencePanel owns identity.
    await render('classification');assert.ok(container.textContent.includes('一级 — 二级 — 三级'));
    assert.ok(!container.textContent.includes('制度一 · 第一条'));assert.ok(!container.textContent.includes('完整政策原文'));
    await click('一级 — 二级 — 三级');assert.ok([...container.querySelectorAll('input')].some(node=>node.value==='三级'));
    await render('policy');assert.ok(container.textContent.includes('制度一 · 第一条'));assert.ok(!container.textContent.includes('一级 — 二级 — 三级'));
    assert.ok(![...container.querySelectorAll('input')].some(node=>node.value==='三级'),'旧分类编辑状态不能带入政策');
    await click('制度一 · 第一条');assert.ok([...container.querySelectorAll('textarea')].some(node=>node.value==='完整政策原文'));
  });
  await check('classification-fields',async()=>{
    await render('classification');await click('一级 — 二级 — 三级');
    for(const value of classification.levels)assert.ok([...container.querySelectorAll('input')].some(node=>node.value===value));
    assert.ok([...container.querySelectorAll('textarea')].some(node=>node.value==='示例'));
  });
  await check('bottom-error',async()=>{
    const input=container.querySelector('input[type=file]');
    Object.defineProperty(input,'files',{configurable:true,value:[{text:async()=> '切片\n坏内容'}]});
    await act(async()=>input.dispatchEvent(new window.Event('change',{bubbles:true})));
    assert.ok(container.querySelector('[role=alert]').textContent.includes('CSV导入失败示例'));
    assert.equal(container.querySelector('section').lastElementChild.getAttribute('role'),'alert');
  });
  await check('late request from unmounted policy cannot overwrite current classification',async()=>{
    let release;deferredPolicy=new Promise(resolve=>{release=resolve;});
    await render('policy');assert.ok(!container.textContent.includes('一级 — 二级 — 三级'));
    await render('classification');assert.ok(container.textContent.includes('一级 — 二级 — 三级'));
    await act(async()=>release({status,digest:status.digest,results:[{...policy,name:'已退出政策的迟到响应'}],total:1,offset:0,nextOffset:null}));
    assert.ok(container.textContent.includes('一级 — 二级 — 三级'));assert.ok(!container.textContent.includes('已退出政策的迟到响应'));
    await render('policy');assert.ok(container.textContent.includes('制度一 · 第一条'));
  });
  for(const [idx,destination] of ['制度二 · 第一条','下一页','新增','搜索'].entries())await check('dirty cancellation preserves fields when '+destination,async()=>{
    await freshPolicy();await inputText(policyText(),'未保存政策修改');
    await click(destination);
    const dialog=container.querySelector('[role=dialog]');
    assert.ok(dialog,'navigation must open Qingheng confirm modal');
    if(idx===0){
      await act(async()=>document.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    }else if(idx===1){
      await act(async()=>container.querySelector('.ad-confirm-scrim').dispatchEvent(new window.MouseEvent('click',{bubbles:true})));
    }else if(idx===2){
      await act(async()=>dialog.querySelector('[aria-label=关闭确认窗口]').dispatchEvent(new window.MouseEvent('click',{bubbles:true})));
    }else{
      await click('取消');
    }
    assert.equal(container.querySelector('[role=dialog]'),null,'confirm modal closes cleanly');
    assert.equal(confirmations.length,0,'internal ReferencePanel never invokes native globalThis.confirm');
    assert.equal(policyText()?.value,'未保存政策修改');
  });
  await check('parent kind and page leave use live dirty guard and cancel retains fields',async()=>{
    await freshPolicy();await inputText(policyText(),'离开前修改');confirmResult=false;
    assert.equal(await parentLeave(()=>render('classification')),false);assert.equal(policyText()?.value,'离开前修改');
    assert.equal(await parentLeave(async()=>{await act(async()=>root.render(null));}),false);assert.equal(policyText()?.value,'离开前修改');
    confirmResult=true;assert.equal(await parentLeave(()=>render('classification')),true);assert.ok(container.textContent.includes('一级 — 二级 — 三级'));
  });
  await check('opening and restoring snapshot are clean; confirmed discard never writes',async()=>{
    await freshPolicy();assert.deepEqual(leaveGuard.getState(),{dirty:false,busy:false});
    await inputText(policyText(),'修改');assert.equal(leaveGuard.getState().dirty,true);await inputText(policyText(),policy.text);assert.equal(leaveGuard.getState().dirty,false);
    await inputText(policyText(),'再修改');const count=requests.filter(([action])=>action==='referenceUpsert').length;
    await act(async()=>assert.equal(leaveGuard.discard(),true));assert.equal(policyText().value,policy.text);assert.equal(leaveGuard.getState().dirty,false);assert.equal(requests.filter(([action])=>action==='referenceUpsert').length,count);
  });
  await check('save errors and version conflicts preserve dirty values; successful save clears dirty',async()=>{
    await freshPolicy();await inputText(policyText(),'需要保存');
    for(const message of ['保存失败示例','409 参考库版本已变化']){saveFailure=message;await click('保存');assert.equal(policyText().value,'需要保存');assert.equal(leaveGuard.getState().dirty,true);assert.ok(container.querySelector('[role=alert]').textContent.includes(message));}
    saveFailure=null;await click('保存');assert.equal(leaveGuard.getState().dirty,false);assert.equal(policyText().value,'需要保存');
  });
  await check('pending write blocks both internal and parent leave until completion',async()=>{
    await freshPolicy();await inputText(policyText(),'保存中的内容');writePending=true;
    try{await click('保存');assert.equal(leaveGuard.getState().busy,true);assert.equal(button('下一页').disabled,true);assert.equal(await parentLeave(()=>render('classification')),false);assert.equal(leaveGuard.discard(),false);}
    finally{if(saveRelease)await act(async()=>saveRelease());writePending=false;}
    assert.deepEqual(leaveGuard.getState(),{dirty:false,busy:false});
  });
  await check('guard unregisters on unmount without cleanup state notifications',async()=>{
    await freshPolicy();const count=states.length;await act(async()=>root.render(null));assert.equal(leaveGuard,null);assert.equal(states.length,count);
  });
  await check('classification fields and example additions compare to the selected snapshot',async()=>{
    await render('classification');await click('一级 — 二级 — 三级');assert.equal(leaveGuard.getState().dirty,false);
    const input=[...container.querySelectorAll('input')].find(node=>node.value==='三级');await inputText(input,'新三级');assert.equal(leaveGuard.getState().dirty,true);
    await inputText(input,'三级');assert.equal(leaveGuard.getState().dirty,false);await click('添加示例');assert.equal(leaveGuard.getState().dirty,true);
    await act(async()=>leaveGuard.discard());assert.equal(container.querySelectorAll('textarea').length,1);assert.equal(leaveGuard.getState().dirty,false);
  });
  await check('dirty import cancellation makes no API write and retains buffer',async()=>{
    await freshPolicy();await inputText(policyText(),'导入前修改');const count=requests.length;
    const input=container.querySelector('input[type=file]');Object.defineProperty(input,'files',{configurable:true,value:[{text:async()=> 'synthetic csv'}]});
    await act(async()=>input.dispatchEvent(new window.Event('change',{bubbles:true})));
    assert.ok(container.querySelector('[role=dialog]'));
    await click('取消');
    assert.equal(requests.length,count);assert.equal(policyText().value,'导入前修改');assert.equal(leaveGuard.getState().dirty,true);
  });
  await check('confirmed internal navigation discards without saving; blank new entry is initially clean',async()=>{
    await freshPolicy();await inputText(policyText(),'确认放弃的编辑');const count=requests.filter(([action])=>action==='referenceUpsert').length;
    await click('制度二 · 第一条');
    assert.ok(container.querySelector('[role=dialog]'));
    await click('放弃修改');
    assert.equal(policyText().value,policy.text);assert.equal(leaveGuard.getState().dirty,false);assert.equal(requests.filter(([action])=>action==='referenceUpsert').length,count);
    await click('新增');assert.equal(policyText().value,'');assert.equal(leaveGuard.getState().dirty,false);await inputText(policyText(),'新条目');assert.equal(leaveGuard.getState().dirty,true);
  });
  await check('destructive delete buttons carry ad-danger and confirm via Qingheng modal',async()=>{
    await freshPolicy();
    const entryDel=button('删除');
    assert.ok(entryDel.classList.contains('ad-danger'),'reference entry delete button must carry ad-danger');
    await click('删除');
    let dlg=container.querySelector('[role=dialog]');
    assert.ok(dlg);
    await click('取消');
    assert.equal(requests.filter(([action])=>action==='referenceRemove').length,0);
    await click('删除');
    dlg=container.querySelector('[role=dialog]');
    await act(async()=>[...dlg.querySelectorAll('button')].find(b=>b.textContent==='删除').dispatchEvent(new window.MouseEvent('click',{bubbles:true})));
    assert.equal(requests.filter(([action])=>action==='referenceRemove').length,1);

    await render('checklists',{canManage:true,checklists:[{id:'chk_del',name:'待删模板',fileName:'待删.xlsx',bytes:1024,updatedBy:'张审管'}]});
    const chkDel=button('删除');
    assert.ok(chkDel.classList.contains('ad-danger'),'shared checklist delete button must carry ad-danger');
    await click('删除');
    dlg=container.querySelector('[role=dialog]');
    assert.ok(dlg);
    await act(async()=>[...dlg.querySelectorAll('button')].find(b=>b.textContent==='删除').dispatchEvent(new window.MouseEvent('click',{bubbles:true})));
    assert.ok(sharedRequests.some(([subpath,opts])=>subpath==='checklists/chk_del'&&opts.method==='DELETE'));
  });
  await check('read-only mode hides write controls and marks reference fields readOnly',async()=>{
    await act(async()=>root.render(null));
    await render('policy',{canManage:false});
    assert.ok(container.textContent.includes('只读 · 审计管理员统一维护'));
    const labels=[...container.querySelectorAll('button')].map(node=>node.textContent);
    for(const hidden of ['新增','导入 CSV','保存','删除'])assert.ok(!labels.includes(hidden),'read-only must hide '+hidden);
    await click('制度一 · 第一条');
    assert.equal(policyText().readOnly,true);
  });
  await check('shared checklists panel supports read-only selection and curator upload',async()=>{
    await act(async()=>root.render(null));
    await render('checklists',{canManage:false,checklists:[{id:'chk_1',name:'物资采购模板',fileName:'采购事项库.xlsx',bytes:2048,updatedBy:'张审管'}]});
    assert.ok(container.textContent.includes('只读 · 审计管理员维护公共标准事项库'));
    assert.ok(![...container.querySelectorAll('button')].some(node=>node.textContent==='删除'));
    await click('用于发起审计');
    assert.deepEqual(selectedChecklists,[{name:'采购事项库.xlsx',id:'chk_1'}]);
    await render('checklists',{canManage:true,checklists:[]});
    const uploadInput=container.querySelector('input[type=file]');
    Object.defineProperty(uploadInput,'files',{configurable:true,value:[{name:'事项库.xlsx',arrayBuffer:async()=>new Uint8Array([80,75,3,4]).buffer}]});
    await act(async()=>uploadInput.dispatchEvent(new window.Event('change',{bubbles:true})));
    assert.ok(container.textContent.includes('新上传事项库'));
  });
  await check('shared admins panel renders realName and deptPath and saves updated roster',async()=>{
    await act(async()=>root.render(null));
    await render('admins',{canManage:true});
    assert.ok(container.textContent.includes('张审管（curator1）'));
    assert.ok(container.textContent.includes('审计部/综合室'));
    assert.ok(container.textContent.includes('李稽核（auditor2）'));
    assert.ok(container.textContent.includes('审计部/工程审计处'));
    await click('设为审计管理员');
    assert.equal(leaveGuard.getState().dirty,true);
    await click('保存管理员配置');
    const putCall=sharedRequests.find(([subpath,opts])=>subpath==='admins'&&opts.method==='PUT');
    assert.ok(putCall);
    assert.deepEqual(putCall[1].body,{usernames:['auditor2','curator1']});
    assert.equal(leaveGuard.getState().dirty,false);
  });
}catch(error){failures++;console.error(error);process.exitCode=1;}
finally{
  await act(async()=>root.unmount());dom.window.close();
  for(const [key,descriptor]of oldGlobals){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
  console.log(JSON.stringify({checks,failures,renderer:'ReactDOM',verifies:['page-size','full-policy-edit','versioned-save','classification-fields','bottom-error','controlled-kind-switch','late-response-cleanup','dirty-internal-navigation','parent-leave-guard','exact-snapshot','save-error-retention','busy-leave-block','unmount-unregister']}));
}
