// Offline acceptance of a hidden reroute capture. No EDA connection or write.
import path from 'node:path';
import {readFile,writeFile,stat,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {protectedViaIds,diagnoseBindings,originalRefs,originalGeometry,edgeReview,checkNoPourRegions} from './board-diagnostics.mjs';
import {localObjects,checkLocalCopper} from './inspect-local.mjs';
import {placementSeeds} from './reroute-feedback.mjs';
import {criticalLoops,measureCopper,powerGain} from './bench-trials.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
const schema=z.object({comparisonDirectory:file,captureDirectory:file,outputDirectory:file}).strict();
const need=(condition,code)=>{if(!condition)throw Object.assign(Error(code),{code});};
const sha=raw=>createHash('sha256').update(raw).digest('hex');
const equal=(a,b)=>boardDigest(a)===boardDigest(b);
async function bytes(f,cap=64*1024*1024){
  const s=await stat(f);
  need(s.isFile()&&s.size<=cap,'REVIEW_FILE_SIZE');
  return readFile(f);
}

export function retainedQuality(baseline,metrics,actual){
  const loops=baseline?.loops;
  if(!loops||loops.status==='unresolved'||actual.status!==loops.status||
    actual.loops.length!==loops.loops.length||metrics.vias>baseline.viaCount||
    (baseline.originalMM!=null&&metrics.lengthMM>baseline.originalMM*1.02+.001))return false;
  const kept=actual.loops.every((v,i)=>v.transitions<=loops.loops[i].transitions&&
    ['supply','return'].every(k=>{
      const p=loops.loops[i][k],q=v[k];
      return ['net','from','to'].every(field=>p[field]===q[field])&&q.lengthMm<=p.lengthMm+.001;
    }));
  return kept&&(metrics.vias<baseline.viaCount||actual.transitions<loops.transitions||
    actual.worstMm<loops.worstMm-.001);
}

export function persistedGeometry(before,after){
  const index=state=>{
    const objects=new Map();
    need(state.status==='ok'&&state.layers===2,'ROUTE_DOCUMENT');
    for(const o of state.objects){
      if(!['Line','Arc','Via'].includes(o.kind))continue;
      need(o.primitiveId&&!objects.has(o.primitiveId),'DUPLICATE_COPPER_ID');
      objects.set(o.primitiveId,o);
    }
    return objects;
  };
  const a=index(before),b=index(after);
  need(a.size&&a.size===b.size,'REOPEN_COUNT');
  let maxDeltaMil=0;
  for(const [id,o] of a){
    const other=b.get(id);
    need(other&&equal(Object.keys(o).sort(),Object.keys(other).sort()),'REOPEN_ID');
    for(const [key,val] of Object.entries(o)){
      if(['x','y','startX','startY','endX','endY','diameter','holeDiameter','lineWidth'].includes(key)){
        need(Number.isFinite(val)&&Number.isFinite(other[key]),'REOPEN_COORDINATE');
        maxDeltaMil=Math.max(maxDeltaMil,Math.abs(val-other[key]));
      }else need(equal(val,other[key]),'REOPEN_COPPER_CHANGED');
    }
  }
  need(maxDeltaMil<=.00011,'REOPEN_GEOMETRY_CHANGED');
  return {copperObjects:a.size,maxDeltaMil};
}

export function checkPlacedGeometry(plan,cam){
  const byRef=new Map(cam.components.map(c=>[c.ref,c]));
  need(plan.components.length===byRef.size,'REOPEN_COMPONENTS');
  const angle=(a,b)=>Math.abs((a-b+540)%360-180)<.001;
  const samePoint=(p,q,tolerance)=>Math.hypot(p.x-q.x,p.y-q.y)<=tolerance;
  for(const c of plan.components){
    const actual=byRef.get(c.ref);
    need(actual&&actual.layer===c.layer&&samePoint(c,actual,.01)&&angle(c.rotation,actual.rotation),'REOPEN_POSE');
    byRef.delete(c.ref);
    const pool=actual.pads.slice();
    for(const p of c.pads){
      const i=pool.findIndex(t=>p.number===t.number&&p.net===t.net&&p.layer===t.layer&&
        samePoint(p,t,.12)&&p.shape===t.shape&&Math.abs(p.width-t.width)<.12&&
        Math.abs(p.height-t.height)<.12&&Math.abs(p.hole-t.hole)<.12&&
        (p.shape==='C'||angle(p.rotation,t.rotation)||angle(p.rotation+180,t.rotation)));
      need(i>=0,'REOPEN_PAD_BINDING');
      const [t]=pool.splice(i,1);
      if(!p.drill&&t.drill&&t.slot&&t.drill[1]===0&&t.drill[2]===0&&
         Math.abs(p.width-p.hole)<.001&&Math.abs(p.height-p.hole)<.001)continue;
      if(p.drill||t.drill){
        need(p.drill&&t.drill,'REOPEN_DRILL_MISSING');
        const [d,x,y]=p.drill,[diam,u,v]=t.drill;
        need(Math.abs(d-diam)<.03&&Math.min(Math.hypot(x-u,y-v),Math.hypot(x+u,y+v))<.03,
          'REOPEN_DRILL_AXIS_CHANGED');
      }
    }
    need(!pool.length,'REOPEN_PAD_COUNT');
  }
}

export async function reviewReroute(requestFile,extract){
  const q=schema.parse(JSON.parse(await bytes(requestFile,262144)));
  return reviewCopy(q,extract);
}

async function reviewCopy(q,extract){
  const dir=q.captureDirectory, input=q.comparisonDirectory;
  const hashes={};
  async function load(key,base=dir){
    const buf=await bytes(path.join(base,key+'.json'));
    hashes[key]=sha(buf);
    return JSON.parse(buf);
  }
  const [summary,target,open,save,close,route,empty,before,after,drc,netlist,trials,report]=await Promise.all([
    ...['summary','target','open','save','close','route','unrouted','after','routing','drc','connectivity'].map(k=>load(k)),
    load('trials',input),load('result',input)]);
  need(summary.status==='ok'&&summary.headless&&summary.sourceUnchanged&&summary.resourceCleanup?.status==='ok'&&
    summary.resourceCleanup.sessionNoLongerAlive&&target.headless&&open.headless&&close.headless&&
    open.sessionId===close.sessionId&&close.status==='closed'&&save.nativeSaveResult===true,'REOPEN_RECEIPTS');
  // Never open an arbitrary path embedded in an untrusted receipt.
  const diskHash=sha(await bytes(path.join(dir,'trial.eprj2')));
  if(target.editPath){
    const seal=await load('seal');
    need(seal.sessionId===open.sessionId&&seal.editPath===open.path&&open.path===target.editPath&&
      seal.work===target.work&&seal.digest===diskHash,'REOPEN_SEAL_CHANGED');
  }
  const inspect=target.action==='inspect-local';
  const seed=!inspect&&target.action==='run'&&!report.preferred&&report.placementSeeds?.find(p=>p.tag===target.placement);
  if(seed)need(equal(report.placementSeeds,placementSeeds(report,trials)),'DENSE_PLACEMENT_CHANGED');
  need(summary.sourceSha256===diskHash&&target.inputDigest===hashes.trials&&
    equal(report.sourceHashes,trials.sourceHashes)&&(inspect||!!seed||report.preferred?.tag===target.placement),'REOPEN_SOURCE');
  const plan=trials.groups.find(g=>g.tag===target.placement);
  const protectedVias=report.identity?.protectedVias??[];
  need(equal(protectedVias,target.protectedVias??[]),'PROTECTED_VIA_TARGET_CHANGED');
  const retainedVias=protectedViaIds(protectedVias,empty);
  for(const inventory of [before,after])protectedViaIds(protectedVias,inventory);
  const local=inspect?checkLocalCopper(localObjects(plan,report),route,after,retainedVias):undefined;
  if(!inspect&&!seed)need(plan?.check?.eligible&&plan.status==='found'&&plan.check.issueCount===0&&plan.check.remaining===0&&
    plan.connectedEdges===plan.coverage.demands&&!plan.deferred?.length,'UNQUALIFIED_ROUTE_PLAN');
  const wanted=[...new Set(plan.connections.map(d=>d.net))].sort();
  const result=route.nativeResult;
  if(!inspect)need(wanted.length&&equal(wanted,[...route.props.RoutingNets].sort())&&route.status==='ok'&&result.success&&
    result.totalNetsCount===wanted.length&&result.successNetsCount===wanted.length&&!result.failedNets.length,'NATIVE_ROUTE_PARTIAL');
  need(empty.status==='ok'&&empty.layers===2&&empty.footprintVias?.status==='matched'&&
    empty.footprintVias.expectedCount===empty.objects.filter(o=>o.kind==='Via'&&o.componentOwnership).length&&
    !empty.objects.some(o=>['Arc','Line','Poured','Pour'].includes(o.kind)||o.kind==='Via'&&!o.componentOwnership&&!retainedVias.has(o.primitiveId)||
      ['Fill','Polyline'].includes(o.kind)&&[1,2].includes(o.layer)),'RESIDUAL_ROUTING');
  for(const inventory of [empty,before,after])checkNoPourRegions(target.regions??[],inventory);
  let persisted;
  try{persisted={matched:true,...persistedGeometry(before,after)};}
  catch(error){
    if(!error.code?.startsWith('REOPEN_'))throw error;
    const copperIds=s=>new Set(s.objects.filter(o=>['Line','Via','Arc'].includes(o.kind)).map(o=>o.primitiveId));
    const pre=copperIds(before),post=copperIds(after);
    persisted={matched:false,code:error.code,before:pre.size,after:post.size,
      missing:[...pre].filter(id=>!post.has(id)),added:[...post].filter(id=>!pre.has(id))};
  }
  need(drc.status==='ok'&&drc.strict===true&&drc.userInterface===false&&Array.isArray(drc.errors)&&
    [empty,before,after].every(s=>equal(s.ruleConfiguration,drc.beforeRules))&&
    equal(drc.beforeRules,drc.afterRules),'STRICT_RULES_CHANGED');
  const doc=await load('pcb-document');
  const bindings=diagnoseBindings(doc,netlist);
  if(target.aligned){
    need(inspect&&report.bindings?.canAlign&&equal(target.aligned,report.bindings.aliases)&&
      !bindings.aliases.length&&!bindings.issues.length&&!bindings.absent.length&&!bindings.models.length,
      'ALIGNMENT_REOPEN_MISMATCH');
    originalRefs(doc,target.aligned);
  }
  const data=originalGeometry(await extract({captureDirectory:dir,nativeSpacing:report.profile.nativeSpacing}),target.aligned);
  need(hashes['pcb-document']===data.hashes['pcb-document.json']&&summary.sha256===data.hashes.fabrication&&hashes.routing===data.hashes['routing.json']&&
    equal(trials.bounds,data.bounds)&&trials.radius===data.radius&&
    equal(report.identity?.contourMil??null,data.identity.contourMil??null),'REOPEN_FAB_MISMATCH');
  need(equal(protectedVias,data.identity.protectedVias??[]),'PROTECTED_VIA_REOPEN_CHANGED');
  if(report.profile.nativeSpacing)
    need(equal(report.identity.spacingMil,data.identity.spacingMil),'NATIVE_SPACING_CHANGED');
  const contours=s=>(s.slots??[]).filter(o=>o.contourMM).map(o=>o.contourMM.map(p=>p.map(v=>Math.round(v*1e6))));
  need(equal(contours(report.identity),contours(data.identity)),'OUTLINE_SLOT_CHANGED');
  checkPlacedGeometry(plan,data);
  const copper=data.connectivity;
  const loops=criticalLoops(data,trials.links);
  const geometryIssues=persisted.matched?[]:[persisted.code];
  if(local&&!local.matched)geometryIssues.push('LOCAL_COPPER_CHANGED');
  if(report.mechanical?.requiresAssemblyReview)geometryIssues.push('FIXED_THROUGH_BODY_REVIEW');
  if(target.mechanicalTrial||report.profile.mechanicalTrial){
    const motion=target.mechanicalTrial;
    need(inspect&&motion&&equal(motion,report.profile.mechanicalTrial)&&boardDigest(plan)===motion.planDigest,
      'MECHANICAL_TRIAL_LOST');
    geometryIssues.push('MECHANICAL_APPROVAL_REQUIRED');
  }
  let protectedArtwork=null;
  if(target.retainedText?.length){
    const original=await extract({captureDirectory:path.join(dir,'retained')});
    const record=await load('retained-before');
    const same=equal(original.hashes,record.hashes)&&record.isolated.length>0&&
      equal(original.connectivity.isolatedCopper,record.isolated)&&equal(copper.isolatedCopper,record.isolated);
    protectedArtwork={textRecords:target.retainedText.length,polygons:record.isolated.length,matched:same};
    if(!same)geometryIssues.push('RETAINED_ARTWORK_CHANGED');
  }
  if(report.identity.viaRegionsMil||data.identity.viaRegionsMil){
    const regions=report.identity.viaRegionsMil;
    need(regions?.length&&equal(regions,data.identity.viaRegionsMil),'FLEX_STIFFENER_CHANGED');
    if(!data.vias.every(([,x,y,,dia])=>regions.some(([a,b,c,d])=>Math.min(x-a,y-b,c-x,d-y)>=dia/2)))
      geometryIssues.push('VIA_OUTSIDE_STIFFENER');
  }
  if(copper.slotGaps?.some(g=>g.passGap===false))geometryIssues.push('SLOT_CLEARANCE');
  if(copper.slotGaps?.some(g=>g.passGap===null))geometryIssues.push('SLOT_RULES_UNAVAILABLE');
  if(data.identity.edgeContacts?.length)geometryIssues.push('PLATED_EDGE_REVIEW');
  const pairs=report.profile.rules.differentialPairs??[];
  const lengths=new Map();
  for(const [net,,x,y,u,v] of data.lines)lengths.set(net,(lengths.get(net)??0)+Math.hypot(u-x,v-y));
  const pairLengths=pairs.filter(p=>p.toleranceMil!=null).map(p=>{
    const plus=lengths.get(p.positive),minus=lengths.get(p.negative);
    const delta=Math.abs(plus-minus);
    return {...p,positiveMil:plus,negativeMil:minus,deltaMil:delta,
      passed:!!plus&&!!minus&&delta<=p.toleranceMil+1e-6};
  });
  if(pairLengths.some(p=>!p.passed))geometryIssues.push('DIFFERENTIAL_LENGTH');
  const metrics=measureCopper(data,report.profile.groundNets);
  if(plan.quality&&(!equal(trials.quality,report.quality)||plan.quality.parent!==trials.quality?.parent||
    !retainedQuality(trials.quality,metrics,loops)))geometryIssues.push('DENSE_QUALITY_LOST');
  if(report.profile.powerRefine&&(!plan.quality||!trials.powerBaseline||
    trials.powerBaseline.sha256!==report.profile.powerRefine.sha256||
    !equal(trials.quality.baseline,trials.powerBaseline)||!powerGain(trials.powerBaseline,metrics,loops)))
    geometryIssues.push('POWER_BASELINE_NOT_IMPROVED');
  const passed=!geometryIssues.length&&netlist.status==='ok'&&netlist.comparison?.status==='matched'&&summary.comparison==='matched'&&
    !drc.errors.length&&!copper.opens.length&&!copper.shorts.length&&!copper.unresolved.length&&
    loops.status!=='unresolved';
  const status=passed?(inspect?'inspected':'verified'):'incomplete';
  // Compare physical endpoint assignments and models, not project-local
  // primitive IDs, which can be regenerated during a fresh native import.
  const sorted=rows=>rows.map(r=>JSON.stringify(r)).sort();
  const key={source:boardDigest(trials.sourceHashes),widths:boardDigest(report.profile.rules),
    nativeRules:boardDigest(drc.beforeRules),loops:boardDigest(trials.links),grounds:boardDigest(report.profile.groundNets),
    outline:boardDigest([trials.bounds,trials.radius,...(data.identity.contourMil?[data.identity.contourMil]:[])]),
    placement:boardDigest(sorted(doc.components.map(c=>[c.designator,c.uniqueId,c.x,c.y,c.rotation,c.layer,
      c.footprint?.uuid,sorted(c.pins.map(p=>[p.number,p.net,p.layer,p.x,p.y,p.rotation,p.padShape,p.hole]))]))),
    standalone:boardDigest(sorted(plan.components.filter(c=>trials.identity.standalone?.includes(c.ref))
      .map(c=>[c.ref,c.x,c.y,c.rotation,c.layer,c.pads])))};
  const answer={status,version:VERSION,comparisonKey:key,scope:inspect?'hidden-local-inspection':'hidden-two-layer-reroute-replay',manufacturingReady:false,
    ...(inspect?{inspectionOnly:true,local,selected:null}:{}),
    ...(seed?{placementOnlySeed:seed}:{}),nativeMutationRequested:false,tag:plan.tag,strategy:plan.strategy??'original',nets:wanted.length,
    components:report.counts.components,remaining:copper.opens,comparison:netlist.comparison?.status,
    geometryIssues,...(pairLengths.length?{pairLengths}:{}),protectedArtwork,preservedNoPourRegions:target.regions?.length??0,bindings,aligned:target.aligned,netlistIssues:[...(netlist.comparison?.issues??[]),...(netlist.comparison?.mismatches??[])],
    mechanical:{slots:data.identity.slots,platedSlots:data.identity.platedSlots,edgeContacts:data.identity.edgeContacts,
      castellations:data.identity.castellations,assembly:report.mechanical,
      attribution:edgeReview(trials.identity.edgeContacts??[],data.identity.edgeContacts??[],
        target.standaloneBindings??[],drc,plan.check.edgeApproaches??[])},
    strictErrors:drc.errors.map(({name,count,list})=>{
      const example=list?.[0]?.list?.[0],params=example?.explanation?.param;
      return {name,count,example:example&&{type:example.errorObjType,layer:example.layer,
        first:example.obj1,second:example.obj2,measured:params?.minDistance,required:params?.shouldBe}};
    }),copper,loops,
    comparisonOfLoops:{localMm:plan.loops?.worstMm??null,reopenedMm:loops.worstMm??null,
      deltaMm:Number.isFinite(plan.loops?.worstMm)&&Number.isFinite(loops.worstMm)?
        Number((loops.worstMm-plan.loops.worstMm).toFixed(5)):null},
    metrics,pth:data.identity.pth,npth:data.identity.npth,
    persisted,diskHash,inputs:{...hashes,...data.hashes}};
  await mkdir(q.outputDirectory,{mode:0o700});
  await writeFile(path.join(q.outputDirectory,'review.json'),JSON.stringify(answer,null,2)+'\n',{flag:'wx',mode:0o600});
  return answer;
}

const compareInput=z.object({outputDirectory:file,
  candidates:z.array(z.object({captureDirectory:file,comparisonDirectory:file}).strict()).min(2).max(6),
  priority:z.enum(['loop','vias','length']).default('loop'),
  maxVias:z.number().int().min(0).max(5000).optional(),
  maxLoopMM:z.number().positive().max(1000).optional()}).strict();

export function rankReopened(reviews,policy){
  need(reviews.length>=2&&new Set(reviews.map(v=>v.diskHash)).size===reviews.length,'DUPLICATE_COMPARISON');
  need(reviews.every(r=>r.comparisonKey&&equal(r.comparisonKey,reviews[0].comparisonKey)),
    'COMPARISON_REQUIRES_SAME_BOARD_AND_POSE');
  const rows=reviews.map((r,index)=>{
    const local=r.inspectionOnly===true;
    const reasons=[];
    if(r.status!==(local?'inspected':'verified')||local&&!r.local?.matched||
       !r.persisted?.matched||r.comparison!=='matched'||r.geometryIssues.length||r.strictErrors.length||
       r.copper.opens.length||r.copper.shorts.length||r.copper.unresolved.length||
       r.copper.slotGaps?.some(g=>g.passGap!==true)||r.loops.status==='unresolved')reasons.push('REOPEN_INCOMPLETE');
    const {vias,lengthMM}=r.metrics,loopMM=r.loops.worstMm??null,transitions=r.loops.transitions??null;
    if(!Number.isInteger(vias)||vias<0||!Number.isFinite(lengthMM)||lengthMM<=0||
      r.loops.status==='measured'&&(!Number.isFinite(loopMM)||!Number.isInteger(transitions)))reasons.push('MISSING_METRICS');
    if(policy.maxVias!==undefined&&vias>policy.maxVias)reasons.push('VIA_LIMIT');
    if(policy.maxLoopMM!==undefined&&(loopMM===null||loopMM>policy.maxLoopMM))reasons.push('LOOP_LIMIT');
    return {index,engine:local?'local':'native',diskHash:r.diskHash,review:'review-'+index+'/review.json',
      tag:r.tag,vias,lengthMM,loopMM,transitions,strictErrors:r.strictErrors,eligible:!reasons.length,reasons};
  });
  need(new Set(rows.map(r=>r.engine)).size===2,'BOTH_ENGINES_REQUIRED');
  const eligible=rows.filter(r=>r.eligible);
  const choose=priority=>{
    const score=v=>{
      const loop=[v.loopMM??0,v.transitions??0];
      if(priority==='vias')return [v.vias,...loop,v.lengthMM];
      if(priority==='length')return [v.lengthMM,...loop,v.vias];
      return [...loop,v.vias,v.lengthMM];
    };
    const order=(a,b)=>{
      const x=score(a),y=score(b);
      for(let i=0;i<x.length;i++)if(Math.abs(x[i]-y[i])>.00001)return x[i]-y[i];
      return a.index-b.index;
    };
    return eligible.slice().sort(order)[0]?.index??null;
  };
  const byPriority=Object.fromEntries(['loop','vias','length'].map(k=>[k,choose(k)]));
  return {status:eligible.length?'compared':'incomplete',version:VERSION,comparisonKey:reviews[0].comparisonKey,
    priority:policy.priority,maxVias:policy.maxVias,maxLoopMM:policy.maxLoopMM,rows,byPriority,
    recommended:byPriority[policy.priority],selected:null,nativeMutationRequested:false,manufacturingReady:false};
}

export async function compareRoutes(requestFile,extract){
  const q=compareInput.parse(JSON.parse(await bytes(requestFile,262144)));
  await mkdir(q.outputDirectory,{mode:0o700});
  const reviews=[];
  for(const [index,item]of q.candidates.entries()){
    reviews.push(await reviewCopy({...item,outputDirectory:path.join(q.outputDirectory,'review-'+index)},extract));
  }
  const result=rankReopened(reviews,q);
  await writeFile(path.join(q.outputDirectory,'comparison.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  return {...result,outputDirectory:q.outputDirectory};
}
