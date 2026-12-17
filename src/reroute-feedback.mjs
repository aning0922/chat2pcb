import {boardDigest} from './board-snapshot.mjs';
import {z} from 'zod/v3';

export const feedbackOptions=z.object({
  maxAttempts:z.number().int().min(1).max(5).default(3),
  maxLoopMM:z.number().positive().finite().max(1000).optional(),
  excessRatio:z.number().finite().min(1).max(10).default(1.25),
  excessMM:z.number().finite().min(0).max(100).default(1)
}).strict().default({});

export function poseKey(group){
  const poses=group.components.map(c=>[c.ref,c.layer,...[c.x,c.y,c.rotation].map(x=>Math.round(x*1e4))]);
  return boardDigest(poses.sort((a,b)=>a[0].localeCompare(b[0],'en')));
}

// A layout that works with our exact paths may be a poor seed for a
// different routing engine. Diversify before repeatedly perturbing it.
export function tryControl(previous,reason,results){
  return !!previous?.congestion&&reason?.retry===true&&['drc','slot'].includes(reason.type)&&
    results.length>0&&results.every(r=>r.status==='incomplete');
}

export function trigger(review,plan,policy){
  // A placement change cannot fix a missing logical pin or an import error.
  if(review.comparison!=='matched'||review.strictErrors.some(d=>/netlist|import changes/i.test(d.name)))
    return {type:'logical',retry:false};
  const faults=review.strictErrors;
  const slots=(review.copper.slotGaps??[]).filter(v=>v.passGap===false);
  if(faults.length||slots.length||review.copper.opens.length||review.copper.shorts.length){
    if(faults.some(r=>!/clearance|spacing|short|unrouted|connection|copper|distance/i.test(r.name)))
      return {type:'manual',retry:false};
    const targets=[...slots.map(v=>v.net),...review.copper.opens,...review.copper.shorts.flat()];
    for(const d of faults)for(const obj of [d.example?.first,d.example?.second]){
      const net=obj?.suffix?.match(/^\((.+)\):/)?.[1];
      if(net)targets.push(net);
    }
    return {type:slots.length||faults.some(r=>/slot/i.test(r.example?.type))?'slot':'drc',
      retry:true,nets:[...new Set(targets)],faults,slots};
  }
  if(review.persisted?.matched===false||review.geometryIssues?.length)return {type:'audit',retry:false};
  if(review.loops.status==='unresolved'||review.copper.unresolved.length)
    return {type:'unmeasured',retry:false};
  const long=[];
  for(const [i,loop]of review.loops.loops.entries()){
    const local=plan.loops.loops[i];
    if(!local||!['supply','return'].every(k=>['from','to','net'].every(f=>loop[k][f]===local[k][f])))
      throw Object.assign(Error('LOOP_BINDING_CHANGED'),{code:'LOOP_BINDING_CHANGED'});
    const delta=loop.totalMm-local.totalMm;
    if(loop.totalMm>policy.maxLoopMM||
       (delta>policy.excessMM&&loop.totalMm>policy.excessRatio*local.totalMm)){
      const leg=loop.return.lengthMm-local.return.lengthMm>loop.supply.lengthMm-local.supply.lengthMm?'return':'supply';
      long.push({index:i,leg,from:loop[leg].from,to:loop[leg].to,net:loop[leg].net,
        localMm:local.totalMm,actualMm:loop.totalMm,deltaMm:Number(delta.toFixed(5))});
    }
  }
  if(!long.length)return {type:'satisfied',retry:false};
  long.sort((a,b)=>b.deltaMm-a.deltaMm);
  return {type:'loop',retry:true,long,nets:long.map(s=>s.net)};
}

export function variants(profile,reason){
  const grid=profile.step??8;
  const settings=reason.type==='loop'?[[1,true],[1.25,true],[.75,true],[.5,true]]:
    [[1.25,true],[.75,true],[1,true],[1.25,false],[.5,true]];
  const unique=new Set();
  return settings.flatMap(([factor,bidirectional])=>{
    const step=Math.min(30,Math.max(2,Math.round(grid*factor*100)/100));
    const key=step+'/'+bidirectional;
    if(unique.has(key))return [];
    unique.add(key);
    return [{step,bidirectional}];
  });
}

function compare(a,b){
  for(let i=0;i<a.length;i++)if(Math.abs(a[i]-b[i])>.00001)return a[i]-b[i];
  return 0;
}

export function offlineScore(g,reason,previous){
  const worst=g.loops.worstMm??0;
  const target=reason.long?.[0]?.index;
  const changed=g.components.filter(c=>{
    const base=previous.components.find(p=>p.ref===c.ref);
    return base&&(Math.hypot(c.x-base.x,c.y-base.y)>.0001||Math.abs(c.rotation-base.rotation)>.0001);
  });
  const path=target===undefined?undefined:previous.loops.loops[target];
  const adjacent=changed.some(c=>c.pads.some(p=>path?
    [path.supply.to,path.return.from].includes(c.ref+'.'+p.number):
    reason.nets?.includes(p.net)));
  return [g.loops.loops[target]?.totalMm??worst,worst,Number(!adjacent),
    g.loops.transitions??0,g.metrics.vias,g.metrics.lengthMM,changed.length];
}

export function chooseTrial(groups,reason,previous,seen){
  const candidates=groups.filter(g=>g.status==='found'&&g.check?.eligible&&
    g.connectedEdges===g.coverage.demands&&g.check.remaining===0&&g.check.issueCount===0&&
    !g.deferred?.length&&g.loops.status!=='unresolved'&&!seen.has(poseKey(g)));
  return candidates.sort((a,b)=>compare(offlineScore(a,reason,previous),offlineScore(b,reason,previous)))[0];
}

export function pickNative(results,policy,priority='decoupling'){
  const valid=results.filter(v=>v.status==='verified'&&v.comparison==='matched'&&!v.strictErrors.length&&
    v.persisted?.copperObjects>0&&v.persisted.maxDeltaMil<=.00011&&v.diskHash&&
    !v.copper.opens.length&&!v.copper.shorts.length&&!v.copper.unresolved.length&&
    !v.copper.slotGaps?.some(t=>t.passGap!==true)&&v.loops.status!=='unresolved'&&
    (v.loops.status==='not_applicable'?policy.maxLoopMM===undefined:
      Number.isFinite(v.loops.worstMm)&&!(v.loops.worstMm>policy.maxLoopMM)));
  const score=v=>{
    const critical=[v.loops.worstMm??0,v.loops.transitions??0],m=v.metrics;
    if(priority==='vias')return [m.vias,...critical,m.lengthMM];
    if(priority==='length')return [m.lengthMM,...critical,m.vias];
    return [...critical,m.otherVias,m.vias,m.lengthMM];
  };
  return valid.sort((a,b)=>compare(score(a),score(b)))[0]??null;
}

export const compareScores=compare;

// A partial offline path set may identify an interesting placement, never
// usable copper. The native engine must route every net from an empty copy.
export function denseSeed(g){
  const c=g?.coverage;
  return !!(g?.congestion&&g.status==='incomplete'&&c?.status==='complete'&&
    c.demands>=40&&g.connections.length===c.demands&&new Set(g.connections.map(d=>d.id)).size===c.demands&&
    g.connections.every(d=>d.net&&d.from&&d.to)&&!g.deferred?.length&&
    g.check?.issueCount===0&&g.check.remaining>0&&g.check.eligible===false&&
    g.connectedEdges>=c.demands*.75&&g.connectedEdges<c.demands&&
    g.loops?.status==='measured'&&g.loops.loops.length>0);
}

export function placementSeeds(report,trials){
  if(report.preferred||!report.profile.denseFeedback||!report.profile.nativeSpacing||
    report.mechanical?.requiresAssemblyReview||report.identity.edgeContacts?.length||
    report.bindings?.comparison!=='matched'||['issues','aliases','absent','models'].some(k=>report.bindings[k]?.length)||
    ['opens','shorts','unresolved'].some(k=>report.authorCopper[k]?.length))return [];
  const poses=new Set(),picks=[];
  const ranked=trials.groups.filter(denseSeed).sort((a,b)=>a.check.remaining-b.check.remaining||
    b.connectedEdges-a.connectedEdges||a.loops.worstMm-b.loops.worstMm||a.metrics.vias-b.metrics.vias);
  for(const g of ranked){
    const pose=poseKey(g);
    if(poses.has(pose))continue;
    poses.add(pose);
    picks.push({tag:g.tag,pose,digest:boardDigest(g),remaining:g.check.remaining,
      connected:g.connectedEdges,demands:g.coverage.demands,placementOnly:true});
  }
  return picks;
}
