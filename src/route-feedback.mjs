import {boardDigest} from './board-snapshot.mjs';
import {solveAndCheck,checkOfflineCandidate} from './board-solve.mjs';
import {routeCongestion,trimVias} from './congestion.mjs';
import {routeSequential} from './joint-grid.mjs';
import {inspectJointCopper} from './joint-copper.mjs';

function points(snapshot){
  return snapshot.components.flatMap(c=>c.terminals.filter(p=>p.net).map(p=>({
    ...p,ref:c.ref,label:c.ref+'.'+p.number})));
}

function partition(pads){
  const owner=new Map(pads.map(p=>[p.label,p.label]));
  const join=(a,b)=>{
    const src=owner.get(a),dst=owner.get(b);
    if(src===dst)return false;
    for(const [key,v] of owner)if(v===dst)owner.set(key,src);
    return true;
  };
  return {owner,join};
}

export function demandCoverage(snapshot,demands){
  const pads=points(snapshot), byName=new Map(pads.map(p=>[p.label,p]));
  const errors=[],seen=new Set(),edges=new Set(),{owner,join}=partition(pads);
  if(byName.size!==pads.length)errors.push({code:'AMBIGUOUS_PAD_LABEL'});
  for(const d of demands){
    const a=byName.get(d.from),b=byName.get(d.to),edge=JSON.stringify([d.from,d.to].sort());
    if(!d.id||seen.has(d.id)||edges.has(edge)||d.from===d.to)errors.push({code:'DUPLICATE_DEMAND',id:d.id});
    else if(!a||!b||!d.net||a.net!==d.net||b.net!==d.net)errors.push({code:'UNBOUND_ENDPOINT',id:d.id});
    else if(!Number.isFinite(d.width)||d.width<snapshot.projectedRules.trackWidthMinMil||
      !Number.isInteger(d.maxVias)||d.maxVias<0||d.maxVias>2||!d.layers?.length||d.layers.some(x=>![1,2].includes(x)))
      errors.push({code:'DEMAND_RULE_INVALID',id:d.id});
    else join(d.from,d.to);
    seen.add(d.id);edges.add(edge);
  }
  const nets=[...new Set(pads.map(p=>p.net))].sort();
  for(const net of nets){
    const labels=pads.filter(p=>p.net===net).map(p=>p.label);
    if(new Set(labels.map(id=>owner.get(id))).size>1)errors.push({code:'NET_DEMAND_GAP',net,labels});
  }
  for(const pair of snapshot.roles.links.filter(x=>x.intent==='decouplingCandidate')){
    for(const [a,b] of [[pair.chipSupply,pair.supplyPad],[pair.returnPad,pair.chipReturn]]){
      const ids=[a,b].map(id=>pads.find(p=>p.padId===id)?.label);
      if(!edges.has(JSON.stringify(ids.sort())))errors.push({code:'SUPPLY_PAIR_MISSING',ids});
    }
  }
  return {status:errors.length?'incomplete':'complete',errors,pads:pads.length,nets:nets.length,
    demands:demands.length,minimumEdges:pads.length-nets.length};
}

// Named supply and return links are reserved before completing each remaining
// tree. Do not filter out connections internal to a proposed motion group.
export function trialDemands(snapshot){
  const points=snapshot.components.flatMap(c=>c.terminals.map(p=>({...p,label:c.ref+'.'+p.number})));
  const links=[];
  const link=(id,a,b)=>{
    if(!a?.net||a.net!==b?.net)throw Error('UNVERIFIED_TRIAL_NET');
    links.push({id,net:a.net,from:a.label,to:b.label,width:snapshot.projectedRules.trackWidthMil,layers:[1,2],maxVias:2});
  };
  const decoupling=snapshot.roles.links.filter(p=>p.intent==='decouplingCandidate');
  for(const [i,pair] of decoupling.entries()){
    const pick=id=>points.find(p=>p.padId===id);
    link('supply-'+i,pick(pair.chipSupply),pick(pair.supplyPad));
    link('return-'+i,pick(pair.returnPad),pick(pair.chipReturn));
  }
  // Initial screening of passive signal chains uses a spanning tree on each
  // net. Pairs with named chip returns above never use a nearest ground pad.
  if(!decoupling.length&&!snapshot.roles.supplies.length){
    for(const net of snapshot.nets){
      const rest=points.filter(p=>p.net===net);
      if(!rest.length)continue;
      const tree=[rest.shift()];
      while(rest.length){
        let best=null;
        for(const a of tree)for(const b of rest){
          const d=Math.hypot(b.x-a.x,b.y-a.y);
          if(!best||best.d>d)best={d,a,b};
        }
        link('link-'+links.length,best.a,best.b);
        tree.push(rest.splice(rest.indexOf(best.b),1)[0]);
      }
    }
  }
  return links;
}

export function completeDemands(snapshot){
  const pads=points(snapshot),{join}=partition(pads),demands=trialDemands(snapshot);
  for(const d of demands)join(d.from,d.to);
  const edges=[];
  for(let i=0;i<pads.length;i++)for(let j=i+1;j<pads.length;j++){
    const a=pads[i],b=pads[j];
    if(a.net===b.net)edges.push({a,b,length:Math.hypot(a.x-b.x,a.y-b.y)});
  }
  for(const {a,b} of edges.sort((u,v)=>u.length-v.length)){
    if(join(a.label,b.label))demands.push({id:'net-'+demands.length,net:a.net,from:a.label,to:b.label,
      width:snapshot.projectedRules.trackWidthMil,layers:[1,2],maxVias:2});
  }
  return demands;
}

// Reserve a real, named storage-to-bypass edge before filling in a
// shortest spanning tree. Keep all original local decoupling pairs.
export function supplyDemands(snapshot,profile,move){
  const tree=completeDemands(snapshot);
  if(profile?.composed){
    // On a tight row an intervening signal can push the short bypass
    // through two vias. Reserve both local legs before solving the rest.
    const pairs=snapshot.roles.links.filter(p=>p.intent==='decouplingCandidate');
    for(const [i,pair] of pairs.entries())if(interleavedBypass(snapshot,pair)){
      for(const d of tree)if(d.id==='supply-'+i||d.id==='return-'+i)d.maxVias=0;
    }
  }
  if(!move?.rail)return tree;
  const wet=profile?.wet;
  if(!wet?.power||!wet.directions.some(t=>t.rail&&boardDigest({...t,origin:wet.base})===boardDigest(move)))
    throw Error('POWER_MOVE_UNBOUND');
  const pads=points(snapshot),{join}=partition(pads);
  const anchor=profile.sections.feed.flatMap(([from,to],i)=>{
    const net=i?'GND':'VDD';
    if(move.rail!==net&&move.rail!=='both')return [];
    if(!pads.some(p=>p.net===net&&p.label===from)||!pads.some(p=>p.net===net&&p.label===to))throw Error('POWER_PIN_CHANGED');
    return [{id:(i?'return':'supply')+'-anchor-'+i,net,from,to,width:snapshot.projectedRules.trackWidthMil,layers:[1,2],maxVias:2}];
  });
  if(!anchor.length)throw Error('POWER_MOVE_UNBOUND');
  const keep=d=>!d.id.startsWith('net-');
  const demands=[...tree.filter(keep),...anchor,...tree.filter(d=>!keep(d))].filter(d=>join(d.from,d.to));
  if(demandCoverage(snapshot,demands).status!=='complete')throw Error('POWER_TREE_INCOMPLETE');
  return demands;
}

export function interleavedBypass(snapshot,pair){
  const owner=snapshot.components.find(c=>c.key===pair.owner),cap=snapshot.components.find(c=>c.key===pair.key);
  if(!owner||!cap)return false;
  const a=owner.terminals.find(p=>p.padId===pair.chipSupply),b=owner.terminals.find(p=>p.padId===pair.chipReturn);
  if(!a||!b||![1,2].includes(a.layer)||a.layer!==b.layer||cap.terminals.some(t=>t.layer!==a.layer))return false;
  const span=Math.hypot(a.x-b.x,a.y-b.y);
  return span>0&&span*.0254<=1.6&&owner.terminals.some(p=>p.layer===a.layer&&p.net&&p.net!==a.net&&p.net!==b.net&&
    Math.hypot(a.x-p.x,a.y-p.y)+Math.hypot(b.x-p.x,b.y-p.y)<=span+.01);
}

// The via restriction is part of the verified demand set, so the same
// search budget and nominal pitch survive a native coordinate readback.
export function bypassGrid(demands){
  return demands.some(d=>/^supply-\d+$/.test(d.id)&&d.maxVias===0)
    ?{protected:true,step:11,maxStates:76000}:{protected:false,step:10,maxStates:35000};
}
export function fixedRequest(snapshot,profile,move){
  const demands=supplyDemands(snapshot,profile,move),grid=bypassGrid(demands);
  return {schemaVersion:1,units:'mil',maxStates:250000,maxCandidates:1,
    layout:{fixedRefs:snapshot.components.map(c=>c.ref),groups:[],minGap:0,maxStates:10,maxCandidates:1},
    routing:{demands,step:move?.rail?move.step:grid.step,maxDetour:180,maxStates:grid.maxStates}};
}

export const trialIdentity=(snapshot,request)=>boardDigest({source:snapshot.fingerprint,request});

export function metrics(routes){
  let newVias=0,routeLength=0,bends=0;
  for(const c of routes){
    newVias+=c.vias?.length??0;
    for(const {points} of c.routes){
      let distance=0;
      for(let i=1;i<points.length;i++)
        distance+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]);
      routeLength+=distance;
      bends+=points.length-2;
    }
  }
  return {movedGroups:0,totalDistance:0,rotations:0,routeLength,newVias,bends};
}

// Generate a proposal from the exact board projected by the official adapter.
// Never mutate the solve report or turn an exhausted attempt into a pass.
export async function fixedBoardTrial(snapshot,request,{engine,signal,priority}={}){
  const coverage=demandCoverage(snapshot,request.routing.demands);
  const trace=[];
  const result={coverage,trace,identity:trialIdentity(snapshot,request),status:'incomplete',writable:false};
  if(coverage.status!=='complete')return {...result,code:'INCOMPLETE_DEMAND_GRAPH'};
  if(request.layout.groups.length||snapshot.components.some(c=>!request.layout.fixedRefs?.includes(c.ref)))
    return {...result,code:'FIXED_PROJECTION_REQUIRED'};
  signal?.throwIfAborted();
  const start=Date.now();
  const run=await solveAndCheck(snapshot,request,engine,signal);
  const report=run.report;
  trace.push({algorithm:'upstream',states:report.states,status:report.status,reason:report.reason,
    exhausted:report.exhausted??false,elapsedMs:Date.now()-start});
  const verify=(c,check)=>{
    if(!check||!routeWitness(snapshot,request,c))return null;
    const copper=inspectJointCopper(snapshot,c.routes);
    if(copper.status!=='matched'){
      trace.push({algorithm:'native-rule-preflight',issues:copper.issues});
      return null;
    }
    return {...result,status:'verified',candidate:c,check,copper};
  };
  for(const c of report.candidates??[]){
    const verified=verify(c,run.checks.find(k=>k.candidateId===c.id));
    if(verified)return verified;
  }
  const board=report.layout?.candidates?.[0]?.board;
  if(!board||!report.requestHash||board.semanticHash!==run.semanticSha256||
    board.stackup?.copper?.length!==2||board.regions?.length||board.tracks?.length||board.vias?.length||
    board.components.some(c=>c.pads.some(p=>!Number.isFinite(p.width)||!Number.isFinite(p.height)||
      !['rect','roundrect','oval','circle'].includes(p.shape)||Math.abs((p.rotation??0)%90)>1e-6))||
    request.routing.demands.length>100)
    return {...result,code:'NO_ELIGIBLE_GRID_PROJECTION'};
  let order=request.routing.demands.slice();
  if(priority){
    const promote=order.find(d=>d.id===priority);
    if(!promote)throw Error('UNKNOWN_ROUTE_PRIORITY');
    order=order.filter(d=>d!==promote);
    const first=order.findIndex(x=>!/^supply-|^return-/.test(x.id));
    order.splice(first<0?order.length:first,0,promote);
  }
  let remaining=Math.min(request.maxStates-1,request.routing.maxStates);
  // Keep the verified control as a fallback. Reuse of plated transitions
  // across demands is reserved for the independently audited CAM workflow.
  const improve=async verified=>{
    const first=verified.candidate;
    if(remaining<=0||!first.metrics.newVias)return verified;
    const trim=trimVias(board,request,{status:'found',routes:first.routes},
      {remaining,signal,share:false,preserveCritical:true});
    remaining-=trim.states;
    const log={algorithm:'local-via-trim',states:trim.states,parent:first.id,changes:trim.changes,accepted:false};
    trace.push(log);
    if(!trim.changes.length)return verified;
    const candidate={...first,id:first.id+'-trim',routes:trim.routes,metrics:metrics(trim.routes)};
    if(candidate.metrics.newVias>=first.metrics.newVias||candidate.metrics.routeLength>first.metrics.routeLength*1.03)
      return verified;
    let check;
    try{check=await checkOfflineCandidate(snapshot,request,candidate,engine,signal);}
    catch(error){
      signal?.throwIfAborted();
      if(error.code!=='INDEPENDENT_CHECK_FAILED')throw error;
      log.reason=error.code;
      return verified;
    }
    const ok=verify(candidate,check);
    if(!ok||ok.copper.lengthMil>verified.copper.lengthMil*1.03)return verified;
    log.accepted=true;
    return ok;
  };
  const tried=new Set();
  for(let i=0;i<3&&remaining>0;i++){
    signal?.throwIfAborted();
    const ids=order.map(d=>d.id);
    if(tried.has(JSON.stringify(ids)))break;
    tried.add(JSON.stringify(ids));
    const began=Date.now();
    const trial=routeSequential(board,request,order,{remaining,viaStates:i?20000:4800,signal});
    remaining-=trial.states;
    const log={algorithm:'local-grid',order:ids,elapsedMs:Date.now()-began,states:trial.states,
      completed:trial.routes.length,failed:trial.failed,attempts:trial.trace};
    trace.push(log);
    if(trial.status==='found'){
      const c={id:'local-grid-'+(i+1),baseSemanticHash:run.semanticSha256,requestHash:report.requestHash,
        board,routes:trial.routes,metrics:metrics(trial.routes)};
      const check=await checkOfflineCandidate(snapshot,request,c,engine,signal);
      const verified=verify(c,check);
      if(verified)return improve(verified);
      break;
    }
    // Spend only the unconsumed local budget on bottlenecks. An upstream
    // failure alone never authorizes this candidate or any native write.
    if(!i&&remaining>0&&order.length>1){
      const begin=Date.now();
      const rescue=routeCongestion(board,request,order,{remaining,signal});
      remaining-=rescue.states;
      trace.push({algorithm:'local-congestion',order:rescue.order,elapsedMs:Date.now()-begin,
        states:rescue.states,initial:rescue.initial,completed:rescue.routes.length,missing:rescue.missing,
        repairs:rescue.repairs,attempts:rescue.trace});
      if(rescue.status==='found'){
        const c={id:'local-congestion',baseSemanticHash:run.semanticSha256,requestHash:report.requestHash,
          board,routes:rescue.routes,metrics:metrics(rescue.routes)};
        const check=await checkOfflineCandidate(snapshot,request,c,engine,signal);
        const verified=verify(c,check);
        if(verified)return improve(verified);
      }
    }
    const blocked=order.find(d=>d.id===trial.failed);
    const hits=new Set(trial.trace.at(-1)?.blockers?.map(([id])=>id));
    const at=order.findIndex(d=>hits.has(d.id)&&!/^supply-|^return-/.test(d.id));
    if(at<0||!blocked||at>=trial.routes.length)break;
    log.priorityChange={id:blocked.id,before:order[at].id};
    order=order.filter(d=>d!==blocked);
    order.splice(at,0,blocked);
  }
  return {...result,code:remaining<=0?'SEARCH_BUDGET_EXHAUSTED':'NO_VERIFIED_JOINT_RESULT'};
}

function score(c){
  const m=c.metrics;
  return [m.newVias,m.bends,m.routeLength,m.totalDistance];
}

function compare(a,b){
  const x=score(a),y=score(b);
  for(let i=0;i<x.length;i++)if(Math.abs(x[i]-y[i])>1e-6)return x[i]-y[i];
  return 0;
}

export function routeWitness(snapshot,request,candidate){
  const current=new Map(candidate.board.components.map(c=>[c.ref,c]));
  const actual=new Map();
  const same=(a,b)=>a?.length===2&&b?.length===2&&Math.hypot(a[0]-b[0],a[1]-b[1])<.0001;
  if(current.size!==snapshot.components.length)return false;
  for(const c of snapshot.components){
    const v=current.get(c.ref);
    if(!v||v.side!==c.layer||v.pads.length!==c.terminals.length)return false;
    const dx=v.anchor[0]-c.x,dy=v.anchor[1]-c.y;
    if((c.locked||request.layout.fixedRefs?.includes(c.ref))&&Math.hypot(dx,dy)>.0001)return false;
    for(const p of c.terminals){
      const t=v.pads.find(x=>x.padNumber===p.number);
      if(!t||t.net!==p.net||!same(t.center,[p.x+dx,p.y+dy]))return false;
      actual.set(c.ref+'.'+p.number,t.center);
    }
  }
  if(candidate.routes.length!==request.routing.demands.length)return false;
  return request.routing.demands.every(d=>{
    const r=candidate.routes.find(x=>x.demandId===d.id);
    if(!r?.routes?.length||(r.vias?.length??0)>d.maxVias)return false;
    let last=actual.get(d.from);
    for(const route of r.routes){
      if(route.net!==d.net||route.width!==d.width||!d.layers.includes(route.layer)||!same(last,route.points[0]))return false;
      last=route.points.at(-1);
    }
    return same(last,actual.get(d.to));
  });
}

// Probe with tighter detours strictly for discovery. Compare only candidates
// reconstructed under the same original electrical constraints and budget.
export async function feedbackTrial(snapshot,request,{engine,signal}={}){
  const coverage=demandCoverage(snapshot,request.routing.demands);
  const stages=[];
  const result={coverage,stages,writable:false,selected:null,source:snapshot.fingerprint};
  if(coverage.status!=='complete')return {...result,status:'incomplete',code:'INCOMPLETE_DEMAND_GRAPH'};
  const movable=request.layout.groups;
  const fixed=new Set(snapshot.components.filter(c=>c.locked).map(c=>c.ref));
  for(const ref of request.layout.fixedRefs??[])fixed.add(ref);
  if(movable.some(g=>g.refs.some(r=>fixed.has(r))))return {...result,status:'blocked',code:'GROUP_CONTAINS_LOCKED_PART'};
  if(movable.length>1||movable.some(g=>g.allowedRotationDeltas?.length||!g.translationSearch))
    return {...result,status:'unsupported',code:'ONE_TRANSLATION_GROUP_REQUIRED'};
  const evaluate=async(stage,q)=>{
    signal?.throwIfAborted();
    const t=Date.now();
    const {report,checks}=await solveAndCheck(snapshot,q,engine,signal);
    const valid=(report.candidates??[]).filter(c=>checks.some(k=>k.candidateId===c.id)&&routeWitness(snapshot,q,c));
    stages.push({stage,elapsedMs:Date.now()-t,identity:trialIdentity(snapshot,q),request:structuredClone(q),checks,
      status:report.status,states:report.states,exhausted:report.exhausted??false,
      attempts:report.attempts,candidates:valid,discarded:(report.candidates?.length??0)-valid.length});
    return valid;
  };
  const original=await evaluate('original',request);
  let candidates=original;
  if(movable.length===1&&request.routing.maxDetour>0&&original.length&&
    !original.some(c=>c.moves?.length)&&original.some(c=>c.metrics.bends>0||c.metrics.newVias>0)){
    const tighter=structuredClone(request);
    tighter.routing.maxDetour=0;
    const discovered=await evaluate('tight-probe',tighter);
    const offsets=[{x:0,y:0}];
    for(const c of discovered){
      const move=c.moves?.find(m=>m.group===movable[0].id);
      if(move&&!move.rotationDelta&&!offsets.some(p=>p.x===move.dx&&p.y===move.dy))offsets.push({x:move.dx,y:move.dy});
    }
    if(offsets.length>1){
      const restored=structuredClone(request),g=restored.layout.groups[0];
      delete g.translationSearch;
      g.offsets=offsets;
      const rechecked=await evaluate('same-budget',restored);
      if(rechecked.some(c=>!c.moves?.length))candidates=rechecked;
    }
  }
  if(!candidates.length)return {...result,status:'incomplete',code:stages.some(s=>s.exhausted)?'SEARCH_BUDGET_EXHAUSTED':'NO_VERIFIED_JOINT_RESULT'};
  const best=candidates.slice().sort(compare)[0];
  return {...result,status:'compared',selected:{id:best.id,requestHash:best.requestHash,moves:best.moves??[],metrics:best.metrics}};
}
