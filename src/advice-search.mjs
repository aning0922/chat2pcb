import {boardDigest} from './board-snapshot.mjs';
import {searchReference,referenceSolution} from './advice-reference.mjs';
import {constructBranch,searchBranches,effectiveRequest} from './advice-branch.mjs';
import {searchGrid} from './joint-grid.mjs';
import {inspectJointCopper} from './joint-copper.mjs';
import {metrics,routeWitness} from './route-feedback.mjs';
import {checkOfflineCandidate} from './board-solve.mjs';
import {inspectBatch} from './same-net.mjs';
import {placedBatch,partitionBatches} from './native-transfer.mjs';
import {need,same} from './confirmation-record.mjs';

const directions=[false,true];
const round=n=>+n.toFixed(5);
const mm=paths=>round(metrics(paths).routeLength*.0254);
export function movableSupply(d,pick){
  if(!d||!/^net-\d+$/.test(d.id)||!['VDD','VIN'].includes(d.net))return false;
  const pin=p=>p.uniqueId+'.'+p.pin;
  return !pick.layout.distanceConstraints.some(c=>[c.from,c.to].every(p=>[d.from,d.to].includes(pin(p))));
}

export function constructAlternative(env,change){
  if(env.selected?.goal==='reference'){
    const ids=new Set(change.signals.map(t=>t.demandId));
    need(ids.size===change.signals.length&&change.signals.length&&
      change.signals.every(t=>env.old.candidate.routes.some(q=>q.demandId===t.demandId)),'ADVICE_SCOPE');
    return referenceSolution(env,env.old.candidate.routes.map(t=>change.signals.find(x=>x.demandId===t.demandId)??t));
  }
  if(env.selected?.edges)return constructBranch(env,change);
  const {s,req,old,selected,pick}=env;
  const {candidate:baseline}=old;
  const {target,neighbor}=change;
  const task=req.routing.demands.find(d=>d.id===selected.id);
  need(target?.demandId===task.id&&target.routes.length===1&&target.routes[0].layer===selected.layer&&
    !target.vias?.length&&target.routes[0].net===task.net,'ADVICE_SCOPE');
  const second=neighbor&&req.routing.demands.find(d=>d.id===neighbor.demandId);
  need(!neighbor||movableSupply(second,pick),'ADVICE_SCOPE');
  const original=baseline.routes;
  const routes=original.map(p=>p.demandId===task.id?target:p.demandId===second?.id?neighbor:p);
  const fixed=routes.filter(r=>r!==target&&r!==neighbor);
  const hash=boardDigest(routes),candidate={...baseline,id:'paired-'+hash.slice(0,18),routes,metrics:metrics(routes)};
  need(fixed.length===original.length-(neighbor?2:1)&&routeWitness(s,req,candidate),'ADVICE_ENDPOINTS');
  const copper=inspectJointCopper(s,routes);
  if(copper.status!=='matched'||copper.connectedNets!==old.copper.connectedNets)return null;
  const summary={hash,protectedHash:boardDigest(fixed),fixed:fixed.length,targetMm:mm([target]),
    totalMm:round(copper.lengthMil*.0254),vias:copper.holes.length,marginMil:copper.minimumForeignCopperMarginMil,
    ...(neighbor?{supply:[second.from,second.to],net:second.net,previousMm:mm(original.filter(p=>p.demandId===second.id)),
      supplyMm:mm([neighbor])}:{})};
  return {identity:hash,candidate,copper,summary,...(old.adjustedDemands?{adjustedDemands:req.routing.demands}:{})};
}

// Run the native geometry preflight on the full net graph before splitting
// any batch. Keep the original trace widths and the exact physical pad map.
export function preflight(s,pick,req,readback,result){
  const all=placedBatch(s,result,req,true);
  const {document:doc,native}=readback;
  const audit=inspectBatch(doc,native,pick.layout,all,'mil');
  if(audit.status!=='verified')return {blocked:audit.code};
  if(result.copper.lines.some(l=>Math.hypot(l.endX-l.startX,l.endY-l.startY)<=.100001))
    return {blocked:'NATIVE_GRID_TICK'};
  const [batch,remainingBatch]=all.paths.length>32?partitionBatches(all,doc,native):[all];
  return {batch,remainingBatch,wholePreflight:audit};
}

export async function proveAlternative(env,change){
  const r=constructAlternative(env,change);
  if(!r)return null;
  try{
    r.check=await checkOfflineCandidate(env.s,effectiveRequest(env.req,r),r.candidate,env.engine);
  }catch(e){
    if(e.code==='INDEPENDENT_CHECK_FAILED')return null;
    throw e;
  }
  if(change.summary)need(same(change.summary,r.summary)&&same(change.check,r.check),'ADVICE_CHANGED');
  return r;
}

export async function searchAdvice(env,log=()=>{}){
  const {selected,req,old,pick}=env;
  const options=[],windows=[],seen=new Set(),traces=new Set();
  const output={options,windows,attempts:0,states:0,limited:false};
  if(!selected)return output;
  if(selected.goal==='reference')return searchReference(env,proveAlternative,preflight,log);
  if(selected.edges)return searchBranches(env,proveAlternative,preflight,log);
  const board=old.candidate.board,source=old.candidate.routes;
  const pads=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
  const demand=id=>req.routing.demands.find(t=>t.id===id);
  const d=demand(selected.id),rest=source.filter(l=>l.demandId!==d.id);
  need(rest.length===source.length-1&&rest.every(l=>l.routes.every(t=>t.net!==d.net)),'ADVICE_SCOPE');
  const tryRoute=(t,other,step,reverse,cap=0)=>{
    const a=pads.get(t.from),b=pads.get(t.to);
    const run=searchGrid(board,cap?t:{...t,layers:[selected.layer]},reverse?b:a,reverse?a:b,
      other,req.routing,cap,60000,step,{weight:1.12,guided:true});
    output.attempts++;output.states+=run.states;
    const r=run.route;
    if(r&&reverse){
      for(const seg of r.routes.reverse())seg.points.reverse();
      for(const v of r.vias?.reverse()??[])[v.fromLayer,v.toLayer]=[v.toLayer,v.fromLayer];
    }
    return r;
  };
  const collect=async change=>{
    const result=await proveAlternative(env,change);
    if(!result||seen.has(result.identity))return false;
    seen.add(result.identity);
    const check=preflight(env.s,pick,req,env.readback,result);
    options.push({...change,summary:result.summary,check:result.check,blocked:check.blocked??null});
    return true;
  };
  // Prefer an isolated edit. Only probe a neighboring supply branch when
  // the single-branch window cannot reproduce a valid same-face route.
  for(const branch of [null,...rest]){
    if(options.length>=48){output.limited=true;break;}
    const t=branch?demand(branch.demandId):null;
    if(branch&&!movableSupply(t,pick))continue;
    const kept=rest.filter(l=>l!==branch);
    const row={other:t?.id??null,hits:0,accepted:0};
    windows.push(row);
    for(const step of [10,8,6,5,4,3,2])for(const reverse of directions){
      if(options.length>=48){output.limited=true;break;}
      const target=tryRoute(d,kept,step,reverse);
      if(!target)continue;
      const sig=boardDigest([target,t?.id]);
      if(traces.has(sig))continue;
      traces.add(sig);row.hits++;
      if(!t){
        if(await collect({target,step,reverse}))row.accepted++;
        continue;
      }
      let n=0;
      for(const pitch of [10,8,6,4])for(const rev of directions)for(const count of [0,2]){
        if(n>=2||options.length>=48||count>t.maxVias)continue;
        const neighbor=tryRoute(t,[...kept,target],pitch,rev,count);
        if(neighbor&&await collect({target,neighbor,step,reverse,pitch,rev,count})){n++;row.accepted++;}
      }
    }
    if(!branch&&options.some(c=>!c.blocked))break;
  }
  options.sort((a,b)=>a.summary.vias-b.summary.vias||a.summary.totalMm-b.summary.totalMm);
  log('advice-search',options.length);
  return output;
}
