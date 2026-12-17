// Optional read-only control. No adapter, native writes, fallback router, or
// use of these results in local scoring. The executable is pinned in board-solve.
import {boardDigest,rectangle,projectRules,relocatedPad} from './board-snapshot.mjs';
import {stat,readFile} from 'node:fs/promises';
import path from 'node:path';
import {digest} from './facts.mjs';
import {engineVersion,simulatePlacement,solveAndCheck,toSolverBoard} from './board-solve.mjs';
import {benchmarkFrame,benchComponent,locate,criticalLoops,measureCopper,trial} from './bench-trials.mjs';
import {placementContext,initialPlacement,qualifyPlacement} from './placement.mjs';
import {completeDemands,demandCoverage,routeWitness} from './route-feedback.mjs';
import {splitTraces} from './joint-copper.mjs';

const requireFact=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const seal=({fingerprint,...frame})=>({...frame,fingerprint:boardDigest(frame)});
const label=c=>({uniqueId:c.key,group:c.key,layer:c.layer,x:c.x,y:c.y,rotation:c.rotation,fixed:c.locked});
const size=(rule,net)=>Object.hasOwn(rule.widths,net)?rule.widths[net]:rule.width;

// The exchange format permits '+' in designators. The solver uses a narrower
// alphabet. Bind each side through a reversible table, never by string prefix.
export function agentProjection(frame,projectedRules,radius=0){
  const aliases=new Map(),used=new Set(frame.components.map(c=>c.ref)),endpoints=new Map();
  const components=frame.components.map((c,i)=>{
    let ref=c.ref;
    if(!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(ref)){
      ref='XREF'+i;
      while(used.has(ref))ref+='_';
      used.add(ref);
    }
    aliases.set(ref,c.ref);
    const terminals=c.terminals.map(p=>{
      const padId=ref+'.'+p.number;
      endpoints.set(p.padId,padId);
      const kind={R:'RECT',O:'OVAL',C:'ELLIPSE'}[p.shape];
      requireFact(kind&&!p.restrict,'AGENT_PAD_UNSUPPORTED');
      const drill=p.drill;
      const hole=!p.hole?null:drill&&(drill[1]||drill[2])?['SLOT',drill[0],p.hole]:['ROUND',p.hole];
      return {...p,padId,shape:[kind,p.width,p.height,0],hole,plated:p.layer===12&&p.hole<Math.min(p.width,p.height)};
    });
    return {...c,key:ref,instanceId:ref,ref,terminals};
  });
  const {minX,minY,maxX,maxY}=frame.outline.bbox;
  const outline=rectangle(['R',minX,maxY,maxX-minX,maxY-minY,0,0]);
  // Inscribe fillets to within .025 mil. The independent check retains the
  // original rounded profile. Do not silently enlarge a routed corner.
  if(radius){
    requireFact(radius>0&&2*radius<Math.min(maxX-minX,maxY-minY),'AGENT_OUTLINE');
    const n=Math.ceil(Math.PI/4/Math.acos(1-Math.min(.025,radius)/radius));
    outline.points=[];
    for(const [i,[x,y]] of [[maxX-radius,maxY-radius],[minX+radius,maxY-radius],
      [minX+radius,minY+radius],[maxX-radius,minY+radius]].entries()){
      for(let j=0;j<=n;j++){
        const angle=(i+j/n)*Math.PI/2;
        outline.points.push([x+radius*Math.cos(angle),y+radius*Math.sin(angle)]);
      }
    }
  }
  const snapshot=seal({...frame,components,outline,projectedRules});
  return {snapshot,aliases,endpoints,board:toSolverBoard(snapshot)};
}

export function agentRequest(projection,frame,options,control,moving=[],ctx){
  const {snapshot,aliases,endpoints}=projection;
  // Reuse the local initial order, never its winning retry. Both engines get
  // identical physical terminal pairs including the capacitor return links.
  const demand=control?control.history[0].order.map(id=>control.connections.find(d=>d.id===id)):completeDemands(frame);
  const demands=demand.map(({id,from,to,net,layers,maxVias})=>({id,net,from,to,layers,maxVias,width:size(options.rules,net)}));
  const coverage=demandCoverage(frame,demands);
  requireFact(coverage.status==='complete'&&demands.length,'AGENT_DEMAND_MISMATCH');
  const refs=snapshot.components.map(c=>c.ref);
  const group=refs.filter(r=>moving.includes(aliases.get(r)));
  const layout={fixedRefs:refs.filter(r=>!group.includes(r)),groups:[],minGap:0,maxStates:10,maxCandidates:1};
  if(group.length){
    const step=options.moveMM/.0254;
    requireFact(group.length===moving.length&&!moving.some(r=>ctx.fixed.has(r)),'AGENT_GROUP_LOCK');
    Object.assign(layout,{groups:[{id:'move',refs:group,anchorRef:group[0],fixedAxes:['rotation'],
      translationSearch:{step,maxDistance:step}}],minGap:ctx.gap,maxStates:100,maxCandidates:5,
      keepouts:ctx.keepouts.map(({id,...bbox})=>({id,bbox,layers:[1,2]}))});
  }
  const request={schemaVersion:1,units:'mil',maxStates:options.states+layout.maxStates,maxCandidates:1,layout,
    routing:{step:options.step,maxDetour:options.detour,maxStates:options.states,
      demands:demands.map(d=>({...d,from:endpoints.get(d.from),to:endpoints.get(d.to)}))}};
  return {request,demands,coverage};
}

function simulation(ctx,projection,sim,tag){
  requireFact(sim.components.length===ctx.byId.size,'AGENT_COMPONENT_COUNT');
  const poses=sim.components.map(p=>{
    const ref=projection.aliases.get(p.designator);
    const c=ctx.byId.get(ref);
    requireFact(c&&p.primitiveId===p.designator&&p.layer===c.layer&&[p.x,p.y,p.rotation].every(Number.isFinite),
      'AGENT_COMPONENT_BINDING');
    const rotation=(p.rotation%360+360)%360;
    if(c.locked&&p.moved===false&&rotation===c.rotation&&Math.abs(p.x-c.x)<.000051&&Math.abs(p.y-c.y)<.000051)
      return label(c);
    return {...label(c),x:p.x,y:p.y,rotation};
  });
  requireFact(new Set(poses.map(p=>p.uniqueId)).size===ctx.byId.size,'AGENT_COMPONENT_BINDING');
  const approved=qualifyPlacement(ctx,poses,tag);
  const complete=sim.metrics.unplaced===0&&!sim.issues?.some(i=>i.severity==='P1');
  // Retain rejected poses for display only. Do not silently fix or route them.
  const parts=approved.status==='candidate'?approved.parts:poses.map(p=>{
    const c=ctx.byId.get(p.uniqueId);
    return {...p,ref:c.ref,terminals:c.terminals.map(t=>{
      return {...t,...relocatedPad(t,c,p)};
    })};
  });
  const frame=locate(ctx.snapshot,{parts});
  const ready=complete&&approved.status==='candidate';
  return {ready,frame,record:{tag,ready,issues:approved.issues??[],metrics:sim.metrics,moved:sim.moves.length,
    upstream:sim,components:frame.components.map(benchComponent)}};
}

// Ignore all connectivity and author poses when staging the agent's input.
// This packing is a mechanical starting point, never counted as an agent result.
function neutralSeed(blank,settings){
  const plain=seal({...blank,roles:{links:[],supplies:blank.roles.supplies,interfaces:[]},
    components:blank.components.map(c=>({...c,terminals:c.terminals.map(t=>({...t,net:''}))}))});
  const pack=initialPlacement(placementContext(plain,settings));
  if(pack.status!=='candidate')return null;
  const ctx=placementContext(blank,settings);
  const seed=qualifyPlacement(ctx,pack.layout.components,'mechanical');
  return seed.status==='candidate'?locate(blank,seed):null;
}

// Only use an actual adapter capture with a complete native rule matrix.
// A separate capture supplies a shared test profile, not the author's rules.
export async function capturedRules(data,options){
  const file=options.agentRuleCapture??(options.captureDirectory&&path.join(options.captureDirectory,'routing.json'));
  requireFact(file,'AGENT_RULE_CAPTURE_REQUIRED');
  const info=await stat(file);
  requireFact(info.isFile()&&info.size<=32*1024**2,'AGENT_CAPTURE_SIZE');
  const raw=await readFile(file);
  const sha256=digest(raw);
  const record=JSON.parse(raw),r=projectRules(record.ruleConfiguration,{allowMil:true});
  const same=!options.agentRuleCapture;
  requireFact(!same||data.hashes['routing.json']===sha256,'AGENT_CAPTURE_CHANGED');
  requireFact(record.status==='ok'&&record.layers===2&&record.observedAt&&r,'AGENT_RULE_CAPTURE_INVALID');
  const q=options.rules;
  requireFact(q.clearance===r.clearanceMil&&q.edge===r.copperToEdgeMil&&q.viaDrill===r.viaDrillMil&&
    q.viaDiameter===r.viaDiameterMil&&Math.min(q.width,...Object.values(q.widths))>=r.trackWidthMinMil,'AGENT_RULE_MISMATCH');
  return {source:same?'paired-capture':'shared-capture',sha256,observedAt:record.observedAt,rules:r};
}

export async function compareAgent(data,options,trials,inspect,engine=process.env.JLCEDA_PLACEMENT_ENGINE){
  requireFact(!options.groundPlane&&!options.eagleBoard,'AGENT_TRACE_PAIR_REQUIRED');
  const ruleCapture=await capturedRules(data,options);
  const result={version:engineVersion,ruleCapture,scope:'offline-trace-control',writable:false,nativeMutationRequested:false,
    sourceHashes:data.hashes,blindGeometryDigest:trials.blindGeometryDigest,placements:[],runs:[],hybrids:[],radius:data.radius};
  const settings={edgeClearance:options.edgeGapMM,componentClearance:options.partGapMM,
    keepouts:options.keepouts,distances:options.distances};
  const source=benchmarkFrame(data,options,false),blank=benchmarkFrame(data,options,true);
  const ctx=placementContext(blank,settings);
  const run=async(frame,tag,control,moving=[])=>{
    const p=agentProjection(frame,ruleCapture.rules,data.radius);
    const {request,coverage,demands}=agentRequest(p,frame,options,control,moving,ctx);
    const start=Date.now();
    let solve;
    try{
      solve=await solveAndCheck(p.snapshot,request,engine);
    }catch(error){
      if(error.code!=='SOLVER_TIMEOUT')throw error;
      solve={report:{status:'timeout',reason:'SOLVER_TIMEOUT',states:null},checks:[],writable:false};
    }
    const report=solve.report;
    const group={tag,components:frame.components.map(benchComponent),lines:[],vias:[],connections:demands,
      coverage,connectedEdges:0,status:'incomplete'};
    const record={tag,input:p.board,aliases:Object.fromEntries(p.aliases),request,solve,elapsedMs:Date.now()-start,
      group,partialCount:Math.max(0,...(report.attempts??[]).map(a=>a.partialRoutes?.length??0))};
    result.runs.push(record);
    if(report.status!=='pass')return;
    const c=report.candidates[0];
    requireFact(solve.checks.some(k=>k.candidateId===c.id&&k.status==='pass')&&routeWitness(p.snapshot,request,c),
      'AGENT_ROUTE_WITNESS');
    let actual=frame;
    if(moving.length){
      const poses=c.board.components.map(v=>{
        const part=ctx.byId.get(p.aliases.get(v.ref));
        return {...label(part),x:v.anchor[0],y:v.anchor[1],rotation:frame.components.find(q=>q.ref===part.ref).rotation};
      });
      const test=qualifyPlacement(ctx,poses,tag);
      if(test.status!=='candidate'){record.issues=test.issues;return;}
      actual=locate(blank,test);
      group.components=actual.components.map(benchComponent);
    }
    const holes=c.routes.flatMap(d=>d.vias??[]);
    const lines=splitTraces(c.routes.flatMap(d=>d.routes),holes,actual.components.flatMap(q=>q.terminals));
    group.lines=lines.map(l=>[l.net,l.layer,l.startX,l.startY,l.endX,l.endY,l.lineWidth]);
    group.vias=holes.map(v=>[v.net,...v.at,v.drill,v.diameter]);
    group.connectedEdges=c.routes.length;
    group.status='found';
  };
  const [,b,c]=trials.groups.filter(g=>!g.congestion&&!g.edgeOnlyReview);
  await run(source,'fixed-original',b);
  if(c){
    const starting=qualifyPlacement(ctx,c.components.map(q=>label({...q,key:q.ref})),'fixed-initial');
    if(starting.status==='candidate'){
      const placed=locate(blank,starting);
      await run(placed,'fixed-initial',c);
      for(const keys of options.groups??[])await run(placed,'joint/'+keys.join('+'),c,keys);
    }else result.fixedInitialBlocked={code:starting.code,issues:starting.issues};
  }
  const seed=neutralSeed(blank,settings);
  if(!seed)result.seedBlocked=true;
  for(const [name,base] of [['neutral',seed],['original',source]]){
    if(!base)continue;
    const p=agentProjection(base,ruleCapture.rules,data.radius);
    result[name]={board:p.board,aliases:Object.fromEntries(p.aliases)};
    for(const spread of [false,true]){
      const sim=await simulatePlacement(p.snapshot,spread,engine);
      const tag=name+(spread?'/spread':'/normal');
      const test=simulation(ctx,p,sim,tag);
      result.placements.push(test.record);
      if(test.ready){
        // Fully separate cross-over: the reference placement cannot inherit
        // this result. Only the initial order, before any retries, is shared.
        const hybrid=trial(test.frame,options,'mixed/'+tag);
        result.hybrids.push(hybrid);
        await run(test.frame,tag,hybrid);
      }
    }
  }
  const compared=[...result.runs.map(r=>r.group).filter(g=>g.status==='found'),...result.hybrids];
  const checks=compared.length?await inspect(compared):[];
  requireFact(checks.length===compared.length,'AGENT_CHECK_COUNT');
  for(const [i,g] of compared.entries()){
    g.check=checks[i];
    g.metrics=measureCopper(g,options.groundNets);
    g.loops=criticalLoops(g,trials.links);
    if(g.loops.status==='unresolved')g.check.eligible=false;
  }
  return result;
}

export function agentSummary({version,scope,placements,runs,seedBlocked,radius,ruleCapture,hybrids,fixedInitialBlocked}){
  return {version,scope,ruleCapture,seedBlocked:!!seedBlocked,fixedInitialBlocked,radius,
    fixedOriginalVerified:runs.some(r=>r.tag==='fixed-original'&&r.group.check?.eligible),
    independentReplanVerified:runs.some(r=>r.tag.startsWith('neutral/')&&r.group.check?.eligible),
    strictDrc:null,manufacturingReady:false,
    hybrids:hybrids.map(g=>({tag:g.tag,requested:g.coverage.demands,returned:g.connectedEdges,
      remaining:g.check.remaining,eligible:g.check.eligible,loopMm:g.loops.worstMm??null,...g.metrics})),
    placements:placements.map(({tag,ready,moved,metrics,issues})=>({tag,ready,moved,metrics,issues:issues.length})),
    routes:runs.map(({tag,group:g,solve,partialCount,elapsedMs,issues})=>({tag,elapsedMs,
      eligible:g.check?.eligible===true,reason:issues?.length?'placement':solve.report.reason,
      solverStatus:solve.report.status,states:solve.report.states,partialCount,
      requested:g.coverage.demands,returned:g.connectedEdges,checked:!!g.check,remaining:g.check?.remaining,
      geometryIssues:g.check?.issueCount,loopMm:g.loops?.worstMm??null,...g.metrics}))};
}
