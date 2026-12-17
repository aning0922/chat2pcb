// One local decision per immutable set of inputs. No Editor API in this module.
import path from 'node:path';
import {readFile,writeFile,mkdir,lstat,readdir,link,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod/v3';
import {recommendFit} from './confirmation-options.mjs';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';

export const need=(test,code)=>{if(!test)throw Object.assign(Error(code),{code});};
export const file=z.string().min(1).max(4096).refine(path.isAbsolute);
const id=z.string().regex(/^[0-9a-f]{64}$/);
const plain=value=>JSON.parse(JSON.stringify(value));
export const same=(a,b)=>boardDigest(plain(a))===boardDigest(plain(b));
export const read=async f=>JSON.parse(await readFile(f,'utf8'));
export const store=async (dir,k,v)=>{
  const f=path.join(dir,k+'.json');
  // Publish complete JSON atomically and never overwrite another consumer.
  const tmp=path.join(dir,'.decision-'+randomUUID()+'.tmp');
  await writeFile(tmp,JSON.stringify(v,null,2)+'\n',{flag:'wx',mode:0o600});
  try{await link(tmp,f);}finally{await unlink(tmp);}
  return f;
};
export const optional=async f=>{
  try{return await read(f);}catch(e){if(e.code!=='ENOENT')throw e;}
};
export const decisionInput=z.object({action:z.literal('decide'),caseDirectory:file,reviewId:id,
  choice:z.string().regex(/^[a-z0-9-]{1,64}$/),actor:z.enum(['user','rehearsal','delegated']),
  acknowledged:z.array(z.string().min(1).max(100)).max(128),
  note:z.string().trim().max(480).default('')}).strict();

export async function shaFile(f){
  const st=await lstat(f);
  need(st.isFile()&&st.size<=96*1024**2,'CASE_FILE_INVALID');
  return createHash('sha256').update(await readFile(f)).digest('hex');
}

export function evidenceSet(){
  const map=new Map();
  const pin=async (file,expected)=>{
    const f=path.resolve(file),hash=await shaFile(f);
    need((!expected||hash===expected)&&(!map.has(f)||hash===map.get(f)),'CASE_EVIDENCE_CHANGED');
    map.set(f,hash);
    return hash;
  };
  async function pinFolder(root){
    for(const item of await readdir(root,{withFileTypes:true})){
      const f=path.join(root,item.name);
      if(item.isDirectory())await pinFolder(f);
      else if(/\.(?:json|zip|eprj2|epro)$/i.test(item.name))await pin(f);
    }
  }
  const rows=()=>[...map].map(([file,sha256])=>({file,sha256})).sort((a,b)=>a.file<b.file?-1:a.file>b.file?1:0);
  return {pin,pinFolder,rows};
}

export async function checkFiles(files){
  for(const f of files){
    let digest;
    try{digest=await shaFile(f.file);}catch{need(false,'CASE_EVIDENCE_MISSING');}
    need(digest===f.sha256,'CASE_EVIDENCE_CHANGED');
  }
}

export async function sealCase(dir,fields,files){
  const data=plain({...fields,caseDirectory:dir,version:VERSION,id:randomUUID(),files:files.rows(),
    createdAt:new Date().toISOString(),manufacturingReady:false,selected:null});
  await checkFiles(data.files);
  const reviewId=boardDigest(data);
  await store(dir,'case',{...data,reviewId});
  return {...data,reviewId};
}

export async function readCase(dir){
  const {reviewId,...body}=await read(path.join(dir,'case.json'));
  need(body.caseDirectory===dir&&body.version===VERSION&&reviewId===boardDigest(body),'CASE_IDENTITY_CHANGED');
  return {...body,reviewId};
}

export function validateDecision(c,q){
  need(c.status==='needs_confirmation'&&q.caseDirectory===c.caseDirectory&&q.reviewId===c.reviewId,
    'CASE_NOT_CURRENT');
  const delegated=q.choice==='recommended';
  need(q.actor===(delegated&&c.mode==='user'?'delegated':c.mode),'CASE_ACTOR_MISMATCH');
  const operational=!['defer','decline'].includes(q.choice);
  if(operational){
    need(delegated?recommendFit(c):c.options.some(v=>v.id===q.choice),'CASE_OPTION_UNKNOWN');
    need(q.note.length>0,'CASE_DECISION_NOTE_REQUIRED');
    need(same([...q.acknowledged].sort(),c.risks.map(t=>t.id).sort()),'CASE_RISKS_UNACKNOWLEDGED');
  }else need(!q.acknowledged.length,'CASE_DECLINE_HAS_ACKNOWLEDGEMENTS');
}

const base=c=>({version:VERSION,reviewId:c.reviewId,caseDirectory:c.caseDirectory,mode:c.mode,
  boardName:c.boardName,kind:c.kind,selected:null,manufacturingReady:false});
export const overview=c=>({...base(c),status:c.status,baseline:c.baseline,assembly:c.assembly,title:c.title,risks:c.risks,recommendation:recommendFit(c),
  options:c.options,facts:c.facts,details:c.details,remaining:c.remaining,
  ...(c.kind==='clean'?{project:c.project,report:c.report}:{}),
  userConfirmed:false,reviewPage:path.join(c.caseDirectory,'review.html')});

async function finished(c,decision){
  const f=await optional(path.join(c.caseDirectory,'result.json'));
  if(!f)return;
  const {seal,...out}=f;
  need(seal===boardDigest(out)&&out.reviewId===c.reviewId&&out.decisionDigest===boardDigest(decision),
    'CASE_RECEIPT_CHANGED');
  await checkFiles(out.proof);
  const {proof,...answer}=out;
  return {...answer,reused:true};
}

export async function readStatus(c){
  const dir=c.caseDirectory;
  await checkFiles(c.files);
  const d=await optional(path.join(dir,'decision.json'));
  if(!d){
    const pending=overview(c);
    const pause=await optional(path.join(dir,'deferred.json'));
    if(pause&&pause.reviewId===c.reviewId)pending.status='deferred';
    return pending;
  }
  validateDecision(c,decisionInput.parse(d.request));
  need(c.reviewId===d.reviewId&&d.digest===boardDigest(d.request),'CASE_RECEIPT_CHANGED');
  const saved=await finished(c,d);
  if(saved)return saved;
  const failure=await optional(path.join(dir,'failure.json'));
  return {...base(c),status:failure?'review_failed':'in_progress_or_interrupted',choice:d.request.choice,
    code:failure?.code??'CHECK_RECEIPTS_BEFORE_RETRY',userConfirmed:d.request.actor==='user'&&d.request.choice!=='decline',
    workDirectory:path.join(dir,'continuation'),nextAction:'请先核对副本和关盘回执。不会自动重放已提交的写入。'};
}

export async function acceptDecision(input,execute){
  const q=decisionInput.parse(input),dir=q.caseDirectory;
  const c=await readCase(dir);
  validateDecision(c,q);
  await checkFiles(c.files);
  const existing=await optional(path.join(dir,'decision.json'));
  if(existing){
    need(same(existing.request,q),'CASE_ALREADY_DECIDED');
    return readStatus(c);
  }
  if(q.choice==='defer'){
    try{await store(dir,'deferred',{...q,at:new Date().toISOString()});}
    catch(e){if(e.code!=='EEXIST')throw e;}
    return readStatus(c);
  }
  const decision={request:q,at:new Date().toISOString(),reviewId:q.reviewId,digest:boardDigest(q)};
  // Exclusive publication is the consumer gate. A crash leaves this record for inspection.
  try{await store(dir,'decision',decision);}catch(e){
    if(e.code!=='EEXIST')throw e;
    const prior=await read(path.join(dir,'decision.json'));
    need(same(prior.request,q),'CASE_ALREADY_DECIDED');
    return readStatus(c);
  }
  const rejected=q.choice==='decline';
  const recommendation=q.choice==='recommended'?recommendFit(c):undefined;
  try{
    const proof=evidenceSet();
    let receipt={};
    if(!rejected){
      const work=path.join(dir,'continuation');
      await mkdir(work,{mode:0o700});
      await checkFiles(c.files);
      receipt=await execute(c,recommendation?{...q,choice:recommendation.id}:q,work);
      await checkFiles(c.files);
      await proof.pinFolder(work);
    }
    const out=plain({...base(c),...receipt,choice:q.choice,status:rejected?'declined':
      c.mode==='rehearsal'?'rehearsal_verified':'design_verified',userConfirmed:!rejected&&q.actor==='user',
      ...(recommendation?{resolvedChoice:recommendation.id,decidedBy:'tool',recommendation}:{}),
      manufacturingReady:false,selected:null,remaining:c.remaining,completedAt:new Date().toISOString(),
      decisionDigest:boardDigest(decision),proof:proof.rows()});
    await store(dir,'result',{...out,seal:boardDigest(out)});
    const {proof:files,...response}=out;
    return {...response,reused:false};
  }catch(error){
    const code=error.code??'CONTINUATION_NOT_VERIFIED';
    await store(dir,'failure',{code,reviewId:c.reviewId,when:new Date().toISOString()});
    return readStatus(c);
  }
}
