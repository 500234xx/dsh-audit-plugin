import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

// The legacy probe executes the current production opener, not a copied implementation.
if(process.argv.includes('--legacy')){
  const source=await readFile(new URL('../src/client/client.js',import.meta.url),'utf8');
  const start=source.indexOf('    async function previewOriginal(evidence) {'),end=source.indexOf('    function exportDocuments()',start);
  assert.ok(start>=0&&end>start);
  const moves=[];
  const scope={state:{sessionId:'existing-session'},action:async(_name,work)=>work(),lifetime:new AbortController(),commit(){},ctx:{uiWorkspace:{openSession:id=>moves.push(id)},sidebarRight:{mounted:{getSnapshot:()=> 'existing-session'},openResource(){}},layout:{selectPanel(){}}},PANEL:'audit-desktop',Date,setTimeout,api(){throw new Error('Unexpected conversion');}};
  vm.runInNewContext(source.slice(start,end)+';globalThis.open=previewOriginal;',scope);
  await scope.open({path:'source.pdf',position:{page:3},locator:'第3页'});
  assert.deepEqual(moves,[],'证据本页弹窗不能切换到原生会话');
  process.exit(0);
}

const flag=process.argv.indexOf('--react-root'),dependencyRoot=flag>=0?process.argv[flag+1]:process.env.AUDIT_REACT_TEST_ROOT;
const require=createRequire(dependencyRoot?join(resolve(dependencyRoot),'package.json'):import.meta.url);
const dependency=name=>{try{return require(name);}catch(error){if(!dependencyRoot||error.code!=='MODULE_NOT_FOUND')throw error;return createRequire(join(resolve(dependencyRoot),'node_modules/.pnpm/node_modules/package.json'))(name);}};
const React=dependency('react'),{JSDOM}=dependency('jsdom');
const previewFlag=process.argv.indexOf('--preview-source'),previewSource=previewFlag>=0?pathToFileURL(resolve(process.argv[previewFlag+1])):new URL('../src/client/evidence-preview.js',import.meta.url);
const checkFlag=process.argv.indexOf('--check'),selectedCheck=checkFlag>=0?process.argv[checkFlag+1]:null;
const {createEvidencePreview,EVIDENCE_PREVIEW_SLOT}=await import(previewSource.href);
const dom=new JSDOM('<button id="opener">证据原文</button><div id="root"></div>',{url:'http://audit.test/'}),saved=new Map();
for(const [key,value]of Object.entries({window:dom.window,document:dom.window.document,navigator:dom.window.navigator,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true})){
  saved.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
}
const {createRoot}=dependency('react-dom/client'),act=React.act||dependency('react-dom/test-utils').act;
const {createPortal}=dependency('react-dom'),ts=dependency('typescript');
const nativeFlag=process.argv.indexOf('--native-root'),nativeRoot=nativeFlag>=0?resolve(process.argv[nativeFlag+1]):process.env.DSH_CARRIER_ROOT;
assert.ok(nativeRoot,'Pass --native-root or DSH_CARRIER_ROOT for the same-version official Modal source');
const primitiveRoot=join(nativeRoot,'packages/client/ui-primitives/src'),nativeModules=new Map();
const nativeSourceRequire=createRequire(join(primitiveRoot,'Modal.tsx'));
function nativeModule(file){
  if(nativeModules.has(file))return nativeModules.get(file);
  const exports={};nativeModules.set(file,exports);
  const raw=readFileSync(join(primitiveRoot,file),'utf8');
  const code=ts.transpileModule(raw,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true,allowSyntheticDefaultImports:true}}).outputText;
  const nativeRequire=name=>{
    if(name==='react')return React;if(name==='react/jsx-runtime')return dependency(name);if(name==='react-dom')return {createPortal};
    if(name==='clsx'){try{return nativeSourceRequire(name);}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;return dependency(name);}}
    if(name.endsWith('.module.css'))return {__esModule:true,default:new Proxy({},{get:(_target,key)=>'native-'+String(key)})};
    if(name==='./icons/index.tsx')return {IconCloseOutlineRegular:()=>null};
    if(name.startsWith('./')&&name.endsWith('.ts'))return nativeModule(name.slice(2));
    throw new Error('Unexpected native Modal dependency '+name);
  };
  Function('require','exports',code)(nativeRequire,exports);return exports;
}
const OfficialModal=nativeModule('Modal.tsx').Modal;let nativeModalRenders=0;
function NativeModal(props){nativeModalRenders++;return React.createElement(OfficialModal,props);}
const registrations=new Map(),reads=[],refs=[],bodies=[],conversions=[],workbooks=[],parses=[];
let conversionWait=null,retainFailure=null,readFailure=null,checks=0,failures=0;
const readBytes=async(...args)=>{reads.push(args);if(readFailure)return {ok:false,error:{message:readFailure}};return {ok:true,value:{absolutePath:args[1],version:'fixture-v1',data:new Uint8Array([1,2,3]),offset:0,eof:true}};};
const ctx={remote:{workspaceFiles:{readBytes,read:async(...args)=>{reads.push(args);return {ok:true,value:{text:'first\nsecond\nthird',offset:args[2].offset,lines:3,eof:true}};}}},sessions:{retain(id,{signal}){const ref={id,released:false,ready:retainFailure?Promise.reject(new Error(retainFailure)):Promise.resolve(),release(){this.released=true;}};refs.push({ref,signal});return ref;}},slots:{inject(_name,work){return work();},register(spec,component){registrations.set(spec.name,{spec,component});return()=>registrations.delete(spec.name);}},effect:work=>work()};
// Modal and its layer are actual official sources; rendering leaves are contract
// doubles here. Installed-browser checks exercise the bundled official renderers.
function PdfBody(props){
  const tab=props.useTabInfo(),view=props.useStore(state=>state.byTab[tab.tab.id]);bodies.push({tab,view,props});const [open,setOpen]=React.useState(false);
  return React.createElement('div',{'data-native-pdf':true},'官方PDF组件',
    React.createElement('button',{'aria-label':'缩放菜单',onClick:()=>setOpen(true)},'缩放'),
    open?createPortal(React.createElement('div',{role:'menu',onKeyDown:event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);}}},React.createElement('button',{role:'menuitem',onClick:()=>setOpen(false)},'200%')),document.body):null);
}
const renderers={PdfBody,ZoomViewport:({children})=>children,zoomSurfaceClass:'fixture-zoom',pdfLocale:{},Workbook:props=>{workbooks.push(props);return React.createElement('div',{'data-native-excel':true},'官方工作簿组件');},fortuneCss:'',parseExcel:async(...args)=>{parses.push(args);return {sheets:[{name:'首页',id:'one',celldata:[]},{name:'明细表',id:'two',celldata:[]}],missingResults:0,unsupportedFeatures:[]};}};
const kit=createEvidencePreview(React,{ctx,fileName:path=>path.split(/[\\/]/).at(-1),Modal:NativeModal,nativeRequire:name=>{assert.equal(name,'@dsh-audit/evidence-renderers');return renderers;},api:async(action,payload,signal)=>{conversions.push({action,payload,signal});if(conversionWait)await conversionWait;return action==='previewOffice'?{path:'converted/office.pdf',originalPath:payload.path}:{path:'converted/page.png',page:payload.page,pageCount:5};}});kit.register();
function renderSlot(name,owner,options){
  assert.equal(name,EVIDENCE_PREVIEW_SLOT);const {component}=registrations.get(name);
  return React.createElement(component,{...owner,renderFactorySlot:()=>{throw new Error('The official DSH distribution has no document.preview Factory');}});
}
const SessionProvider=({session,children})=>{assert.ok(session);return children;};
const root=createRoot(document.getElementById('root'));
async function show(evidence,strict=false){await act(async()=>{const modal=React.createElement(kit.EvidencePreviewModal,{evidence,sessionId:'existing-session',SessionProvider,renderSlot,onClose:()=>root.render(null)});root.render(strict?React.createElement(React.StrictMode,null,modal):modal);});}
async function close(){await act(async()=>document.querySelector('[aria-label="关闭原文预览"]')?.click());}
async function check(name,work){if(selectedCheck&&selectedCheck!==name)return;try{await work();checks++;console.log('PASS '+name);}catch(error){failures++;process.exitCode=1;console.error('FAIL '+name+': '+error.stack);}}
try{
  await check('original preview delegates body layer to the official Modal without HTML dialog',async()=>{await show({path:'native-modal.pdf',position:{page:1}});assert.ok(nativeModalRenders>0);const dialog=document.querySelector('[role=dialog]');assert.equal(dialog.tagName,'DIV');assert.equal(dialog.parentElement.parentElement,document.body);assert.equal(document.querySelector('dialog'),null);await close();});
  await check('native portaled preview menu keeps focus and Escape before closing the evidence modal',async()=>{await show({path:'menu.pdf'});await act(async()=>document.querySelector('[aria-label="缩放菜单"]').click());const item=document.querySelector('[role=menuitem]');item.focus();const tab=new window.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});document.dispatchEvent(tab);assert.equal(tab.defaultPrevented,false,'官方Modal不拦截body portal菜单的遍历');await act(async()=>item.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));assert.equal(document.querySelector('[role=menu]'),null);assert.ok(document.querySelector('[role=dialog]'),'第一次Escape只关闭菜单');await close();});
  await check('PDF uses native byte reads and renderer inside the modal without a patched Factory',async()=>{document.getElementById('opener').focus();await show({path:'资料\\source #.pdf',position:{page:3},locator:'第3页'});assert.ok(document.querySelector('[data-native-pdf]'));assert.deepEqual(reads.at(-1).slice(0,3),['existing-session','资料\\source #.pdf',{}]);assert.equal(bodies.at(-1).view.page,3);const signal=bodies.at(-1).tab.tab.signal;await close();assert.equal(document.activeElement.id,'opener');assert.ok(refs.at(-1).ref.released);assert.ok(signal.aborted);});
  await check('Excel reuses the official parser and selects the original worksheet and range',async()=>{await show({path:'金额.xlsx',position:{sheet:'明细表',range:'B7:B9'},locator:'明细表B7:B9'});assert.ok(document.querySelector('[data-native-excel]'));assert.equal(parses.at(-1)[1],'xlsx');const sheets=workbooks.at(-1).data;assert.equal(sheets.find(sheet=>sheet.name==='明细表').status,1);assert.deepEqual(sheets.find(sheet=>sheet.name==='明细表').luckysheet_select_save[0].row,[6,8]);assert.deepEqual(sheets.find(sheet=>sheet.name==='明细表').luckysheet_select_save[0].column,[1,1]);await close();});
  await check('text reads use the original session and requested line',async()=>{await show({path:'readme.txt',position:{line:42},locator:'第42行'});assert.equal(reads.at(-1)[0],'existing-session');assert.equal(reads.at(-1)[2].offset,42);assert.ok(document.querySelector('pre').textContent.includes('first'));await close();});
  await check('OFD converts the requested original page and previews its native-read image',async()=>{await show({path:'批复.ofd',position:{page:4},locator:'第4页'});assert.equal(conversions.at(-1).payload.page,4);assert.equal(reads.at(-1)[1],'converted/page.png');assert.ok(document.querySelector('img'));assert.ok(document.querySelector('[role=dialog]').textContent.includes('第4/5页'));await close();});
  await check('Word uses the shared audit conversion and native byte/PDF readers with the original-page notice',async()=>{await show({path:'合同.docx',position:{page:3},locator:'原件第3页'});assert.equal(conversions.at(-1).action,'previewOffice');assert.deepEqual(conversions.at(-1).payload,{sessionId:'existing-session',path:'合同.docx'});assert.deepEqual(reads.at(-1).slice(0,3),['existing-session','converted/office.pdf',{}]);assert.ok(document.querySelector('[data-native-pdf]'));assert.ok(document.querySelector('[role=dialog]').textContent.includes('转换页码不代表原件页码'));assert.ok(!document.querySelector('[role=dialog]').textContent.includes('OFD原件'));await close();});
  await check('single modal changes evidence and releases the previous document lifetime',async()=>{const evidence=[{path:'one.pdf',position:{page:3},support:'直接证明事实'},{path:'two.xlsx',position:{sheet:'明细表',range:'C2'}}];await show(evidence);assert.ok(document.querySelector('[role=dialog]').textContent.includes('直接证明事实'));const old=bodies.at(-1).tab.tab;await act(async()=>{const select=document.querySelector('[aria-label="选择证据"]');select.value='1';select.dispatchEvent(new window.Event('change',{bubbles:true}));});assert.equal(old.signal.aborted,true);assert.ok(document.querySelector('[data-native-excel]'));assert.equal(document.querySelectorAll('[role=dialog]').length,1);await close();});
  await check('Escape closes modal and aborts the native tab',async()=>{await show({path:'source.pdf'});const before=bodies.at(-1).tab.tab;await act(async()=>document.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true})));assert.equal(before.signal.aborted,true);assert.equal(document.querySelector('[role=dialog]'),null);});
  await check('closing a pending OFD conversion cancels it and ignores its late result',async()=>{let release;conversionWait=new Promise(resolve=>{release=resolve;});const before=bodies.length;await show({path:'slow.ofd',position:{page:2}});const pending=conversions.at(-1);await close();assert.equal(pending.signal.aborted,true);await act(async()=>release());assert.equal(bodies.length,before);assert.equal(document.querySelector('[role=dialog]'),null);conversionWait=null;});
  await check('unavailable original session is visible without starting another session',async()=>{retainFailure='原会话读取失败';await show({path:'missing.pdf'});assert.ok(document.querySelector('[role=alert]').textContent.includes(retainFailure));await close();retainFailure=null;});
  await check('native file failures remain visible instead of presenting the quote as original content',async()=>{readFailure='资料文件不可读取';await show({path:'failed.pdf',quote:'这只是引用摘要'});assert.ok(document.querySelector('[role=alert]').textContent.includes(readFailure));assert.equal(document.querySelector('[data-native-pdf]'),null);await close();readFailure=null;});
  await check('StrictMode effect replay keeps a live native occurrence until close',async()=>{await show({path:'strict.pdf',position:{page:2}},true);assert.equal(bodies.at(-1).tab.tab.signal.aborted,false);await close();assert.equal(bodies.at(-1).tab.tab.signal.aborted,true);});
}finally{await act(async()=>root.unmount());dom.window.close();for(const [key,value]of saved){if(value)Object.defineProperty(globalThis,key,value);else delete globalThis[key];}console.log(JSON.stringify({checks,failures,renderer:'ReactDOM',boundary:'current official Modal/useModalLayer source; renderer exports, SessionProvider and file Remotes are contract doubles; installed-browser checks exercise actual official renderers'}));}
