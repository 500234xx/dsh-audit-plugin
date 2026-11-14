import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,realpath} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve,basename,extname,relative} from 'node:path';
import {AuditService,normalizeRegistrationItems} from '../lib/core/service.js';
import {RunStore} from '../lib/core/runs.js';
import {References} from '../lib/core/references.js';
import * as util from '../lib/core/util.js';
import * as checklist from '../lib/core/checklist.js';
import * as launches from '../lib/core/launches.js';
import JSZip from 'jszip';
import {checkEvidenceFeedback} from './evidence-feedback-fixture.mjs';
const root=await mkdtemp(join(tmpdir(),'audit-provenance-'));
const AuditDesktop=process.argv.includes('--source')?await sourceRuntime():(await import('../lib/plugin.js')).AuditDesktop;
async function sourceRuntime(){
 class Service{constructor(ctx){this.ctx=ctx;}}
 const code=stripTypeScriptTypes(await readFile(new URL('../src/plugin.ts',import.meta.url),'utf8'),{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replaceAll('import.meta.url','moduleUrl').replaceAll('export class ','class ').replaceAll('export const ','const ').replace('export default AuditDesktop;','');
 const bindings={Service,join,resolve,basename,extname,relative,mkdir,stat,realpath,readFile,normalizeRegistrationItems,...util,...checklist,...launches,moduleUrl:new URL('../src/plugin.ts',import.meta.url).href};
 return Function(...Object.keys(bindings),code+'\nreturn AuditDesktop;')(...Object.values(bindings));
}
let passed=0;
try{
 const workspace=join(root,'project');await mkdir(workspace);
 const refs=new References(resolve('assets/reference'),join(root,'refs'));await refs.load();
 const runs=new RunStore(root);await runs.load();const ctx={sessionId:'provenance-session',workspace};
 const run=await runs.ensure(ctx,'测试',refs.snapshot()),service=new AuditService(root,refs,runs);
 await service.begin(ctx,{project:{name:'测试'},items:[{id:'1',title:'付款核查',source:'事项表 Sheet1!A2'}]});
 const original=join(root,'settlement.txt');await writeFile(original,'结算金额 100元\n签署日期 2024年11月28日');
 const input=await runs.importFile(ctx,original,'settlement.txt');
 await runs.recordRead(ctx.sessionId,{path:input.path,operation:'audit_read',state:'textread',mode:'text',text:'结算金额 100元\n签署日期 2024年11月28日',offset:0,length:32});
 const record=e=>({itemId:'1',outcome:'no_issue',body:'已核对结算金额100元。',evidence:[{path:input.path,locator:'第1行',position:{line:1},support:'结算金额',...e}],findings:[]});
 const badSecond={...record({quote:'结算金额100元'}),evidence:[...record({quote:'结算金额100元'}).evidence,...record({quote:'不属于原文的摘录'}).evidence]};
 const beforeRejected=(await service.get(ctx.sessionId)).revision;
 await assert.rejects(service.writeRecord(ctx,badSecond),e=>e.code==='EVIDENCE_SOURCE_MISMATCH'&&e.message.includes('evidence[1]')&&e.message.includes('settlement.txt')&&e.message.includes('第1行')&&e.message.includes('不属于原文的摘录'));assert.equal((await service.get(ctx.sessionId)).revision,beforeRejected,'指出失败证据后仍整笔拒绝，不能保存部分记录');passed++;
 const badFinding={...record({quote:'结算金额100元'}),outcome:'issue',findings:[{kind:'confirmed',basis:'documented_fact',summary:'需要核实的差异',body:'具体差异',evidence:badSecond.evidence}]};
 await assert.rejects(service.writeRecord(ctx,badFinding),e=>e.code==='EVIDENCE_SOURCE_MISMATCH'&&e.message.includes('findings[0].evidence[1]')&&e.message.includes('settlement.txt'));assert.equal((await service.get(ctx.sessionId)).revision,beforeRejected);passed++;
 await assert.rejects(service.writeRecord(ctx,record({quote:'audit_check_material total=39 completeListing=true matchCount=0'})),e=>e.code==='EVIDENCE_SOURCE_MISMATCH');passed++;
 await assert.rejects(service.writeRecord(ctx,record({observation:'红色公章一枚'})),e=>e.code==='EVIDENCE_VISUAL_NOT_READ');passed++;
 const valid=await service.writeRecord(ctx,record({quote:'结算金额100元'}));assert.ok(valid.evidence[0].receiptId);assert.equal(valid.evidence[0].origin,'text');passed++;
 await assert.rejects(service.writeRecord(ctx,record({quote:'结算金额100元',receiptId:'another-receipt'})),e=>e.code==='EVIDENCE_SOURCE_MISMATCH');passed++;
 await assert.rejects(service.writeRecord(ctx,record({quote:'签署日期2024年11月28日'})),e=>e.code==='EVIDENCE_SOURCE_MISMATCH');passed++;
 const body='结算金额100元。'.repeat(200);await service.writeRecord(ctx,{...record({quote:'结算金额100元'}),body});assert.equal((await service.get(ctx.sessionId)).records[0].body,body,'正文不按字数机械截断');passed++;
 const image=join(run.inputDirectory,'page.png');await writeFile(image,'fixture-image');
 const visualPath=resolve(image);await runs.recordRead(ctx.sessionId,{path:input.path,operation:'audit_read',mode:'image',state:'rendered',page:1,imagePath:visualPath});
 const vision=record({quote:'',observation:'红色印章一枚',origin:'visual',position:{page:1}});
 await assert.rejects(service.writeRecord(ctx,vision),e=>e.code==='EVIDENCE_VISUAL_NOT_READ');passed++;
 const visuallyRead=await service.writeRecord({...ctx,visualReads:[{imagePath:visualPath,callId:'native-call'}]},vision);assert.equal(visuallyRead.evidence[0].visualCallId,'native-call');assert.equal(visuallyRead.evidence[0].origin,'visual');passed++;
 await assert.rejects(service.writeRecord({...ctx,visualReads:[{imagePath:visualPath,callId:'native-call'}]},{...vision,evidence:vision.evidence.map(e=>({...e,position:{page:2}}))}),e=>e.code==='EVIDENCE_VISUAL_NOT_READ');passed++;
 await assert.rejects(service.writeRecord({...ctx,visualReads:[{imagePath:join(root,'other.png'),callId:'native-call'}]},vision),e=>e.code==='EVIDENCE_VISUAL_NOT_READ');passed++;
 const base=await runs.recordRead(ctx.sessionId,{path:input.path,operation:'audit_read',mode:'text',locator:'片段2',offset:5,length:3});const beforeCount=(await runs.read(ctx.sessionId)).reads.length;
 const enriched=await runs.captureReadResult(ctx.sessionId,{path:input.path,locator:'片段2',text:'真实片段'},{offset:5,receiptId:base.id});assert.equal(enriched.id,base.id);assert.equal((await runs.read(ctx.sessionId)).reads.length,beforeCount);passed++;
 const excel=await runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',locator:'工作簿',offset:0});await runs.captureReadResult(ctx.sessionId,{path:input.path,locator:'工作簿',cells:[{sheet:'Sheet1',ref:'A14',value:'192.9'},{sheet:'Sheet1',ref:'AC14',value:'37.895339'}]}, {receiptId:excel.id});
 const cell=record({quote:'37.895339',position:{sheet:'Sheet1',range:'A14:B14'}});await assert.rejects(service.writeRecord(ctx,cell),e=>e.code==='EVIDENCE_SOURCE_MISMATCH');passed++;
 const verifiedCell=await service.writeRecord(ctx,{...cell,evidence:cell.evidence.map(e=>({...e,position:{sheet:'Sheet1',range:'AC14'}}))});assert.equal(verifiedCell.evidence[0].receiptId,excel.id);passed++;
 const coordinateQuote={...cell,evidence:cell.evidence.map(e=>({...e,quote:'AC14=37.895339',locator:'Sheet1!AC14',position:{sheet:'Sheet1',range:'AC14'}}))};
 await assert.rejects(service.writeRecord(ctx,coordinateQuote),e=>e.code==='EVIDENCE_SOURCE_MISMATCH'&&e.message.includes('evidence[0]')&&e.message.includes('Sheet1!AC14')&&e.message.includes('单元格值')&&e.message.includes('AC14=37.895339'));passed++;
 passed+=await checkEvidenceFeedback({service,runs,ctx,input});
 const legacy=await service.get(ctx.sessionId);delete legacy.records[0].evidence[0].receiptId;delete legacy.records[0].evidence[0].origin;await writeFile(join(run.directory,'result.json'),JSON.stringify(legacy));assert.equal((await service.get(ctx.sessionId)).records.length,1,'历史成果可读');passed++;
 const human=structuredClone(legacy);human.records[0].body='人工仅改正文';await service.save(ctx.sessionId,legacy.revision,human);assert.equal((await service.get(ctx.sessionId)).records[0].body,'人工仅改正文','历史证据不变时人修正文不拦死');passed++;
 const changed=await service.get(ctx.sessionId);changed.records[0].evidence[0].quote='audit_check_material total=39';await assert.rejects(service.save(ctx.sessionId,changed.revision,changed),e=>e.code==='EVIDENCE_SOURCE_MISMATCH');passed++;
 // Actual scope registration verifies its native event boundary, not a second tool adapter.
 class Service{static init=Symbol('init');constructor(ctx){this.ctx=ctx;}}
 const nativeSessions=new Map();
 const registered=new Map(),runtime={runs,service,ctx:{sessions:{get:id=>nativeSessions.get(id)},attachments:{},get:()=>undefined},launches:new launches.LaunchStore(root),ensureRun:c=>runs.read(c.sessionId),reportError:async()=>{},read:async(c,path,options)=>{
   const result={path:input.path,locator:'本次实际片段',text:'结算金额 100元'};const pending=await runs.recordRead(c.sessionId,{path:input.path,operation:'audit_read',mode:'text',locator:result.locator,offset:0,length:result.text.length});const captured=await runs.captureReadResult(c.sessionId,result,{receiptId:pending.id});return {...result,receiptId:captured.id};
 }};
 runtime.checklistCache=new Map();runtime.reader={};
 runtime.checklistsForRun=AuditDesktop.prototype.checklistsForRun;
 runtime.registrationItems=AuditDesktop.prototype.registrationItems;
 runtime.launchEvents=AuditDesktop.prototype.launchEvents;
 runtime.prepareUploads=AuditDesktop.prototype.prepareUploads;
 const source=stripTypeScriptTypes(await readFile(new URL('../src/scope.ts',import.meta.url),'utf8'),{mode:'transform'}).replace(/^import[^\n]*\n/gm,'').replace('export default class AuditScope','class AuditScope');
 const AuditScope=Function('Service','defineTool','AuditError','int','text','AUDIT_PROMPT',source+';return AuditScope;')(Service,t=>t,util.AuditError,util.int,util.text,'');
 const scope=new AuditScope({auditDesktop:runtime,tools:{register:t=>registered.set(t.name,t)},systemPrompt:{section:()=>{}}});scope[Service.init]();
 const nativeEvents=[],execution={agent:{session:{id:ctx.sessionId,header:{cwd:workspace},snapshotEvents:()=>nativeEvents}}};
 const toolRead=JSON.parse(await registered.get('audit_read').execute({path:input.path},execution));assert.ok(toolRead.receiptId);assert.equal((await runs.read(ctx.sessionId)).reads.find(r=>r.id===toolRead.receiptId).text,toolRead.text);passed++;
 // Actual registered begin acknowledges state without echoing the frozen library or raw items.
 // Reuse the existing human-edited result and reference fixture, with the real service.
 const compactBefore=await service.get(ctx.sessionId),compactRunBefore=await runs.read(ctx.sessionId);
 assert.equal(compactBefore.humanEdited,true);assert.ok(compactBefore.humanEditedItemIds.includes('1'));
 assert.equal(compactBefore.referenceSnapshot.policies.length,63);assert.equal(compactBefore.referenceSnapshot.classifications.length,884);
 const compactDefinition={project:structuredClone(compactBefore.project),items:structuredClone(compactBefore.items)};
 const expectedCompact={sessionId:ctx.sessionId,revision:compactBefore.revision,items:compactBefore.items.length,checkpointItems:[],records:compactBefore.records.length,workpapers:compactBefore.workpapers.length,referenceDigest:compactBefore.referenceDigest,referenceCounts:{policies:63,classifications:884},referenceTool:'audit_reference',checkpointTool:'audit_checkpoints',message:'事项已登记；用audit_checkpoints分页读取各事项冻结的原表核查点，完整读取后逐点填写结果，不创建或改写要求。分类与政策通过audit_reference查询本轮冻结依据。'};
 const compactText=await registered.get('audit_begin').execute(compactDefinition,execution);
 assert.ok(Buffer.byteLength(compactText,'utf8')<2048,'实际模型响应须小于2KB，不随完整参考库返回');
 assert.deepEqual(JSON.parse(compactText),expectedCompact,'返回概要，不回传原事项、完整参考库或人工成果');passed++;
 assert.deepEqual(await service.get(ctx.sessionId),compactBefore,'概要投影不改变原事项字段、人工标记、成果或冻结参考库');
 assert.deepEqual((await runs.read(ctx.sessionId)).referenceSnapshot,compactRunBefore.referenceSnapshot);passed++;
 const compactRepeat=await registered.get('audit_begin').execute(compactDefinition,execution);
 assert.deepEqual(JSON.parse(compactRepeat),expectedCompact);assert.ok(Buffer.byteLength(compactRepeat,'utf8')<2048);
 assert.equal((await service.get(ctx.sessionId)).revision,compactBefore.revision,'同定义重入不增加revision');passed++;
 const compactChanged=structuredClone(compactDefinition);compactChanged.items[0].title+='变更';
 await assert.rejects(registered.get('audit_begin').execute(compactChanged,execution),e=>e.code==='ALREADY_BEGUN');
 assert.deepEqual(await service.get(ctx.sessionId),compactBefore,'不同定义仍拒绝，不静默替换');passed++;
 // Only test-local active memory changes; actual lookups must retain the frozen version.
 const activePolicies=refs.policies,activeClasses=refs.classifications,activeDigest=refs.digest;
 try{
   refs.policies=activePolicies.map((p,i)=>i===0?{...p,text:'本机测试现行库已更新'}:p);
   refs.classifications=activeClasses.map((c,i)=>i===0?{...c,levels:['测试现行分类','已更新','新条目']}:c);
   refs.digest='qa-active-reference-digest';
   for(const [kind,values] of [['policy',compactBefore.referenceSnapshot.policies],['classification',compactBefore.referenceSnapshot.classifications]]){
     const actual=JSON.parse(await registered.get('audit_reference').execute({kind,query:'',offset:0},execution));
     assert.equal(actual.digest,compactBefore.referenceDigest);assert.equal(actual.total,values.length);
     assert.deepEqual(actual.results,values.slice(0,12),'实际参考查询仍取冻结原文与分类');
     assert.deepEqual(JSON.parse(await registered.get('audit_reference').execute({kind,id:values[0].id},execution)),values[0]);
   }
   assert.deepEqual(await service.get(ctx.sessionId),compactBefore);passed++;
 }finally{refs.policies=activePolicies;refs.classifications=activeClasses;refs.digest=activeDigest;}
 // The actual begin handler must persist original Excel fields even when the model omits them.
 const book=new JSZip(),escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;');
 book.file('xl/workbook.xml','<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="原事项" r:id="r1"/></sheets></workbook>');
 book.file('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>');
 const row=(number,values)=>'<row r="'+number+'">'+values.map((value,i)=>'<c r="'+String.fromCharCode(65+i)+number+'" t="inlineStr"><is><t xml:space="preserve">'+escape(value)+'</t></is></c>').join('')+'</row>';
 const headers=['序号','审计事项','审计问题','审计标准','所需资料','核查要点','风险提示'];
 const fields=['2','合同核查','原问题\n完整条件','原判断标准','正文与附件','步骤一；步骤二\n完整条件','原风险'];
 book.file('xl/worksheets/sheet1.xml','<worksheet><sheetData>'+row(1,headers)+row(2,['1','合同核查','另一行问题','','','',''])+row(3,fields)+'</sheetData></worksheet>');
 const originalBook=join(root,'事项库.xlsx');await writeFile(originalBook,await book.generateAsync({type:'nodebuffer'}));
 const originalCtx={sessionId:'original-registration',workspace};await runs.ensure(originalCtx,'原表登记',refs.snapshot());
 await runs.importFile(originalCtx,originalBook,'事项库.xlsx','items');
 const unselectedBadBook=join(root,'unselected-bad.xlsx');await writeFile(unselectedBadBook,'not an Excel workbook');
 await runs.importFile(originalCtx,unselectedBadBook,'无关坏表.xlsx','items');
 const humanSubset='@"'+originalBook+'"\n本轮事项库：事项库.xlsx\n本轮事项范围：\n事项库.xlsx#原事项!A3:G3';
 const originalNative={id:originalCtx.sessionId,header:{cwd:workspace},snapshotEvents:()=>[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:humanSubset}]}}]};nativeSessions.set(originalCtx.sessionId,originalNative);
 const originalExec={agent:{session:originalNative}};
 const originalDefinition={project:{name:'原表登记'},items:[{id:'row-3',title:'模型缩写',checks:'步骤一',source:'事项库.xlsx#原事项!A3:G3'}]};
 const originalAck=JSON.parse(await registered.get('audit_begin').execute(originalDefinition,originalExec));
 assert.equal(originalAck.items,1);assert.ok(Buffer.byteLength(JSON.stringify(originalAck),'utf8')<2048);
 const preparedLibrary=await runtime.prepareUploads(originalNative,originalCtx);
 assert.ok(preparedLibrary.warnings.some(warning=>warning.includes('无关坏表.xlsx')),'未指定的坏业务表只提供读取警告，不阻断已授权事项库');passed++;
 const originalResult=await service.get(originalCtx.sessionId);
 assert.deepEqual(originalResult.items.map(({checkpoints,...item})=>item),[{id:'row-3',title:fields[1],question:fields[2],standard:fields[3],materials:fields[4],checks:fields[5],risks:fields[6],source:originalDefinition.items[0].source}]);
 assert.deepEqual(originalAck.checkpointItems,[{itemId:'row-3',title:fields[1],checkpointCount:1}]);
 const frozenPoints=originalResult.items[0].checkpoints;assert.equal(frozenPoints.length,1);assert.match(frozenPoints[0].id,/^check-[a-f0-9]{24}$/);
 assert.equal(frozenPoints[0].requirement,fields[5]);assert.deepEqual(frozenPoints[0].source,{field:headers[5],ref:'原事项!F3',fragment:fields[5]});
 const pointPage=JSON.parse(await registered.get('audit_checkpoints').execute({itemId:'row-3'},originalExec));assert.equal(pointPage.points[0].id,frozenPoints[0].id);assert.equal(pointPage.points[0].requirement,fields[5]);assert.equal(pointPage.nextOffset,null);passed++;
 await registered.get('audit_begin').execute({...originalDefinition,items:[{...originalDefinition.items[0],title:'再次改写',question:'缩写问题'}]},originalExec);
 assert.deepEqual(await service.get(originalCtx.sessionId),originalResult,'同一原行重述变化不改变登记或成果');passed++;
 await assert.rejects(registered.get('audit_begin').execute({...originalDefinition,items:[{...originalDefinition.items[0],source:'事项库.xlsx#原事项!A2:G2'}]},originalExec),e=>e.code==='CHECKLIST_SCOPE_CONFLICT');
 assert.deepEqual(await service.get(originalCtx.sessionId),originalResult,'真实执行范围变化仍拒绝');passed++;
 const invalidCtx={sessionId:'invalid-registration',workspace};await runs.ensure(invalidCtx);await runs.importFile(invalidCtx,originalBook,'事项库.xlsx','items');
 const invalidNative={...originalNative,id:invalidCtx.sessionId};nativeSessions.set(invalidCtx.sessionId,invalidNative);const invalidExec={agent:{session:invalidNative}};
 await assert.rejects(registered.get('audit_begin').execute({...originalDefinition,items:[{...originalDefinition.items[0],source:'事项库.xlsx#原事项!A99:G99'}]},invalidExec),e=>e.code==='CHECKLIST_SCOPE_CONFLICT');
 await assert.rejects(service.get(invalidCtx.sessionId),e=>e.code==='NOT_FOUND','绑定失败不能新建错误成果');passed++;
 const badCtx={sessionId:'selected-bad-registration',workspace};await runs.ensure(badCtx);await runs.importFile(badCtx,unselectedBadBook,'坏事项库.xlsx','items');
 const badNative={id:badCtx.sessionId,header:{cwd:workspace},snapshotEvents:()=>[{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'@"'+unselectedBadBook+'"\n本轮事项库：坏事项库.xlsx'}]}}]};nativeSessions.set(badCtx.sessionId,badNative);const badExec={agent:{session:badNative}};
 await assert.rejects(registered.get('audit_begin').execute({...originalDefinition,items:[{...originalDefinition.items[0],source:'坏事项库.xlsx#原事项!A3:G3'}]},badExec),e=>e.code==='BAD_OFFICE');
 await assert.rejects(service.get(badCtx.sessionId),e=>e.code==='NOT_FOUND');passed++;
 let received;runtime.service={writeRecord:async(c)=>{received=c;return{};}};
 // Faithful rc2 createToolResultMessage shape: source.callId AND toolCallId.
 // packages/llm/llm/src/message.ts; tool event envelope from core/agent-loop/src/tool-calls.ts.
 nativeEvents.push({type:'tool/call',data:{turn:1,step:1,name:'read_image',callId:'native-1',arguments:JSON.stringify({file_path:visualPath})}},{type:'tool/result',data:{turn:1,step:1,message:{id:'result-1',role:'tool',source:{kind:'tool',callId:'native-1'},toolCallId:'native-1',content:[{type:'text',text:'tool result'}],isError:true}}});
 await registered.get('audit_record').execute({itemId:'1'},execution);assert.deepEqual(received.visualReads,[],'失败视觉调用不能准入');passed++;
 nativeEvents[1].data.message.isError=false;await registered.get('audit_record').execute({itemId:'1'},execution);assert.deepEqual(received.visualReads,[{imagePath:visualPath,callId:'native-1'}]);passed++;
 nativeEvents[1].data.error={name:'Error',message:'native read failed'};await registered.get('audit_record').execute({itemId:'1'},execution);assert.deepEqual(received.visualReads,[],'工具事件错误不能准入');passed++;delete nativeEvents[1].data.error;
 // Defensive source-only replay (not a complete valid rc2 V4 message) proves the canonical identity is used.
 delete nativeEvents[1].data.message.toolCallId;await registered.get('audit_record').execute({itemId:'1'},execution);assert.deepEqual(received.visualReads,[{imagePath:visualPath,callId:'native-1'}]);passed++;
 nativeEvents[1].data.message.source={kind:'tool',callId:'unrelated-call'};nativeEvents[1].data.message.toolCallId='native-1';await registered.get('audit_record').execute({itemId:'1'},execution);assert.deepEqual(received.visualReads,[],'旁路别名不得替代真实source身份');passed++;
 console.log(`evidence-provenance-check: ${passed} passed, 0 failed`);
}catch(e){console.error(e);console.log(`evidence-provenance-check: ${passed} passed, 1 failed`);process.exitCode=1;}
finally{await rm(root,{recursive:true,force:true});}
