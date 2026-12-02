import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,stat,realpath} from 'node:fs/promises';
import {existsSync,readFileSync} from 'node:fs';
import {registerHooks,stripTypeScriptTypes} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const source=process.argv.includes('--source'), baselineFlag=process.argv.indexOf('--baseline-checklist');
const baselinePath=baselineFlag>=0?process.argv[baselineFlag+1]:null;
if(baselineFlag>=0&&!baselinePath)throw new Error('--baseline-checklist requires the unmodified checklist.ts path');
const baselineRootFlag=process.argv.indexOf('--baseline-root'),baselineRoot=baselineRootFlag>=0?process.argv[baselineRootFlag+1]:null;
if(baselineRootFlag>=0&&!baselineRoot)throw new Error('--baseline-root requires the unmodified source snapshot root');
if(source)registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith('.')&&specifier.endsWith('.js')){
    const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
    if(existsSync(fileURLToPath(url)))return next(url.href,context);
  }return next(specifier,context);
},load(url,context,next){if(url.endsWith('.ts')){
  const marker=fileURLToPath(url).indexOf('/src/');
  const original=baselineRoot&&marker>=0?pathToFileURL(join(baselineRoot,fileURLToPath(url).slice(marker+1)))
    :baselinePath&&url.endsWith('/src/core/checklist.ts')?pathToFileURL(baselinePath):url;
  return {format:'module',source:stripTypeScriptTypes(readFileSync(fileURLToPath(original),'utf8'),{mode:'transform',sourceUrl:url}),shortCircuit:true};
}return next(url,context);}});
const prefix=source?'../src/':'../lib/';
const util=await import(prefix+'core/util.'+(source?'ts':'js'));
const {RunStore}=await import(prefix+'core/runs.'+(source?'ts':'js'));
const root=await mkdtemp(join(tmpdir(),'audit-core-maintenance-'));
let passed=0,failed=0;
async function check(name,work){try{await work();passed++;console.log('PASS '+name);}catch(error){failed++;console.error('FAIL '+name+'\n'+error.stack);}}
try{
  await check('replacement and restore failure preserve recoverable old bytes',async()=>{
    const path=join(root,'fault.json'),temporary=path+'.new';await writeFile(path,'old');await writeFile(temporary,'new');
    let backup;
    const operations={rename:async()=>{throw Object.assign(new Error('locked'),{code:'EPERM'});},copyFile:async(from,to)=>{
      if(from===path){backup=to;await writeFile(to,'old');}else throw Object.assign(new Error('restore denied'),{code:'EACCES'});
    },rm:async(p)=>rm(p,{force:true})};
    await assert.rejects(util.replaceFile(temporary,path,operations));
    assert.ok(backup,'previous bytes must be backed up');assert.equal(await readFile(backup,'utf8'),'old');
    assert.equal(await readFile(temporary,'utf8'),'new');
  });
  await check('missing JSON is restored from a sole retained replacement backup',async()=>{
    const path=join(root,'recovery.json');await writeFile(path+'.12345678-1234-1234-1234-123456789abc.bak','{"preserved":true}');
    assert.deepEqual(await util.jsonFile(path),{preserved:true});assert.equal((await stat(path)).isFile(),true);
    assert.equal((await readdir(root)).filter(v=>v.startsWith('recovery.json.')&&v.endsWith('.bak')).length,0);
  });
  await check('conflicting retained backups never choose a version silently',async()=>{
    const path=join(root,'ambiguous.json');await writeFile(path+'.11111111-1111-1111-1111-111111111111.bak','{"revision":1}');
    await writeFile(path+'.22222222-2222-2222-2222-222222222222.bak','{"revision":2}');
    await assert.rejects(util.jsonFile(path),e=>e.code==='FILE_RECOVERY_AMBIGUOUS');
    assert.equal((await readdir(root)).filter(v=>v.startsWith('ambiguous.json.')&&v.endsWith('.bak')).length,2);
  });
  await check('lost run pointer recovers the original run without a duplicate task',async()=>{
    const workspace=join(root,'workspace'),app=join(root,'app');await mkdir(workspace);
    const store=new RunStore(app),ctx={workspace,sessionId:'recover-session'};const original=await store.ensure(ctx);
    for(const entry of await readdir(join(app,'runs')))await rm(join(app,'runs',entry));
    const restarted=new RunStore(app);await restarted.load();const recovered=await restarted.ensure(ctx);
    assert.equal(recovered.directory,original.directory);
    const employeeEntries=(await readdir(join(workspace,'项目审计专员'))).filter(name=>name!=='审计资料');
    assert.equal(employeeEntries.length,1);
    const indexed=new RunStore(app);await indexed.load();assert.equal((await indexed.list()).length,1);
  });
  await check('registered workspace discovery restores orphan pointers and rejects foreign directories',async()=>{
    const workspace=join(root,'workspace'),app=join(root,'app');
    for(const entry of await readdir(join(app,'runs')))await rm(join(app,'runs',entry));
    const directory=join(workspace,'项目审计专员','foreign');await mkdir(directory,{recursive:true});
    await writeFile(join(directory,'run.json'),JSON.stringify({schemaVersion:1,sessionId:'foreign-session',workspace:join(root,'foreign-workspace'),directory,inputDirectory:join(root,'foreign-workspace','项目审计专员','审计资料','foreign'),inputs:[],reads:[],errors:[],status:'preparing'}));
    const loaded=new RunStore(app);await loaded.load([workspace]);assert.equal((await loaded.list()).length,1);
    assert.ok(!loaded.warnings.some(w=>w.includes('成果目录 审计资料')),'审计资料 subdirectory must never trigger a bogus recovery warning');
    assert.equal((await loaded.read('recover-session')).workspace,await realpath(workspace));
    await assert.rejects(loaded.read('foreign-session'),e=>e.code==='RUN_NOT_FOUND');
  });
  if(!process.argv.includes('--storage-only')){
    const checklist=await import(prefix+'core/checklist.'+(source?'ts':'js'));
    const snapshot={schemaVersion:1,path:'input/library.xlsx',name:'library.xlsx',digest:'a'.repeat(64),sheets:[{name:'Items',headerRow:1,columns:[],merges:[],sourceCells:[],rows:[2,3,4].map(row=>({key:'r'+row,sheet:'Items',row,range:`A${row}:F${row}`,title:'事项'+row,sequence:String(row),cells:[],fields:[{column:'B',label:'审计事项',value:'事项'+row,sourceRef:'B'+row}]}))}]};
    const selected=[{id:'one',source:'library.xlsx#Items!A2:F2'},{id:'two',source:'library.xlsx#Items!A3:F3'}];
    await check('whole-library omissions are rejected before declaring a reduced scope complete',async()=>{
      assert.equal(typeof checklist.freezeChecklistScope,'function','scope must be frozen independently of model registration');
      const scope=checklist.freezeChecklistScope([snapshot],{mode:'all',confirmedBy:'page'});
      assert.throws(()=>checklist.validateChecklistScope(selected,scope),e=>e.code==='CHECKLIST_SCOPE_INCOMPLETE');
    });
    await check('explicit human subset permits its exact original rows and rejects extras',async()=>{
      const scope=checklist.freezeChecklistScope([snapshot],{mode:'subset',confirmedBy:'human',sources:selected.map(i=>i.source)});
      assert.doesNotThrow(()=>checklist.validateChecklistScope(selected,scope));
      assert.throws(()=>checklist.validateChecklistScope([...selected,{id:'three',source:'library.xlsx#Items!A4:F4'}],scope),e=>e.code==='CHECKLIST_SCOPE_CONFLICT');
    });
    await check('trusted original names bind hashed snapshots and same-name libraries stay ambiguous',async()=>{
      const hashed={...snapshot,path:'inputs/0123456789abcdef_library.xlsx'};
      const scope=checklist.freezeChecklistScope([hashed],{mode:'all',confirmedBy:'page'});
      const all=scope.rows.map((row,index)=>({id:String(index),source:row.source.replace(hashed.path,'library.xlsx')}));
      assert.doesNotThrow(()=>checklist.validateChecklistScope(all,scope));
      const subset=checklist.freezeChecklistScope([hashed],{mode:'subset',confirmedBy:'human',sources:[selected[0].source]});
      assert.doesNotThrow(()=>checklist.validateChecklistScope([selected[0]],subset));
      const other={...hashed,path:'inputs/fedcba9876543210_library.xlsx',digest:'other-digest'};
      const both=checklist.freezeChecklistScope([hashed,other],{mode:'all',confirmedBy:'page'});
      assert.throws(()=>checklist.validateChecklistScope(selected,both),e=>e.code==='CHECKLIST_AMBIGUOUS_SOURCE');
      const exact=both.rows.map((row,index)=>({id:String(index),source:row.source}));
      assert.doesNotThrow(()=>checklist.validateChecklistScope(exact,both));
    });
    await check('explicit subset ignores unrelated notes sheets but selected unknown headers stay ambiguous',async()=>{
      const mixed={...snapshot,sheets:[...snapshot.sheets,{name:'Notes',headerRow:null,rows:[{row:1,range:'A1:B1'}]}]};
      assert.doesNotThrow(()=>checklist.freezeChecklistScope([mixed],{mode:'subset',confirmedBy:'human',sources:[selected[0].source]}));
      assert.throws(()=>checklist.freezeChecklistScope([mixed],{mode:'subset',confirmedBy:'human',sources:['library.xlsx#Notes!A1:B1']}),e=>e.code==='CHECKLIST_FIELDS_AMBIGUOUS');
      assert.throws(()=>checklist.freezeChecklistScope([mixed],{mode:'all',confirmedBy:'page'}),e=>e.code==='CHECKLIST_FIELDS_AMBIGUOUS');
    });
    await check('frozen scope is immutable and persists across a fresh RunStore',async()=>{
      const app=join(root,'scope-app'),workspace=join(root,'scope-workspace');await mkdir(workspace);
      const store=new RunStore(app);await store.ensure({workspace,sessionId:'scoped'});
      const scope=checklist.freezeChecklistScope([snapshot],{mode:'all',confirmedBy:'page'});
      await store.freezeScope('scoped',scope);await store.freezeScope('scoped',scope);
      const changed=checklist.freezeChecklistScope([snapshot],{mode:'subset',confirmedBy:'human',sources:[selected[0].source]});
      await assert.rejects(store.freezeScope('scoped',changed),e=>e.code==='CHECKLIST_SCOPE_CONFLICT');
      const fresh=new RunStore(app);assert.deepEqual((await fresh.read('scoped')).scope,scope);
    });
    const {AuditService,qualityWarnings}=await import(prefix+'core/service.'+(source?'ts':'js'));
    const {References}=await import(prefix+'core/references.'+(source?'ts':'js'));
    const references=new References(fileURLToPath(new URL('../assets/reference/',import.meta.url)),join(root,'references'));await references.load();
    await check('same record count cannot hide a duplicate or foreign item',async()=>{
      const value={project:{auditee:'Example',date:'2026-01-01'},items:[{id:'a'},{id:'b'}],records:[{itemId:'a',index:'1',body:'fact'},{itemId:'a',index:'2',body:'fact'}],workpapers:[]};
      assert.ok(qualityWarnings(value).includes('记录未覆盖全部事项'));
    });
    await check('service registration rejects a model-selected subset of a frozen whole library',async()=>{
      const workspace=join(root,'service-workspace'),app=join(root,'service-app');await mkdir(workspace);
      const runs=new RunStore(app),ctx={workspace,sessionId:'service-scope'};await runs.ensure(ctx);
      await runs.freezeScope(ctx.sessionId,checklist.freezeChecklistScope([snapshot],{mode:'all',confirmedBy:'page'}));
      const service=new AuditService(join(root,'service-data'),references,runs);
      await assert.rejects(service.begin(ctx,{project:{name:'Example'},items:selected.map(i=>({...i,title:i.id}))}),e=>e.code==='CHECKLIST_SCOPE_INCOMPLETE');
      const items=[...selected,{id:'three',source:'library.xlsx#Items!A4:F4'}].map(i=>({...i,title:i.id}));
      const result=await service.begin(ctx,{project:{name:'Example'},items});assert.equal(result.scope.rows.length,3);
      result.items.pop();await util.atomicJson(service.resultPath(ctx.sessionId),result);
      await assert.rejects(service.finish(ctx),e=>e.code==='CHECKLIST_SCOPE_INCOMPLETE');
    });
    await check('retained human DOCX is recovered byte-for-byte rather than regenerated',async()=>{
      const {WordExporter}=await import(prefix+'core/exporter.'+(source?'ts':'js'));
      const workspace=join(root,'word-workspace');await mkdir(workspace);await writeFile(join(workspace,'evidence.txt'),'example');
      const service=new AuditService(join(root,'word-app'),references),ctx={workspace,sessionId:'word-recovery'};
      await service.begin(ctx,{project:{name:'Example'},items:[{id:'one',title:'item',source:'sheet row2'}]});
      await service.writeRecord(ctx,{itemId:'one',body:'verified example',findings:[],evidence:[{path:'evidence.txt',locator:'all'}]});
      const exporter=new WordExporter(fileURLToPath(new URL('../assets/templates/',import.meta.url)),service);
      const opened=await exporter.openDocument(ctx.sessionId,'record');await exporter.saveDocument(ctx.sessionId,'record',opened.digest,opened.bytes);
      const path=join(service.directory(ctx.sessionId),'审计记录.docx');await writeFile(path+'.33333333-3333-3333-3333-333333333333.bak',opened.bytes);await rm(path);
      const recovered=await exporter.openDocument(ctx.sessionId,'record');assert.deepEqual(recovered.bytes,opened.bytes);assert.equal(recovered.edited,true);
    });
  }
}finally{await rm(root,{recursive:true,force:true});}
console.log(JSON.stringify({passed,failed}));if(failed)process.exitCode=1;
