import assert from 'node:assert/strict';

/** Public service behavior against actual run receipts; no model or case answers. */
export async function checkEvidenceFeedback({service,runs,ctx,input}) {
 let passed=0;
 const initial=await service.get(ctx.sessionId);
 const read=await runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',page:41,locator:'测试物理第41页',text:'原始金额：256元。\n另一行不得代替当前行。',offset:0});
 const evidence=changes=>({path:input.path,receiptId:read.id,origin:'text',locator:'物理第41页，第1行',position:{page:41,line:1},support:'测试金额事实',quote:'原始金额：256元。',...changes});
 const record=ev=>({itemId:'1',outcome:'no_issue',body:'通用证据校验测试',evidence:ev,findings:[]});
 const failure=async value=>{let error;try{await service.writeRecord(ctx,value);}catch(e){error=e;}assert.ok(error,'必须拒绝不合法证据');assert.deepEqual(await service.get(ctx.sessionId),initial,'拒绝后不得保存部分记录或增加revision');return error;};
 let error=await failure(record([evidence({quote:'原始金额:256元。'})]));
 assert.equal(error.code,'EVIDENCE_SOURCE_MISMATCH');
 assert.ok(error.message.includes('evidence[0].quote'));
 assert.ok(error.message.includes(read.id)&&error.message.includes('原始金额：256元。'),'须返回本位置已读原文和真实receiptId');
 assert.ok(!error.message.includes('另一行不得代替当前行'),'不借用其他行内容');passed++;
 error=await failure(record([evidence({quote:''})]));
 assert.equal(error.code,'EVIDENCE_CONTENT_REQUIRED');assert.ok(error.message.includes('evidence[0].quote')&&error.message.includes('origin')&&error.message.includes(read.id));passed++;
 error=await failure({...record([evidence({quote:'虚构摘录'}),evidence({quote:''}),evidence({})]),outcome:'issue',findings:[{kind:'confirmed',basis:'documented_fact',summary:'差异',body:'待核差异',evidence:[evidence({quote:'另一条虚构摘录'})]}]});
 assert.equal(error.code,'EVIDENCE_VALIDATION_FAILED');
 for(const name of ['evidence[0].quote','evidence[1].quote','findings[0].evidence[0].quote','EVIDENCE_SOURCE_MISMATCH','EVIDENCE_CONTENT_REQUIRED'])assert.ok(error.message.includes(name),name);
 assert.ok(!error.message.includes('evidence[2].quote'),'有效证据不列为失败');assert.ok(error.message.includes('保留其余'),'提醒保留合法证据');passed++;
 error=await failure(record([evidence({receiptId:'unrelated-receipt',quote:'错误摘录'})]));
 assert.equal(error.code,'EVIDENCE_SOURCE_MISMATCH');assert.ok(!error.message.includes(read.id),'不得把其他回执提供为指定receipt的替代');passed++;
 const cells=await runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',locator:'测试表格',cells:[{sheet:'测试表',ref:'B8',value:'原始单元格值'},{sheet:'测试表',ref:'C8',value:'不属于选区'}]});
 error=await failure(record([evidence({receiptId:cells.id,position:{sheet:'测试表',range:'B8'},quote:'B8=原始单元格值'})]));
 assert.equal(error.code,'EVIDENCE_SOURCE_MISMATCH');assert.ok(error.message.includes('原始单元格值')&&error.message.includes(cells.id));assert.ok(!error.message.includes('不属于选区'));passed++;
 const first=await runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',page:42,text:'第一个回执独有片段'});
 await runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',page:42,text:'第二个回执独有片段'});
 error=await failure(record([evidence({receiptId:undefined,position:{page:42},quote:'第一个回执独有片段…第二个回执独有片段'})]));
 assert.equal(error.code,'EVIDENCE_SOURCE_MISMATCH');assert.ok(error.message.includes('同一')&&error.message.includes(first.id));passed++;
 const visual=await runs.recordRead(ctx.sessionId,{path:input.path,mode:'image',page:43,locator:'物理第43页',imagePath:'/qa/actual-page-43.png'});
 let visualError;
 try{await service.writeRecord({...ctx,visualReads:[{imagePath:visual.imagePath,callId:'successful-visual-call'}]},record([evidence({receiptId:visual.id,origin:'visual',position:{page:43},quote:''})]));}catch(e){visualError=e;}
 assert.equal(visualError?.code,'EVIDENCE_CONTENT_REQUIRED');assert.ok(visualError.message.includes('evidence[0].observation')&&visualError.message.includes(visual.id));
 assert.ok(!visualError.message.includes('"observation":'),'反馈不得生成或暗示原件观察');assert.deepEqual(await service.get(ctx.sessionId),initial);passed++;
 error=await failure(record([evidence({receiptId:visual.id,origin:'visual',position:{page:43},quote:''})]));
 assert.equal(error.code,'EVIDENCE_CONTENT_REQUIRED');assert.ok(!error.message.includes('"receiptId":'),'没有成功视觉事件不得给出视觉来源示例');passed++;
 error=await failure(record([evidence({receiptId:visual.id,origin:'visual',position:{page:43},quote:'',observation:'尚未实际读取的视觉观察'})]));
 assert.equal(error.code,'EVIDENCE_VISUAL_NOT_READ');passed++;
 error=await failure(record([evidence({path:input.path+'.missing',quote:'任意'}),evidence({quote:'错误引用'})]));
 assert.equal(error.code,'ENOENT','真实文件I/O错误不得被聚合为可修正引用错误');assert.ok(!error.message.includes('EVIDENCE_VALIDATION_FAILED'));passed++;
 await runs.recordRead(ctx.sessionId,{path:input.path,mode:'text',page:41,locator:'测试物理第41页',text:'第二个同位置的实际回执。'});
 error=await failure(record(Array.from({length:9},()=>evidence({receiptId:undefined,quote:'不合法引用'}))));
 assert.equal(error.code,'EVIDENCE_VALIDATION_FAILED');
 for(let i=0;i<9;i++)assert.ok(error.message.includes(`evidence[${i}].quote`),'全部失败字段均须列出');
 assert.ok((error.message.match(/"receiptId":/g)??[]).length<=12,'候选总量受限，失败字段不能因此遗漏');passed++;
 return passed;
}
