import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

/** Only host construction is stubbed; all business imports execute built lib files. */
export async function loadCompiledAuditDesktop(){
 const moduleUrl=new URL('../lib/plugin.js',import.meta.url);
 let compiled=await readFile(moduleUrl,'utf8');
 const nativeService="import { Service } from '@deepseek-ai/cordis';";
 assert.ok(compiled.includes(nativeService),'Expected compiled Cordis boundary; build first, never fall back to source');
 const stub='data:text/javascript,'+encodeURIComponent('export class Service { static init=Symbol("init"); constructor(ctx){this.ctx=ctx;} }');
 compiled=compiled.replace(nativeService,`import { Service } from ${JSON.stringify(stub)};`);
 compiled=compiled.replace(/from (['"])(\.[^'"]+)\1/g,(_,quote,path)=>`from ${JSON.stringify(new URL(path,moduleUrl).href)}`);
 compiled=compiled.replaceAll('import.meta.url',JSON.stringify(moduleUrl.href));
 return import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
}
