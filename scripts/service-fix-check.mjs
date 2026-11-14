import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { References } from '../lib/core/references.js'
import { AuditService } from '../lib/core/service.js'

const root=await mkdtemp(join(tmpdir(),'audit-service-thin-'))
const workspace=join(root,'workspace')
await mkdir(workspace,{recursive:true})
await writeFile(join(workspace,'source.txt'),'原文只用于确认路径与定位。','utf8')
const refs=new References(fileURLToPath(new URL('../assets/reference/',import.meta.url)),join(root,'refs'))
await refs.load()
const service=new AuditService(join(root,'data'),refs)
const ctx={sessionId:'service-thin',workspace}
const items=[{id:'i1',title:'事项一',source:'事项表/2'},{id:'i2',title:'事项二',source:'事项表/3'},{id:'i3',title:'事项三',source:'事项表/4'}]
const begun=await service.begin(ctx,{project:{name:''},items})
const same=await service.begin(ctx,{project:{name:''},items})
if(same.revision!==begun.revision) throw new Error('same begin changed result')
let changed=''
try{await service.begin(ctx,{project:{name:''},items:[items[0]]})}catch(e){changed=e.code||''}
if(changed!=='ALREADY_BEGUN') throw new Error('changed begin was not detected')
const ev=[{path:'source.txt',locator:'全文',quote:'与原文措辞不同也允许保存为模型摘录；最终由用户按定位复核。'}]
await service.writeRecord(ctx,{itemId:'i1',body:'事项一形成记录。',evidence:ev,findings:[]})
await service.writeRecord(ctx,{itemId:'i2',body:'事项二初稿。',evidence:[{path:'source.txt',locator:'全文'}],findings:[]})
let r=await service.get(ctx.sessionId)
const payload=structuredClone(r)
payload.records.find(x=>x.itemId==='i1').body='事项一人工修改。'
r=await service.save(ctx.sessionId,r.revision,payload)
if(!r.humanEditedItemIds?.includes('i1')||r.humanEditedItemIds.includes('i2')) throw new Error('item-level edit tracking failed')
await service.writeRecord(ctx,{itemId:'i2',body:'事项二在事项一人工修改后仍可由模型补查更新。',evidence:[{path:'source.txt',locator:'全文'}],findings:[]})
await service.writeRecord(ctx,{itemId:'i3',body:'事项三材料不足，仅记录待复核。',evidence:[{path:'source.txt',locator:'全文'}],findings:[{kind:'insufficient',summary:'待补材料',body:'尚不能确认。',missingEvidence:'补充证明材料'}]})
r=await service.get(ctx.sessionId)
if(r.records.length!==3) throw new Error('other items could not continue')
if(r.records.find(x=>x.itemId==='i3')?.findings[0]?.missingEvidence?.[0]!=='补充证明材料') throw new Error('string missingEvidence was not normalized')
let protectedCode=''
try{await service.writeRecord(ctx,{itemId:'i1',body:'模型试图覆盖人工稿。',evidence:[{path:'source.txt',locator:'全文'}],findings:[]})}catch(e){protectedCode=e.code||''}
if(protectedCode!=='DRAFT_PROTECTED') throw new Error('human-edited item was not protected')

// A malformed policy CSV must fail update validation BEFORE it may replace the active file.
const badCsv=join(root,'bad-policies.csv')
await writeFile(badCsv,'切片\n没有章节条结构无法识别的行\n','utf8')
let updateCode=''
try{await refs.update('policy',badCsv)}catch(e){updateCode=e.code||''}
if(updateCode!=='INVALID_POLICY_CSV') throw new Error('malformed policy csv passed update validation')
if(!refs.policies.length) throw new Error('failed update still replaced the active policies')

// Editing a generated workpaper body protects that item from later model records.
await service.writeRecord(ctx,{itemId:'i2',body:'事项二确认问题。',evidence:[{path:'source.txt',locator:'全文'}],findings:[{kind:'confirmed',summary:'超限额',body:'采购超过限额标准。',evidence:[{path:'source.txt',locator:'全文'}]}]})
r=await service.get(ctx.sessionId)
if(r.workpapers.length!==1) throw new Error('confirmed finding did not produce a workpaper')
const payload2=structuredClone(r)
payload2.workpapers[0].body='底稿正文人工改写。'
r=await service.save(ctx.sessionId,r.revision,payload2)
if(!r.humanEditedItemIds?.includes('i2')) throw new Error('workpaper edit did not mark the item')
let paperProtect=''
try{await service.writeRecord(ctx,{itemId:'i2',body:'模型试图覆盖底稿人工稿。',evidence:[{path:'source.txt',locator:'全文'}],findings:[]})}catch(e){paperProtect=e.code||''}
if(paperProtect!=='DRAFT_PROTECTED') throw new Error('workpaper-edited item was not protected')
console.log(JSON.stringify({sameBegin:true,changedBegin:changed,quoteDoesNotForceSecondParse:true,missingEvidenceStringNormalized:true,itemLevelHumanProtection:true,otherExistingItemCanContinue:true,protectEditedItem:protectedCode,malformedPolicyRejected:updateCode,workpaperEditProtection:paperProtect}))
await rm(root,{recursive:true,force:true})
