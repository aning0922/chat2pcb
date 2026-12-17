import {checkMotionTransfer} from './layout-motion.mjs';
import {boardDigest,rectangle} from './board-snapshot.mjs';
import {bypassGrid,fixedBoardTrial,supplyDemands,demandCoverage,routeWitness,metrics,trialIdentity} from './route-feedback.mjs';
import {solveAndCheck,checkOfflineCandidate} from './board-solve.mjs';
import {inspectJointCopper} from './joint-copper.mjs';
import {optimizeConnections,inspectBatch} from './same-net.mjs';
import {placementContext,qualifyPlacement} from './placement.mjs';
import {proposedSnapshot,assessModulePlacement} from './placement-preview.mjs';
import {supportCandidates} from './reference-support.mjs';
import {fitShortJogs,sharedFanouts} from './shared-fanout.mjs';
import {trialCost} from './return-redesign.mjs';
import {rankReturns,groundRules} from './ground-feedback.mjs';
import {configureRules} from './rules.mjs';
import {equivalentAngle} from './angles.mjs';
import {readFile,stat} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {z} from 'zod/v3';
import {connectionPrimitives} from './pcb-connections.mjs';
import {criticalRuns} from './pcb-validation.mjs';
import {checkPlannedCopper} from './repair-geometry.mjs';

const fail=code=>{throw Object.assign(Error(code),{code,status:'needs_input'});};
const same=(a,b)=>boardDigest(a)===boardDigest(b);

// Express the observed active matrix in the existing configuration API. The
// caller must reject any proposal that would actually change a project rule.
export function unchangedRules(nativeRules){
  const s=nativeRules.config?.Spacing?.['Safe Spacing']?.copperThickness1oz;
  const data=s?.tables?.['1']?.content;
  const t=nativeRules.config?.Physics?.Track?.copperThickness1oz?.form?.data?.['1'];
  const v=nativeRules.config?.Physics?.['Via Size']?.viaSize?.form;
  if(!data||!t||!v)fail('MISSING_RULE_TABLE');
  const clearanceOverrides=[];
  const copper=['Track','SMD Pad','TH Pad','SMD Test Point','TH Test Point','Via','Fill Region/Teardrop','Copper/Plane Zone'];
  for(const [i,values] of data.entries())for(const [j,minimum] of values.entries()){
    const objects=[s.row[i],s.column[j]];
    if(objects.some(x=>copper.includes(x))&&objects.every(x=>copper.includes(x)||x==='Board Outline'))
      clearanceOverrides.push({objects,minimum});
  }
  const input={unit:'mm',copperClearance:data[0][0],boardClearance:data[s.row.indexOf('Board Outline')][0],
    track:{minimum:t.minValue,default:t.defaultValue,maximum:t.maxValue},
    via:{diameter:v.viaOuterdiameterDefault,hole:v.viaInnerdiameterDefault},clearanceOverrides,
    manufacturingReference:'Preserve the exact active native rule configuration of the qualified source.'};
  const plan=configureRules(nativeRules,input);
  if(plan.status!=='ok'||!same(plan.after,nativeRules))fail('RULE_CHANGE_FORBIDDEN');
  return input;
}

// Rederive geometry before any write. The selected variant may have rotated
// since the initial trial, but must retain its original set of connections.
export function qualifyTransfer(snapshot,options,report,pick,sourceSha256,profile){
  if(!/^[a-f0-9]{64}$/.test(sourceSha256)||snapshot.sourceSha256!==sourceSha256||report.sourceSha256!==sourceSha256||
    report.status!=='preview'||pick?.status!=='candidate'||pick.trial?.status!=='pass'||pick.trial.check?.status!=='pass'||
    pick.inputDigest!==report.inputDigest||report.candidates.filter(c=>same(c,pick)).length!==1)fail('STALE_SOURCE_OR_CANDIDATE');
  const ctx=placementContext(snapshot,options);
  if(ctx.status!=='ok'||ctx.inputDigest!==report.inputDigest)fail('STALE_SOURCE_OR_CONSTRAINTS');
  checkMotionTransfer(ctx,profile?.wet,pick);
  const fresh=qualifyPlacement(ctx,pick.layout.components,pick.source);
  if(fresh.status!=='candidate'||fresh.fingerprint!==pick.fingerprint||
    !same(fresh.layout,pick.layout)||!same(fresh.parts,pick.parts))fail('PLACEMENT_CHANGED');
  const current=proposedSnapshot(ctx,fresh);
  const selected=pick.trial.history.filter(x=>x.operation===pick.trial.selection);
  if(selected.length!==1||selected[0].status!=='verified'||selected[0].board!==current.fingerprint||
    selected[0].poseFingerprint!==fresh.fingerprint||!same(selected[0].check,pick.trial.check))fail('TRIAL_MISMATCH');
  let original=current;
  if(pick.trial.selection==='rotate'){
    const poses=fresh.layout.components.map(p=>{
      const part=pick.before?.parts.find(b=>b.uniqueId===p.uniqueId);
      if(!part)fail('ORIGINAL_POSE_MISSING');
      return {...p,rotation:part.rotation};
    });
    original=proposedSnapshot(ctx,qualifyPlacement(ctx,poses,pick.source));
  }
  if(original.fingerprint!==pick.trial.history[0].board||!same(supplyDemands(original,profile,pick.adjustment),pick.trial.demands))
    fail('DEMANDS_CHANGED');
  return fresh;
}

export function rebindPlacedBoard(snapshot,report,pick,readback,sourceSha256,options,profile){
  qualifyTransfer(snapshot,options,report,pick,sourceSha256,profile);
  const {fingerprint,...raw}=snapshot;
  const {native,document}=readback;
  if(readback.status!=='ok'||readback.fullPreservation?.status!=='matched'||readback.comparison?.status!=='matched'||
    document?.status!=='ok'||!document.projectUuid||!document.documentUuid||document.truncated!==false||
    native?.status!=='ok'||native.layers!==2||
    !same(snapshot.rules,native.ruleConfiguration)||native.objects.length!==1)fail('NATIVE_PLACEMENT_NOT_VERIFIED');
  const p=native.objects[0];
  const outline=p.kind==='Polyline'&&p.layer===11&&rectangle(p.polygon);
  if(!outline||snapshot.components.length!==document.components.length)fail('TRANSFER_SCOPE_CHANGED');
  const b=pick.layout.board;
  if(pick.layout.unit!=='mil'||!['x','y','width','height'].every((k,i)=>Math.abs(b[k]-p.polygon[i+1])<=.00011))
    fail('OUTLINE_CHANGED');
  let maxPadErrorMil=0;
  const components=snapshot.components.map(c=>{
    const a=document.components.find(x=>x.uniqueId===c.key&&x.id===c.instanceId);
    const pose=pick.layout.components.find(x=>x.uniqueId===c.key);
    const expected=pick.parts.find(x=>x.uniqueId===c.key);
    if(!a||!pose||!expected||![a.x,a.y].every(Number.isFinite)||a.designator!==c.ref||a.footprint?.uuid!==c.footprint.uuid||a.layer!==pose.layer||
      a.primitiveLock!==pose.fixed||Math.abs(pose.x-a.x)>.00011||Math.abs(pose.y-a.y)>.00011||
      !equivalentAngle(a.rotation,pose.rotation)||a.pins.length!==c.terminals.length)fail('COMPONENT_TRANSFER_MISMATCH');
    const terminals=c.terminals.map(t=>{
      const pin=a.pins.find(x=>x.id===t.padId&&x.number===t.number);
      const prior=expected.terminals.find(x=>x.padId===t.padId);
      if(!pin||!prior||pin.layer!==t.layer||(pin.net??'')!==t.net||!same(pin.padShape,t.shape)||!same(pin.hole,t.hole)||
        pin.metallization!==t.plated||!equivalentAngle(pin.rotation,prior.rotation))fail('PAD_TRANSFER_MISMATCH');
      const error=Math.hypot(pin.x-prior.x,pin.y-prior.y);
      // Two projections of the native 0.1 mil readout may differ by one
      // tick per axis. Never send the old coordinates, even inside that bound.
      if(!Number.isFinite(error)||Math.max(Math.abs(pin.x-prior.x),Math.abs(pin.y-prior.y))>.1001)fail('PAD_DRIFT');
      maxPadErrorMil=Math.max(maxPadErrorMil,error);
      return {...t,x:pin.x,y:pin.y,rotation:pin.rotation};
    });
    return {...c,terminals,x:a.x,y:a.y,rotation:a.rotation,locked:a.primitiveLock,bbox:a.primitiveBounds};
  });
  const pin=q=>components.find(c=>c.key===q.uniqueId).terminals.find(t=>t.number===q.pin);
  for(const d of pick.layout.distanceConstraints){
    const a=pin(d.from),b=pin(d.to);
    if(Math.hypot(a.x-b.x,a.y-b.y)>d.maximum)fail('MEASURED_DISTANCE_FAILED');
  }
  const issues=snapshot.issues.filter(x=>x!=='OUTLINE_UNAVAILABLE_OR_UNSUPPORTED');
  if(issues.length)fail('UNRESOLVED_SNAPSHOT_ISSUES');
  const data={...raw,sourceFingerprint:fingerprint,components,outline,issues,copper:{...raw.copper,polylines:[p]},
    locked:components.filter(c=>c.locked).map(c=>c.key),nativeBinding:{projectUuid:document.projectUuid,
      documentUuid:document.documentUuid,proposal:pick.fingerprint,demandsDigest:boardDigest(pick.trial.demands),maxPadErrorMil}};
  return {...data,fingerprint:boardDigest(data)};
}

export function placedRequest(snapshot,pick,step=pick.adjustment?.rail?pick.adjustment.step:bypassGrid(pick.trial.demands).step){
  if(![8,9,10,11,12].includes(step))fail('INVALID_GRID_PITCH');
  return {schemaVersion:1,units:'mil',maxStates:250000,maxCandidates:1,
    layout:{groups:[],fixedRefs:snapshot.components.map(c=>c.ref),minGap:0,maxStates:10,maxCandidates:1},
    routing:{demands:pick.trial.demands,step,maxDetour:180,maxStates:bypassGrid(pick.trial.demands).maxStates}};
}

export function clearanceRejection(result,snapshot,pick){
  const last=result?.trace?.at(-1);
  return result?.status==='incomplete'&&result.writable===false&&result.code==='NO_VERIFIED_JOINT_RESULT'&&
    result.coverage?.status==='complete'&&result.identity===trialIdentity(snapshot,placedRequest(snapshot,pick))&&
    !result.candidate&&!result.batch&&last?.algorithm==='native-rule-preflight'&&!!last.issues?.length&&
    last.issues.every(issue=>issue.code==='REPAIR_OBSTACLE_CLEARANCE'&&Number.isFinite(issue.marginMil)&&issue.marginMil<0);
}

export function placedBatch(snapshot,result,request,managed=false){
  const pins=new Map(snapshot.components.flatMap(c=>c.terminals.map(p=>[c.ref+'.'+p.number,{uniqueId:c.key,pin:p.number}])));
  const paths=request.routing.demands.map(d=>{
    const route=result.candidate.routes.find(x=>x.demandId===d.id);
    const points=[],segments=[];
    for(const leg of route.routes)for(const point of leg.points.slice(1)){
      points.push(point);segments.push({width:leg.width,layer:leg.layer});
    }
    if(points.length>31)fail('PATH_WAYPOINT_LIMIT');
    const path={net:d.net,from:pins.get(d.from),to:pins.get(d.to),waypoints:points.slice(0,-1)};
    if(!route.vias?.length)return {...path,...segments[0]};
    return {...path,segments,via:{diameter:route.vias[0].diameter,holeDiameter:route.vias[0].drill}};
  });
  if(paths.length>(managed?56:32))fail('BATCH_PATH_LIMIT');
  return {paths,fanouts:[],splitSameNet:true,viasFirst:true};
}

export async function scorePlacedRetries(snapshot,pick,profile,choices,signal,run){
  const parts=snapshot.components.map(p=>({...p,uniqueId:p.key}));
  const candidates=choices.map(({r})=>{
    const c={fingerprint:r.identity,board:pick.board,parts,trial:{status:'pass',copper:r.copper,
      metrics:{uniqueLength:r.copper.lengthMil,newVias:r.copper.holes.length}}};
    assessModulePlacement(c,profile==='coffeeAux'?undefined:profile);
    return c;
  });
  await rankReturns(candidates,groundRules(snapshot),signal,run);
  for(const [i,c]of candidates.entries()){
    const m=c.trial.module;
    // Moving a via during grid retries may cut the reference under SDA
    // despite a clean initial placement. Keep this cost in the receipt.
    if(m?.ground.i2cGaps){
      const {SCL,SDA}=m.ground.i2cGaps;
      m.retryGapScore=2*SCL+SDA;
      m.score=+(m.score+m.retryGapScore).toFixed(5);
    }
    Object.assign(choices[i],{critical:m?.penalty??Infinity,score:m?.score??Infinity,evaluation:m});
  }
}

async function recoverFanout(snapshot,req,r,pick,engine,signal,inspect){
  const demands=req.routing.demands;
  const label=e=>e.uniqueId+'.'+e.pin;
  const locked=demands.filter(d=>pick.layout.distanceConstraints.some(c=>
    [label(c.from),label(c.to)].every(x=>d.from===x||d.to===x))).map(d=>d.id);
  const prepared=structuredClone(r.candidate.routes),jogs=[];
  for(const leg of prepared)for(const section of leg.routes){
    const points=fitShortJogs(section.points);
    if(!points)return null;
    if(points!==section.points){
      jogs.push({id:leg.demandId,before:section.points,after:points});
      section.points=points;
    }
  }
  let seen=0,best=null;
  const alternatives=sharedFanouts(demands,prepared,locked);
  for(const proposal of (jogs.length?[{fitOnly:true},...alternatives]:alternatives)){
    if(++seen>24)break;
    signal?.throwIfAborted();
    const routes=structuredClone(prepared);
    if(!proposal.fitOnly){
      if(fitShortJogs(proposal.points)!==proposal.points)continue;
      routes.find(t=>t.demandId===proposal.branch).routes[0].points=proposal.points;
    }
    const candidate={...r.candidate,id:'shared-'+seen,routes,metrics:metrics(routes)};
    if(!routeWitness(snapshot,req,candidate))continue;
    const copper=inspectJointCopper(snapshot,routes);
    if(copper.status!=='matched'||copper.holes.length!==r.copper.holes.length||
       copper.lines.some(l=>Math.hypot(l.endX-l.startX,l.endY-l.startY)<=.100001)||
       copper.lengthMil>=(best??r).copper.lengthMil-.001)continue;
    const update={...r,candidate,copper};
    if(inspect(update,req).status!=='verified')continue;
    try{
      const check=await checkOfflineCandidate(snapshot,req,candidate,engine,signal);
      if(check.status==='pass')best={...update,check,fanoutReview:{...proposal,jogs,
        savedMil:r.copper.lengthMil-copper.lengthMil,originalCheck:r.check}};
    }catch(e){
      signal?.throwIfAborted();
      if(e.code!=='INDEPENDENT_CHECK_FAILED')throw e;
    }
  }
  return best;
}

function protectedDemands(req,pick){
  const pin=x=>x.uniqueId+'.'+x.pin;
  return new Set(req.routing.demands.filter(d=>!/^net-\d+$/.test(d.id)||pick.layout.distanceConstraints.some(c=>
    [pin(c.from),pin(c.to)].every(id=>d.from===id||d.to===id))).map(d=>d.id));
}

async function supportReturn(parent,env){
  const {snapshot,pick,engine,profile,signal,inspect}=env;
  const {r,req}=parent,wet=profile.wet;
  const locked=protectedDemands(req,pick);
  const variants=[];
  for(const {routes,review}of supportCandidates(snapshot,req,r,locked,signal)){
    const candidate={...r.candidate,routes,metrics:metrics(routes)};
    if(!routeWitness(snapshot,req,candidate))continue;
    const copper=inspectJointCopper(snapshot,routes);
    if(copper.status!=='matched'||copper.holes.length!==r.copper.holes.length||
       copper.lengthMil*.0254>1.10*wet.power.lengthMm)continue;
    const test={...r,candidate,copper};
    if(inspect(test,req).status!=='verified')continue;
    const gain=review.control.totalMm-review.access.totalMm-Math.max(0,review.addedMm)*.4;
    variants.push({req,r:test,review,gain});
  }
  const shortlist=[];
  for(const row of variants.sort((a,b)=>b.gain-a.gain)){
    signal?.throwIfAborted();
    if(shortlist.length>=3)break;
    row.r.candidate.id='support-'+shortlist.length;
    try{
      row.r.check=await checkOfflineCandidate(snapshot,req,row.r.candidate,engine,signal);
      shortlist.push(row);
    }catch(e){
      signal?.throwIfAborted();
      if(e.code!=='INDEPENDENT_CHECK_FAILED')throw e;
    }
  }
  if(!shortlist.length)return parent;
  await scorePlacedRetries(snapshot,pick,profile,shortlist,signal);
  const price=({review:v})=>v.access.totalMm-v.control.totalMm;
  for(const row of shortlist){
    const m=row.evaluation,t=row.r.copper;
    const cost=m&&trialCost({trial:{module:m,metrics:{uniqueLength:t.lengthMil,newVias:t.holes.length}}},wet);
    if(!cost||cost.localHops>parent.critical||cost.targetCost>parent.evaluation.wetCost.targetCost+.1||
       cost.score>parent.score+.1||row.review.addedMm>5){row.score=Infinity;continue;}
    m.priorScore=m.score;m.wetCost=cost;m.score=cost.score;row.score=m.score;
  }
  const best=shortlist.filter(a=>Number.isFinite(a.score))
    .sort((a,b)=>a.score+price(a)-b.score-price(b))[0];
  if(!best)return parent;
  best.r.support={...best.review,originalCheck:r.check,beforeHash:boardDigest(r.candidate.routes),
    afterHash:boardDigest(best.r.candidate.routes),examined:variants.length,checked:shortlist.length};
  return best;
}

export async function planPlacedRoutes(snapshot,pick,engine,{optimize=false,readback,signal,profile}={}){
  const {fingerprint,...data}=snapshot;
  if(boardDigest(data)!==fingerprint||snapshot.nativeBinding?.proposal!==pick.fingerprint||
    snapshot.nativeBinding.demandsDigest!==boardDigest(pick.trial.demands))fail('STALE_NATIVE_TRANSFER');
  const bound=snapshot.nativeBinding;
  if(optimize&&(readback?.document?.projectUuid!==bound.projectUuid||readback.document.documentUuid!==bound.documentUuid||
     !same(readback.native.ruleConfiguration,snapshot.rules)))fail('TRANSFER_TARGET_MISMATCH');
  let request=placedRequest(snapshot,pick);
  let result=await fixedBoardTrial(snapshot,request,{engine,signal});
  const managed=optimize&&profile?.kind==='busBoard'&&profile.composed===true;
  const inspect=(r,req)=>{
    const report=inspectBatch(readback.document,readback.native,pick.layout,placedBatch(snapshot,r,req,managed),'mil');
    if(managed&&report.status==='verified'&&r.copper.lines.some(l=>Math.hypot(l.endX-l.startX,l.endY-l.startY)<=.100001))
      return {status:'rejected',code:'NATIVE_GRID_TICK',issues:[{code:'NATIVE_GRID_TICK'}]};
    return report;
  };
  const retryable=a=>['CRITICAL_EXISTING_TRACE_JUNCTION','NATIVE_GRID_TICK'].includes(a?.code);
  const first=optimize&&result.status==='verified'?inspect(result,request):null;
  const revisit=managed&&!!profile.wet?.power;
  const protectedBypass=managed&&bypassGrid(pick.trial.demands).protected;
  if(clearanceRejection(result,snapshot,pick)||retryable(first)||revisit||protectedBypass){
    // Native coordinates can put an otherwise valid grid point just inside
    // an obstacle. Only change the sampling pitch. Every alternate runs
    // the complete solver, independent checker and native-rule preflight.
    const attempts=[{step:request.routing.step,status:result.status,identity:result.identity,issues:first?.issues??result.trace.at(-1)?.issues}];
    const choices=[],rejected=[];
    if(first?.status==='verified'){
      Object.assign(attempts[0],{lengthMil:result.copper.lengthMil,vias:result.copper.holes.length});
      choices.push({req:request,r:result});
    }
    if(retryable(first))rejected.push({req:request,r:result});
    for(const step of [10,9,11,8,12].filter(s=>s!==request.routing.step)){
      signal?.throwIfAborted();
      const req=placedRequest(snapshot,pick,step);
      const r=await fixedBoardTrial(snapshot,req,{engine,signal});
      attempts.push({step,status:r.status,identity:r.identity,code:r.code,
        vias:r.copper?.holes.length,lengthMil:r.copper?.lengthMil});
      if(r.status!=='verified'||r.copper?.status!=='matched'||r.check?.status!=='pass')continue;
      if(optimize){
        const prepared=inspect(r,req);
        if(prepared.status!=='verified'){
          attempts.at(-1).excluded=prepared.code;
          if(retryable(prepared))rejected.push({req,r});
          continue;
        }
      }
      const protectedIds=new Set(req.routing.demands.filter(d=>/^(supply|return)-/.test(d.id)).map(d=>d.id));
      const local=r.candidate.routes.filter(x=>protectedIds.has(x.demandId));
      choices.push({req,r,critical:local.reduce((n,leg)=>n+(leg.vias?.length??0),0),
        score:r.copper.lengthMil*.0254+7*r.copper.holes.length});
    }
    // Avoid changing any endpoint. Only try the shared prefix after
    // exhausting the grid variants on a verified empty managed copy.
    if(managed&&!choices.length)for(const pair of rejected){
      const {req}=pair;
      const r=await recoverFanout(snapshot,req,pair.r,pick,engine,signal,inspect);
      if(!r)continue;
      choices.push({req,r});
      const item=attempts.find(a=>a.identity===r.identity);
      delete item.excluded;
      Object.assign(item,{fanout:r.fanoutReview,lengthMil:r.copper.lengthMil,vias:r.copper.holes.length});
    }
    if(profile==='coffeeAux'||profile?.kind==='busBoard'){
      await scorePlacedRetries(snapshot,pick,profile,choices,signal);
      for(const row of choices){
        const log=attempts.find(a=>a.identity===row.r.identity);
        if(row.evaluation&&profile?.wet?.power){
          const wet=profile.wet,m=row.evaluation;
          const cost=trialCost({trial:{module:m,metrics:{uniqueLength:log.lengthMil,newVias:log.vias}}},wet);
          if(!cost||log.vias>wet.power.vias+2||log.lengthMil*.0254>1.10*wet.power.lengthMm){
            log.excluded='POWER_RETRY_BUDGET';row.score=Infinity;continue;
          }
          m.priorScore=m.score;m.wetCost=cost;m.score=cost.score;row.score=m.score;
        }
        if(row.evaluation)log.module=row.evaluation;
        else log.excluded='INCOMPLETE_MEASUREMENTS';
      }
    }
    let best=choices.filter(x=>Number.isFinite(x.score)).sort((a,b)=>a.critical-b.critical||a.score-b.score)[0];
    if(!best){
      if(revisit&&choices.length){
        // Keep a geometrically qualified control for the real comparison.
        // No ownership decision can be made on these provisional estimates.
        best=choices[0];
      }else{
        if(first)fail(first.code);
        return {...result,gridReview:{attempts}};
      }
    }
    if(revisit&&best.evaluation?.wetCost){
      const improved=await supportReturn(best,{snapshot,pick,engine,profile,signal,inspect});
      if(improved!==best){
        const log=attempts.find(a=>a.identity===best.r.identity);
        Object.assign(log,{priorModule:best.evaluation,module:improved.evaluation,support:improved.r.support,
          priorLengthMil:log.lengthMil,lengthMil:improved.r.copper.lengthMil});
        best=improved;
      }
    }
    request=best.req;
    result={...best.r,gridReview:{attempts,selected:request.routing.step,...(!Number.isFinite(best.score)?{comparisonOnly:true}:{})}};
  }
  if(result.status!=='verified')return result;
  const batch=placedBatch(snapshot,result,request,managed),paths=batch.paths;
  if(paths.length>32){
    const audit=inspectBatch(readback.document,readback.native,pick.layout,batch,'mil');
    if(audit.status!=='verified')fail(audit.code);
    const [initial,rest]=partitionBatches(batch,readback.document,readback.native);
    return {...result,batch:initial,remainingBatch:rest,wholePreflight:audit};
  }
  if(!optimize||revisit)return {...result,batch};

  const demands=request.routing.demands;
  // The explicit supply/return pairs and user distance links are immutable.
  const protectedPairs=pick.layout.distanceConstraints.map(p=>[p.from,p.to]);
  const eligible=paths.flatMap((p,i)=>/^(net|link)-[0-9]+$/.test(demands[i].id)&&
    !protectedPairs.some(pair=>pair.every(q=>same(q,p.from)||same(q,p.to)))?[i]:[]);
  const proposal=optimizeConnections({document:readback.document,native:readback.native,plan:pick.layout,
    batch,unit:'mil',eligible,signal});
  const {batch:alternative,...review}=proposal;
  if(!review.changes.length)return {...result,batch,optimization:review};
  // Rebind a different request hash. Do not present the old witness as a
  // check of a changed endpoint. If the external checker refuses, keep the original.
  const adjusted=structuredClone(request);
  const endpoints=snapshot.components.flatMap(c=>c.terminals.map(t=>({ref:c.ref+'.'+t.number,
    terminal:{uniqueId:c.key,pin:t.number},point:[t.x,t.y]})));
  const routes=structuredClone(result.candidate.routes);
  for(const {index} of review.changes){
    const path=alternative.paths[index],d=adjusted.routing.demands[index];
    const start=endpoints.find(p=>same(p.terminal,path.from)),end=endpoints.find(p=>same(p.terminal,path.to));
    if(!start||!end||end.ref!==d.to)fail('UNBOUND_ENDPOINT');
    d.from=start.ref;
    const at=routes.findIndex(r=>r.demandId===d.id);
    if(at<0)fail('UNBOUND_ENDPOINT');
    routes[at]={demandId:d.id,routes:[{id:d.id,net:d.net,layer:path.layer,width:path.width,
      points:[start.point,...path.waypoints,end.point]}]};
  }
  const coverage=demandCoverage(snapshot,adjusted.routing.demands);
  const copper=inspectJointCopper(snapshot,routes);
  if(coverage.status!=='complete'||copper.status!=='matched'||copper.holes.length>result.copper.holes.length||
     copper.lengthMil>=result.copper.lengthMil||!routeWitness(snapshot,adjusted,{...result.candidate,routes}))
    return {...result,batch,optimization:{...review,status:'declined',code:'JOINT_RECHECK_FAILED'}};
  try{
    const rerun=await solveAndCheck(snapshot,adjusted,engine,signal);
    const candidate={...result.candidate,id:'branch-1',requestHash:rerun.report.requestHash,routes,metrics:metrics(routes)};
    const check=await checkOfflineCandidate(snapshot,adjusted,candidate,engine,signal);
    return {...result,identity:boardDigest({source:snapshot.fingerprint,request:adjusted}),batch:alternative,candidate,check,copper,
      coverage,optimization:{...review,originalRequest:result.identity,originalCheck:result.check,demands:adjusted.routing.demands}};
  }catch(e){
    signal?.throwIfAborted();
    return {...result,batch,optimization:{...review,status:'declined',code:e.code??'ORIGINAL_CHECK_RETAINED'}};
  }
}

const file=z.string().refine(isAbsolute);
const input=z.object({
  sourcePath:file,snapshotPath:file,reportPath:file,constraintsPath:file,
  candidateFingerprint:z.string().regex(/^[a-f0-9]{64}$/),optimizeSameNet:z.boolean().optional(),
  placed:z.object({readbackPath:file,projectUuid:z.string().min(1),documentUuid:z.string().min(1)}).strict().optional()
}).strict();
async function readRecord(path){
  const m=await stat(path);
  if(!m.isFile()||m.size>16*1024*1024)fail('INVALID_TRANSFER_RECORD');
  return JSON.parse(await readFile(path,'utf8'));
}

// This CLI only prepares arguments. Native writes continue to require the
// normal authenticated work session, rule checkpoint and live preflight.
export async function prepareTransfer(requestFile,hashFile){
  const req=input.parse(await readRecord(requestFile));
  const [s,opts,report,sha]=await Promise.all([readRecord(req.snapshotPath),readRecord(req.constraintsPath),
    readRecord(req.reportPath),hashFile(req.sourcePath)]);
  const pick=report.candidates.find(c=>c.fingerprint===req.candidateFingerprint);
  const fresh=qualifyTransfer(s,opts,report,pick,sha);
  const out={status:'prepared',candidate:fresh.fingerprint,sourceSha256:sha,writable:false,nativeMutationRequested:false};
  if(!req.placed)return {...out,layout:fresh.layout};
  const readback=await readRecord(req.placed.readbackPath);
  const measured=rebindPlacedBoard(s,report,pick,readback,sha,opts);
  const binding=measured.nativeBinding;
  if(binding.projectUuid!==req.placed.projectUuid||binding.documentUuid!==req.placed.documentUuid)fail('TRANSFER_TARGET_MISMATCH');
  const rules=unchangedRules(s.rules);
  const result=await planPlacedRoutes(measured,pick,process.env.JLCEDA_PLACEMENT_ENGINE,{optimize:req.optimizeSameNet,readback});
  if(result.status!=='verified')fail(result.code??'ROUTE_UNVERIFIED');
  const {native,document}=readback;
  const raw=connectionPrimitives(result.batch,document,'mil',native);
  const check=checkPlannedCopper(criticalRuns(raw).map(r=>r.object),document,native,
    {pcbRuleBaseline:s.rules,pcbLayoutBaseline:{plan:fresh.layout}},{preserveExistingRoutes:true,avoidParallelSnap:true,avoidPadDrills:true});
  if(check.status!=='matched')fail('PREPARED_CLEARANCE_MISMATCH');
  if(sha!==await hashFile(req.sourcePath))fail('TRANSFER_SOURCE_CHANGED');
  return {...out,binding,rules,unit:'mil',batch:result.batch,coverage:result.coverage,check:result.check.status,optimization:result.optimization,
    copper:{lengthMil:result.copper.lengthMil,lines:result.copper.lines.length,vias:result.copper.holes.length}};
}

// Group by complete electrical nets. Only an empty PCB supports split
// junctions. Defer entire nets only when their raw strokes are identical
// to the globally split, checked geometry. Never divide a shared junction.
export function partitionBatches(batch,document,native){
  const {paths}=batch;
  if(paths.length<=32||paths.length>56||!batch.splitSameNet||!batch.viasFirst||batch.fanouts?.length)
    fail('BATCH_PARTITION_SCOPE');
  const byNet=new Map();
  for(const p of paths){
    if(!byNet.has(p.net))byNet.set(p.net,[]);
    byNet.get(p.net).push(p);
  }
  const project=b=>criticalRuns(connectionPrimitives(b,document,'mil',native)).map(r=>r.object);
  const key=o=>o.kind==='Line'?
    [o.kind,o.net,o.layer,o.lineWidth,...[[o.startX,o.startY],[o.endX,o.endY]].sort()]:
    [o.kind,o.net,o.x,o.y,o.viaType,o.diameter,o.holeDiameter];
  const signature=items=>items.map(o=>JSON.stringify(key(o))).sort();
  const combined=project(batch),deferred=new Set();
  let total=0;
  const ranked=[...byNet].sort(([,a],[,b])=>a.length-b.length);
  for(const [n,group]of ranked){
    if(group.length>32)fail('BATCH_NET_LIMIT');
    if(paths.length-total<=32)break;
    if(total+group.length>32)continue;
    const separate=project({paths:group,fanouts:[]});
    if(!same(signature(separate),signature(combined.filter(o=>o.net===n))))continue;
    deferred.add(n);total+=group.length;
  }
  const first={...batch,paths:paths.filter(p=>!deferred.has(p.net))};
  const second={paths:paths.filter(p=>deferred.has(p.net)),fanouts:[]};
  if(!first.paths.length||!second.paths.length||first.paths.length>32||second.paths.length>32||
      !same(signature(combined),signature([...project(first),...project(second)])))fail('BATCH_SPLIT_UNPROVEN');
  return [first,second];
}
