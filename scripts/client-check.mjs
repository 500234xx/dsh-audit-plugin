import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {registerAuditEntry} from '../src/client/audit-entry.js';
import {auditExecutionState,buildAuditNavigation} from '../src/client/audit-navigation.js';
import {createAuditSidebar} from '../src/client/audit-sidebar.js';
import {createAuditProcess} from '../src/client/audit-process.js';
import {createAuditTaskDelete} from '../src/client/audit-task-delete.js';
import * as confirmModalModule from '../src/client/confirm-modal.js';
import {createAuditTaskActions} from '../src/client/audit-task-actions.js';
import {EVIDENCE_PREVIEW_INJECT} from '../src/client/evidence-preview.js';
import * as stateModule from '../src/client/state.js';
import * as errorModule from '../src/client/errors.js';
import * as urlsModule from '../src/client/urls.js';
import * as libraryPickerModule from '../src/client/library-picker.js';
import {workspaceDisplayTitle} from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';

// Portable VM handler/contract regression, not DOM, DOCX fidelity or native E2E.
// Word (Univer buffer bridge), reference maintenance and preview have separately tested module boundaries.
const sourceFlag=process.argv.indexOf('--client-source'),checkFlag=process.argv.indexOf('--check');
let source=await readFile(sourceFlag>=0?process.argv[sourceFlag+1]:new URL('../src/client/client.js',import.meta.url),'utf8');
const selectedCheck=checkFlag>=0?process.argv[checkFlag+1]:null;
for(const statement of ["import { mount as mountWord } from './audit-word-editor.js';","import { createReferencePanel } from './references.js';","import { registerAuditEntry } from './audit-entry.js';","import { auditExecutionState, buildAuditNavigation } from './audit-navigation.js';","import { createAuditSidebar } from './audit-sidebar.js';","import { createAuditProcess } from './audit-process.js';","import { createEvidencePreview, EVIDENCE_PREVIEW_INJECT } from './evidence-preview.js';","import { createAuditTaskDelete } from './audit-task-delete.js';"]){assert.ok(source.includes(statement));source=source.replace(statement,'');}
source=source.replace("import './audit-ui.css';",'');
source=source.replace("import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';",'');
for(const statement of ["import { createInitialState, defaultStart, taskOpenPatch, clearTaskPatch, navigatedPatch, canStartAudit, startPatch, safeRandomUuid, safeClone } from './state.js';","import { describeError, sessionFailure, displayError, deleteFailure, isHtmlPayload, formatCleanHttpMessage, readSafeJsonResponse } from './errors.js';","import { hostApiUrl, checklistPreviewApiUrl, checklistTemplateDownloadUrl, supplementUploadApiUrl, libraryApiUrl, sharedApiUrl, sharedApiCandidates, rememberSharedApiBase, isWebSubpathMode, webUsername, platformRestartUrl, stripSnapshotHashPrefix } from './urls.js';","import { createLibraryPickerModal, fetchLibraryFile, formatBytes, mergeStagedFiles, MATERIALS_EXTENSIONS } from './library-picker.js';"]){assert.ok(source.includes(statement));source=source.replace(statement,'');}
for(const statement of ["import { createAuditTaskActions } from './audit-task-actions.js';","import { createConfirmModal } from './confirm-modal.js';"]){assert.ok(source.includes(statement));source=source.replace(statement,'');}
const base={sessionId:'session/甲',revision:7,workspace:'C:\\synthetic',items:[{id:'i1',title:'模型登记事项'}],project:{name:'合成项目',auditee:'',date:'',indexPrefix:''},records:[{id:'r1',itemId:'i1',outcome:'no_issue',index:'01',title:'合成事项',body:'已保存正文',attachments:'',feedback:'',findings:[],evidence:[
  {path:'资料\\合同 #50%.docx',locator:'原合同第3页签字处',quote:'合成引用',support:'合同签署事实',receiptId:'read-contract',origin:'text'},
  {path:'C:\\synthetic\\金额[甲].xlsx',locator:'明细表!B7',quote:'金额100元',support:'金额核查',receiptId:'read-excel',origin:'text',position:{sheet:'明细表',range:'B7:B7'}},
  {path:'文件.ofd',locator:'第3页',quote:'',observation:'页图签章',support:'签章核查',receiptId:'read-ofd',origin:'visual',visualCallId:'image-ofd',position:{page:3}},
  {path:'历史引用.pdf',locator:'第2页',quote:'旧未核验引用'},
]}],workpapers:[{id:'w1',index:'01',title:'合成底稿',body:'底稿事实',recordIds:['r1'],policies:[{id:'old',name:'旧制度快照',documentNumber:'旧号',article:'第一条',text:'成稿时制度原文'}]}]};
const originalChecklist={schemaVersion:1,path:'input/事项库.xlsx',name:'事项库.xlsx',digest:'source-digest',sheets:[{name:'原事项表',headerRow:1,columns:[{column:'A',label:'序号'},{column:'B',label:'审计事项'},{column:'C',label:'核查要求'}],merges:[],rows:[{key:'source-row2',itemId:'i1',sheet:'原事项表',row:2,range:'A2:C2',title:'原 Excel 事项名称',sequence:'01',cells:[],fields:[{column:'A',label:'序号',value:'01'},{column:'B',label:'审计事项',value:'原 Excel 事项名称'},{column:'C',label:'核查要求',value:'原表要求\n保留换行'}]}]}]};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const plain=value=>JSON.parse(JSON.stringify(value));
const text=node=>node==null?'':Array.isArray(node)?node.map(text).join(''):typeof node==='object'?text(node.children):String(node);
function nodes(node,test){if(node==null||typeof node!=='object')return [];if(Array.isArray(node))return node.flatMap(n=>nodes(n,test));return [...(test(node)?[node]:[]),...(node.children||[]).flatMap(n=>nodes(n,test))];}

async function harness(storage={launch:null,accepted:new Set(),receipts:new Set()},options={}){
  const requests=[],navigation=[],registrations=new Map(),registrationSpecs=new Map(),effects=[],hooks=new Map(),intervals=new Set(),windowEvents=new Map(),downloads=[],editors=[],hostCleanups=[],previews=[];
  const nativeFileSaves=[],fileSaveState={status:'saved',error:null};
  let activeHook,captured,confirm=true,legacy=false,missingResult=false,exportError=false,promptFailures=0,uploadFailures=0,beginFailures=0,saveError=false,wordLoadFailures=0,newWorkspaceError=false,holdGet,promptAckLoss=false,saveAckLoss=false,navigationProps,auditVisible=true;
  let result=structuredClone(base),live={running:false,pendingSubmissions:[],awaitingFirstTurn:false},nativeSubscriber;
  let nativeList={phase:'ready',ids:[base.sessionId],byId:{[base.sessionId]:{id:base.sessionId,running:false}},projectionsBySession:{}};
  let auditRows=options.auditRows,selectModelFailures=0,projectFailures=0;
  let libraryFail=Boolean(options.libraryFail),localLibraryImport=Boolean(options.localLibraryImport),libraryTree=options.libraryTree??{items:[{name:'2026竣工资料',path:'2026竣工资料',type:'directory',children:[{name:'计量事项库.xlsx',path:'2026竣工资料/计量事项库.xlsx',type:'file',size:128},{name:'尾款数电发票.ofd',path:'2026竣工资料/尾款数电发票.ofd',type:'file',size:256},{name:'竣工结算送审包.tar.gz',path:'2026竣工资料/竣工结算送审包.tar.gz',type:'file',size:512},{name:'现场录像.mp4',path:'2026竣工资料/现场录像.mp4',type:'file',size:64}]}]};
  let singleWorkspace=Boolean(options.singleWorkspace),sharedServiceEnabled=Boolean(options.sharedServiceEnabled),sharedBootstrap=options.sharedBootstrap??null,overlayBootstrap=options.overlayBootstrap??null,sharedHtmlError=Boolean(options.sharedHtmlError);
  let deleteError='',holdDelete,listError='',nativeArchivePanelSwitch=false,activePanel='audit-desktop';
  let modelCatalog=options.modelCatalog??{default:{provider:'audit-intranet',model:'qwen36-27b'},groups:[{id:'audit-intranet',name:'内网',models:[{id:'qwen36-27b',name:'qwen36-27b'}]},{id:'volces',name:'火山引擎',models:[{id:'ark-code-latest',name:'ark-code-latest',reasoning:{defaultEffort:'high',efforts:[{id:'high',name:'高'}]}}]}],failures:[]};
  const nativeBindings=new Map();
  const run={name:'合成项目',status:'running',workspace:'C:/synthetic',inputDirectory:'C:/synthetic/input',inputs:[],reads:[],errors:[]};
  const React={Fragment:'fragment',createElement:(type,props,...children)=>({type,props:props||{},children}),useSyncExternalStore(subscribe,get){const value=get();React.useEffect(()=>subscribe(()=>{}),[subscribe]);return value;},
    useState(initial){const i=activeHook.index++,store=activeHook.store;if(!store[i])store[i]={value:typeof initial==='function'?initial():initial};return [store[i].value,value=>{store[i].value=typeof value==='function'?value(store[i].value):value;}];},
    useRef(initial){const i=activeHook.index++,store=activeHook.store;return (store[i]??={value:{current:initial}}).value;},
    useEffect(fn,deps){const i=activeHook.index++,store=activeHook.store,old=store[i];if(!old||deps.some((value,index)=>!Object.is(value,old.deps[index]))){store[i]={deps,cleanup:old?.cleanup};effects.push(()=>{store[i].cleanup?.();store[i].cleanup=fn();});}},
    useCallback(fn){return fn;},
  };
  React.useLayoutEffect=React.useEffect;
  const createPortal=(child,target)=>React.createElement('portal',{target},child);
  function render(node,path='root',seen=new Set()){
    if(node==null||typeof node!=='object')return node;
    if(Array.isArray(node))return node.map((n,i)=>render(n,path+'/'+i,seen));
    if(typeof node.type==='function'){
      if(node.type.name==='AuditSidebar')navigationProps=node.props;
      const key=path+':'+node.type.name+':'+(node.props.key||'');seen.add(key);const previous=activeHook;activeHook={store:hooks.get(key)||[],index:0};hooks.set(key,activeHook.store);
      const child=node.type({...node.props,children:node.children.length===1?node.children[0]:node.children});activeHook=previous;return render(child,key,seen);
    }
    if(node.props.ref)node.props.ref.current??=element(node.type);
    return {...node,children:node.children.map((n,i)=>render(n,path+'/'+i,seen))};
  }
  const workspaceSnapshot={phase:'ready',archivedSessionIds:[],items:[{workspaceId:'ws',path:'C:\\synthetic',title:'合成项目',sessionIds:[base.sessionId]}]};
  // Native WorkspaceSource methods are prototype methods and require their receiver.
  class NativeSource {
    constructor(readSnapshot){this.readSnapshot=readSnapshot;this.listeners=new Set();this.subscriptions=0;}
    getSnapshot(){return this.readSnapshot();}
    subscribe(listener){this.subscriptions++;this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  }
  const workspaceSource=new NativeSource(()=>workspaceSnapshot),sessionSource=new NativeSource(()=>nativeList);
  function tree(slot='all'){
    const seen=new Set();
    const bound=key=>{const spec=registrationSpecs.get(key),injected=spec?.inject?.()||{},props={...injected,SessionProvider:({children})=>children,renderSlot:()=>null,wide:true,expandSidebar(){},useWorkspaces:select=>select(workspaceSnapshot),useSessions:select=>select(nativeList),usePanelInfo:select=>select({activePanelId:'audit-desktop'})};for(const [name,source]of Object.entries(injected.hooks||{}))props['use'+name[0].toUpperCase()+name.slice(1)]=select=>select(source.getSnapshot());return render(React.createElement(registrations.get(key),props),key,seen);};
    const output=slot==='all'||slot==='main'?[...(auditVisible?[bound('main')]:[]),...(registrations.has('shell.overlay')?[bound('shell.overlay')]:[])]:bound(slot);
    if(slot==='main'||slot==='all')for(const [key,store]of hooks)if((key.startsWith('main')||key.startsWith('shell.overlay'))&&!seen.has(key)){for(const hook of store)hook?.cleanup?.();hooks.delete(key);}
    return output;
  }
  async function settle(){for(let i=0;i<8;i++){tree();for(const effect of effects.splice(0))effect();await sleep(2);}return tree();}
  function button(label){const found=nodes(tree(),n=>n.type==='button'&&(text(n)===label||n.props['aria-label']===label))[0];assert.ok(found,'button '+label);return found;}
  async function click(label){await button(label).props.onClick();await settle();}
  function field(label){const direct=nodes(tree(),n=>(n.type==='input'||n.type==='textarea')&&n.props['aria-label']===label)[0];if(direct)return direct;const row=nodes(tree(),n=>(n.type==='label'&&text(n).startsWith(label))||(n.props.role==='group'&&n.props['aria-label']===label))[0];assert.ok(row,'field '+label);return nodes(row,n=>n.type==='input'||n.type==='textarea')[0];}
  const ok=value=>({ok:true,value});
  const context={slots:{inject:(_name,fn)=>{const value=fn();if(value?.[Symbol.iterator])return [...value];return value;},register:(spec,component)=>{registrations.set(spec.name,component);registrationSpecs.set(spec.name,spec);return()=>{};}},effect:fn=>{const cleanup=fn();if(cleanup)hostCleanups.push(cleanup);},
    fileActions:{save:async(source,mode)=>{const blob=await source.read(new AbortController().signal);nativeFileSaves.push({name:source.name,mode,bytes:Array.from(new Uint8Array(await blob.arrayBuffer()))});if(fileSaveState.error)throw Error(fileSaveState.error);if(fileSaveState.status==='saved')downloads.push(source.name);return {status:fileSaveState.status,...(fileSaveState.status==='saved'?{path:'C:/synthetic/downloads/'+source.name}:{})};}},
    layout:{selectPanel:id=>{activePanel=id;navigation.push(['panel',id]);}},uiWorkspace:{openSession:async id=>{requests.push({action:'nativeOpenSession',body:{sessionId:id}});if(newWorkspaceError)throw new Error('合成原生会话打开失败');navigation.push(['session',id]);}},
    sidebarRight:{openResource:(...args)=>{navigation.push(['resource',...plain(args)]);}},
    workspaces:{list:workspaceSource,async archiveSession(id){requests.push({action:'nativeArchive',body:{sessionId:id}});if(id==='orphan')throw new Error('原会话不存在');workspaceSnapshot.archivedSessionIds=[...new Set([...workspaceSnapshot.archivedSessionIds,id])];},async unarchiveSession(id){requests.push({action:'nativeUnarchive',body:{sessionId:id}});workspaceSnapshot.archivedSessionIds=workspaceSnapshot.archivedSessionIds.filter(value=>value!==id);}},sessions:{list:sessionSource,refresh:async()=>{},retain:id=>({ready:legacy?Promise.reject(new Error('旧会话不存在')):Promise.resolve({session:{getSnapshot:()=>live},eventSource:{subscribe:fn=>{nativeSubscriber=fn;return()=>{};}}}),release(){navigation.push(['release',id]);}})},
    remote:{workspace:{create:async payload=>(requests.push({action:'nativeWorkspace',body:plain(payload)}),ok({workspace:{workspaceId:'ws',path:payload.path}}))},session:{create:async payload=>{requests.push({action:'nativeSession',body:plain(payload)});storage.sessionAvailable=true;return ok({sessionId:payload.sessionId||'new-session'});},prompt:async payload=>{requests.push({action:'nativePrompt',body:plain(payload)});if(promptFailures-->0)return {ok:false,error:{message:'合成启动失败'}};storage.accepted.add(payload.requestId);if(promptAckLoss){promptAckLoss=false;return {ok:false,error:{message:'合成提交应答丢失'}};}return ok({accepted:true});},cancel:async()=>{live={...live,running:false};nativeSubscriber?.();return ok({});}}},
    fileUpload:{upload:async(s,file,name,signal,progress)=>{assert.equal(signal.aborted,false);progress({loaded:file.size,total:file.size});requests.push({action:'nativeUpload',body:{session:s,name}});if(name.endsWith('.zip')&&uploadFailures-->0)return {ok:false,error:{message:'合成上传失败'}};storage.receipts.add('receipt-'+name);return ok({receiptId:'receipt-'+name,file:{}});}},
  };
  if(options.preRestart)delete context.fileUpload;
  context.remote.session.modelCatalog=async()=>ok(plain(modelCatalog));
  context.remote.session.selectModel=async payload=>{requests.push({action:'nativeSelectModel',body:plain(payload)});if(selectModelFailures-->0)return {ok:false,error:{message:'合成模型选择失败'}};return ok({selected:payload});};
  async function fetchStub(url,options={}){
    const u=new URL(url,'http://synthetic'),body=typeof options.body==='string'?JSON.parse(options.body):undefined,action=body?.action||u.searchParams.get('action');
    requests.push({action:action||u.pathname,body:body?plain(body):undefined,method:options.method||'GET',url:u.href,headers:options.headers,credentials:options.credentials,bytes:options.body instanceof Uint8Array?Array.from(options.body):undefined});
    const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
    if(u.pathname==='/services/platform/api/instance/restart')return json({ok:true,spawn_url:'/hub/spawn/zhangsan'});
    const recover=()=>{if(!storage.launch)return null;const launch=plain(storage.launch);launch.sent=storage.accepted.has(launch.requestId);launch.missingFiles=[];if(storage.sessionAvailable!==undefined)launch.sessionAvailable=storage.sessionAvailable;if(!launch.sent)launch.files.forEach((file,index)=>{if(file.importedPath)return;if(!storage.receipts.has(file.receiptId)){delete file.receiptId;launch.missingFiles.push(index);}});return launch;};
    if(action==='launchRecover')return json({launch:recover()});
    if(action==='launchBegin'){
      if(beginFailures-->0)return json({error:{code:'LAUNCH_PENDING',message:'合成准备冲突'}},409);
      storage.launch={version:1,revision:1,requestId:body.requestId,sessionId:'session-'+body.requestId,title:body.title,target:body.target,model:body.model,workspacePath:body.workspacePath,...(body.scopeSelection?{scopeSelection:body.scopeSelection}:{}),files:body.files,prepared:false,sent:false};return json({launch:storage.launch});}
    if(action==='launchRevise'){
      assert.equal(body.requestId,storage.launch.requestId);assert.equal(body.revision,storage.launch.revision);
      assert.ok(!storage.launch.workspacePath&&!storage.launch.workspaceId&&!storage.launch.prepared&&!storage.launch.sent&&!storage.launch.files.some(file=>file.receiptId||file.attachmentId));
      storage.launch={...storage.launch,title:body.title,target:body.target,model:body.model,workspacePath:body.workspacePath,...(body.scopeSelection?{scopeSelection:body.scopeSelection}:{}),revision:storage.launch.revision+1};return json({launch:recover()});
    }
    if(action==='launchAbandon'){assert.equal(body.requestId,storage.launch.requestId);assert.ok(!storage.accepted.has(body.requestId));storage.launch=null;return json({abandoned:true});}
    if(action==='launchSave'){
      assert.equal(body.requestId,storage.launch.requestId);assert.equal(body.revision,storage.launch.revision);
      if(body.fileIndex!==undefined)storage.launch.files[body.fileIndex].receiptId=body.receiptId;
      storage.launch={...storage.launch,...recover(),...(body.model?{model:body.model}:{}),workspacePath:'C:/synthetic',workspaceId:body.workspaceId,prepared:true,revision:storage.launch.revision+1};if(saveAckLoss&&body.fileIndex===0){saveAckLoss=false;throw new Error('合成阶段应答丢失');}return json({launch:storage.launch});
    }
    if(u.pathname.endsWith('/api/dsh-web-library/tree'))return libraryFail?json({detail:'personal library unavailable'},404):json(libraryTree);
    if(u.pathname.endsWith('/api/dsh-web-library/download'))return new Response(new Uint8Array([80,75,3,4,9,9]),{status:200,headers:{'content-type':'application/octet-stream'}});
    if(u.pathname.endsWith('/checklist-preview')){
      const previewName=u.searchParams.get('name')||body?.name||'事项表.xlsx';
      return json({
        name:previewName,
        digest:'preview-digest-1',
        converted:false,
        totalRows:3,
        validRows:3,
        warnings:[],
        sheets:[{
          name:'审计事项清单',
          headerRow:1,
          note:null,
          columns:[{column:'A',label:'序号'},{column:'B',label:'审计事项'},{column:'C',label:'核查要求'}],
          rows:[
            {row:2,range:'A2:C2',sequence:'01',title:'招标采购合规性',source:`${previewName}#审计事项清单!A2:C2`,checkpointCount:2},
            {row:3,range:'A3:C3',sequence:'02',title:'合同签订与履约担保',source:`${previewName}#审计事项清单!A3:C3`,checkpointCount:3},
            {row:4,range:'A4:C4',sequence:'03',title:'竣工结算与数电发票验真',source:`${previewName}#审计事项清单!A4:C4`,checkpointCount:2},
          ],
        }],
      });
    }
    if(u.pathname.endsWith('/supplement')){
      const supName=u.searchParams.get('name')||'补充资料.pdf';
      return json({ok:true,imported:[{id:'sup-1',name:supName,path:`项目审计专员/审计资料/run-sup/${supName}`,bytes:options.body?.byteLength||16,role:'materials',digest:'sup-d1'}]});
    }
    if(u.pathname.endsWith('/document')){
      if(options.method==='POST')return saveError?json({error:{message:'合成Word冲突'}},409):json({digest:'saved',edited:true,sourceRevision:result.revision,analysisChanged:false});
      if(wordLoadFailures>0){wordLoadFailures--;return json({error:{message:'合成Word读取失败'}},500);}
      return new Response(new Uint8Array([80,75,3,4]),{headers:{etag:'"old"','x-document-edited':'false','x-source-revision':String(result.revision),'x-analysis-changed':'false'}});
    }
    if(u.pathname.endsWith('/download')){
      const dlKind=u.searchParams.get('kind');
      if(dlKind==='template'){
        return new Response(new Uint8Array([80,75,3,4,5,5]),{headers:{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent('标准审计事项表模板.xlsx')}`}});
      }
      if(dlKind==='ledger'){
        return new Response(new Uint8Array([80,75,3,4,7,7]),{headers:{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent('合成项目-审计核查台账.xlsx')}`}});
      }
      return new Response(new Uint8Array([80,75,3,4]));
    }
    const portalHtml='<!DOCTYPE html><html lang="zh-CN"><head><title>渝电小信 · 访问提示</title></head><body>404</body></html>';
    const html404=()=>new Response(portalHtml,{status:404,headers:{'content-type':'text/html; charset=utf-8'}});
    if(u.pathname==='/services/platform/apps/audit/api/shared/bootstrap')return sharedBootstrap?json(sharedBootstrap):(sharedHtmlError?html404():json({detail:'not enabled'},404));
    if(u.pathname==='/services/audit/api/shared/bootstrap')return overlayBootstrap?json(overlayBootstrap):(sharedHtmlError?html404():json({detail:'not enabled'},404));
    if((u.pathname.startsWith('/services/platform/apps/audit/api/shared/checklists/')||u.pathname.startsWith('/services/audit/api/shared/checklists/'))&&u.pathname.endsWith('/bytes')){
      return new Response(new Uint8Array([80,75,3,4,1,2,3,4]),{status:200,headers:{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}});
    }
    if(action==='import-library'){
      if(!localLibraryImport)return json({error:{code:'UNKNOWN_ACTION',message:'未知操作'}},404);
      if(body?.dryRun){
        const files=(body.paths||[]).map(p=>({path:p,name:String(p).split('/').pop(),bytes:4096}));
        return json({ok:true,mode:'local',files});
      }
      if(!body?.requestId&&body?.sessionId){
        const imported=(body.files||[]).map((f,idx)=>({id:'sup-lib-'+idx,path:'项目审计专员/审计资料/run-local/'+f.name,name:f.name,bytes:4096,role:f.role||'materials'}));
        return json({ok:true,imported});
      }
      assert.equal(body.requestId,storage.launch.requestId);assert.equal(body.revision,storage.launch.revision);
      const importedPath='项目审计专员/审计资料/run-local/'+body.name;
      storage.launch.files[body.fileIndex]={...storage.launch.files[body.fileIndex],libraryPath:body.path,importedPath,digest:'sha-local-'+body.fileIndex,attachmentId:'library:local-'+body.fileIndex};
      storage.launch={...storage.launch,...recover(),workspacePath:'C:/synthetic',workspaceId:body.workspaceId,prepared:true,revision:storage.launch.revision+1};
      return json({ok:true,imported:[{path:importedPath,name:body.name,bytes:4096,role:body.role}],launch:storage.launch});
    }
    if(action==='environment')return json({singleWorkspace,sharedServiceEnabled,libraryLocalImport:localLibraryImport});
    if(action==='list')return listError?json({error:{message:listError}},500):json({items:auditRows??[{sessionId:result.sessionId,workspace:result.workspace,projectName:result.project.name,recordCount:1,workpaperCount:1,createdAt:'2026-01-01',updatedAt:'2026-05-01',status:'running'}],warnings:[]});
    if(action==='deleteRun'){
      if(holdDelete)await holdDelete;
      if(deleteError)return json({error:{code:'DELETE_FAILED',message:deleteError}},409);
      auditRows=(auditRows||[]).filter(run=>run.sessionId!==body.sessionId);
      workspaceSnapshot.archivedSessionIds=[...new Set([...workspaceSnapshot.archivedSessionIds,body.sessionId])];
      if(nativeArchivePanelSwitch)activePanel='sessions';
      return json({deleted:true,sessionId:body.sessionId,archived:true});
    }
    if(action==='session')return legacy?json({error:{code:'RUN_NOT_FOUND',message:'旧轮次不存在'}},404):json({run,checklists:[originalChecklist],checklistWarnings:[]});
    if(action==='get'){const capturedResult=structuredClone(result);if(holdGet){const wait=holdGet;holdGet=null;await wait;}return missingResult?json({error:{code:'NOT_FOUND',message:'尚无记录'}},404):json({result:capturedResult,warnings:[]});}
    if(action==='documentVersions')return json({versions:[]});
    if(action==='save'){result={...body.result,revision:result.revision+1};return json({result,warnings:[]});}
    if(action==='export')return exportError?json({error:{message:'合成导出失败'}},500):json({directory:'C:/synthetic/result',warnings:[]});
    if(action==='createProject'){if(projectFailures-->0)return json({error:{code:'PROJECT_EXISTS',message:'同名项目工作区已存在，请选择该工作区或使用其他名称'}},409);if(body.requestId){storage.launch={...storage.launch,workspacePath:'C:/synthetic',revision:storage.launch.revision+1};return json({workspacePath:'C:/synthetic',launch:storage.launch});}return json({workspacePath:'C:/synthetic'});}
    if(action==='prepareRun')return json({run});
    if(action==='references')return json({results:[]});
    throw new Error('Unexpected request '+action);
  }
  function element(type){return {type,className:'',hidden:false,inert:false,ariaHidden:null,textContent:'',parentNode:null,children:[],setAttribute(name,value){if(name==='hidden')this.hidden=value!=='false';else if(name==='aria-hidden')this.ariaHidden=value;else this[name]=value;},appendChild(child){child.remove();this.children.push(child);child.parentNode=this;return child;},append(...nodes){for(const node of nodes)this.appendChild(node);},remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(child=>child!==this);this.parentNode=null;},click(){if(type==='a')downloads.push(this.download);if(type==='input')requests.push({action:'nativeFileDialog'});}};}
  const docEvents=new Map();
  const document={createElement:element,head:{append(){}},body:element('body'),hidden:false,addEventListener:(name,fn)=>docEvents.set(name,fn),removeEventListener:name=>docEvents.delete(name)};
  const location={hash:'',pathname:options.pathname||'',href:'http://synthetic'+(options.pathname||'/')};const window={__ModuleLoader__:{load:value=>{captured=value;}},location,confirm:()=>confirm,history:{replaceState(_state,_title,url){location.hash=String(url).slice(String(url).indexOf('#'));}},addEventListener:(name,fn)=>windowEvents.set(name,fn),removeEventListener:name=>windowEvents.delete(name)};
  class Chrome109URLSearchParams extends URLSearchParams { get size() { return undefined; } }
  const ParamsCtor = options.chrome109Params ? Chrome109URLSearchParams : URLSearchParams;
  class TestURL extends URL{static createObjectURL(){return 'blob:synthetic';}static revokeObjectURL(){}}
  async function mountWord(_container,options){let dirty=false;const editor={destroyed:false,options,get dirty(){return dirty;},change(){dirty=true;options.onDirty(true);},async save(){await options.onSave(new Uint8Array([80,75,9,9]));dirty=false;options.onDirty(false);},destroy(){this.destroyed=true;}};editors.push(editor);return editor;}
  function createEvidencePreview(R,{ctx,Modal,fileName}){
    assert.equal(R,React);assert.equal(ctx,context);assert.equal(typeof Modal,'function');assert.equal(typeof fileName,'function');
    return {children:{'audit.evidence.preview':{kind:'single',scope:'session'}},register(){},EvidencePreviewModal(props){
      assert.equal(typeof props.SessionProvider,'function');assert.equal(typeof props.renderSlot,'function');
      previews.push({sessionId:props.sessionId,itemTitle:props.itemTitle,evidence:plain(props.evidence)});
      return React.createElement('section',{role:'dialog','aria-label':'证据原文'},props.itemTitle,React.createElement('button',{type:'button',onClick:props.onClose},'关闭证据弹窗'));
    }};
  }
  const resolvedUrls=typeof urlsModule!=='undefined'?urlsModule:await import('../src/client/urls.js');
  resolvedUrls.resetSharedApiBase?.();
  const resolvedLibraryPicker=typeof libraryPickerModule!=='undefined'?libraryPickerModule:await import('../src/client/library-picker.js');
  const resolvedConfirmModal=typeof confirmModalModule!=='undefined'?confirmModalModule:await import('../src/client/confirm-modal.js');
  const referencePanelCapture={deps:null,props:null};
  vm.runInNewContext(source,{window,document,location,React,mountWord,registerAuditEntry,auditExecutionState,buildAuditNavigation,createAuditSidebar,createAuditProcess,createAuditTaskDelete,createConfirmModal:resolvedConfirmModal.createConfirmModal,createAuditTaskActions,workspaceDisplayTitle,createEvidencePreview,EVIDENCE_PREVIEW_INJECT,createPortal,createReferencePanel:(_R,deps)=>{referencePanelCapture.deps=deps;return props=>{referencePanelCapture.props=props;return React.createElement('p',{},'参考库模块独立测试');};},__AUDIT_WORD_CSS__:'',...stateModule,...errorModule,...resolvedUrls,...resolvedLibraryPicker,File:typeof File==='function'?File:undefined,fetch:fetchStub,URL:TestURL,URLSearchParams:ParamsCtor,structuredClone,AbortController,Uint8Array,crypto:{randomUUID},setTimeout:(fn,ms)=>ms>=10000?0:setTimeout(fn,ms),clearTimeout,setInterval:fn=>(intervals.add(fn),fn),clearInterval:fn=>intervals.delete(fn),queueMicrotask,console});
  context.sessions.binding=id=>nativeBindings.get(id);
  const plugin=captured.factory(name=>{
    if(name==='react')return React;
    if(name==='react-dom')return {createPortal};
    if(name==='@deepseek-ai/dsh-client-ui-primitives'){
      const names=['FileTypeIcon','ReferenceIconRegular','IconChecklistOutlineRegular','IconTrashOutlineRegular','IconProjectAddOutlineRegular','IconClockOutlineRegular','IconDatabaseOutlineRegular','IconChevronRightOutlineRegular','IconArchiveOutlineRegular','IconSaveOutlineRegular','IconDownloadOutlineRegular'];
      return {Modal:({children,...props})=>React.createElement('dialog',props,children),Tooltip:({children})=>children,
        ...Object.fromEntries(names.map(icon=>[icon,()=>React.createElement('svg',{'aria-hidden':true})]))};
    }
    throw new Error('Unexpected native platform dependency '+name);
  });plugin.apply(context);await settle();
  return {plugin,requests,navigation,registrations,registrationSpecs,downloads,nativeFileSaves,fileSaveState,editors,previews,referencePanelCapture,tree,settle,button,click,field,run,storage,location,dom:document,nativeSources:{workspace:workspaceSource,session:sessionSource},
    async open(id=result.sessionId){location.hash='#audit-desktop?session='+encodeURIComponent(id);windowEvents.get('hashchange')();await settle();},
    async poll(){for(const fn of intervals)fn();await settle();},
    set(values){if('beginFailures'in values)beginFailures=values.beginFailures;if('wordLoadFailures'in values)wordLoadFailures=values.wordLoadFailures;if('confirm'in values)confirm=values.confirm;if('legacy'in values)legacy=values.legacy;if('missingResult'in values)missingResult=values.missingResult;if('exportError'in values)exportError=values.exportError;if('saveError'in values)saveError=values.saveError;if('newWorkspaceError'in values)newWorkspaceError=values.newWorkspaceError;if('promptFailures'in values)promptFailures=values.promptFailures;if('uploadFailures'in values)uploadFailures=values.uploadFailures;if('promptAckLoss'in values)promptAckLoss=values.promptAckLoss;if('saveAckLoss'in values)saveAckLoss=values.saveAckLoss;if('holdGet'in values)holdGet=values.holdGet;if(values.result)result=values.result;if(values.live){live=values.live;nativeSubscriber?.();}},
    route:()=>location.hash,setRoute:value=>{location.hash=value;},
    deletionFailures(values){if('error'in values)deleteError=values.error;if('hold'in values)holdDelete=values.hold;if('listError'in values)listError=values.listError;if('nativePanelSwitch'in values)nativeArchivePanelSwitch=values.nativePanelSwitch;},
    activePanel:()=>activePanel,
    unload(){let prevented=false;windowEvents.get('beforeunload')({preventDefault(){prevented=true;}});return prevented;},
    setCatalog(value){nativeList=value;},
    setModels(value){modelCatalog=value;},
    failModelSelection(){selectModelFailures++;},
    failProjectCreation(){projectFailures++;},
    selectNativePanel(active){auditVisible=active;},
    setDocumentHidden(hidden){document.hidden=hidden;docEvents.get('visibilitychange')?.();},
    intervalCount:()=>intervals.size,
    workspaceSnapshot,nativeBindings,
    historyActions(){tree();return {...navigationProps,hooks:{audit:{getSnapshot:()=>{tree();return navigationProps.useAudit(value=>value);}}}};},
    async setAuditRows(value){auditRows=value;for(const fn of intervals)fn();await settle();},
    cleanup(){for(const store of hooks.values())for(const hook of store)hook?.cleanup?.();for(const cleanup of hostCleanups.reverse())cleanup();},
  };
}

function deleteDialog(h){return nodes(h.tree(),node=>node.type==='dialog'&&node.props.title==='删除审计任务')[0];}
function deleteButton(dialog,label){const button=nodes(dialog,node=>node.type==='button'&&text(node)===label)[0];assert.ok(button,'deletion dialog button '+label);return button;}
function confirmDialog(h){return nodes(h.tree(),node=>node.type==='dialog'&&String(node.props.className||'').includes('ad-confirm-dialog'))[0];}
async function answerConfirm(h,accept=true,via='button'){
  const dlg=confirmDialog(h);
  assert.ok(dlg,'expected Qingheng confirm modal');
  if(!accept&&via==='onClose'){dlg.props.onClose();await h.settle();return;}
  if(!accept&&via==='closeX'){const x=nodes(dlg,n=>n.type==='button'&&n.props['aria-label']==='关闭确认窗口')[0];assert.ok(x);x.props.onClick();await h.settle();return;}
  const btn=accept
    ? nodes(dlg,n=>n.type==='button'&&text(n)!=='取消'&&n.props['aria-label']!=='关闭确认窗口')[0]
    : nodes(dlg,n=>n.type==='button'&&text(n)==='取消')[0];
  assert.ok(btn,'confirm dialog action button');
  btn.props.onClick();
  await h.settle();
}
async function clickAndAnswerConfirm(h,label,accept=true,via='button'){
  const pending=Promise.resolve(h.button(label).props.onClick());
  await h.settle();
  await answerConfirm(h,accept,via);
  await pending;
  await h.settle();
}
let checks=0;async function check(name,fn){if(selectedCheck&&name!==selectedCheck)return;const h=await harness();try{await fn(h);checks++;console.log('PASS '+name);}finally{h.cleanup();}}
await check('page audit applies the chosen native model before upload and admission',async h=>{
  const model=nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='审计模型')[0];
  assert.ok(model,'发起审计必须提供模型选择');
  assert.equal(model.props.value,JSON.stringify(['audit-intranet','qwen36-27b']));
  model.props.onChange({target:{value:JSON.stringify(['volces','ark-code-latest'])}});await h.settle();
  const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const selection=h.requests.find(r=>r.action==='nativeSelectModel'),prompt=h.requests.find(r=>r.action==='nativePrompt');
  assert.ok(selection&&prompt);assert.equal(selection.body.sessionId,prompt.body.sessionId);
  assert.deepEqual({...selection.body,sessionId:undefined},{provider:'volces',model:'ark-code-latest',reasoningEffort:'high',sessionId:undefined});
  assert.equal(h.requests.find(r=>r.action==='nativeSession').body.model,undefined,'原生create不接受model');
  assert.ok(h.requests.indexOf(selection)<h.requests.findIndex(r=>r.action==='nativeUpload'));
  assert.deepEqual(h.storage.launch.model,{provider:'volces',model:'ark-code-latest',reasoningEffort:'high'});
});
await check('failed model selection preserves one prepared session and cannot submit silently',async h=>{
  h.failModelSelection();const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('合成模型选择失败'));
  assert.equal(h.requests.filter(r=>r.action==='nativePrompt').length,0);
  assert.equal(h.requests.filter(r=>r.action==='nativeUpload').length,0);
  await h.click('继续上传并开始');
  assert.equal(h.requests.filter(r=>r.action==='nativeSession').length,1);
  assert.equal(h.requests.filter(r=>r.action==='nativePrompt').length,1);
});
await check('pending model missing from refreshed catalog stays visible and reselectable before admission',async h=>{
  h.set({promptFailures:1});const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  h.setModels({default:{provider:'other',model:'other'},groups:[{id:'other',name:'其他',models:[{id:'other',name:'other'}]}],failures:[]});
  await h.click('参考库');await h.click('发起审计');
  const select=nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='审计模型')[0];
  assert.equal(select.props.value,'','失效模型不得继续作为可提交值');
  assert.equal(Boolean(select.props.disabled),false,'未提交的任务必须允许重新选择模型');
  const placeholder=nodes(select,n=>n.type==='option'&&n.props.value==='')[0];
  assert.match(text(placeholder),/原模型已不可用/);
  const option=nodes(select,n=>n.type==='option'&&n.props.value===JSON.stringify(['audit-intranet','qwen36-27b']))[0];
  assert.ok(option,'仍须显示原模型身份供用户识别');assert.match(text(option),/qwen36-27b/);
  assert.equal(option.props.disabled,true);assert.ok(text(h.tree()).includes('原审计模型已不在当前模型列表中'));
  assert.equal(h.requests.filter(r=>r.action==='nativePrompt').length,1);
});
await check('prepared task can replace a vanished model and retry without duplicating receipts or identity',async h=>{
  h.set({promptFailures:1});const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  h.setModels({default:{provider:'other',model:'other'},groups:[{id:'other',name:'其他',models:[{id:'other',name:'other'}]}],failures:[]});
  await h.click('参考库');await h.click('发起审计');
  const select=nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='审计模型')[0];
  select.props.onChange({target:{value:JSON.stringify(['other','other'])}});await h.settle();
  await h.click('继续上传并开始');
  const modelSave=h.requests.filter(r=>r.action==='launchSave'&&r.body.model).at(-1);
  assert.deepEqual(modelSave.body.model,{provider:'other',model:'other'});
  assert.equal(h.requests.filter(r=>r.action==='nativeSelectModel').at(-1).body.model,'other');
  const prompts=h.requests.filter(r=>r.action==='nativePrompt');assert.equal(prompts.length,2);
  assert.equal(prompts[1].body.sessionId,prompts[0].body.sessionId);assert.equal(prompts[1].body.requestId,prompts[0].body.requestId);
  assert.equal(h.requests.filter(r=>r.action==='nativeUpload').length,2,'Replacing a model must not re-upload admitted receipts');
});
await check('failed run opens its original chat for model change without resubmitting',async h=>{
  h.run.status='failed';h.set({live:{running:false,lastAgentError:'no API key'}});await h.open();
  await h.click('打开会话');
  assert.equal(h.requests.find(r=>r.action==='nativeOpenSession').body.sessionId,base.sessionId);
  assert.equal(h.requests.filter(r=>['nativeSession','nativeUpload','nativePrompt'].includes(r.action)).length,0);
});
await check('audit extension preserves native DSH workspace and conversation renderers',async h=>{
  assert.equal(h.registrations.has('sidebar.workspaces'),false,'审计不得替换原生工作区列表');
  assert.equal(h.registrations.has('conversation.chat.node'),false,'审计不得隐藏原生工具调用卡片');
  assert.equal(h.registrations.has('sidebar.brand.mark'),false,'保留原生品牌');
  assert.equal(h.registrations.has('sidebar.panellist'),true,'仅追加审计面板入口');
});
await check('native panel navigation preserves the same unsaved audit Word editor',async h=>{
  await h.open();await h.click('审计成果');const editor=h.editors.at(-1);editor.change();await h.settle();
  h.selectNativePanel(false);await h.settle();assert.equal(editor.destroyed,false,'原生导航切出审计不能销毁未保存Word');
  const parking=h.dom.body.children.find(node=>node.className==='ad-panel-parking');
  assert.ok(parking,'离开面板后工作台停靠在 body');
  assert.equal(parking.hidden,true);assert.equal(parking.inert,true);assert.equal(parking.ariaHidden,'true');
  assert.ok(parking.children.some(node=>node.className==='ad-panel-root'),'未保存工作台留在停靠容器内');
  h.selectNativePanel(true);await h.settle();assert.equal(h.editors.at(-1),editor,'返回审计应继续同一个编辑实例');assert.equal(editor.dirty,true);
  assert.equal(parking.children.some(node=>node.className==='ad-panel-root'),false,'回到面板后工作台离开停靠容器');
  assert.equal(h.requests.filter(row=>row.action==='/api/audit-desktop/document'&&row.method==='POST').length,0,'切原生面板不自动保存或丢弃');
});
await check('project name conflict allows correction without reselecting files or duplicating the task',async h=>{
  h.failProjectCreation();const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'已存在的项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('同名项目工作区已存在'));
  const first=plain(h.storage.launch),name=h.field('项目名称');
  assert.equal(Boolean(name.props.readOnly||name.props.disabled),false,'An uncreated task must allow name correction');
  assert.equal(nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file').length,2,'Recovery must not duplicate the file choosers');
  name.props.onChange({target:{value:'修正后的项目'}});await h.settle();
  assert.equal(h.requests.filter(row=>row.action==='createProject').length,1,'Editing does not automatically retry');
  await h.click('继续上传并开始');
  assert.equal(h.storage.launch.title,'修正后的项目');assert.equal(h.storage.launch.requestId,first.requestId);assert.equal(h.storage.launch.sessionId,first.sessionId);
  assert.equal(h.requests.filter(row=>row.action==='launchBegin').length,1);assert.equal(h.requests.filter(row=>row.action==='nativeSession').length,1);assert.equal(h.requests.filter(row=>row.action==='nativeUpload').length,2);assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,1);
});
await check('project conflict can be resumed in an existing workspace with a newly selected model',async h=>{
  h.failProjectCreation();const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'已有项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const project=nodes(h.tree(),node=>node.type==='select'&&node.props['aria-label']==='审计项目')[0];assert.ok(project);assert.equal(Boolean(project.props.disabled),false);
  project.props.onChange({target:{value:'ws'}});
  const model=nodes(h.tree(),node=>node.type==='select'&&node.props['aria-label']==='审计模型')[0];assert.equal(Boolean(model.props.disabled),false);model.props.onChange({target:{value:JSON.stringify(['volces','ark-code-latest'])}});await h.settle();
  await h.click('继续上传并开始');
  assert.equal(h.storage.launch.target,'ws');assert.equal(h.storage.launch.title,'合成项目');assert.equal(h.requests.filter(row=>row.action==='createProject').length,1);
  assert.deepEqual(h.requests.find(row=>row.action==='nativeSelectModel').body.provider,'volces');assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,1);
});
await check('file selection requires its button and cancelled dialogs retain selected files',async h=>{
  const pickers=nodes(h.tree(),node=>node.props.className==='ad-file-picker');assert.equal(pickers.length,2);
  assert.ok(pickers.every(picker=>picker.type!=='label'&&!picker.props.onClick),'Card headings and filenames must not activate uploads');
  const input=nodes(pickers[0],node=>node.type==='input')[0];assert.equal(input.props.hidden,true);assert.equal(input.props.tabIndex,-1);
  const choose=nodes(pickers[0],node=>node.type==='button')[0];assert.ok(choose);assert.equal(choose.props.type,'button');await choose.props.onClick();
  assert.equal(h.requests.filter(row=>row.action==='nativeFileDialog').length,1);
  input.props.onChange({target:{files:[{name:'选中的事项.xlsx',size:10}]}});await h.settle();
  h.field('审计事项库').props.onChange({target:{files:[]}});await h.settle();
  assert.ok(text(h.tree()).includes('选中的事项.xlsx'),'Cancelling selection must not clear the prior file');assert.equal(h.requests.filter(row=>row.action==='launchBegin').length,0);
});
await check('reopened project conflict permits rename and original file reselection before one submission',async h=>{
  h.failProjectCreation();const files=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  files[0].props.onChange({target:{files:[{name:'原事项.xlsx',size:10}]}});files[1].props.onChange({target:{files:[{name:'原资料.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const first=plain(h.storage.launch),fresh=await harness(h.storage);
  try{
    const name=fresh.field('项目名称');assert.equal(name.props.readOnly,false);name.props.onChange({target:{value:'重开后更正名称'}});await fresh.settle();
    assert.equal(fresh.button('继续上传并开始').props.disabled,true);
    fresh.field('补选 原事项.xlsx').props.onChange({target:{files:[{name:'其他事项.xlsx',size:10}]}});await fresh.settle();
    assert.ok(text(fresh.tree()).includes('请选择原文件：原事项.xlsx'));assert.equal(fresh.requests.filter(row=>row.action==='nativeUpload').length,0);
    fresh.field('补选 原事项.xlsx').props.onChange({target:{files:[{name:'原事项.xlsx',size:10}]}});await fresh.settle();
    fresh.field('补选 原资料.zip').props.onChange({target:{files:[{name:'原资料.zip',size:20}]}});await fresh.settle();await fresh.click('继续上传并开始');
    assert.equal(fresh.storage.launch.requestId,first.requestId);assert.equal(fresh.storage.launch.sessionId,first.sessionId);assert.equal(fresh.storage.launch.title,'重开后更正名称');assert.equal(fresh.requests.filter(row=>row.action==='nativePrompt').length,1);
  }finally{fresh.cleanup();}
});
await check('bound upload recovery keeps project fixed and offers only the missing attachment',async h=>{
  h.set({uploadFailures:1});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'原资料.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.equal(h.field('项目名称').props.readOnly,true);
  const pickers=nodes(h.tree(),node=>node.props.className==='ad-file-picker');assert.equal(pickers.length,2);
  assert.equal(nodes(pickers[0],node=>node.type==='input')[0].props.disabled,true);
  await h.click('继续上传并开始');assert.equal(h.requests.filter(row=>row.action==='launchRevise').length,0);assert.equal(h.requests.filter(row=>row.action==='nativeUpload'&&row.body.name==='事项库.xlsx').length,1);
});
await check('host restart restores original pending identity and requires original file reselection',async h=>{
  h.set({promptFailures:1});let inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const first=h.requests.find(request=>request.action==='nativePrompt').body;h.storage.receipts.clear();
  const fresh=await harness(h.storage);try{
    assert.ok(text(fresh.tree()).includes('请补选原文件'));assert.ok(fresh.field('补选 事项库.xlsx'));assert.equal(fresh.requests.filter(row=>row.action==='nativePrompt'||row.action==='nativeSession').length,0,'启动恢复只核对事实，不自动提交');
    fresh.field('补选 事项库.xlsx').props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});fresh.field('补选 真实项目.zip').props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await fresh.settle();await fresh.click('继续上传并开始');
    const second=fresh.requests.find(request=>request.action==='nativePrompt').body;
    assert.equal(second.requestId,first.requestId);assert.equal(second.sessionId,first.sessionId);assert.equal(fresh.requests.filter(row=>row.action==='nativeSession').length,0);assert.equal(fresh.requests.filter(row=>row.action==='nativeUpload').length,2);
  }finally{fresh.cleanup();}
});
await check('missing native conversation is recreated for the same staged task and lost receipts are re-requested',async h=>{
  h.set({promptFailures:1});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const first=h.requests.find(request=>request.action==='nativePrompt').body,launch=plain(h.storage.launch);
  h.storage.receipts.clear();h.storage.sessionAvailable=false;
  const fresh=await harness(h.storage);try{
    assert.ok(text(fresh.tree()).includes('原对话记录已不存在'),'恢复时必须说明对话记录缺失');
    assert.ok(fresh.field('补选 事项库.xlsx'));assert.ok(fresh.field('补选 真实项目.zip'));
    fresh.field('补选 事项库.xlsx').props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});
    fresh.field('补选 真实项目.zip').props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await fresh.settle();
    await fresh.click('继续上传并开始');
    const sessions=fresh.requests.filter(request=>request.action==='nativeSession');
    assert.equal(sessions.length,1,'缺失的原生会话必须用原身份重建一次');
    assert.equal(sessions[0].body.sessionId,launch.sessionId);
    assert.ok(fresh.requests.filter(request=>request.action==='nativeWorkspace').length>=1,'工作区注册也要重新核对');
    assert.equal(fresh.requests.filter(request=>request.action==='nativeUpload').length,2,'原会话丢失后上传收据必须重新提交附件');
    const second=fresh.requests.find(request=>request.action==='nativePrompt').body;
    assert.equal(second.sessionId,first.sessionId);assert.equal(second.requestId,first.requestId);
    assert.equal(fresh.storage.launch.requestId,launch.requestId);assert.equal(fresh.storage.launch.sessionId,launch.sessionId);
  }finally{fresh.cleanup();}
});
await check('lost prompt acknowledgement recovers native admission without a second model submission',async h=>{
  h.set({promptAckLoss:true});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('合成提交应答丢失'));await h.click('继续上传并开始');
  assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,1);assert.equal(h.requests.filter(row=>row.action==='nativeUpload').length,2);assert.ok(text(h.tree()).includes('上传完成，审计任务已提交'));
});
await check('lost persisted stage acknowledgement refreshes revision and preserves already uploaded receipt',async h=>{
  h.set({saveAckLoss:true});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('合成阶段应答丢失'));await h.click('继续上传并开始');
  assert.equal(h.requests.filter(row=>row.action==='nativeUpload'&&row.body.name==='事项库.xlsx').length,1);assert.equal(h.requests.filter(row=>row.action==='nativeSession').length,1);assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,1);
});
await check('abandoning failed preparation permits a new project while retaining native originals',async h=>{
  h.set({uploadFailures:1});let inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const oldId=h.storage.launch.sessionId;
  await clickAndAnswerConfirm(h,'放弃本次准备',false,'onClose');
  assert.equal(h.storage.launch?.sessionId,oldId,'Escape/scrim dismissal of confirm modal preserves pending launch');
  await clickAndAnswerConfirm(h,'放弃本次准备',true);
  assert.equal(h.storage.launch,null);assert.ok(h.storage.receipts.has('receipt-事项库.xlsx'));assert.equal(h.requests.filter(row=>row.action==='nativeArchive'||row.action==='nativePrompt').length,0);
  h.field('项目名称').props.onChange({target:{value:'另一个正确项目'}});inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.notEqual(h.storage.launch.sessionId,oldId);assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,1);
});
await check('accepted preparation permits a second independent task without changing the first request',async h=>{
  const start=async()=>{const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();await h.click('开始智能取证核查');};
  await start();const first=plain(h.requests.find(row=>row.action==='nativePrompt').body);await h.click('发起审计');h.field('项目名称').props.onChange({target:{value:'第二个独立项目'}});await start();
  const prompts=h.requests.filter(row=>row.action==='nativePrompt');assert.equal(prompts.length,2);assert.notEqual(prompts[1].body.sessionId,first.sessionId);assert.notEqual(prompts[1].body.requestId,first.requestId);assert.equal(h.storage.accepted.has(first.requestId),true);
});
await check('audit history shows archived native conversations without archive menus',async h=>{
  h.workspaceSnapshot.archivedSessionIds.push(base.sessionId);await h.open();
  const labels=nodes(h.tree(),n=>n.type==='button').map(text);
  for(const label of ['移出历史','已移出历史','全部移出历史','恢复'])assert.equal(labels.includes(label),false);
  assert.ok(nodes(h.tree(),n=>n.type==='button'&&n.props.className?.startsWith('ad-project')).length);
  assert.ok(h.button('打开会话'));assert.ok(h.button('删除任务'));
  assert.equal(h.requests.filter(r=>r.action==='nativeArchive'||r.action==='nativeUnarchive'||r.action==='save').length,0);
});

await check('history navigation protects unsaved Word and returns a real history overview',async h=>{
  await h.open();await h.click('审计成果');const editor=h.editors.at(-1);editor.change();
  await clickAndAnswerConfirm(h,'审计历史',false,'closeX');
  assert.equal(editor.destroyed,false);assert.equal(h.unload(),true);assert.equal(h.historyActions().hooks.audit.getSnapshot().sessionId,base.sessionId);
  await clickAndAnswerConfirm(h,'审计历史',true);
  assert.equal(h.historyActions().hooks.audit.getSnapshot().sessionId,null);
  assert.equal(h.historyActions().hooks.audit.getSnapshot().result,null);
  assert.equal(new URLSearchParams(h.route().split('?')[1]||'').has('session'),false,'历史总览清除旧任务深链，刷新不会重新进入已退出任务');
  assert.equal(h.requests.filter(r=>r.action==='nativeArchive'||r.action==='nativePrompt').length,0);
});

await check('task timestamps select details without opening a conversation',async h=>{
  await h.click('审计历史');const row=nodes(h.tree(),n=>n.type==='button'&&n.props.className?.startsWith('ad-project'))[0];
  await row.props.onClick();await h.settle();
  assert.equal(text(nodes(h.tree(),n=>n.type==='h1')[0]),'审计过程');
  assert.equal(h.requests.filter(r=>r.action==='nativeOpenSession').length,0);
  await h.click('打开会话');
  assert.equal(h.requests.filter(r=>r.action==='nativeOpenSession').length,1);
});

await check('native idle after natural end stays consistent selected unselected and after reload',async h=>{
  await h.click('审计历史');
  const row=()=>nodes(h.tree(),n=>n.type==='button'&&n.props.className?.startsWith('ad-project'))[0];
  assert.ok(text(row()).includes('当前未执行 · 待继续'),'重新加载后未选列表不能把未收尾run当作正在执行');
  await h.setAuditRows([{sessionId:base.sessionId,workspace:base.workspace,projectName:'原轮次',status:'running',createdAt:'2026-01-01',recordCount:1,workpaperCount:1}]);
  await h.open();assert.ok(text(row()).includes('当前未执行 · 待继续'));
  const other={...structuredClone(base),sessionId:'其他会话'};h.set({result:other});await h.open(other.sessionId);
  assert.ok(text(row()).includes('当前未执行 · 待继续'),'切换后原轮次仍显示原生闲置状态');
});
await check('catalog pending missing running and durable inbox retain distinct status meanings',async h=>{
  await h.click('审计历史');
  const row=()=>nodes(h.tree(),n=>n.type==='button'&&n.props.className?.startsWith('ad-project'))[0];
  h.setCatalog({phase:'pending',ids:[],byId:{},projectionsBySession:{}});
  assert.ok(text(row()).includes('待确认执行状态'));assert.ok(!text(row()).includes('审计中'));
  h.setCatalog({phase:'ready',ids:[],byId:{},projectionsBySession:{}});
  assert.ok(text(row()).includes('原会话不可用 · 待继续'));
  const entry={id:base.sessionId,running:false};
  h.setCatalog({phase:'ready',ids:[base.sessionId],byId:{[base.sessionId]:entry},projectionsBySession:{[base.sessionId]:{values:{inbox:{'next-turn':[{}],'next-step':[]}},state:'ready'}}});
  assert.ok(text(row()).includes('等待执行 · 1 条待执行消息'));
  for(const [status,label] of [['completed','已完成'],['paused','已暂停'],['cancelled','已结束']]){
    await h.setAuditRows([{sessionId:base.sessionId,workspace:base.workspace,projectName:'原轮次',status,createdAt:'2026-01-01',recordCount:1,workpaperCount:1}]);
    h.setCatalog({phase:'ready',ids:[base.sessionId],byId:{[base.sessionId]:entry},projectionsBySession:{}});
    assert.ok(text(row()).includes(label));
    h.setCatalog({phase:'ready',ids:[base.sessionId],byId:{[base.sessionId]:{...entry,running:true}},projectionsBySession:{}});
    assert.ok(text(row()).includes('审计中'),'实际原生执行优先于历史业务状态');
  }
  assert.equal(h.navigation.filter(value=>value[0]==='release').length,0,'列表读取不retain全部会话');
});
await check('single audit entry with native services and preserved tool rendering',async h=>{
  assert.deepEqual([...h.plugin.inject].sort(),['slots','layout','uiWorkspace','remote','remote.session','remote.workspace','remote.workspaceFiles','sessions','workspaces','fileUpload','fileActions'].sort());
  assert.equal(nodes(h.tree(),n=>n.type==='button'&&text(n)==='发起审计').length,1);assert.equal(h.registrations.has('conversation.chat.node'),false,'原生工具卡片由DSH保留');
  await h.click('参考库');assert.ok(text(h.tree()).includes('参考库模块独立测试'));
});
await check('old results remain readable/exportable when native session and run are absent',async h=>{
  h.set({legacy:true});await h.open();await h.click('审计成果');assert.ok(text(h.tree()).includes('原对话记录已不存在'));assert.ok(text(h.tree()).includes('仍可查看审计成果'));assert.ok(h.button('导出Word'));assert.ok(h.editors.length);await h.click('导出Word');assert.deepEqual(h.downloads,['审计记录.docx']);await h.click('审计过程');assert.ok(text(h.tree()).includes('等待读取上传的事项库 Excel。'));
});
await check('opening a task does not paint the empty-checklist sentence before the read returns',async h=>{
  let release;h.set({holdGet:new Promise(resolve=>{release=resolve;})});
  const opening=h.open();
  assert.ok(text(h.tree()).includes('正在读取审计过程'));
  assert.ok(!text(h.tree()).includes('等待读取上传的事项库 Excel'),'读取完成前不能把已完成任务画成等待上传事项库');
  release({result:structuredClone(base),warnings:[]});
  await opening;await h.settle();
  assert.ok(text(h.tree()).includes('原 Excel 事项名称'));
  assert.ok(!text(h.tree()).includes('正在读取审计过程'));
});
await check('completed idle manuscript opens directly editable and savable in Univer',async h=>{
  h.run.status='completed';await h.open();await h.click('审计成果');
  assert.equal(h.editors.at(-1).options.readOnly,false);
  assert.ok(h.button('保存Word'));
  assert.ok(h.button('导出Word'));
  h.run.status='running';await h.poll();await h.settle();
  assert.equal(h.editors.at(-1).options.readOnly,false);
  assert.ok(h.button('保存Word'));
});
await check('a completed run that is still executing keeps the current manuscript editable',async h=>{
  h.run.status='completed';await h.open();
  h.set({live:{running:true,pendingSubmissions:[],awaitingFirstTurn:false}});await h.settle();
  await h.click('审计成果');
  assert.equal(h.editors.at(-1).options.readOnly,false);
  assert.ok(h.button('保存Word'));
  h.set({live:{running:false,pendingSubmissions:[{id:'queued'}],awaitingFirstTurn:false}});await h.settle();
  assert.equal(h.editors.at(-1).options.readOnly,false,'等待执行时当前文稿仍可编辑');
});
await check('new unregistered run shows preparation without false missing-result error',async h=>{
  h.set({missingResult:true});await h.open();await h.click('审计成果');assert.ok(text(h.tree()).includes('审计记录保存后'));assert.ok(!text(h.tree()).includes('尚无记录'));
});
await check('process shows original Excel fields and only verified evidence buttons',async h=>{
  await h.open();await h.click('审计过程');
  assert.ok(text(h.tree('main')).includes('原 Excel 事项名称'));
  assert.ok(text(h.tree('main')).includes('原表要求\n保留换行'));
  assert.ok(!text(h.tree('main')).includes('已保存正文'),'过程页不展示模型分析全文');
  assert.ok(h.button('查看证据（3）'));
  assert.equal(nodes(h.tree(),n=>n.type==='button'&&text(n)==='项目资料').length,0);
  assert.equal(nodes(h.tree(),n=>n.type==='button'&&text(n)==='审计会话').length,0);
});
await check('strong evidence opens and closes current process dialog without native session or right preview navigation',async h=>{
  await h.open();await h.click('审计过程');
  const before=h.navigation.length,prompts=h.requests.filter(request=>request.action==='nativePrompt').length;
  assert.deepEqual(h.registrationSpecs.get('shell.overlay').children,{'audit.evidence.preview':{kind:'single',scope:'session'}});
  assert.equal(h.registrationSpecs.get('shell.overlay').id,'audit-desktop-host','稳定portal持有本页编辑，不接管原生root/sidebar');
  await h.click('查看证据（3）');
  assert.equal(nodes(h.tree('main'),n=>n.props.role==='dialog').length,1);
  const preview=h.previews.at(-1);
  assert.equal(preview.sessionId,base.sessionId);assert.equal(preview.itemTitle,'原 Excel 事项名称');
  assert.equal(preview.evidence.length,3);assert.equal(preview.evidence.some(e=>e.path==='历史引用.pdf'),false);
  assert.deepEqual(preview.evidence[1].position,{sheet:'明细表',range:'B7:B7'});
  assert.equal(h.navigation.length,before,'打开弹窗不跳转原生会话或右栏资源');
  await h.click('关闭证据弹窗');
  assert.equal(nodes(h.tree('main'),n=>n.props.role==='dialog').length,0);
  assert.equal(text(nodes(h.tree('main'),n=>n.type==='h1')[0]),'审计过程');
  assert.ok(text(h.tree('main')).includes('原 Excel 事项名称'));
  assert.equal(h.navigation.length,before);assert.equal(h.requests.filter(request=>request.action==='nativePrompt').length,prompts);
});
await check('audit process is read only while original requirements and evidence stay available',async h=>{
  await h.open();await h.click('审计过程');
  const content=nodes(h.tree(),node=>node.type==='main'&&node.props.className==='audit-desktop')[0];
  assert.equal(nodes(content,node=>node.type==='button'&&text(node)==='编辑').length,0);
  assert.equal(nodes(content,node=>node.type==='input'||node.type==='textarea'||node.type==='select').length,0);
  assert.ok(text(content).includes('原 Excel 事项名称'));
  assert.ok(text(content).includes('原表要求\n保留换行'));
  await h.click('查看证据（3）');assert.equal(h.previews.at(-1).evidence.length,3);
  await h.click('关闭证据弹窗');assert.equal(h.unload(),false);
  assert.equal(h.requests.filter(r=>r.action==='save'||r.action==='nativePrompt').length,0);
});

await check('Word save is POST exact bytes and selected export downloads one document',async h=>{
  await h.open();await h.click('审计成果');const editor=h.editors.at(-1);editor.change();await h.settle();assert.equal(h.unload(),true);await h.click('保存Word');const saved=h.requests.find(r=>r.action==='/api/audit-desktop/document'&&r.method==='POST');assert.equal(saved.headers['If-Match'],'"old"');assert.deepEqual(saved.bytes,[80,75,9,9]);assert.equal(h.unload(),false);
  await h.click('审计底稿');await h.click('导出Word');assert.deepEqual(h.downloads,['审计底稿.docx']);assert.ok(h.requests.filter(r=>r.action==='/api/audit-desktop/download').every(r=>r.url.includes('kind=workpaper')));
});
await check('Word export uses official file actions and confirms native completion',async h=>{
  await h.open();await h.click('审计成果');await h.click('导出Word');
  assert.equal(h.nativeFileSaves.length,1);assert.deepEqual(h.nativeFileSaves[0],{name:'审计记录.docx',mode:'download',bytes:[80,75,3,4]});
  assert.ok(text(h.tree()).includes('C:/synthetic/downloads/审计记录.docx'));
});
await check('retry after a Word load failure really opens the saved document without leaving the task',async h=>{
  h.set({wordLoadFailures:1});await h.open();await h.click('审计成果');
  assert.ok(text(h.tree()).includes('合成Word读取失败'));assert.equal(h.editors.length,0);
  await h.click('重新读取');
  assert.equal(h.editors.length,1,'The retry action must retry the document request, not just refresh records');
  assert.equal(h.historyActions().hooks.audit.getSnapshot().sessionId,base.sessionId);
  assert.equal(h.requests.filter(r=>r.action==='/api/audit-desktop/document'&&r.method==='GET').length,2);
  assert.equal(h.requests.filter(r=>r.action==='nativePrompt'||r.action==='save').length,0);
});
await check('native file cancellation and failure never claim a successful export',async h=>{
  await h.open();await h.click('审计成果');h.fileSaveState.status='cancelled';await h.click('导出Word');
  assert.ok(text(h.tree()).includes('已取消导出'));assert.equal(h.downloads.length,0);
  h.fileSaveState.error='合成文件保存失败';await h.click('导出Word');assert.ok(text(h.tree()).includes('合成文件保存失败'));assert.equal(h.downloads.length,0);
});
await check('zero records wait without requesting Word and partial records enable export',async h=>{
  h.set({result:{...structuredClone(base),records:[],workpapers:[]}});await h.open();await h.click('审计成果');
  assert.equal(h.editors.length,0);assert.equal(h.button('导出Word').props.disabled,true);assert.equal(h.requests.filter(r=>r.action==='/api/audit-desktop/document').length,0);
  await h.click('导出Word');assert.equal(h.requests.filter(r=>r.action==='export').length,0);assert.equal(h.downloads.length,0);assert.equal(nodes(h.tree(),n=>n.props.role==='alert').length,0);
  h.set({result:{...structuredClone(base),revision:8,completedAt:undefined,records:structuredClone(base.records),workpapers:[]}});await h.poll();assert.equal(h.editors.length,1);assert.equal(h.button('导出Word').props.disabled,false);await h.click('导出Word');assert.deepEqual(h.downloads,['审计记录.docx']);
});
await check('Word save/export errors remain visible and prevent accidental download',async h=>{
  await h.open();await h.click('审计成果');h.editors.at(-1).change();h.set({saveError:true});await h.settle();await h.click('导出Word');assert.ok(text(h.tree()).includes('合成Word冲突'));assert.equal(h.unload(),true);assert.equal(h.downloads.length,0);h.set({saveError:false,exportError:true});await h.click('导出Word');assert.ok(text(h.tree()).includes('合成导出失败'));assert.equal(h.downloads.length,0);
});
await check('analysis updates reload untouched Word but never destroy a dirty human document',async h=>{
  await h.open();await h.click('审计成果');const first=h.editors.at(-1);h.set({result:{...structuredClone(base),revision:8}});await h.poll();assert.equal(first.destroyed,true);const second=h.editors.at(-1);second.change();await h.settle();h.set({result:{...structuredClone(base),revision:9}});await h.poll();assert.equal(second.destroyed,false);assert.ok(text(h.tree()).includes('当前人工文稿保留'));
});
await check('native idle never claims completed and reading errors stay visible',async h=>{
  h.run.errors.push({id:'err',operation:'read',path:'坏文件.pdf',message:'文件读取失败',resolved:false});await h.open();assert.ok(text(h.tree()).includes('当前未执行 · 待继续'));assert.ok(text(h.tree()).includes('坏文件.pdf'));h.set({live:{running:true}});await h.settle();assert.ok(text(h.tree()).includes('审计中'));
});
await check('late polling response cannot replace a newly selected project',async h=>{
  await h.open();let release;h.set({holdGet:new Promise(resolve=>{release=resolve;})});await h.poll();
  const next={...structuredClone(base),sessionId:'session/乙',project:{...base.project,name:'新项目乙'}};h.set({result:next});await h.open(next.sessionId);release();await h.settle();
  const main=nodes(h.tree(),node=>node.type==='main')[0];assert.match(main.props['aria-label'],/新项目乙/);assert.equal(h.requests.filter(request=>request.action==='get').at(-1).url.includes('session=session%2F%E4%B9%99'),true);
});
await check('explicit native start and retry keep one session, receipts and requestId',async h=>{
  h.set({promptFailures:1});let inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();await h.click('开始智能取证核查');assert.ok(h.button('继续上传并开始'));await h.click('继续上传并开始');
  assert.equal(h.requests.filter(r=>r.action==='nativeWorkspace').length,1);assert.equal(h.requests.filter(r=>r.action==='nativeSession').length,1);assert.equal(h.requests.find(r=>r.action==='nativeSession').body.agentPreset,'audit-desktop');assert.equal(h.requests.filter(r=>r.action==='nativeUpload').length,2);const prompts=h.requests.filter(r=>r.action==='nativePrompt');assert.equal(prompts.length,2);assert.equal(prompts[0].body.requestId,prompts[1].body.requestId);assert.equal(prompts[1].body.mode,'queue');assert.deepEqual(prompts[1].body.content.filter(p=>p.type==='file'),[{type:'file',receiptId:'receipt-事项库.xlsx'},{type:'file',receiptId:'receipt-真实项目.zip'}]);assert.ok(text(h.tree()).includes('上传完成，审计任务已提交'));
});
await check('audit navigation belongs to its own panel and preserves native workspace browsing',async h=>{
  assert.equal(h.registrations.has('sidebar.workspaces'),false,'保留原生工作区列表');assert.equal(nodes(h.tree('main'),node=>node.type==='nav'&&node.props.className==='ad-sidebar').length,1,'项目导航归属审计主面板');
  assert.equal(nodes(h.tree(),n=>n.type==='aside'&&n.props['aria-label']==='项目与审计轮次').length,0,'main pane must not have another project list');
});
await check('task icons belong to the sidebar task and never the content heading',async h=>{
  await h.open();
  const sidebar=nodes(h.tree(),node=>node.type==='nav'&&node.props.className==='ad-sidebar')[0];
  for(const label of ['打开会话','删除任务'])assert.equal(nodes(sidebar,node=>node.type==='button'&&node.props['aria-label']===label).length,1);
  const main=nodes(h.tree(),node=>node.type==='main')[0];
  assert.equal(nodes(main,node=>node.type==='header'&&node.props.className==='ad-top').length,0);
  assert.equal(nodes(main,node=>node.type==='h1'&&node.props.className==='ad-sr-only').length,1);
  assert.equal(nodes(main,node=>node.type==='button'&&['打开会话','删除任务'].includes(node.props['aria-label'])).length,0);
  const task=nodes(sidebar,node=>node.props.className==='ad-sidebar-task selected')[0];assert.ok(task);
  const selection=nodes(task,node=>node.type==='button'&&node.props.className?.startsWith('ad-project'))[0];
  assert.equal(nodes(selection,node=>node.type==='button').length,1,'Icon buttons are siblings, never nested in task selection');
  assert.equal(h.requests.filter(r=>r.action==='nativeOpenSession'||r.action==='deleteRun').length,0);
});

await check('another task chat icon targets that task without changing the audit selection',async h=>{
  const other={sessionId:'other-task',workspace:base.workspace,projectName:'同一项目',createdAt:'2026-01-02',recordCount:1,workpaperCount:0,status:'completed'};
  h.setCatalog({phase:'ready',ids:[base.sessionId,other.sessionId],byId:{[base.sessionId]:{id:base.sessionId,running:false},[other.sessionId]:{id:other.sessionId,running:false}},projectionsBySession:{}});
  await h.setAuditRows([{...other,sessionId:base.sessionId,createdAt:'2026-01-01'},other]);await h.open();
  const task=nodes(h.tree(),node=>node.props.className==='ad-sidebar-task')[0];assert.ok(task,'Another task must expose its own actions');
  const chat=nodes(task,node=>node.type==='button'&&node.props['aria-label']==='打开会话')[0];assert.ok(chat);assert.equal(chat.props.disabled,false);
  await chat.props.onClick();await h.settle();
  assert.deepEqual(h.navigation.filter(row=>row[0]==='session'),[['session',other.sessionId]]);
  assert.equal(h.historyActions().hooks.audit.getSnapshot().sessionId,base.sessionId);
  assert.equal(h.requests.filter(request=>request.action==='nativeSession'||request.action==='nativePrompt'||request.action==='deleteRun').length,0);
});
await check('removed native conversation disables its chat action instead of failing on click',async h=>{
  const other={sessionId:'orphan-task',workspace:base.workspace,projectName:'同一项目',createdAt:'2026-01-02',recordCount:1,workpaperCount:0,status:'completed'};
  await h.setAuditRows([{...other,sessionId:base.sessionId,createdAt:'2026-01-01'},other]);await h.open();
  const task=nodes(h.tree(),node=>node.props.className==='ad-sidebar-task'&&node.props['data-session-id']==='orphan-task')[0];assert.ok(task);
  const chat=nodes(task,node=>node.type==='button'&&node.props['aria-label']==='打开会话')[0];assert.ok(chat);
  assert.equal(chat.props.disabled,true,'原会话缺失时不得提供会失败的打开入口');
  assert.equal(h.requests.filter(request=>request.action==='nativeOpenSession').length,0);
});

await check('deleting another sidebar task retains the current unsaved Word and selection',async h=>{
  const other={sessionId:'other-task',workspace:base.workspace,projectName:'同一项目',createdAt:'2026-01-02',recordCount:1,workpaperCount:0,status:'completed'};
  await h.setAuditRows([{...other,sessionId:base.sessionId,createdAt:'2026-01-01'},other]);await h.open();await h.click('审计成果');
  const editor=h.editors.at(-1);editor.change();await h.settle();h.set({confirm:false});h.deletionFailures({nativePanelSwitch:true});
  const task=nodes(h.tree(),node=>node.props.className==='ad-sidebar-task')[0];assert.ok(task);
  const remove=nodes(task,node=>node.type==='button'&&node.props['aria-label']==='删除任务')[0];assert.ok(remove);
  await remove.props.onClick();await h.settle();
  await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();
  const deletion=h.requests.find(request=>request.action==='deleteRun');assert.ok(deletion,'Deleting another task must not ask to discard this Word');
  assert.equal(deletion.body.sessionId,other.sessionId);assert.equal(deletion.body.createdAt,other.createdAt);
  assert.equal(editor.destroyed,false);assert.equal(editor.dirty,true);assert.equal(h.unload(),true);
  const state=h.historyActions().hooks.audit.getSnapshot();assert.equal(state.sessionId,base.sessionId);assert.equal(state.view,'word');
  assert.deepEqual(state.list.map(row=>row.sessionId),[base.sessionId]);
  assert.equal(h.activePanel(),'audit-desktop','Native archiving must not leave the user on the chat home');
  assert.equal(h.requests.filter(request=>request.action==='/api/audit-desktop/document'&&request.method==='POST').length,0);
});

await check('task deletion while browsing references keeps the reference page open',async h=>{
  await h.open();await h.click('参考库');await h.click('删除任务');h.deletionFailures({nativePanelSwitch:true});
  await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();
  const state=h.historyActions().hooks.audit.getSnapshot();assert.equal(state.sessionId,null);assert.equal(state.page,'references');
  assert.ok(text(h.tree()).includes('参考库模块独立测试'));
  assert.equal(h.activePanel(),'audit-desktop');
});

await check('process results and task chat share one round without creating or prompting a session',async h=>{
  await h.open();
  for(const label of ['审计过程','审计成果','审计过程'])await h.click(label);
  const row=nodes(h.tree(),node=>node.type==='button'&&node.props.className?.startsWith('ad-project'))[0];await row.props.onClick();await h.settle();await h.click('打开会话');
  await h.click('审计成果');
  assert.equal(h.requests.filter(request=>request.action==='nativeSession'||request.action==='nativePrompt'||request.action==='prepareRun').length,0);
  assert.equal(h.navigation.filter(row=>row[0]==='newSession').length,0);
  assert.deepEqual(h.navigation.filter(row=>row[0]==='session'),[['session',base.sessionId]]);
  assert.ok(h.requests.filter(request=>request.action==='get'||request.action==='session'||request.action==='/api/audit-desktop/document').every(request=>new URL(request.url).searchParams.get('session')===base.sessionId));
  assert.equal(nodes(h.tree(),n=>n.type==='summary'&&text(n)==='修订审计分析').length,0);
});
await check('failed native audit chat restores discarded Word and export never saves abandoned bytes',async h=>{
  await h.open();await h.click('审计成果');const abandoned=h.editors.at(-1);abandoned.change();await h.settle();
  h.set({newWorkspaceError:true});
  await clickAndAnswerConfirm(h,'打开会话',false);
  assert.equal(h.requests.filter(request=>request.action==='nativeOpenSession').length,0,'拒绝放弃Word不得切换审计会话');
  assert.equal(h.navigation.filter(row=>row[0]==='newSession').length,0);
  assert.equal(abandoned.destroyed,false);assert.equal(h.unload(),true);
  await clickAndAnswerConfirm(h,'打开会话',true);
  assert.equal(abandoned.destroyed,true,'确认放弃后即使原生打开会话失败也必须销毁未保存编辑器');
  assert.notEqual(h.editors.at(-1),abandoned);assert.equal(h.editors.at(-1).dirty,false);
  assert.equal(h.unload(),false);assert.ok(text(h.tree()).includes('合成原生会话打开失败'),'原生打开失败应显示错误');
  assert.equal(h.navigation.filter(row=>row[0]==='newSession').length,0,'创建失败应留在原页面');
  await h.click('导出Word');
  assert.equal(h.requests.filter(request=>request.action==='/api/audit-desktop/document'&&request.method==='POST').length,0,'后续导出不得保存已放弃的Word字节');
  assert.deepEqual(h.downloads,['审计记录.docx']);
});
await check('Panel renders with receiver-dependent native sources and cleans subscriptions',async h=>{
  assert.equal(text(nodes(h.tree('main'),node=>node.type==='h1')[0]),'发起审计');
  await h.open();await h.click('审计过程');
  assert.equal(text(nodes(h.tree('main'),node=>node.type==='h1')[0]),'审计过程');
  assert.match(nodes(h.tree('main'),node=>node.type==='main')[0].props['aria-label'],/合成项目/);
  assert.ok(text(h.tree('main')).includes('原 Excel 事项名称'));
  for(const source of Object.values(h.nativeSources)){assert.ok(source.subscriptions>0);assert.ok(source.listeners.size>0);}
  h.cleanup();
  for(const source of Object.values(h.nativeSources))assert.equal(source.listeners.size,0,'卸载应取消原生source订阅');
});
await check('business navigation is reachable through one additive native panel entry',async h=>{
  assert.equal(h.registrations.has('sidebar.panellist'),true,'原生全局侧栏追加审计面板入口');assert.equal(h.registrationSpecs.get('sidebar.panellist').id,'audit-desktop');
  assert.equal(h.registrationSpecs.get('sidebar.panellist').label,'项目全过程智能审计');
  assert.equal(h.registrationSpecs.get('main').label,'项目全过程智能审计');
  assert.equal(text(nodes(h.tree('main'),node=>node.props?.className==='ad-top-brand')[0]),'项目全过程智能审计');
  for(const label of ['发起审计','审计历史','参考库']){assert.equal(nodes(h.tree(),node=>node.type==='button'&&text(node)===label).length,1);await h.click(label);assert.deepEqual(h.navigation.at(-1),['panel','audit-desktop']);}
});
await check('same round retains Word type when its task opens native chat',async h=>{
  await h.open();await h.click('审计成果');
  await h.click('审计底稿');
  await h.click('审计成果');const row=nodes(h.tree(),node=>node.type==='button'&&node.props.className?.startsWith('ad-project'))[0];await row.props.onClick();await h.settle();await h.click('打开会话');
  assert.deepEqual(h.navigation.at(-1),['session',base.sessionId]);
  await h.click('审计成果');
  assert.equal(text(nodes(h.tree('main'),node=>node.type==='h1')[0]),'审计成果');
  assert.equal(h.button('审计底稿').props['aria-pressed'],true);
  assert.equal(h.requests.filter(request=>request.action==='files').length,0,'已删除资料页不再读取目录分页');
});
await check('failed startup survives leaving the form and reuses uploaded receipts session and requestId',async h=>{
  h.set({promptFailures:1});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  const first=h.requests.find(request=>request.action==='nativePrompt');assert.ok(first);
  await h.click('参考库');await h.click('发起审计');assert.ok(h.button('继续上传并开始'));await h.click('继续上传并开始');
  assert.equal(h.requests.filter(request=>request.action==='nativeSession').length,1);assert.equal(h.requests.filter(request=>request.action==='nativeUpload').length,2);
  const prompts=h.requests.filter(request=>request.action==='nativePrompt');assert.equal(prompts.length,2);assert.equal(prompts[1].body.requestId,first.body.requestId);assert.deepEqual(prompts[1].body.content,first.body.content);
  assert.equal(text(nodes(h.tree('main'),node=>node.type==='h1')[0]),'审计过程');
});
await check('partial upload retries only missing files after form remount and does not hide the failed step',async h=>{
  h.set({uploadFailures:1});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('合成上传失败'));assert.equal(nodes(h.tree(),node=>node.type==='button'&&text(node)==='重新读取').length,1,'错误只在主区显示一次');
  await h.click('参考库');await h.click('发起审计');assert.ok(text(h.tree()).includes('已上传 1/2 个文件'));
  await h.click('继续上传并开始');
  assert.equal(h.requests.filter(request=>request.action==='nativeSession').length,1);
  assert.equal(h.requests.filter(request=>request.action==='nativeUpload'&&request.body.name==='事项库.xlsx').length,1);
  assert.equal(h.requests.filter(request=>request.action==='nativeUpload'&&request.body.name==='真实项目.zip').length,2);
  assert.equal(h.requests.filter(request=>request.action==='nativePrompt').length,1);
});
await check('same task selection restores audit page after reference browsing without duplicating the project header',async h=>{
  await h.open();await h.click('参考库');
  const row=nodes(h.tree(),n=>n.type==='button'&&n.props.className?.startsWith('ad-project'))[0];await row.props.onClick();await h.settle();
  assert.equal(text(nodes(h.tree(),n=>n.type==='h1')[0]),'审计过程');
  assert.equal(nodes(h.tree(),n=>n.type==='h2'&&text(n)==='合成项目').length,0);
  await h.click('审计成果');assert.equal(nodes(h.tree(),n=>n.type==='summary'&&text(n)==='修订审计分析').length,0);
  assert.ok(h.editors.length);assert.ok(h.button('保存Word'));assert.ok(h.button('导出Word'));
});

await check('task deletion is explicit and cancellation never sends a destructive request',async h=>{
  await h.open();h.button('删除任务').props.onClick();await h.settle();
  const dialog=deleteDialog(h);assert.ok(dialog);assert.match(text(dialog),/人工编辑的 Word/);assert.match(text(dialog),/无法恢复/);
  deleteButton(dialog,'取消').props.onClick();await h.settle();assert.equal(deleteDialog(h),undefined);
  assert.equal(h.requests.filter(request=>request.action==='deleteRun').length,0);
  assert.equal(h.historyActions().hooks.audit.getSnapshot().sessionId,base.sessionId);
});
await check('failed physical deletion retains the original task dialog and generation for retry',async h=>{
  await h.open();h.deletionFailures({error:'合成文件占用，未完成删除'});
  h.button('删除任务').props.onClick();await h.settle();
  await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();
  const dialog=deleteDialog(h);assert.ok(dialog);assert.match(text(dialog),/合成文件占用/);
  const state=h.historyActions().hooks.audit.getSnapshot();assert.equal(state.sessionId,base.sessionId);assert.equal(state.list.length,1);
  assert.deepEqual(h.requests.find(request=>request.action==='deleteRun').body,{action:'deleteRun',sessionId:base.sessionId,createdAt:'2026-01-01'});
  assert.equal(deleteButton(dialog,'删除审计任务').props.disabled,false,'Failed deletion can be retried');
});
await check('confirmed task deletion locks the modal and removes the task only after server success',async h=>{
  await h.open();let release;h.deletionFailures({hold:new Promise(resolve=>{release=resolve;})});
  h.button('删除任务').props.onClick();await h.settle();
  const pending=deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();
  let dialog=deleteDialog(h);assert.ok(dialog);assert.ok(deleteButton(dialog,'取消').props.disabled);assert.ok(deleteButton(dialog,'正在删除…').props.disabled);
  dialog.props.onClose();await h.settle();assert.ok(deleteDialog(h),'Escape/backdrop cannot dismiss an in-flight deletion');
  assert.equal(h.historyActions().hooks.audit.getSnapshot().list.length,1,'The row remains until complete server deletion');
  release();await pending;await h.settle();assert.equal(deleteDialog(h),undefined);
  const state=h.historyActions().hooks.audit.getSnapshot();assert.equal(state.sessionId,null);assert.equal(state.list.length,0);assert.ok(h.workspaceSnapshot.items.length,'Native workspace remains');
});
await check('completed physical deletion cannot reappear when the subsequent history refresh fails',async h=>{
  await h.open();h.button('删除任务').props.onClick();await h.settle();h.deletionFailures({listError:'合成历史刷新失败'});
  await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();
  const state=h.historyActions().hooks.audit.getSnapshot();assert.equal(state.list.length,0);assert.equal(state.sessionId,null);assert.match(state.syncError,/合成历史刷新失败/);
});
await check('audit workspace choices use the official default display name without changing identity',async h=>{
  h.workspaceSnapshot.items.push({workspaceId:'default-id',title:'default-workspace',path:'C:/synthetic/default-workspace',sessionIds:[]},{workspaceId:'named-id',title:'用户项目名称',path:'C:/synthetic/user',sessionIds:[]});
  await h.settle();const options=nodes(h.tree(),node=>node.type==='option');
  assert.equal(text(options.find(option=>option.props.value==='default-id')),'默认工作区');
  assert.equal(text(options.find(option=>option.props.value==='named-id')),'用户项目名称');
  assert.equal(h.workspaceSnapshot.items.find(item=>item.workspaceId==='default-id').title,'default-workspace','Stored Workspace title remains unchanged');
});
await check('physical deletion clears its published audit editor deep link without losing other query values',async h=>{
  await h.open();h.setRoute(h.route()+'&source=review');h.button('删除任务').props.onClick();await h.settle();
  await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();assert.equal(h.route(),'#audit-desktop?source=review');
});
await check('physical deletion preserves an unrelated native route',async h=>{
  await h.open();h.setRoute('#settings');h.button('删除任务').props.onClick();await h.settle();
  await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();assert.equal(h.route(),'#settings');
});
await check('background refresh failures never replace a foreground action error',async h=>{
  await h.open();await h.click('审计成果');h.editors.at(-1).change();h.set({saveError:true});await h.settle();
  await h.click('导出Word');assert.ok(text(h.tree()).includes('合成Word冲突'),'foreground error is visible');
  h.deletionFailures({listError:'合成历史刷新失败'});await h.poll();
  const state=h.historyActions().hooks.audit.getSnapshot();
  assert.match(state.error,/合成Word冲突/,'background refresh must not clobber the action error');
  assert.match(state.syncError,/合成历史刷新失败/,'background failure gets its own channel');
  assert.ok(text(h.tree()).includes('合成Word冲突'));assert.ok(text(h.tree()).includes('合成历史刷新失败'));
  h.deletionFailures({listError:''});await h.poll();
  assert.equal(h.historyActions().hooks.audit.getSnapshot().syncError,'','sync channel clears after recovery');
});
await check('clicking the active navigation entry clears stale messages',async h=>{
  await h.open();await h.click('审计成果');h.editors.at(-1).change();h.set({saveError:true});await h.settle();await h.click('导出Word');
  assert.ok(text(h.tree()).includes('合成Word冲突'));
  await h.click('审计成果');
  const state=h.historyActions().hooks.audit.getSnapshot();
  assert.equal(state.error,'');assert.equal(state.notice,'');assert.ok(!text(h.tree()).includes('合成Word冲突'));
});
await check('a deep link arriving while a destructive action is busy is refused without desynchronising the URL',async h=>{
  await h.open();h.button('删除任务').props.onClick();await h.settle();
  let release;const hold=new Promise(resolve=>{release=resolve;});h.deletionFailures({hold});
  const deletion=deleteButton(deleteDialog(h),'删除审计任务').props.onClick();
  await h.open('another-task');
  const state=h.historyActions().hooks.audit.getSnapshot();
  assert.equal(state.notice,'当前操作尚未完成，已保留原来的审计任务。');
  assert.match(h.route(),new RegExp(encodeURIComponent(base.sessionId).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),'route is restored to the still-open task');
  release();await deletion;await h.settle();
});
await check('evidence preview closes when the user leaves the task view',async h=>{
  await h.open();await h.click('查看证据（3）');
  assert.ok(nodes(h.tree(),node=>node.type==='section'&&node.props.role==='dialog'&&node.props['aria-label']==='证据原文').length);
  await h.click('参考库');
  const state=h.historyActions().hooks.audit.getSnapshot();
  assert.equal(state.preview,null);assert.equal(nodes(h.tree(),node=>node.type==='section'&&node.props['aria-label']==='证据原文').length,0);
});
await check('a failed preparation is not retried merely by remounting the start page',async h=>{
  h.set({beginFailures:1});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('合成准备冲突'));assert.equal(h.requests.filter(row=>row.action==='launchBegin').length,1);
  await h.click('参考库');await h.click('发起审计');
  assert.equal(h.requests.filter(row=>row.action==='launchBegin').length,1,'remount must not auto-retry a user-triggered failure');
  assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,0);
});
await check('a failed Word reload does not loop on the same revision and an explicit retry recovers',async h=>{
  await h.open();await h.click('审计成果');
  const loads=()=>h.requests.filter(row=>row.action==='/api/audit-desktop/document'&&row.method==='GET').length;
  assert.equal(loads(),1);
  h.set({wordLoadFailures:1,result:{...structuredClone(base),revision:8}});await h.poll();
  assert.equal(loads(),2,'the newer analysis revision triggers exactly one reload');assert.ok(text(h.tree()).includes('合成Word读取失败'));
  await h.poll();await h.poll();
  assert.equal(loads(),2,'same-revision failure must not auto-loop document requests');
  await h.click('重新读取');
  assert.equal(loads(),3);assert.equal(h.editors.length,2);
});
await check('a failed preparation keeps an explicit start affordance instead of stranding the form',async h=>{
  h.set({beginFailures:1});const inputs=nodes(h.tree(),node=>node.type==='input'&&node.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'事项库.xlsx',size:10}]}});inputs[1].props.onChange({target:{files:[{name:'真实项目.zip',size:20}]}});await h.settle();
  await h.click('开始智能取证核查');
  assert.ok(text(h.tree()).includes('合成准备冲突'));assert.equal(h.requests.filter(row=>row.action==='launchBegin').length,1);
  const start=h.button('开始智能取证核查');assert.equal(start.props.disabled,false,'complete form must remain startable after a failed attempt');
  await h.click('开始智能取证核查');
  assert.equal(h.requests.filter(row=>row.action==='launchBegin').length,2);assert.equal(h.requests.filter(row=>row.action==='nativePrompt').length,1);
});
await check('opening a task asks for one workspace recovery scan and polling never repeats it',async h=>{
  const recoveries=()=>h.requests.filter(row=>row.action==='session'&&String(row.url).includes('recover=1')).length;
  await h.open();assert.equal(recoveries(),1,'the explicit open asks the host to restore the index once');
  await h.poll();await h.poll();assert.equal(recoveries(),1,'six-second polling must not rescan the workspace every tick');
});
await check('staged multi-archive selection appends and removes files without premature auto-start',async h=>{
  const startBtn=()=>h.button('开始智能取证核查');
  assert.equal(startBtn().props.disabled,true,'未选文件时开始按钮禁用');
  const libBtns=nodes(h.tree(),n=>n.type==='button'&&text(n)==='从个人资料库选择');
  assert.equal(libBtns.length,2);
  assert.ok(libBtns.every(btn=>btn.props.disabled===true&&String(btn.props.title||'').includes('工作台')),'桌面端非子路径环境优雅禁用个人资料库按钮并给出提示');
  const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
  inputs[0].props.onChange({target:{files:[{name:'标准事项库.xlsx',size:1024}]}});await h.settle();
  assert.equal(startBtn().props.disabled,true,'仅选事项库不能开始');
  inputs[1].props.onChange({target:{files:[{name:'招投标档案.zip',size:2048}]}});await h.settle();
  assert.equal(h.requests.filter(r=>r.action==='launchBegin'||r.action==='nativePrompt').length,0,'选齐首个资料包不得提前自动启动审计');
  assert.equal(startBtn().props.disabled,false,'事项库与资料包均就绪后启用开始按钮');
  inputs[1].props.onChange({target:{files:[{name:'竣工结算单.xlsx',size:512},{name:'尾款发票.ofd',size:512}]}});await h.settle();
  assert.ok(text(h.tree()).includes('送审资料 3 份'),'二次选择资料包必须累加而非覆盖');
  await h.click('移除 竣工结算单.xlsx');
  assert.ok(text(h.tree()).includes('送审资料 2 份'),'单文件移除后保留其余待审资料');
  await h.click('开始智能取证核查');
  assert.equal(h.requests.filter(r=>r.action==='nativeUpload').length,3,'提交事项库 + 2份保留资料包');
  assert.equal(h.requests.filter(r=>r.action==='nativePrompt').length,1);
});
if(!selectedCheck||selectedCheck==='web subpath single-workspace mode prefixes host routes and supports shared checklists'){
  const webStorage={launch:null,accepted:new Set(),receipts:new Set()};
  const h=await harness(webStorage,{
    pathname:'/user/zhangsan/',
    singleWorkspace:true,
    sharedServiceEnabled:true,
    modelCatalog:{default:null,groups:[{id:'intranet',name:'内网网关',models:[{id:'dsh-default',name:'dsh-default'}]}],failures:[]},
    sharedBootstrap:{
      user:{username:'zhangsan',isPlatformAdmin:false,isAuditAdmin:false,canManage:false},
      references:{digest:'shared-v1',policy:{count:2,valid:true},classification:{count:3,valid:true}},
      checklists:[{id:'chk_1',name:'物资采购通用模板',fileName:'采购事项库.xlsx',bytes:8,digest:'d1',updatedBy:'auditor_admin'}],
    },
  });
  try{
    assert.ok(h.requests.some(r=>r.url.includes('/user/zhangsan/api/audit-desktop/data')),'Host requests must carry JupyterHub user subpath');
    assert.ok(h.requests.some(r=>r.url.includes('/user/zhangsan/api/dsh-web-library/tree')),'Personal library availability probe carries JupyterHub user subpath');
    assert.equal(nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='审计项目').length,0,'单容器工作区模式隐藏工作区下拉');
    assert.equal(nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='审计模型').length,0,'单模型内网环境展示只读模型标签');
    assert.ok(text(h.tree()).includes('内网网关 · 思考模式'));
    const sharedSelect=nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='公共标准事项库')[0];
    assert.ok(sharedSelect,'公共标准事项库选择器可见');
    await sharedSelect.props.onChange({target:{value:'chk_1'}});await h.settle();
    const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
    inputs[1].props.onChange({target:{files:[{name:'2026物资采购资料包.zip',size:20}]}});await h.settle();
    assert.equal(h.requests.filter(r=>r.action==='nativePrompt').length,0,'选用公共事项库与资料包后等待用户点击开始智能取证核查');
    await h.click('开始智能取证核查');
    const prompt=h.requests.find(r=>r.action==='nativePrompt');
    assert.ok(prompt,'点击开始智能取证核查后启动审计');
    assert.deepEqual(h.requests.find(r=>r.action==='nativeSelectModel').body,{sessionId:prompt.body.sessionId,provider:'intranet',model:'dsh-default'});
    await h.click('审计历史');
    await h.open(base.sessionId);
    await h.click('审计成果');
    await h.click('导出Word');
    assert.ok(h.requests.every(r=>!String(r.url||'').startsWith('http://synthetic/')||r.credentials==='same-origin'),'All browser fetch calls carry same-origin credentials');
    assert.ok(h.requests.some(r=>String(r.url||'').includes('/user/zhangsan/api/audit-desktop/document')),'Word document route uses user subpath');
    assert.ok(h.requests.some(r=>String(r.url||'').includes('/user/zhangsan/api/audit-desktop/download')),'Word download route uses user subpath');
    checks++;console.log('PASS web subpath single-workspace mode prefixes host routes and supports shared checklists');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='web multi-tier model catalog filters dsh-vl hides raw suffixes and defaults to dsh-default'){
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{
    pathname:'/user/zhangsan/',
    singleWorkspace:true,
    modelCatalog:{
      default:{provider:'intranet',model:'dsh-fast'},
      groups:[{
        id:'intranet',
        name:'内网模型',
        models:[
          {id:'dsh-fast',name:'渝电小信 · 极速模式 (dsh-fast)'},
          {id:'dsh-default',name:'渝电小信 · 思考模式 (dsh-default)'},
          {id:'dsh-vl',name:'渝电小信 · 多模态视觉池 (dsh-vl)'},
        ],
      }],
      failures:[],
    },
  });
  try{
    const select=nodes(h.tree(),n=>n.type==='select'&&n.props['aria-label']==='审计模型')[0];
    assert.ok(select,'双对话模型档位展示审计模型选择器');
    assert.equal(select.props.value,JSON.stringify(['intranet','dsh-default']),'即使默认档为 dsh-fast，审计默认自动选中思考模式 dsh-default');
    const optGroup=nodes(select,n=>n.type==='optgroup')[0];
    const optLabels=nodes(optGroup,n=>n.type==='option').map(text);
    assert.deepEqual(optLabels,['极速模式','思考模式'],'过滤 dsh-vl 并展示无裸后缀的干净中文标签');
    assert.ok(!text(select).includes('dsh-vl')&&!text(select).includes('(dsh-default)')&&!text(select).includes('(dsh-fast)'));
    checks++;console.log('PASS web multi-tier model catalog filters dsh-vl hides raw suffixes and defaults to dsh-default');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='personal library picker navigates folders filters files and stages downloads via subpath'){
  const sampleUpdatedMs=Date.UTC(2026,11,7,2,30,0);
  const realWebLibraryTree={
    root:{
      id:'',
      name:'全部资料',
      title:'全部资料',
      relPath:'',
      parentPath:'',
      is_folder:true,
      depth:0,
      fileCount:4,
      directCount:1,
      children:[{
        id:'2026竣工资料',
        name:'2026竣工资料',
        title:'2026竣工资料',
        relPath:'2026竣工资料',
        parentPath:'',
        is_folder:true,
        depth:1,
        fileCount:4,
        size_bytes:0,
        updated_ms:sampleUpdatedMs,
        children:[
          {id:'2026竣工资料/计量事项库.xlsx',name:'计量事项库.xlsx',relPath:'2026竣工资料/计量事项库.xlsx',is_folder:false,size_bytes:39936,updated_ms:sampleUpdatedMs},
          {id:'2026竣工资料/尾款数电发票.ofd',name:'尾款数电发票.ofd',relPath:'2026竣工资料/尾款数电发票.ofd',is_folder:false,size_bytes:62873,updated_ms:sampleUpdatedMs},
          {id:'2026竣工资料/竣工结算送审包.tar.gz',name:'竣工结算送审包.tar.gz',relPath:'2026竣工资料/竣工结算送审包.tar.gz',is_folder:false,size_bytes:1048576,updated_ms:sampleUpdatedMs},
          {id:'2026竣工资料/现场录像.mp4',name:'现场录像.mp4',relPath:'2026竣工资料/现场录像.mp4',is_folder:false,size_bytes:64,updated_ms:sampleUpdatedMs},
        ],
      }],
    },
    folders:[{relPath:'2026竣工资料',parentPath:'',name:'2026竣工资料',depth:1,fileCount:4}],
    flatFiles:[
      {name:'计量事项库.xlsx',relPath:'2026竣工资料/计量事项库.xlsx',is_folder:false,size_bytes:39936,updated_ms:sampleUpdatedMs},
      {name:'尾款数电发票.ofd',relPath:'2026竣工资料/尾款数电发票.ofd',is_folder:false,size_bytes:62873,updated_ms:sampleUpdatedMs},
      {name:'竣工结算送审包.tar.gz',relPath:'2026竣工资料/竣工结算送审包.tar.gz',is_folder:false,size_bytes:1048576,updated_ms:sampleUpdatedMs},
    ],
  };
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{pathname:'/user/zhangsan/',singleWorkspace:true,libraryTree:realWebLibraryTree});
  try{
    await h.click('审计事项库，从个人资料库选择');
    const dialog=()=>nodes(h.tree(),n=>n.type==='dialog'&&String(n.props.title||'').includes('个人资料库'))[0];
    assert.ok(dialog(),'打开个人资料库选择弹窗');
    assert.equal(nodes(dialog(),n=>n.type==='button'&&text(n)==='关闭').length,0,'移除顶栏重复文字关闭按钮');
    assert.ok(nodes(dialog(),n=>n.type==='button'&&n.props['aria-label']==='关闭个人资料库选择窗口').length===1,'保留右上角图标关闭按钮');
    assert.ok(text(dialog()).includes('1 个可用文件')&&text(dialog()).includes('2026-12-07'),'目录行展示可用文件数与修改时间');
    await h.click('2026竣工资料');
    assert.ok(text(dialog()).includes('计量事项库.xlsx')&&text(dialog()).includes('39.0 KB'),'事项库模式展示 Excel 文件与真实字节大小');
    assert.ok(!text(dialog()).includes('尾款数电发票.ofd'),'事项库模式过滤非 Excel 文件');
    await h.click('计量事项库.xlsx');
    await h.click('确认选择');
    assert.equal(dialog(),undefined,'确认选择后关闭弹窗');
    assert.ok(h.requests.some(r=>r.url.includes('/user/zhangsan/api/dsh-web-library/download?path=2026')&&r.credentials==='same-origin'),'同源子路径下载事项库字节');
    await h.click('送审资料包，从个人资料库选择');
    await h.click('2026竣工资料');
    assert.ok(!text(dialog()).includes('现场录像.mp4'),'资料包模式过滤不支持的视频后缀');
    await h.click('尾款数电发票.ofd');
    await h.click('竣工结算送审包.tar.gz');
    await h.click('确认选择（2）');
    assert.ok(text(h.tree()).includes('送审资料 2 份'),'多选个人资料库文件暂存进入待上传列表');
    await h.click('开始智能取证核查');
    assert.equal(h.requests.filter(r=>r.action==='nativeUpload').length,3,'个人资料库选用的事项库与资料包正常完成上传');
    assert.equal(h.requests.filter(r=>r.action==='nativePrompt').length,1);
    checks++;console.log('PASS personal library picker navigates folders filters files and stages downloads via subpath');
  }finally{h.cleanup();}
  const unreachable=await harness({launch:null,accepted:new Set(),receipts:new Set()},{pathname:'/user/zhangsan/',singleWorkspace:true,libraryFail:true});
  try{
    const libBtn=unreachable.button('审计事项库，从个人资料库选择');
    assert.equal(libBtn.props.disabled,true,'个人资料库接口不可达时优雅禁用按钮');
    assert.match(String(libBtn.props.title||''),/不可达/);
  }finally{unreachable.cleanup();}
}
if(!selectedCheck||selectedCheck==='real production checklist template subset scope ledger export and supplemental review loop'){
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{pathname:'/user/zhangsan/',singleWorkspace:true,auditRows:[]});
  try{
    assert.equal(text(h.tree()).includes('加载示范样例'),false,'彻底退役假示范样例入口');
    await h.click('下载空白事项表模板');
    assert.ok(h.downloads.includes('标准审计事项表模板.xlsx'),'支持一键下载标准空白事项表模板');

    await h.click('审计历史');
    assert.ok(text(h.tree()).includes('当前还没有审计任务'),'空审计历史展示真实引导');
    assert.equal(text(h.tree()).includes('加载示范审计样例项目'),false,'空审计历史不再展示假样例按钮');
    await h.click('前往发起审计');
    assert.equal(text(nodes(h.tree('main'),n=>n.type==='h1')[0]),'发起审计');

    const inputs=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='file');
    const checklistBytes=new Uint8Array([80,75,3,4,1,2,3]);
    inputs[0].props.onChange({target:{files:[{name:'结算事项表.xlsx',size:checklistBytes.byteLength,arrayBuffer:async()=>checklistBytes.buffer}]}});
    await h.settle();
    assert.ok(text(h.tree()).includes('已识别 1 张事项表 · 共 3 项可核查事项'),'选定事项表后即时解析工作表与事项数');
    await h.click('自选核查子集');
    await h.click('清空勾选');
    assert.equal(h.button('开始智能取证核查').props.disabled,true,'子集模式 0 勾选时禁止开审');
    inputs[1].props.onChange({target:{files:[{name:'送审结算包.zip',size:2048}]}});
    await h.settle();
    assert.equal(h.button('开始智能取证核查').props.disabled,true,'即使已选资料包，子集 0 勾选仍禁止开审');
    const checkboxes=nodes(h.tree(),n=>n.type==='input'&&n.props.type==='checkbox');
    assert.equal(checkboxes.length,3);
    checkboxes[0].props.onChange();
    checkboxes[2].props.onChange();
    await h.settle();
    assert.equal(h.button('开始智能取证核查').props.disabled,false,'勾选 2 项子集后允许开审');
    await h.click('开始智能取证核查');
    const launchBeginReq=h.requests.find(r=>r.action==='launchBegin');
    assert.deepEqual(launchBeginReq.body.scopeSelection,{
      mode:'subset',
      sources:['结算事项表.xlsx#审计事项清单!A2:C2','结算事项表.xlsx#审计事项清单!A4:C4'],
    });
    const firstPrompt=h.requests.find(r=>r.action==='nativePrompt');
    assert.ok(firstPrompt.body.content.some(b=>b.type==='text'&&b.text.includes('本轮事项范围：')&&b.text.includes('结算事项表.xlsx#审计事项清单!A4:C4')));

    await h.setAuditRows([{sessionId:base.sessionId,workspace:base.workspace,projectName:'营销计量改造结算审计',recordCount:1,workpaperCount:1,createdAt:'2026-12-01T08:00:00Z',status:'completed'}]);
    await h.click('审计历史');
    assert.ok(text(h.tree()).includes('累计审计任务')&&text(h.tree()).includes('营销计量改造结算审计'),'非空审计历史右侧展示任务总览卡片与指标');
    await h.click('查看证据链');
    assert.equal(h.historyActions().hooks.audit.getSnapshot().sessionId,base.sessionId);

    await h.click('导出核查台账');
    assert.ok(h.downloads.includes('合成项目-审计核查台账.xlsx'),'一键导出三表 Excel 核查台账');

    await h.click('补充资料续审');
    const supDialog=()=>nodes(h.tree(),n=>n.type==='dialog'&&n.props.title==='补充资料续审')[0];
    assert.ok(supDialog(),'打开补充资料续审弹窗');
    const supInput=nodes(supDialog(),n=>n.type==='input'&&n.props.type==='file')[0];
    const supBytes=new Uint8Array([37,80,68,70]);
    supInput.props.onChange({target:{files:[{name:'隐蔽工程签证单.pdf',size:supBytes.byteLength,arrayBuffer:async()=>supBytes.buffer}]}});
    await h.settle();
    await h.click('导入并继续核查（1）');
    assert.ok(h.requests.some(r=>String(r.url||'').includes('/user/zhangsan/api/audit-desktop/supplement?')&&r.url.includes(encodeURIComponent('隐蔽工程签证单.pdf'))),'通过子路径上传补充资料快照');
    assert.ok(h.requests.filter(r=>r.action==='nativePrompt').at(-1).body.content[0].text.includes('隐蔽工程签证单.pdf'),'自动向审计会话发送续审指令');

    await clickAndAnswerConfirm(h,'追问 / 重新核查本项',true);
    assert.ok(h.requests.filter(r=>r.action==='nativePrompt').at(-1).body.content[0].text.includes('原 Excel 事项名称'),'支持针对单个事项提交重新核查');

    h.button('删除任务').props.onClick();await h.settle();
    assert.ok(text(deleteDialog(h)).includes('资料库 → 回收站'),'Web 单工作空间模式删除弹窗提示移入 7 天回收站');
    deleteButton(deleteDialog(h),'取消').props.onClick();await h.settle();
    checks++;console.log('PASS real production checklist template subset scope ledger export and supplemental review loop');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='pre-restart hot-mounted web client renders one-click workbench restart action'){
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{pathname:'/user/zhangsan/',preRestart:true});
  try{
    assert.ok(text(h.tree()).includes('项目全过程智能审计已启用'));
    assert.ok(text(h.tree()).includes('当前工作台尚未完成项目全过程智能审计宿主路由装载，请重启工作台后即可进入。'));
    assert.ok(!text(h.tree()).includes('项目审计专员已启用'));
    assert.ok(!text(h.tree()).includes('宿主工具集'));
    assert.ok(!text(h.tree()).includes('工作台实例'));
    await h.click('立即重启工作台启用');
    const restartReq=h.requests.find(r=>r.action==='/services/platform/api/instance/restart');
    assert.ok(restartReq,'Clicking restart posts to platform instance restart endpoint');
    assert.equal(restartReq.method,'POST');
    assert.equal(restartReq.credentials,'same-origin');
    assert.equal(restartReq.headers?.['X-DSH-Source'],'browser');
    assert.equal(h.location.href,'/hub/spawn/zhangsan');
    checks++;console.log('PASS pre-restart hot-mounted web client renders one-click workbench restart action');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='shared mode bootstrap failure keeps reference library read-only without local fallback'){
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{
    pathname:'/user/zhangsan/',
    singleWorkspace:true,
    sharedServiceEnabled:true,
    sharedBootstrap:null,
  });
  try{
    assert.ok(text(h.tree()).includes('公共审计素材同步失败'),'共享模式同步失败必须在顶部提示明确错误');
    await h.click('参考库');
    assert.equal(h.referencePanelCapture.props?.canManage,false,'共享模式同步失败必须强制只读，禁止退回本地可编辑');
    assert.ok(h.referencePanelCapture.props?.exportUrl('policy').startsWith('/services/platform/apps/audit/api/shared/references/export'),'共享模式导出 URL 不得退回本地宿主');
    const reqCountBefore=h.requests.length;
    await assert.rejects(
      ()=>h.referencePanelCapture.deps.api({action:'references',kind:'policy'}),
      err=>err.message.includes('只读保护'),
    );
    await assert.rejects(
      ()=>h.referencePanelCapture.deps.api('referenceUpsert',{kind:'policy',entry:{},digest:'d'}),
      err=>err.message.includes('只读保护'),
    );
    assert.equal(h.requests.length,reqCountBefore,'共享模式同步失败时绝不回退请求本地宿主参考库接口');
    checks++;console.log('PASS shared mode bootstrap failure keeps reference library read-only without local fallback');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='shared mode falls back to Mode B /services/audit and sanitizes HTML portal errors'){
  const hFallback=await harness({launch:null,accepted:new Set(),receipts:new Set()},{
    pathname:'/user/zhangsan/',
    singleWorkspace:true,
    sharedServiceEnabled:true,
    sharedBootstrap:null,
    sharedHtmlError:true,
    overlayBootstrap:{user:{username:'zhangsan',canManage:true},checklists:[{id:'ck-b',name:'模式B事项库',fileName:'模式B.xlsx',bytes:512}]},
  });
  try{
    assert.ok(!text(hFallback.tree()).includes('公共审计素材同步失败'),'Mode A 404 HTML 回退命中 Mode B 后不应报错');
    await hFallback.click('参考库');
    assert.equal(hFallback.referencePanelCapture.props?.canManage,true);
    assert.ok(hFallback.referencePanelCapture.props?.exportUrl('policy').startsWith('/services/audit/api/shared/references/export'));
    checks++;console.log('PASS shared mode falls back from Mode A HTML 404 to Mode B /services/audit');
  }finally{hFallback.cleanup();}

  const hHtmlErr=await harness({launch:null,accepted:new Set(),receipts:new Set()},{
    pathname:'/user/zhangsan/',
    singleWorkspace:true,
    sharedServiceEnabled:true,
    sharedBootstrap:null,
    overlayBootstrap:null,
    sharedHtmlError:true,
  });
  try{
    const rendered=text(hHtmlErr.tree());
    assert.ok(rendered.includes('公共审计素材同步失败'));
    assert.ok(!rendered.includes('<!DOCTYPE'),'HTML 门户响应绝不能把 <!DOCTYPE 暴露进错误横幅');
    assert.ok(!rendered.includes('<html'),'HTML 门户响应绝不能把 <html 源码暴露进错误横幅');
    assert.ok(!rendered.includes('Unexpected token'),'HTML 门户响应绝不能暴露 JSON SyntaxError');
    checks++;console.log('PASS shared mode sanitizes HTML portal error responses without leaking <!DOCTYPE html>');
  }finally{hHtmlErr.cleanup();}
}
if(!selectedCheck||selectedCheck==='chrome 109 without URLSearchParams.prototype.size preserves deep links and clears hash cleanly'){
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{chrome109Params:true});
  try{
    await h.open();
    assert.equal(h.route(),'#audit-desktop?session='+encodeURIComponent(base.sessionId),'Chrome 109 route.toString() writes session query cleanly without .size');
    await h.click('审计历史');
    assert.equal(h.route(),'#audit-desktop','Clearing the only query param removes trailing ? cleanly without .size');
    await h.open();
    h.setRoute(h.route()+'&source=review');
    h.button('删除任务').props.onClick();await h.settle();
    await deleteButton(deleteDialog(h),'删除审计任务').props.onClick();await h.settle();
    assert.equal(h.route(),'#audit-desktop?source=review','Chrome 109 deletion keeps unrelated query params');
    checks++;console.log('PASS chrome 109 without URLSearchParams.prototype.size preserves deep links and clears hash cleanly');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='background polling pauses when panel closes or tab hides and enforces in-flight mutex'){
  const h=await harness();
  try{
    assert.equal(h.intervalCount(),1,'Active visible audit panel arms 6s poll interval');
    h.selectNativePanel(false);await h.settle();
    assert.equal(h.intervalCount(),0,'Closing/leaving audit panel pauses 6s poll interval');
    const reqsWhileClosed=h.requests.length;
    await h.poll();
    assert.equal(h.requests.length,reqsWhileClosed,'No polling requests fire while audit panel is inactive');
    h.selectNativePanel(true);await h.settle();
    assert.equal(h.intervalCount(),1,'Reopening audit panel immediately resumes polling');
    assert.ok(h.requests.length>reqsWhileClosed,'Reopening triggers an immediate refresh cycle');

    h.setDocumentHidden(true);await h.settle();
    assert.equal(h.intervalCount(),0,'document.hidden === true pauses 6s poll interval');
    const reqsWhileHidden=h.requests.length;
    await h.poll();
    assert.equal(h.requests.length,reqsWhileHidden,'No polling requests fire while tab is hidden');
    h.setDocumentHidden(false);await h.settle();
    assert.equal(h.intervalCount(),1,'Returning to visible tab resumes 6s poll interval');
    assert.ok(h.requests.length>reqsWhileHidden,'Returning to visible tab triggers immediate refresh');

    await h.open();
    let release;
    h.set({holdGet:new Promise(resolve=>{release=resolve;})});
    const listCountBefore=h.requests.filter(r=>r.action==='list').length;
    const firstPoll=h.poll();
    await sleep(5);
    await h.poll();
    assert.equal(h.requests.filter(r=>r.action==='list').length,listCountBefore+1,'In-flight pollingRef mutex prevents overlapping poll cycles');
    release();
    await firstPoll;
    await h.settle();
    await h.poll();
    assert.equal(h.requests.filter(r=>r.action==='list').length,listCountBefore+2,'Polling resumes normally once prior cycle settles');
    checks++;console.log('PASS background polling pauses when panel closes or tab hides and enforces in-flight mutex');
  }finally{h.cleanup();}
}
if(!selectedCheck||selectedCheck==='container-local library import stages and imports without browser ArrayBuffer download'){
  const h=await harness({launch:null,accepted:new Set(),receipts:new Set()},{pathname:'/user/zhangsan/',singleWorkspace:true,localLibraryImport:true});
  try{
    await h.click('审计事项库，从个人资料库选择');
    await h.click('2026竣工资料');
    await h.click('计量事项库.xlsx');
    await h.click('确认选择');
    await h.click('送审资料包，从个人资料库选择');
    await h.click('2026竣工资料');
    await h.click('竣工结算送审包.tar.gz');
    await h.click('确认选择');
    assert.equal(h.requests.filter(r=>String(r.url||'').includes('/api/dsh-web-library/download')).length,0,'Local import must never download large files into browser RAM');
    await h.click('开始智能取证核查');
    assert.equal(h.requests.filter(r=>String(r.url||'').includes('/api/dsh-web-library/download')).length,0,'Start flow must not download library files to browser RAM');
    assert.equal(h.requests.filter(r=>r.action==='nativeUpload').length,0,'Locally imported library files bypass HTTP multipart upload');
    const localImports=h.requests.filter(r=>r.action==='import-library'&&!r.body?.dryRun);
    assert.equal(localImports.length,2,'Host receives direct container-local import-library for checklist + materials');
    const prompt=h.requests.find(r=>r.action==='nativePrompt');
    assert.ok(prompt,'Audit prompt still queues after local import');
    assert.equal(prompt.body.content.filter(b=>b.type==='file').length,0,'Locally imported files do not send fake receiptId blocks');
    checks++;console.log('PASS container-local library import stages and imports without browser ArrayBuffer download');
  }finally{h.cleanup();}
}
assert.ok(checks>0,'At least one requested behavior check must execute.');
console.log(`client-check: ${checks} passed (VM handlers; not DOM/native E2E)`);
