import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {boardDigest} from './board-snapshot.mjs';
import {read,need,same,shaFile,checkFiles} from './confirmation-record.mjs';
import {loadAdvice,load,clean} from './advice.mjs';
import {effectiveRequest} from './advice-branch.mjs';
import {controlLoop,measuredReturn} from './advice-return.mjs';
import {rankAdvice} from './advice-ranking.mjs';
import {proveAlternative,searchAdvice,preflight} from './advice-search.mjs';
import {toSolverBoard} from './board-solve.mjs';
import {qualifyTransfer} from './native-transfer.mjs';

const round=x=>+x.toFixed(4);
export function trackSignature(objects,skip=new Set()){
  return objects.filter(x=>['Line','Via'].includes(x.kind)&&!skip.has(x.net)).map(o=>{
    const pt=(x,y)=>[round(x),round(y)];
    return JSON.stringify(o.kind==='Line'?[o.net,o.layer,round(o.lineWidth),
      ...[pt(o.startX,o.startY),pt(o.endX,o.endY)].sort()]:
      [o.net,o.viaType,pt(o.x,o.y),round(o.diameter),round(o.holeDiameter)]);
  }).sort();
}
export function checkCopper(result,board){
  need(result.status==='matched'&&same(trackSignature([...result.lines,...result.holes]),trackSignature(board.objects)),
    'ADVICE_COPPER');
}

async function sealedRead(dir,name){
  const {seal,...o}=await load(dir,name);
  need(boardDigest(o)===seal,'ADVICE_CHANGED');
  return {...o,seal};
}

// An on-disk ranking is not authorization to replay arbitrary copper. Rebuild
// every candidate and re-evaluate those about to enter a work copy.
export async function recoverAdvice(q,engine,log){
  const dir=await realpath(q.adviceDirectory);
  const [task,search,rank]=await Promise.all(['task','choices','ranking'].map(k=>sealedRead(dir,k)));
  need(search.task===task.seal&&rank.choices===search.seal&&task.review===boardDigest(await load(dir,'review'))&&
    !task.nativeMutationRequested&&!rank.automaticAdoption,'ADVICE_CHANGED');
  const env=await loadAdvice({knowledgeKit:q.knowledgeKit,designDirectory:task.root,net:task.net,goal:task.goal},engine,log);
  need(!env.roots.some(r=>r===dir||dir.startsWith(r+path.sep))&&same(env.recipe,task),'ADVICE_CHANGED');
  const original=await load(task.root,'reopened/routing');
  if(env.selected)checkCopper(env.old.copper,original);
  need(same({...await searchAdvice(env,log),task:task.seal},stripSeal(search)),'ADVICE_CHANGED');
  need(rank.goal===task.goal||!rank.rows.length,'ADVICE_CHANGED');
  const ids=rank.eligible.slice(0,task.goal?1:6);
  need(same(rank.eligible,rank.rows.slice(1).filter(t=>!t.reasons.length)
    .sort((a,b)=>a.score-b.score||a.totalMm-b.totalMm||a.id-b.id).map(t=>t.id)),'ADVICE_CHANGED');
  need(new Set(ids).size===ids.length&&ids.every(i=>Number.isInteger(i)&&i>=1&&i<=search.options.length),'ADVICE_CHANGED');
  const loop=env.selected?.loop??(env.selected&&controlLoop(env.base.plan,env.selected.hint.pins));
  if(!loop||!ids.length)return {dir,env,task,rank,search,ids:[],reason:!ids.length?'no_candidate':'unresolved_return'};
  const beforeReturn=await measuredReturn(task.root,env.base.before,loop);
  need(env.selected.edges?beforeReturn.legs[0].net===rank.net:same(beforeReturn.legs[0],env.selected.branch),'ADVICE_RETURN');
  const verify=await rankAdvice(env,{options:ids.map(i=>search.options[i-1])},log);
  need(same(rank.rows[0],verify.rows[0])&&ids.every((id,i)=>verify.eligible.includes(i+1)&&
    same({...verify.rows[i+1],id},rank.rows[id])),'ADVICE_CHANGED');
  return {dir,env,task,rank,search,ids,original,loop,beforeReturn};
}

function stripSeal({seal,...rest}){return rest;}

export async function stableAdvice(c){
  const {env,task,dir}=c,{before,plan,source}=env.base;
  await checkFiles(before.proof);
  need(await shaFile(before.board)===task.binding.board&&await shaFile(source.path)===source.sha256&&
    await shaFile(source.journal)===source.checkpoint&&same(before,await load(task.root,'verification'))&&
    same(plan,await load(task.root,'plan'))&&same(task,await load(dir,'task'))&&
    same(c.rank,await load(dir,'ranking'))&&same(c.search,await load(dir,'choices'))&&
    task.review===boardDigest(await load(dir,'review')),'ADVICE_CHANGED');
}

export function makeReplay(c,id){
  const {env,task,rank,search}=c;
  need(c.ids.includes(id),'ADVICE_EXCLUDED');
  const change=search.options[id-1],target=change.summary.hash;
  need(!change.blocked&&rank.rows[id].hash===target&&!rank.rows[id].reasons.length,'ADVICE_EXCLUDED');
  return {
    identity:boardDigest({task:task.seal,id,target}),
    placement(frame){
      need(frame.fingerprint===env.base.snapshot.fingerprint&&same(frame,env.base.snapshot),'ADVICE_CHANGED');
      return env.report;
    },
    async trial(measured,pick,rb){
      need(same(pick,env.pick)&&same(toSolverBoard(measured),toSolverBoard(env.s))&&
        same(measured.rules,env.s.rules),'ADVICE_NATIVE_POSE');
      const result=await proveAlternative({...env,s:measured},change);
      need(result&&result.identity===target,'ADVICE_CHANGED');
      const batch=preflight(measured,pick,effectiveRequest(env.req,result),rb,result);
      need(!batch.blocked,'ADVICE_PREFLIGHT');
      return clean({...result,coverage:env.old.coverage,status:'verified',writable:false,trace:[],
        ...batch,advice:{id,step:env.req.routing.step,target,task:task.seal}});
    }
  };
}

// Test the exact transfer against the baseline readback before any native call.
export async function dryReplay(c,id){
  const {env}=c;
  const opts=await read(path.join(c.task.root,'route','constraints.json'));
  const report=makeReplay(c,id);
  const frame=env.base.snapshot;
  qualifyTransfer(frame,opts,report.placement(frame),env.pick,env.base.source.sha256,env.input.profile);
  return report.trial(env.s,env.pick,env.readback);
}
