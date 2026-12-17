import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {digest} from './facts.mjs';

const worker=fileURLToPath(new URL('../scripts/plan-silk.py',import.meta.url));
const recovery={
 SILK_LABEL_LAYER_MISSING:'Create a new manufacturing export from the verified source using a new output directory and request ID. Run review_dfm there. Do not infer the text layer or edit the old export.',
 SILK_LOCKED_CONFLICT:'Keep locked labels in place. Review the conflicting label and its constraints before making any changes.',
 SILK_NO_SAFE_LOCAL_PLAN:'No complete local solution found. Inspect crowded labels and any placement or search radius constraints.',
 SILK_TARGET_CHANGED:'Discard this proposal and verify the current project before a fresh export.'
};
const fail=code=>({status:'needs_input',code,nativeMutationRequested:false,manufacturingReady:false,changes:null,
 ...(recovery[code]?{nextAction:recovery[code]}:{})});
const bind=labels=>digest(JSON.stringify(labels.map(l=>[l.ref,l.heightMm,...l.at])));
export function checkSilkBinding(changes,source,design){
 const b=changes.silkBinding;
 if(!b)return true;
 return b.sourceSha256===source&&b.designSha256===design&&changes.labels.length>0&&
  changes.labels.every(l=>l.at?.length===2)&&b.labelsSha256===bind(changes.labels)&&
  !['lineEdits','viaMoves','addVias','addLines','stencils'].some(k=>changes[k]?.length);
}
export async function planSilk(root,journal,options={}){
 let result;
 try{
  const {stdout}=await promisify(execFile)('uv',['run','--offline','--python','3.12','--script',worker,root,
    JSON.stringify(options)],{timeout:90000,maxBuffer:1024*1024});
  result=JSON.parse(stdout);
 }catch(e){
  return fail(e.code==='ENOENT'||/offline mode|No solution found|No interpreter/.test(e.stderr??'')?
    'MANUFACTURE_DFM_RUNTIME_REQUIRED':'SILK_GEOMETRY_UNAVAILABLE');
 }
 if(result.blocked)return fail(result.blocked);
 const {moves,designSha256,sourceSha256}=result;
 if(sourceSha256!==journal.sourceSha256||designSha256!==journal.designBefore.sha256||
    digest(await readFile(journal.sourcePath))!==sourceSha256)return fail('SILK_TARGET_CHANGED');
 const labels=moves.map(({ref,at,heightMm})=>({ref,heightMm,at}));
 return {...result,status:'ok',nativeMutationRequested:false,manufacturingReady:false,
   changes:labels.length?{labels,silkBinding:{sourceSha256,designSha256,labelsSha256:bind(labels)}}:null,
   nextAction:labels.length?'Use incremental_pcb on a newly derived copy. Verify, finish and inspect a fresh export.':
     'No movable label violation detected. Check the final films for fixed artwork and clearance.'};
}
