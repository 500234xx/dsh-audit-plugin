import {mkdir,writeFile,readFile,readdir,stat,rm} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const root=fileURLToPath(new URL('..',import.meta.url));
const nativeRoot=path.resolve(process.env.DSH_CARRIER_ROOT||path.join(root,'../dsh-audit-desktop-harness'));
const previewPackage=path.join(nativeRoot,'packages/client/ui-sidebar-documentpreview/package.json');
const previewInfo=JSON.parse(await readFile(previewPackage,'utf8'));
if(!['0.2.2-rc.1','0.2.2-rc.2'].includes(previewInfo.version))throw new Error('Audit evidence renderers require the matching official DSH 0.2.2-rc.1 or 0.2.2-rc.2 source');
const nativeRequire=createRequire(previewPackage),businessRequire=createRequire(path.join(root,'package.json'));
const component=file=>JSON.stringify(path.join(path.dirname(previewPackage),'src/client',file).replace(/\\/g,'/'));
const pdfPackage=nativeRequire.resolve('pdfjs-dist/package.json'),pdfRoot=path.dirname(pdfPackage);
const pdfInfo=JSON.parse(await readFile(pdfPackage,'utf8'));
if(pdfInfo.version!==previewInfo.devDependencies['pdfjs-dist'])throw new Error('Official PDF renderer and PDF.js resources must use the same version');
const pdfAssets={},pdfAssetLicenses=[];
for(const [kind,directory]of Object.entries({cMapUrl:'cmaps',standardFontDataUrl:'standard_fonts',wasmUrl:'wasm'})){
  const files={};
  for(const name of await readdir(path.join(pdfRoot,directory))){
    const file=path.join(pdfRoot,directory,name);if(!(await stat(file)).isFile())continue;
    if(/^(?:licen[sc]e|copying|notice)(?:[._-].*)?$/i.test(name)){pdfAssetLicenses.push({directory,name,file});continue;}
    files[name]=(await readFile(file)).toString('base64');
  }
  pdfAssets[kind]=files;
}
const workerGraphs=[];
const bridge='const bridge=globalThis[Symbol.for("__AUDIT_NATIVE_RUNTIME__")];';
const runtimeFacade={
  react:bridge+'const React=bridge.React;export default React;'+Object.keys(businessRequire('react')).filter(name=>/^[A-Za-z_$][\w$]*$/.test(name)).map(name=>'export const '+name+'=React['+JSON.stringify(name)+'];').join(''),
  'react-dom':bridge+'const ReactDOM=bridge.ReactDOM;export default ReactDOM;'+Object.keys(businessRequire('react-dom')).filter(name=>/^[A-Za-z_$][\w$]*$/.test(name)).map(name=>'export const '+name+'=ReactDOM['+JSON.stringify(name)+'];').join(''),
  'react/jsx-runtime':bridge+'export const Fragment=bridge.React.Fragment;export const jsx=(type,props,key)=>bridge.React.createElement(type,key===undefined?props:{...props,key});export const jsxs=jsx;export const jsxDEV=jsx;',
  '@deepseek-ai/dsh-client-ui-primitives':bridge+'export const Button=bridge.primitives.Button;export const DOCUMENT_ZOOM=bridge.primitives.DOCUMENT_ZOOM;export const ZoomControls=bridge.primitives.ZoomControls;',
};
const nativePlugins=[{
  name:'audit-native-runtime',setup(builder){
    builder.onResolve({filter:/^(?:react(?:\/jsx-(?:dev-)?runtime)?|react-dom|@deepseek-ai\/dsh-client-ui-primitives)$/},args=>({path:args.path,namespace:'audit-native-runtime'}));
    builder.onLoad({filter:/.*/,namespace:'audit-native-runtime'},args=>({contents:runtimeFacade[args.path]||runtimeFacade['react/jsx-runtime'],loader:'js'}));
  },
},{
  name:'audit-official-resources',setup(builder){
    builder.onResolve({filter:/\?(?:raw|inline)$/},async args=>{
      const spec=args.path.replace(/\?(?:raw|inline)$/,''),resolved=await builder.resolve(spec,{resolveDir:args.resolveDir,kind:args.kind});
      if(resolved.errors.length)return {errors:resolved.errors};
      return {path:resolved.path,namespace:args.path.endsWith('?inline')?'audit-inline':'audit-raw'};
    });
    builder.onLoad({filter:/.*/,namespace:'audit-inline'},async args=>({contents:'export default '+JSON.stringify(await readFile(args.path,'utf8')),loader:'js'}));
    builder.onLoad({filter:/.*/,namespace:'audit-raw'},async args=>{
      let source;
      if(args.path.endsWith('.ts')){
        const output=await build({absWorkingDir:nativeRoot,entryPoints:[args.path],bundle:true,write:false,metafile:true,format:'iife',platform:'browser',target:'chrome120',minify:true,plugins:nativePlugins});
        workerGraphs.push(output.metafile);source=output.outputFiles[0].text;
      }else source=await readFile(args.path,'utf8');
      return {contents:'export default '+JSON.stringify(source),loader:'js'};
    });
    builder.onResolve({filter:/^(?:pdfjs-dist(?:\/.*)?|@fortune-sheet\/(?:core|react)(?:\/.*)?)$/},args=>({path:nativeRequire.resolve(args.path)}));
  },
}];
const rendererEntry=[
  'export {PdfBody} from '+component('pdf/pdf.tsx')+';',
  'export {ZoomViewport,zoomSurfaceClass} from '+component('zoom/ZoomViewport.tsx')+';',
  'export {zh as pdfLocale} from '+component('pdf/locales.ts')+';',
  'export {parseExcel} from '+component('excel/parse.ts')+';',
  'export {zh as excelLocale} from '+component('excel/locales.ts')+';',
  'export {Workbook} from "@fortune-sheet/react";',
  'export {default as fortuneCss} from "@fortune-sheet/react/dist/index.css?inline";',
  'import {Config} from '+JSON.stringify(path.join(path.dirname(previewPackage),'src/config.ts').replace(/\\/g,'/'))+';export const excelLimits=Config({}).excel;',
].join('\n');
// Keep official components on the native React instance; the Word editor keeps
// its existing standalone React graph. ESM preserves PDF.js module semantics.
const nativeOutput=await build({absWorkingDir:nativeRoot,stdin:{contents:rendererEntry,resolveDir:path.dirname(previewPackage),sourcefile:'audit-official-renderers.js',loader:'js'},outfile:path.join(root,'lib/evidence-renderers.mjs'),bundle:true,write:false,metafile:true,format:'esm',platform:'browser',target:'chrome120',jsx:'automatic',minify:true,legalComments:'none',define:{'process.env.NODE_ENV':'"production"','__DSH_PDFJS_ASSETS__':JSON.stringify(pdfAssets)},plugins:nativePlugins,loader:{'.svg':'dataurl','.png':'dataurl','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'}});
const output=await build({absWorkingDir:root,entryPoints:['src/client/client.js'],outfile:'lib/client.js',bundle:true,write:false,metafile:true,format:'iife',platform:'browser',target:'chrome120',minify:true,legalComments:'none',define:{'process.env.NODE_ENV':'"production"'},loader:{'.svg':'dataurl','.png':'dataurl','.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl'}});
const graphs=[output.metafile,nativeOutput.metafile,...workerGraphs];
const external=graphs.flatMap(graph=>Object.values(graph.outputs).flatMap(out=>out.imports)).filter(item=>item.external&&!item.path.startsWith('data:'));
if(external.length)throw new Error('Unexpected external dependency: '+JSON.stringify(external));
const css=[...output.outputFiles,...nativeOutput.outputFiles].filter(file=>file.path.endsWith('.css')).map(file=>file.text).join('\n');
const scrubCdnFallback=src=>src.replaceAll('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/','./offline-pdfjs-disabled/');
const js=scrubCdnFallback(output.outputFiles.find(file=>file.path.endsWith('.js')).text);
const nativeSource=scrubCdnFallback(nativeOutput.outputFiles.find(file=>file.path.endsWith('.mjs')).text);
if(js.includes('cdnjs.cloudflare.com')||nativeSource.includes('cdnjs.cloudflare.com'))throw new Error('Public CDN fallback URL remained in bundled client');
const nativeGzBase64=gzipSync(Buffer.from(nativeSource,'utf8'),{level:9}).toString('base64');
const nativeRegistration=`const __AUDIT_EVIDENCE_RENDERERS_FACTORY__=require=>{let pending;return {load(){if(!pending)pending=(async()=>{const name='@dsh-audit/evidence-runtime/'+crypto.randomUUID(),key=Symbol.for(name);globalThis[key]={React:require('react'),ReactDOM:require('react-dom'),primitives:require('@deepseek-ai/dsh-client-ui-primitives')};const bin=atob(${JSON.stringify(nativeGzBase64)}),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);const source=(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()).replaceAll('__AUDIT_NATIVE_RUNTIME__',name),url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));try{return await import(url);}finally{URL.revokeObjectURL(url);delete globalThis[key];}})().catch(error=>{pending=undefined;throw error;});return pending;}};};`;
await mkdir(path.join(root,'lib'),{recursive:true});
await writeFile(path.join(root,'lib/client.js'),`(()=>{const __AUDIT_WORD_CSS__=${JSON.stringify(css)};\n${nativeRegistration}\n${js}\n})();\n`);
const meta={inputs:Object.assign({},...graphs.map(graph=>graph.inputs)),outputs:Object.assign({},...graphs.map(graph=>graph.outputs)),officialEvidence:{version:previewInfo.version,pdfjs:pdfInfo.version,source:previewPackage,renderers:['PdfBody','ZoomViewport','parseExcel','Workbook']}};
await writeFile(path.join(root,'lib/client.meta.json'),JSON.stringify(meta,null,2));
// Offline notices for packages actually present in the build graph.
const packages=new Map();
for(const [graph,workingDirectory]of [[output.metafile,root],[nativeOutput.metafile,nativeRoot],...workerGraphs.map(graph=>[graph,nativeRoot])])for(const input of Object.keys(graph.inputs)){
  if(input.startsWith('audit-')||input==='<stdin>')continue;
  const absolute=path.resolve(workingDirectory,input);
  if(!input.includes('node_modules')&&!absolute.startsWith(nativeRoot+path.sep))continue;
  let directory=path.dirname(absolute);
  while(directory!==path.dirname(directory)){
    try{const info=JSON.parse(await readFile(path.join(directory,'package.json'),'utf8'));if(info.name&&info.version){packages.set(directory,info);break;}}catch{}
    directory=path.dirname(directory);
  }
}
const licenseRoot=path.join(root,'assets/licenses/client-dependencies');
await rm(licenseRoot,{recursive:true,force:true});await mkdir(licenseRoot,{recursive:true});
const notices=[];
for(const [directory,info] of packages){
  const destination=path.join(licenseRoot,info.name.replace(/[@/]/g,'_')+'-'+info.version);await mkdir(destination,{recursive:true});
  const licenses=[];
  for(const name of await readdir(directory))if(/^(?:licen[sc]e|copying|notice)(?:[._-].*)?$/i.test(name)&&(await stat(path.join(directory,name))).isFile()){
    await writeFile(path.join(destination,name),await readFile(path.join(directory,name)));licenses.push(name);
  }
  if(!licenses.length&&directory.startsWith(nativeRoot+path.sep)){
    for(const name of ['LICENSE','NOTICE'])try{await writeFile(path.join(destination,name),await readFile(path.join(nativeRoot,name)));licenses.push(name);}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  if(!licenses.length){
    const upstream=path.join(root,'assets/licenses/upstream',info.name.replace(/[@/]/g,'_')+'-'+info.version);
    try{for(const name of await readdir(upstream)){await writeFile(path.join(destination,name),await readFile(path.join(upstream,name)));if(/^(?:licen[sc]e|copying|notice)/i.test(name))licenses.push(name);}}catch(error){throw new Error(`Missing bundled dependency license ${info.name}@${info.version}`,{cause:error});}
  }
  if(!licenses.length)throw new Error(`Missing bundled dependency license ${info.name}@${info.version}`);
  await writeFile(path.join(destination,'package-metadata.json'),JSON.stringify({name:info.name,version:info.version,license:info.license,repository:info.repository},null,2));
  notices.push({name:info.name,version:info.version,license:info.license,files:licenses});
}
for(const {directory,name,file}of pdfAssetLicenses){
  const target=path.join(licenseRoot,'pdfjs-dist-'+pdfInfo.version,'resources',directory);await mkdir(target,{recursive:true});await writeFile(path.join(target,name),await readFile(file));
}
await writeFile(path.join(licenseRoot,'index.json'),JSON.stringify(notices,null,2));
console.log(`Client bundled; official evidence renderers ${previewInfo.version}, PDF.js ${pdfInfo.version}; ${packages.size} dependency notices; no external modules or resources.`);
