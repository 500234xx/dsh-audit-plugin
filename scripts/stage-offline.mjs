/** Developer build step. Assemble a complete Windows plugin payload; never download at end-user startup. */
import {cp,readFile,readdir,mkdir,stat,access,writeFile} from 'node:fs/promises';
import {resolve,join,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {RUNTIME_RECIPE,runtimeResourceDecision,PUBLIC_RELEASE_DOCUMENTS} from './release-resources.mjs';
const project=fileURLToPath(new URL('../',import.meta.url));
const args={};for(let i=2;i<process.argv.length;i+=2){if(!process.argv[i].startsWith('--')||!process.argv[i+1])throw Error('Arguments must be --name value');args[process.argv[i].slice(2)]=resolve(process.argv[i+1]);}
for(const k of ['runtime','modules','lock','out'])if(!args[k])throw Error('Usage: node scripts/stage-offline.mjs --runtime <Windows-component-root> --modules <prepared-production-node_modules> --lock <production-lockfile> --out <NEW-payload-directory>');
const out=args.out;
for(const source of [project,args.runtime,args.modules]){const r=relative(source,out);if(!r||(!r.startsWith('..')&&!isAbsolute(r)))throw Error('Output must be outside all source trees');}
try{await access(out);throw Error('Output already exists; choose an empty, new destination');}catch(e){if(e.code!=='ENOENT')throw e;}
// LibreOffice's native Office executables import the complete five-DLL VC145
// AppLocal set. Keep this list explicit so an incomplete runtime input fails
// before any payload bytes are copied.
const officeCRT=['office/program/msvcp140.dll','office/program/msvcp140_1.dll','office/program/msvcp140_2.dll','office/program/vcruntime140.dll','office/program/vcruntime140_1.dll'];
const required=['office/program/soffice.com','office/program/soffice.bin',...officeCRT,'java/bin/java.exe','java/bin/server/jvm.dll','ofd/ofdrw-renderer.jar','7zip/7z.exe','7zip/7z.dll','licenses/microsoft-visual-cpp-runtime-LICENSE.docx'];
const missing=[];
for(const item of required){try{const s=await stat(join(args.runtime,item));if(!s.isFile()||s.size<256)missing.push(item);}catch{missing.push(item);}}
for(const directory of ['office/share','java/lib','licenses']){try{if(!(await stat(join(args.runtime,directory))).isDirectory())missing.push(directory);}catch{missing.push(directory);}}
if(missing.length)throw Error('Offline payload is incomplete. Build/distribution team must supply these components; end users must NOT install them: '+missing.join(', '));
// Match Windows x64 binary payloads rather than accidentally copying a Linux developer cache.
async function pe(path){const bytes=await readFile(path);if(bytes[0]!==77||bytes[1]!==90)throw Error('Not a Windows PE binary: '+path);const at=bytes.readUInt32LE(0x3c);if(at+6>bytes.length||bytes.readUInt32LE(at)!==0x4550||bytes.readUInt16LE(at+4)!==0x8664)throw Error('Not Windows x64: '+path);}
await pe(join(args.runtime,'java/bin/java.exe'));await pe(join(args.runtime,'7zip/7z.exe'));
await pe(join(args.runtime,'office/program/soffice.bin'));
for(const file of officeCRT)await pe(join(args.runtime,file));
const packageJson=JSON.parse(await readFile(join(project,'package.json'),'utf8'));
if(packageJson.peerDependencies?.['@deepseek-ai/cordis']!=='^4.1.0'||Object.entries(packageJson.peerDependencies??{}).some(([k,v])=>k.startsWith('@deepseek-ai/dsh-')&&v!=='>=0.2.2-rc.1 <0.3.0-0'))throw Error('Offline plugin peers must accept the reviewed official DSH 0.2.2-rc.1 and Cordis 4.1 runtime');
if(!Array.isArray(packageJson.dsh?.bundle?.patch)||!packageJson.dsh.bundle.patch.includes('./presets/audit-desktop/cordis.patch.yml'))throw Error('Missing formal audit preset bundle declaration');
for(const patch of packageJson.dsh.bundle.patch)await access(join(project,patch));
for(const [name,version] of Object.entries(packageJson.dependencies)){const manifest=JSON.parse(await readFile(join(args.modules,name,'package.json'),'utf8'));if(manifest.version!==version)throw Error(`Dependency version mismatch ${name}: expected ${version}, got ${manifest.version}`);}
for(const part of ['pdfjs-dist/legacy/build/pdf.mjs','pdfjs-dist/legacy/build/pdf.worker.mjs','pdfjs-dist/cmaps','pdfjs-dist/standard_fonts','pdfjs-dist/wasm','@napi-rs/canvas-win32-x64-msvc'])await access(join(args.modules,part));
const imageBinaries=[];
async function scanNative(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())await scanNative(p);else if(e.isFile()&&e.name.endsWith('.node')){await pe(p);imageBinaries.push(p);}}}
// Production dependencies must be materialized by Windows dependency preparation, no external symlinks.
async function rejectLinks(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isSymbolicLink())throw Error('Materialize dependency links before offline staging: '+p);if(e.isDirectory())await rejectLinks(p);}}
await rejectLinks(args.modules);await scanNative(args.modules);
if(!imageBinaries.some(p=>p.toLowerCase().includes('sharp')))throw Error('Windows sharp image codec is missing');
if(!imageBinaries.some(p=>p.toLowerCase().includes('canvas')))throw Error('Windows canvas renderer is missing');
try{await access(join(args.modules,'@deepseek-ai'));throw Error('Do not embed a second DSH/Cordis dependency tree. Plugin peers are supplied by official Desktop. Prepare production dependencies using --legacy-peer-deps.');}catch(e){if(e.code!=='ENOENT')throw e;}
await access(join(project,'lib/plugin.js'));await access(join(project,'lib/client.js'));await access(args.lock);
await mkdir(out,{recursive:true});
for(const p of ['package.json','cordis.patch.yml','lib','assets','presets','THIRD_PARTY_NOTICES.md'])await cp(join(project,p),join(out,p),{recursive:true,dereference:true});
// Internal project navigation and embedded audit answers stay in the authoritative repository.
for(const p of PUBLIC_RELEASE_DOCUMENTS){await mkdir(dirname(join(out,p)),{recursive:true});await cp(join(project,p),join(out,p));}
for(const p of ['LICENSE','LICENSE.md']){try{await access(join(project,p));await cp(join(project,p),join(out,p));}catch(error){if(error.code!=='ENOENT')throw error;}}
await cp(args.modules,join(out,'node_modules'),{recursive:true,dereference:true});
const omittedRuntime=[];
await rejectLinks(args.runtime);
await cp(args.runtime,join(out,'runtime/win32-x64'),{recursive:true,dereference:false,filter:source=>{
  const path=relative(args.runtime,source).replaceAll('\\','/');
  const decision=runtimeResourceDecision(path);
  if(!decision.include)omittedRuntime.push({path,reason:decision.reason});
  return decision.include;
}});
// One current notice page: replace the older copy supplied with runtime inputs.
await cp(join(project,'THIRD_PARTY_NOTICES.md'),join(out,'runtime/win32-x64/licenses/audit-plugin-third-party-notices.md'));
await cp(args.lock,join(out,'production.lock'));
const files=[];async function inventory(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())await inventory(p);else if(e.isFile()){const hash=createHash('sha256');let bytes=0;for await(const chunk of createReadStream(p)){hash.update(chunk);bytes+=chunk.length;}files.push({path:relative(out,p).replaceAll('\\','/'),bytes,sha256:hash.digest('hex')});}}}
await inventory(out);await writeFile(join(out,'offline-payload.json'),JSON.stringify({schemaVersion:1,plugin:packageJson.name,version:packageJson.version,platform:'win32',arch:'x64',design:{runtimeDownloads:false,listeningServices:false},runtimeRecipe:{...RUNTIME_RECIPE,omitted:omittedRuntime},windowsRuntimeVerification:'NOT_RUN',builtAt:new Date().toISOString(),files},null,2)+'\n');
console.log('Complete Windows plugin payload staged: '+out+'\nPack this payload as the independent audit plugin TGZ. Deliver the original signed official client separately. Windows runtime validation is still required.');
