import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { atomicJson, AuditError, isMissing, jsonFile, KeyedWrites, object, text, int, array, hash, removeJsonFile } from './util.js';

export interface LaunchFile { name:string; bytes:number; role:'items'|'materials'; receiptId?:string; attachmentId?:string; libraryPath?:string; importedPath?:string; digest?:string; }
export interface LaunchModel { provider:string; model:string; reasoningEffort?:string; }
export interface LaunchScopeSelection { mode:'all'|'subset'; sources?:string[]; }
function launchScopeSelection(value:unknown):LaunchScopeSelection{
    const v=object(value),mode=text(v.mode,'事项核查范围模式',true,32);
    if(mode!=='all'&&mode!=='subset')throw new AuditError('INVALID_INPUT','事项核查范围模式须为all或subset');
    if(mode==='all')return {mode:'all'};
    const sources=array(v.sources,'勾选事项行列表',2000).map(item=>text(item,'事项原行位置',true,1500));
    if(!sources.length)throw new AuditError('INVALID_INPUT','自选事项子集至少需勾选一条审计事项');
    return {mode:'subset',sources:[...new Set(sources)]};
}
function launchModel(value:unknown):LaunchModel{
    const v=object(value),selection:LaunchModel={provider:text(v.provider,'模型提供方',true,300),model:text(v.model,'模型名称',true,300)};
    if(v.reasoningEffort!==undefined)selection.reasoningEffort=text(v.reasoningEffort,'推理强度',true,100);
    return selection;
}
export interface Launch {
    version:1; revision:number; requestId:string; sessionId:string; title:string; target:string;
    workspacePath?:string; workspaceId?:string; model?:LaunchModel; scopeSelection?:LaunchScopeSelection; prepared:boolean; sent:boolean; files:LaunchFile[];
}
/** Only staging metadata. Native DSH owns attachment bytes, message admission and execution. */
export class LaunchStore {
    private writes=new KeyedWrites();
    private path:string;
    constructor(private root:string){this.path=join(root,'launches','pending.json');}
    async forSession(sessionId:string):Promise<Launch|null>{
        try{const launch=await jsonFile<Launch>(join(this.root,'launches','sessions',hash(sessionId)+'.json'));if(launch.sessionId!==sessionId)throw new AuditError('BAD_LAUNCH','附件用途记录与会话不匹配');return launch;}
        catch(error){if(!isMissing(error))throw error;const current=await this.read();return current?.sessionId===sessionId?current:null;}
    }
    private async persist(launch:Launch){await atomicJson(join(this.root,'launches','sessions',hash(launch.sessionId)+'.json'),launch);await atomicJson(this.path,launch);}
    async read():Promise<Launch|null>{
        try {const value=await jsonFile<Launch>(this.path);if(value.version!==1||!Array.isArray(value.files))throw new AuditError('BAD_LAUNCH','待继续任务信息不完整');return value;}
        catch(error){if(isMissing(error))return null;throw error;}
    }
    async begin(input:unknown):Promise<Launch>{return this.writes.run('pending',async()=>{
        const v=object(input),requestId=text(v.requestId,'requestId',true,200),current=await this.read();
        if(current&&!current.sent){if(current.requestId===requestId)return current;throw new AuditError('LAUNCH_PENDING','已有待继续的任务，请先恢复原任务',409);}
        const files=array(v.files,'附件',100).map(entry=>{const f=object(entry);if(f.role!=='items'&&f.role!=='materials')throw new AuditError('INVALID_INPUT','附件用途无效');const libraryPath=f.libraryPath===undefined?undefined:text(f.libraryPath,'资料库路径',true,2000);return {name:text(f.name,'附件名',true,500),bytes:int(f.bytes,0,Number.MAX_SAFE_INTEGER),role:f.role,...(libraryPath?{libraryPath}:{}) } as LaunchFile;});
        if(files.filter(f=>f.role==='items').length!==1||!files.some(f=>f.role==='materials'))throw new AuditError('INVALID_INPUT','请选择一个事项库及资料包');
        const launch:Launch={version:1,revision:1,requestId,sessionId:'session-'+randomUUID(),title:text(v.title,'项目名称',true,500),target:text(v.target,'项目选择',true,300),files,prepared:false,sent:false};
        if(v.workspacePath)launch.workspacePath=text(v.workspacePath,'工作区路径',true);
        if(v.model!==undefined)launch.model=launchModel(v.model);
        if(v.scopeSelection!==undefined)launch.scopeSelection=launchScopeSelection(v.scopeSelection);
        await this.persist(launch);return launch;
    });}
    async update(requestId:string,revision:number,patch:Partial<Launch>):Promise<Launch>{return this.writes.run('pending',async()=>{
        const current=await this.read();
        if(!current||current.requestId!==requestId)throw new AuditError('LAUNCH_NOT_FOUND','待继续任务已变更',404);
        if(current.revision!==revision)throw new AuditError('LAUNCH_CONFLICT','待继续任务已更新，请重新读取',409);
        const model=patch.model===undefined?current.model:launchModel(patch.model);
        // Before admission the model may follow a catalog change; after the native
        // prompt is accepted the Session owns the model, so staging must not rewrite it.
        if(current.sent&&current.model&&JSON.stringify(current.model)!==JSON.stringify(model))throw new AuditError('LAUNCH_MODEL_FROZEN','任务已提交，请在原会话中调整模型；如需其他模型请另起任务',409);
        const next={...current,...patch,...(model?{model}:{}),requestId:current.requestId,sessionId:current.sessionId,version:1 as const,revision:current.revision+1};
        await this.persist(next);return next;
    });}
    /** Correct a preparation failure before any workspace, session or upload is bound. */
    async revise(requestId:string,revision:number,input:unknown):Promise<Launch>{return this.writes.run('pending',async()=>{
        const current=await this.read();
        if(!current||current.requestId!==requestId||current.revision!==revision)throw new AuditError('LAUNCH_CONFLICT','待继续任务已更新，请重新读取',409);
        if(current.workspacePath||current.workspaceId||current.prepared||current.sent||current.files.some(file=>file.receiptId||file.attachmentId||file.importedPath))throw new AuditError('LAUNCH_BOUND','本次任务已绑定工作区或附件，请继续原任务；更换项目请另起任务',409);
        const v=object(input),target=text(v.target,'项目选择',true,300);
        const next:Launch={...current,title:text(v.title,'项目名称',true,500),target,model:launchModel(v.model),...(v.scopeSelection!==undefined?{scopeSelection:launchScopeSelection(v.scopeSelection)}:{}),revision:current.revision+1};
        if(target!=='new')next.workspacePath=text(v.workspacePath,'工作区路径',true);
        await this.persist(next);return next;
    });}
    async abandon(requestId:string,revision:number):Promise<void>{return this.writes.run('pending',async()=>{
        const current=await this.read();if(!current||current.requestId!==requestId||current.revision!==revision)throw new AuditError('LAUNCH_CONFLICT','待继续任务已更新，请重新读取',409);
        if(current.sent)throw new AuditError('LAUNCH_ACCEPTED','任务已经提交，请从审计历史继续原任务',409);
        // Session role metadata, native attachments and workspace originals remain intact.
        await rm(this.path);
    });}
    /** Remove this task's staging metadata without touching native attachment objects. */
    async deleteSession(sessionId:string):Promise<void>{return this.writes.run('pending',async()=>{
        const path=join(this.root,'launches','sessions',hash(text(sessionId,'sessionId',true))+'.json');
        let stored:Launch|undefined;
        try{stored=await jsonFile<Launch>(path);}catch(error){if(!isMissing(error))throw error;}
        if(stored&&stored.sessionId!==sessionId)throw new AuditError('BAD_LAUNCH','附件用途记录与会话不匹配');
        const pending=await this.read();
        if(pending?.sessionId===sessionId)await removeJsonFile(this.path);
        await removeJsonFile(path);
    });}
}
export function requestWasAccepted(requestId:string,events:readonly unknown[]):boolean{
    const matches=(value:unknown)=>{if(!value||typeof value!=='object')return false;const source=(value as {source?:{kind?:string;rpcId?:string}}).source;return source?.kind==='user'&&source.rpcId===requestId;};
    return events.some(value=>{if(!value||typeof value!=='object')return false;const event=value as {type?:string;data?:{inserted?:unknown[]}};
        return event.type==='user/message'?matches(event.data):event.type==='agent/inbox/spliced'&&Array.isArray(event.data?.inserted)&&event.data.inserted.some(matches);
    });
}
export async function recoverLaunch(launch:Launch,facts:{events:readonly unknown[];resolveReceipt:(receiptId:string)=>unknown|Promise<unknown>;verifyImported?:(file:LaunchFile)=>boolean|Promise<boolean>}):Promise<Launch&{missingFiles:number[]}>{
    const sent=requestWasAccepted(launch.requestId,facts.events),files=structuredClone(launch.files),missingFiles:number[]=[];
    if(!sent)for(let index=0;index<files.length;index++){
        const file=files[index]!;
        if(file.importedPath){
            const ok=facts.verifyImported?await facts.verifyImported(file):true;
            if(!ok){delete file.importedPath;delete file.digest;delete file.attachmentId;missingFiles.push(index);}
            continue;
        }
        let ref:unknown;
        if(file.receiptId)ref=await facts.resolveReceipt(file.receiptId);
        if(!ref){delete file.receiptId;missingFiles.push(index);}
    }
    return {...launch,files,sent,missingFiles};
}
/** Exact positive human declarations; a mention, negation or promised future file is not authority. */
export function declaredChecklistPaths(humanTexts:readonly string[],candidates:readonly {name:string;path:string}[]):string[]{
    for(const message of [...humanTexts].reverse()){
        const declarations=message.split(/\r?\n|[。；;]/).map(value=>value.trim()).flatMap(line=>{
            const labeled=/^本轮事项库\s*[：:]\s*(.+?)\s*[，,]?$/u.exec(line);
            const assigned=/^(?:请)?(?:将|使用)\s*[“"「]?(.+?)[”"」]?\s*作为(?:本轮)?事项库(?:[，,].*)?$/u.exec(line);
            const value=(labeled?.[1]??assigned?.[1])?.trim().replace(/^[@“"「]+|[”"」]+$/gu,'');return value?[value]:[];
        });
        if(!declarations.length)continue;
        const paths:string[]=[];
        for(const declaration of declarations){const found=candidates.filter(file=>file.path===declaration||file.name===declaration);if(found.length!==1)throw new AuditError('CHECKLIST_SCOPE_REQUIRED','事项库声明不明确，请填写唯一附件名称或原文件位置');paths.push(found[0]!.path);}
        return [...new Set(paths)];
    }
    return [];
}
