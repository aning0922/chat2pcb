import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readdir,unlink,writeFile} from 'node:fs/promises';
import {canonicalTarget} from '../scripts/profile.mjs';
import os from 'node:os';
import path from 'node:path';

// Publish intent before checking contenders. A simultaneous collision may return busy to both callers.
export async function withWorkLock(directory,operation){
 // Different MCP hosts can have different TMPDIR and HOME values. Bind ownership
 // to the OS account and the canonical work path, including before mkdir.
 const target=await canonicalTarget(path.resolve(directory));
 const identity=process.platform==='darwin'?target.normalize('NFC').toLowerCase():target;
 const key=createHash('sha256').update(identity).digest('hex');
 const root=path.join(os.userInfo().homedir,'.jlc-eda','work-locks',key);
 await mkdir(root,{recursive:true,mode:0o700});
 const name=process.pid+'-'+randomUUID(),ticket=path.join(root,name);
 await writeFile(ticket,'',{flag:'wx',mode:0o600});
 try{
  for(const other of await readdir(root)){
   if(other===name||!/^\d+-[\da-f-]+$/.test(other))continue;
   try{process.kill(Number(other.split('-')[0]),0);}
   catch(e){if(e.code==='ESRCH'){await unlink(path.join(root,other)).catch(err=>{if(err.code!=='ENOENT')throw err;});continue;}if(e.code!=='EPERM')throw e;}
   return {status:'needs_input',code:'WORK_OPERATION_IN_PROGRESS',nativeMutationRequested:false,
    nextAction:'其他进程正在处理这份工作副本。请先等它结束，再核对原请求的结果。'};
  }
  return await operation();
 }finally{await unlink(ticket);}
}
