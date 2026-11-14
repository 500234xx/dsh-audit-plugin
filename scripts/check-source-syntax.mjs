import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=new URL('../',import.meta.url);
let checked=0;
async function walk(dir){for(const row of await readdir(dir,{withFileTypes:true})){if(['.git','node_modules','lib','runtime','target'].includes(row.name))continue;const file=join(dir,row.name);if(row.isDirectory())await walk(file);else if(/\.(mjs|js)$/.test(row.name)){const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});if(result.status!==0)throw Error(result.stderr||file);checked++;}}}
await walk(fileURLToPath(root));
console.log(JSON.stringify({syntaxFiles:checked,failed:0}));
