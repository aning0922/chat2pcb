import {busMeasures,busScore} from './bus-paths.mjs';
import {motionCandidates} from './layout-motion.mjs';
import {trialCost,motionScreen} from './return-redesign.mjs';
import {rankReturns,groundRules} from './ground-feedback.mjs';
import {measureBranches} from './loop-length.mjs';
import {auxiliaryMeasures,controllerBranches,controllerLayout} from './controller-design.mjs';
import {placementContext,initialPlacement,qualifyPlacement,modulePlacement} from './placement.mjs';
import {rectangle,boardDigest} from './board-snapshot.mjs';
import {bypassGrid,fixedRequest,fixedBoardTrial} from './route-feedback.mjs';
export {trialDemands} from './route-feedback.mjs';
import {simulatePlacement} from './board-solve.mjs';

export function proposedSnapshot(ctx,candidate){
  if(candidate.status!=='candidate'||ctx.inputDigest!==candidate.inputDigest)throw Error('INVALID_PLACEMENT_INPUT');
  const verified=qualifyPlacement(ctx,candidate.layout.components,candidate.source);
  if(verified.status!=='candidate'||verified.fingerprint!==candidate.fingerprint)throw Error('STALE_PLACEMENT');
  const {fingerprint,...data}=ctx.snapshot;
  const {x,y,width,height}=ctx.layout.board;
  const outline=rectangle(['R',x,y,width,height,0,0]);
  const components=data.components.map(c=>{
    const p=verified.parts.find(a=>a.uniqueId===c.key);
    return {...c,x:p.x,y:p.y,rotation:p.rotation,locked:p.fixed,bbox:p.bounds,terminals:p.terminals};
  });
  const trial={...data,outline,components,issues:[],sourceFingerprint:fingerprint,
    constraintFingerprint:ctx.inputDigest,proposed:true,writable:false};
  return {...trial,fingerprint:boardDigest(trial)};
}

function proposal(ctx,sim,source){
  if(sim.components.length!==ctx.byId.size)return {status:'blocked',code:'SIMULATED_COUNT_CHANGED',source};
  const poses=[];
  for(const p of sim.components){
    const c=ctx.snapshot.components.find(x=>x.instanceId===p.primitiveId);
    if(!c||c.ref!==p.designator||c.layer!==p.layer||![p.x,p.y,p.rotation].every(Number.isFinite))
      return {status:'blocked',code:'SIMULATED_IDENTITY_CHANGED',source};
    const rotation=(p.rotation%360+360)%360;
    const locked=ctx.fixed.get(c.key);
    // simulate serializes unchanged coordinates to 0.0001 mil. Restore
    // exact lock coordinates only when all the reported data agrees.
    if(locked&&p.moved===false&&rotation===locked.rotation&&
      Math.abs(p.x-locked.x)<.000051&&Math.abs(p.y-locked.y)<.000051){
      poses.push(locked);
      continue;
    }
    poses.push({uniqueId:c.key,x:p.x,y:p.y,rotation,layer:c.layer,fixed:ctx.fixed.has(c.key),group:c.key});
  }
  return {...qualifyPlacement(ctx,poses,source),upstreamIssues:sim.issues};
}

function connectionLength(parts){
  const points=parts.flatMap(c=>c.terminals).filter(p=>p.net);
  let sum=0;
  for(const net of new Set(points.map(p=>p.net))){
    const ps=points.filter(p=>p.net===net),xs=ps.map(p=>p.x),ys=ps.map(p=>p.y);
    sum+=Math.max(...xs)-Math.min(...xs)+Math.max(...ys)-Math.min(...ys);
  }
  return sum;
}

export async function placementPreview(snapshot,options,{engine,signal,keepPoses=false,preferred,profile}={}){
  const ctx=placementContext(snapshot,options);
  if(ctx.status!=='ok')return ctx;
  const proposed=[],rejected=[],seen=new Set();
  const consider=candidate=>{
    if(candidate.status!=='candidate'){rejected.push(candidate);return;}
    const key=boardDigest(candidate.parts.map(p=>[p.uniqueId,p.x,p.y,p.rotation,p.layer]).sort());
    if(seen.has(key))return;
    seen.add(key);
    proposed.push(candidate);
  };
  if(!profile?.wet?.mechanics){
  if(snapshot.outline)consider(qualifyPlacement(ctx,snapshot.components.map(c=>({
    uniqueId:c.key,x:c.x,y:c.y,rotation:(c.rotation%360+360)%360,layer:c.layer,fixed:ctx.fixed.has(c.key),group:c.key})),'original'));
  for(const variant of [0,-1,1])consider(initialPlacement(ctx,variant));
  consider(initialPlacement(ctx,0,'area'));
  const local=proposed.find(c=>c.source==='local');
  if(engine&&local&&snapshot.roles.supplies.length){
    for(const spread of [false,true]){
      signal?.throwIfAborted();
      const source=spread?'spread':'satellites';
      try{
        const sim=await simulatePlacement(proposedSnapshot(ctx,local),spread,engine,signal);
        consider(proposal(ctx,sim,source));
      }catch(e){signal?.throwIfAborted();rejected.push({source,code:e.code??'SIMULATION_FAILED'});}
    }
  }
  }
  // Give distinct strategies a turn before trying more port offsets.
  const first=[...new Set([preferred,'original','local','area','spread','satellites'])]
    .map(source=>proposed.find(c=>c.source===source)).filter(Boolean);
  const shortlist=[...new Set([...first,...proposed])].slice(0,3);
  const module=profile==='coffeeAux'?controllerLayout():profile?.kind==='busBoard'?profile:null;
  const wet=module?.wet;
  let studies;
  if(wet?.mechanics){
    const valid=motionCandidates(ctx,wet);studies=valid.studies;
    proposed.push(...valid.candidates);shortlist.push(...valid.candidates);
    rejected.push(...valid.rejected);
  }else if(wet){
    shortlist.length=0;
    seen.clear();
    for(const move of wet.directions){
      const size=proposed.length;
      if(wet.power){
        const group=move.group==='source'?['U2','C2','C3']:module.sections.reset?['U1','C1','C4']:['U1','C1'];
        const poses=ctx.snapshot.components.map(c=>{
          // Reuse approved native mil coordinates. Display mm rounding can
          // move a connector outside its exact board edge constraint.
          const prior=wet.power.poses.find(t=>t.uniqueId===c.key);
          if(!prior||prior.layer!==c.layer)throw Error('POWER_POSE_UNBOUND');
          if(move.flip?.includes(c.ref)){
            if(prior.fixed||c.locked||c.terminals.length!==2||!/^R[0-9]+$/.test(c.ref))throw Error('VIA_POSE_UNBOUND');
            return {...prior,rotation:(prior.rotation+180)%360};
          }
          return group.includes(c.ref)?{...prior,x:+(prior.x+move.dx/.0254).toFixed(4),
            y:+(prior.y+move.dy/.0254).toFixed(4)}:prior;
        });
        const candidate=qualifyPlacement(ctx,poses,'modules');
        if(candidate.status==='candidate'){
          if(proposed.some(p=>p.fingerprint===candidate.fingerprint&&p.adjustment?.rail===move.rail&&p.adjustment?.step===move.step))continue;
          proposed.push(candidate);
        }else rejected.push(candidate);
      }else consider(modulePlacement(ctx,module,move.rotation,move.x,move.y));
      if(proposed.length>size){
        const c=proposed.at(-1);
        c.adjustment={...move,origin:wet.base};
        shortlist.push(c);
      }
    }
  }else if(module){
    for(const [angle,shift] of [0,90,180,270].flatMap(angle=>[0,-.14,.14].map(x=>[angle,x]))){
      signal?.throwIfAborted();
      const size=proposed.length;
      consider(modulePlacement(ctx,module,angle,shift));
      if(proposed.length>size)shortlist.push(proposed.at(-1));
    }
  }
  const evaluate=async i=>{
    signal?.throwIfAborted();
    const c=shortlist[i];
    const current=studies?.get(c.fingerprint)??ctx;
    const source=proposedSnapshot(current,c);
    const request=fixedRequest(source,module,c.adjustment);
    c.trial={status:'not_run',demands:request.routing.demands,scope:'full-board'};
    if(engine&&request.routing.demands.length){
      try{shortlist[i]=await compareFeedback(current,c,source,request,{engine,signal,keepPoses:keepPoses||!!wet?.power||!!wet?.mechanics});}
      catch(e){signal?.throwIfAborted();c.trial.status='blocked';c.trial.code=e.code??'SOLVER_FAILED';}
    }
    if(wet)shortlist[i].adjustment=c.adjustment;
    shortlist[i].estimatedHalfPerimeterMil=connectionLength(shortlist[i].parts);
    if(module)assessModulePlacement(shortlist[i],module);
  };
  for(let i=0;i<shortlist.length;i++)await evaluate(i);
  const criticalLength=c=>Object.values(c.trial.metrics?.critical??{}).reduce((sum,d)=>sum+d.length,0);
  const rank=(a,b)=>Number(b.trial.status==='pass')-Number(a.trial.status==='pass')||
    (a.trial.module?.penalty??0)-(b.trial.module?.penalty??0)||
    (a.trial.module?.score??0)-(b.trial.module?.score??0)||
    criticalLength(a)-criticalLength(b)||
    (a.trial.metrics?.newVias??Infinity)-(b.trial.metrics?.newVias??Infinity)||
    (a.trial.metrics?.uniqueLength??Infinity)-(b.trial.metrics?.uniqueLength??Infinity)||
    a.estimatedHalfPerimeterMil-b.estimatedHalfPerimeterMil;
  if(wet?.power){
    for(const c of shortlist){
      const t=c.trial;
      if(t.status==='pass'&&(t.metrics.newVias>(wet.power.viaFocus?wet.power.vias-1:wet.power.vias+2)||t.metrics.uniqueLength*.0254>1.10*wet.power.lengthMm)){
        t.status='screened';t.code='POWER_TRIAL_BUDGET';
      }
    }
  }
  if(wet?.mechanics?.strategy==='joint'){
    const rules=groundRules(snapshot);
    await Promise.all([0,1].map(i=>rankReturns(shortlist.filter((_,k)=>k%2===i),rules,signal)));
  }else if(module)await rankReturns(shortlist,groundRules(snapshot),signal);
  if(wet)for(const c of shortlist){
    if(c.trial.status!=='pass')continue;
    const cost=trialCost(c,wet);
    if(!cost){c.trial.status='incomplete';c.trial.code='FEEDBACK_NO_PATH';continue;}
    const m=c.trial.module;
    m.priorScore=m.score;m.wetCost=cost;m.score=cost.score;
    if(wet.mechanics?.strategy==='joint'){
      motionScreen(c,wet);
    }
  }
  const sideTrials=[];
  if(studies?.size){
    for(let i=shortlist.length-1;i>=0;--i){
      const c=shortlist[i];
      if(!studies.has(c.fingerprint))continue;
      // Comparison only. Not eligible for selection, retries or writeback.
      sideTrials.unshift({...c,selection:'assembly-review',writable:false});
      shortlist.splice(i,1);
    }
  }
  shortlist.sort(rank);
  if(wet?.power||wet?.mechanics){
    // Compare trees at equal coordinates including their actual grid,
    // then retain one binding per placement for the native transfer.
    const best=new Map();
    for(const c of shortlist){
      if(!best.has(c.fingerprint))best.set(c.fingerprint,c);
      else rejected.push({source:c.source,code:c.trial.code??'POWER_TREE_RUNNER_UP',
        adjustment:c.adjustment,status:c.trial.status,score:c.trial.module?.score});
    }
    shortlist.splice(0,shortlist.length,...best.values());
  }
  // A clock gap can change the preferred orientation before any offsets
  // are explored. Retain one close alternative for a bounded second sweep.
  let leaders=module&&!wet?feedbackLeaders(shortlist):[];
  if(module&&!wet&&!leaders.length&&engine&&shortlist.some(c=>bypassGrid(c.trial.demands).protected)){
    // With a constrained bypass the first sweep may yield no complete
    // path lengths. Use an ordinary, fully checked route as a measuring
    // probe only. A probe never enters the transferable candidate list.
    for(const c of shortlist.slice(0,3)){
      signal?.throwIfAborted();
      if(!bypassGrid(c.trial.demands).protected||c.trial.code!=='SEARCH_BUDGET_EXHAUSTED')continue;
      const s=proposedSnapshot(ctx,c),req=fixedRequest(s);
      const base={...c,trial:{status:'not_run',demands:req.routing.demands,scope:'full-board'}};
      const probe=await compareFeedback(ctx,base,s,req,{engine,signal,keepPoses:true});
      if(probe.trial.status!=='pass')continue;
      assessModulePlacement(probe,module);
      if(!probe.trial.module)continue;
      await rankReturns([probe],groundRules(snapshot),signal);
      if(probe.trial.status!=='pass')continue;
      rejected.push({source:c.source,code:'BYPASS_MEASUREMENT_ONLY',fingerprint:c.fingerprint,
        status:'rejected',module:probe.trial.module,check:probe.trial.check});
      leaders=[probe];break;
    }
  }
  if(leaders.length){
    for(const leader of leaders)for(const direction of moduleFeedback(leader,module)){
      signal?.throwIfAborted();
      const size=proposed.length;
      consider(modulePlacement(ctx,module,direction.rotation,direction.x,direction.y));
      if(proposed.length===size)continue;
      const fresh=proposed.at(-1);
      fresh.adjustment={...direction,origin:leader.fingerprint};
      shortlist.push(fresh);
      await evaluate(shortlist.length-1);
    }
    await rankReturns(shortlist,groundRules(snapshot),signal);
    shortlist.sort(rank);
  }
  const candidates=shortlist;
  return {status:candidates.length?'preview':'blocked',sourceSha256:snapshot.sourceSha256,inputDigest:ctx.inputDigest,
    keepouts:ctx.config.keepouts,
    proposed:proposed.length,candidates,rejected,...(sideTrials.length?{sideTrials}:{}),writable:false,units:'mil',
    nextAction:!engine||candidates.some(c=>['ENOENT','EXPLICIT_ENGINE_PATH_REQUIRED','UNVERIFIED_PLACEMENT_ENGINE','ENGINE_VERSION_MISMATCH'].includes(c.trial.code))?
      '仍可检查布局。请配置并核实离线求解器 JLCEDA_PLACEMENT_ENGINE，再以原快照重算。未验证的走线不能写入。':
      '离线试布。请核对机械空间、去回路径及缺失信息。保存重开、严格 DRC 和制造文件还需独立复核。'};
}

// Prioritize a via-bearing connection to the supply rail before moving parts.
// A two-terminal supply capacitor may rotate only if its measured pad group
// remains legal. The original signal endpoints and request stay frozen.
export function reliefTarget(snapshot,request,routes){
  const options=[];
  for(const pair of snapshot.roles.links.filter(x=>x.type==='supplyCapacitor'&&x.intent!=='decouplingCandidate')){
    const part=snapshot.components.find(c=>c.key===pair.key);
    if(!part||part.locked||part.terminals.length!==2)continue;
    const links=request.routing.demands.filter(d=>[d.from,d.to].some(x=>x.startsWith(part.ref+'.')));
    let total=0,feed=null;
    for(const d of links){
      const vias=routes.find(r=>r.demandId===d.id)?.vias?.length??0;
      if(!vias)continue;
      total+=vias;
      const external=snapshot.roles.interfaces.some(port=>{
        const component=snapshot.components.find(c=>c.key===port.key);
        return component&&[d.from,d.to].some(x=>x.startsWith(component.ref+'.'));
      });
      if(external)feed=d;
    }
    if(feed)options.push({key:part.key,ref:part.ref,priority:feed.id,net:feed.net,total});
  }
  return options.sort((a,b)=>b.total-a.total)[0];
}

function measurements(r,request){
  if(!r.candidate)return null;
  const critical={};
  for(const d of request.routing.demands)if(/^supply-|^return-/.test(d.id)){
    const wire=r.candidate.routes.find(t=>t.demandId===d.id);
    let length=0;
    for(const leg of wire.routes)for(let i=1;i<leg.points.length;i++)
      length+=Math.hypot(leg.points[i][0]-leg.points[i-1][0],leg.points[i][1]-leg.points[i-1][1]);
    critical[d.id]={length,vias:wire.vias?.length??0};
  }
  return {...r.candidate.metrics,uniqueLength:r.copper.lengthMil,critical};
}

export function isImprovement(next,prior){
  if(!next)return false;
  if(!prior)return true;
  for(const [id,a] of Object.entries(prior.critical)){
    const b=next.critical[id];
    if(!b||b.vias>a.vias||b.length>a.length+.0001)return false;
  }
  return next.newVias<prior.newVias||next.newVias===prior.newVias&&
    (next.bends<prior.bends&&next.uniqueLength<=prior.uniqueLength+.0001||
     next.bends===prior.bends&&next.uniqueLength<prior.uniqueLength-.01);
}

async function compareFeedback(ctx,initial,snapshot,request,options){
  const history=[];
  let winner,selected;
  const evaluate=async(c,board,operation,priority)=>{
    const r=await fixedBoardTrial(board,request,{...options,priority});
    const metrics=measurements(r,request);
    const attempt={operation,board:board.fingerprint,poseFingerprint:c.fingerprint,priority,
      status:r.status,code:r.code,coverage:r.coverage,metrics,check:r.check,
      trace:r.trace.map(({elapsedMs,...record})=>record)};
    history.push(attempt);
    if(isImprovement(metrics,selected?.metrics)){
      selected=attempt;
      winner={...c,trial:{...initial.trial,status:'pass',metrics,check:r.check,
        routes:r.candidate.routes,semanticSha256:r.candidate.baseSemanticHash,copper:r.copper}};
    }
    return r;
  };
  const baseline=await evaluate(initial,snapshot,'original');
  if(!winner)return {...initial,trial:{...initial.trial,status:'incomplete',code:baseline.code,history}};
  const target=reliefTarget(snapshot,request,baseline.candidate.routes);
  if(target&&!ctx.ports.has(target.key)){
    const original=winner;
    await evaluate(initial,snapshot,'priority',target.priority);
    if(!options.keepPoses){
      const poses=structuredClone(initial.layout.components);
      const part=poses.find(p=>p.uniqueId===target.key);
      part.rotation=(part.rotation+180)%360;
      const rotated=qualifyPlacement(ctx,poses,initial.source);
      if(rotated.status==='candidate'){
        rotated.upstreamIssues=initial.upstreamIssues;
        await evaluate(rotated,proposedSnapshot(ctx,rotated),'rotate');
      }else history.push({operation:'rotate',status:'rejected',issues:rotated.issues});
    }
    winner.trial.target=target;
    if(winner!==original)winner.before={parts:original.parts,trial:{routes:original.trial.routes,metrics:original.trial.metrics}};
  }
  winner.trial.selection=selected.operation;
  winner.trial.history=history;
  return winner;
}

export function assessModulePlacement(c,profile=controllerLayout()){
  const t=c.trial;
  if(t.status!=='pass')return;
  const bus=profile.kind==='busBoard';
  const {forward,back,taps}=bus?profile:controllerBranches();
  const {lines,holes}=t.copper;
  const paths=measureBranches({
    components:c.parts.map(p=>({ref:p.ref,pads:p.terminals})),
    lines:lines.map(l=>[l.net,l.layer,l.startX,l.startY,l.endX,l.endY]),
    vias:holes.map(v=>[v.net,v.x,v.y])
  },[...forward,...back,...taps]);
  if(paths.status!=='measured'){
    t.status='incomplete';t.code='CONTROLLER_BRANCH_UNPROVEN';return;
  }
  const m=bus?busMeasures(profile,paths.paths):auxiliaryMeasures(paths.paths),angle=c.parts.find(p=>p.ref==='U1').rotation;
  if(bus){t.module={angle,...busScore(m,t.metrics),paths:m};return;}
  // Favour zero transitions on sensitive short links. The remaining
  // coefficients rank alternatives, they are not electrical limits.
  const penalty=m.bypass.vias+m.gate.vias+m.adc.vias;
  const score=t.metrics.uniqueLength*.0254+7*t.metrics.newVias+8*m.bypass.lengthMm+
    4*(m.adc.lengthMm+m.gate.lengthMm)+1.5*m.adcGround.lengthMm+
    .5*(m.entry.lengthMm+m.feed.lengthMm+m.driver.lengthMm+m.sensor.lengthMm)+
    3*(m.entry.vias+m.feed.vias+m.sensor.vias+m.gateOff.vias);
  t.module={angle,penalty,score:+score.toFixed(4),paths:m};
}

export function feedbackLeaders(ordered){
  const [leader]=ordered,m=leader?.trial.module;
  if(!m||leader.trial.status!=='pass')return [];
  const other=m.ground?.spiGaps&&ordered.find(c=>{
    const t=c.trial.module;
    return c.trial.status==='pass'&&t&&t.angle!==m.angle&&t.penalty===m.penalty&&t.score<=1.08*m.score;
  });
  return other?[leader,other]:[leader];
}

export function moduleFeedback(candidate,profile=controllerLayout()){
  const b=candidate.board;
  const get=ref=>candidate.parts.find(p=>p.ref===ref);
  const core=get(profile.core),paths=candidate.trial.module.paths;
  const cost=p=>p.lengthMm+6*p.vias;
  const dirs=profile.directions??[['feed','J1'],['sensor','J3'],['driver','J4'],['serial','J2'],['program','J6']];
  const weight=([key,port])=>{
    const g=candidate.trial.module.ground?.paths.find(r=>r.start.startsWith(port+'.'));
    return cost(paths[key])+(g?.proven ? .4*g.projectedMm+g.transitions:0);
  };
  const high=dirs.slice()
    .sort((a,b)=>weight(b)-weight(a)).slice(0,3);
  return high.flatMap(([reason,port])=>[.12,.24].map(fraction=>{
    const at=get(port);
    const x=(core.x+(at.x-core.x)*fraction-b.x)/b.width-.5;
    const y=(core.y+(at.y-core.y)*fraction-b.y)/b.height+.5;
    return {reason,port,fraction,x,y,rotation:core.rotation};
  }));
}
