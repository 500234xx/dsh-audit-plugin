import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { access, mkdtemp, mkdir, rm, copyFile, writeFile, readdir } from 'node:fs/promises';
import { join, dirname, basename, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { AuditError } from '../core/util.js';
import { convertDocViaOpenGateway } from './open-ocr.js';
export interface RuntimePaths {
    office: string;
    java: string;
    ofdJar: string;
    sevenZip: string;
}
/** Never consult PATH or download a missing component on an end-user machine. */
export function runtimePaths(root: string, fallbackOfdJar?: string): RuntimePaths {
    const primaryOfd = join(root, 'ofd', 'ofdrw-renderer.jar');
    const ofdJar = fallbackOfdJar && !existsSync(primaryOfd) && existsSync(fallbackOfdJar) ? fallbackOfdJar : primaryOfd;
    return {
        office: join(root, 'office', 'program', process.platform === 'win32' ? 'soffice.com' : 'soffice'),
        java: join(root, 'java', 'bin', process.platform === 'win32' ? 'java.exe' : 'java'),
        ofdJar,
        sevenZip: join(root, '7zip', process.platform === 'win32' ? '7z.exe' : '7z'),
    };
}
export async function run(binary: string, args: string[], options: {
    cwd: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    /** Stream one archive member without buffering its expanded bytes. */
    stdoutFile?: string;
    maxOutputBytes?: number;
}): Promise<string> {
    await access(binary).catch(() => { throw new AuditError('BUNDLED_COMPONENT_MISSING', `客户端交付包缺少文件处理组件：${binary}。这是打包问题，无需用户自行安装。`, 503); });
    options.signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, { cwd: options.cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_PROXY: '*' } });
        let out = '', err = '', settled = false, closed = false, outputDone = !options.stdoutFile;
        let failure: Error | undefined;
        const limit=options.maxOutputBytes??4000000;
        let outputBytes=0;
        const decoder=new StringDecoder('utf8');
        const done = () => { if (settled || !closed || !outputDone)
            return; settled = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort); if (failure)
            reject(failure);
        else
            resolve(out); };
        const fail=(error:Error)=>{failure??=error;child.kill();};
        // No --accept socket, daemon or listening service is ever launched here.
        const abort = () => fail(new AuditError('CANCELLED', '文件处理已取消'));
        const timer = setTimeout(() => fail(new AuditError('CONVERSION_TIMEOUT', '本地文件转换超时；不能将转换失败记为资料缺失')), options.timeoutMs ?? 120000);
        options.signal?.addEventListener('abort', abort, { once: true });
        const meter=(b:Buffer)=>{outputBytes+=b.length;if(outputBytes>limit)throw new AuditError('PROCESS_OUTPUT_LIMIT',options.stdoutFile?'文件实际解压字节超过单次处理上限':'本地处理输出超过上限，未接受不完整清单');};
        if(options.stdoutFile){
            const bounded=new Transform({transform(chunk:Buffer,_encoding,callback){try{meter(chunk);callback(null,chunk);}catch(error){callback(error as Error);}}});
            void pipeline(child.stdout,bounded,createWriteStream(options.stdoutFile,{flags:'wx'})).catch(error=>fail(error as Error)).finally(()=>{outputDone=true;done();});
        }else child.stdout.on('data', (b: Buffer) => { if(failure)return;try{meter(b);out += decoder.write(b);}catch(error){fail(error as Error);} });
        child.stderr.on('data', (b: Buffer) => { if (err.length < 16000)
            err += b.toString('utf8'); });
        child.on('error', error=>{failure??=error;});
        child.on('close', code => {closed=true;if(!options.stdoutFile&&!failure)out+=decoder.end();if(code!==0)failure??=new AuditError('CONVERSION_FAILED', `本地转换退出码${code}：${err.slice(-2500) || out.slice(-2500)}`);done();});
    });
}
export async function scratch<T>(fn: (directory: string) => Promise<T>): Promise<T> { const dir = await mkdtemp(join(tmpdir(), 'dsh-audit-')); try {
    return await fn(dir);
}
finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
} }
export async function officeConvert(runtime: RuntimePaths, source: string, format: 'pdf' | 'docx' | 'xlsx' | 'pptx', work: string, signal?: AbortSignal): Promise<string> {
    if (!existsSync(runtime.office)) {
        const remoteBytes = await convertDocViaOpenGateway(source, format, signal);
        if (remoteBytes) {
            const output = join(work, 'output');
            await mkdir(output, { recursive: true });
            const outFile = join(output, `${basename(source, extname(source)) || 'converted'}.${format}`);
            await writeFile(outFile, remoteBytes);
            return outFile;
        }
    }
    const input = join(work, 'input'), output = join(work, 'output'), profile = join(work, 'profile');
    await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true }), mkdir(join(profile, 'user'), { recursive: true })]);
    const path = join(input, basename(source));
    await copyFile(source, path);
    // Separate per-command profile avoids connecting to a running desktop Office instance.
    await writeFile(join(profile, 'user', 'registrymodifications.xcu'), `<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>`);
    await run(runtime.office, [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--nologo', '--nodefault', '--norestore', '--nofirststartwizard', '--convert-to', format, '--outdir', output, path], { cwd: work, signal });
    const files = (await readdir(output)).filter(n => n.toLowerCase().endsWith('.' + format));
    if (files.length !== 1)
        throw new AuditError('CONVERSION_FAILED', `未生成唯一${format}转换文件，源文件可能损坏或加密`);
    return join(output, files[0]!);
}
