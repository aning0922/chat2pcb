import {readFile,writeFile,mkdir,realpath,stat,readdir} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod/v3';
import {batchMismatchProof} from './stopping.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {constraintsSchema} from './placement.mjs';
import {placementPreview} from './placement-preview.mjs';
import {previewHtml} from './placement-report.mjs';
import {qualifyTransfer,rebindPlacedBoard,planPlacedRoutes,unchangedRules,clearanceRejection} from './native-transfer.mjs';
import {optimizeConnections} from './same-net.mjs';
import {measureLoops} from './loop-length.mjs';
import {p3Schemas} from './p3.mjs';
import {insetPlanes} from './pour-board.mjs';
import {VERSION} from './version.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
export const autoBoardInput=z.object({
 sourcePath:file,sourceCheckpointPath:file.optional(),outputDirectory:file,
 constraints:constraintsSchema,action:z.enum(['preview','run']).default('preview'),
 placement:z.enum(['auto','local','area','original','satellites','spread','compare']).default('auto'),
 routing:z.enum(['compare','native','joint']).default('compare'),
 optimizeSameNet:z.boolean().default(true),
 priority:z.enum(['decoupling','vias','length']).default('decoupling')
}).strict();
const options=z.object({workDirectory:file,layoutRequestId:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
 unit:z.enum(['mil','mm']),batch:z.unknown(),changeablePaths:z.array(z.number().int().min(0).max(31)).nonempty().max(32)}).strict();
const stop=code=>{throw Object.assign(Error(code),{code});};
const ensure=(ok,code)=>{if(!ok)stop(code);};
const equal=(a,b)=>boardDigest(a)===boardDigest(b);
const read=async f=>{
 const st=await stat(f);ensure(st.isFile()&&st.size<=64*1024*1024,'INVALID_BOARD_FILE');
 return JSON.parse(await readFile(f,'utf8'));
};
const store=(dir,key,data)=>writeFile(path.join(dir,key+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
const bind=(j,workDirectory)=>({workDirectory,sessionId:j.sessionId,expectedProjectUuid:j.projectUuid,
 pcbDocumentUuid:j.pcbDocumentUuid,schematicUuid:j.schematicUuid,schematicPageUuid:j.schematicPageUuid});

// Prefer human-readable refs in recipes, but never guess when one label
// denotes another component's native key or several physical pads.
export function resolveBoardConstraints(frame,input){
 const config=constraintsSchema.parse(input);
 const exact=(list,key)=>{
  ensure(list.length===1,'CONSTRAINT_TARGET_NOT_UNIQUE');
  return list[0][key];
 };
 for(const item of [...config.locks,...config.ports])
  item.key=exact(frame.components.filter(c=>c.key===item.key||c.ref===item.key),'key');
 const pins=frame.components.flatMap(c=>c.terminals.map(t=>({label:c.ref+'.'+t.number,padId:t.padId})));
 for(const pair of config.distances)for(const end of ['from','to'])
  pair[end]=exact(pins.filter(t=>t.label===pair[end]||t.padId===pair[end]),'padId');
 return config;
}

export function boardVariants(report,placement,routing){
 const picks=(report.candidates??[]).filter(c=>c.trial?.status==='pass'&&
   (placement==='auto'||placement==='compare'||placement===c.source));
 const modes=routing==='compare'?['native','joint']:[routing];
 return picks.slice(0,placement==='compare'?3:1).flatMap((pick,i)=>modes.map(route=>({
  pick,route,name:placement==='compare'?(i+1)+'-'+pick.source+'-'+route:route
 })));
}

// Historical work records may be analysed but this command never writes
// to the editor. The caller must recheck a new board before using a plan.
export async function planConnections(request){
 const p=options.parse(request),dir=await realpath(p.workDirectory);
 const j=await read(path.join(dir,'work-project.json'));
 const layout=j.pcbActions?.['layout/'+p.layoutRequestId],r=layout?.result;
 ensure(j.kind==='task_work_project'&&j.path===path.join(dir,'work.eprj2')&&layout?.state==='completed'&&r?.status==='ok'&&
   r.fullPreservation?.status==='matched'&&r.comparison?.status==='matched'&&r.document?.projectUuid===j.projectUuid&&
   r.document.documentUuid===j.pcbDocumentUuid&&j.pcbRuleBaseline&&equal(layout.plan,j.pcbLayoutBaseline.plan),
   'BATCH_PLACEMENT_NOT_BOUND');
 const {batch}=p3Schemas.jlc_eda_route_pcb.parse({...bind(j,dir),requestId:'inspect',phase:'batch',unit:p.unit,batch:p.batch});
 const result=optimizeConnections({document:r.document,native:{...r.native,ruleConfiguration:j.pcbRuleBaseline},
   plan:layout.plan,batch,unit:p.unit,eligible:p.changeablePaths});
 return {...result,unit:p.unit,pluginVersion:VERSION,projectUuid:j.projectUuid,documentUuid:j.pcbDocumentUuid,
   writable:false,scope:'Unrouted layout checkpoint only. Recheck actual pads, copper and rules before any batch.'};
}

export function copperTotals(objects){
 const lines=objects.filter(o=>o.kind==='Line');
 const lengthMm=lines.reduce((n,o)=>n+Math.hypot(o.startX-o.endX,o.startY-o.endY),0)*.0254;
 return {lengthMm:Number(lengthMm.toFixed(5)),vias:objects.filter(o=>o.kind==='Via').length,lines:lines.length};
}

export function chooseBoard(results,priority='decoupling',{pendingSilk=false}={}){
 const eligible=results.filter(r=>r.status==='verified'&&r.remaining===0&&r.strictErrors===0&&r.persisted&&
    r.filesValid&&r.drillsMatched&&r.outlineMatched&&r.reviewCompleted&&r.pasteConflicts===0&&
    r.blockers===0&&(r.silkOutside===0||pendingSilk&&Number.isFinite(r.silkOutside)&&r.silkOutside>0&&r.labelMoves?.length)&&
    Number.isFinite(r.silkOverlaps)&&
    (r.critical?.status==='not_applicable'||r.critical?.status==='measured'&&
       Number.isFinite(r.critical.worstMm)&&Number.isInteger(r.critical.transitions))&&
    Number.isFinite(r.vias)&&Number.isFinite(r.annulusWarnings)&&Number.isFinite(r.lengthMm)&&r.lengthMm>0);
 const score=r=>{
  const critical=[r.critical.transitions??0,r.critical.worstMm??0];
  const order=priority==='vias'?[r.vias,...critical,r.lengthMm]:
   priority==='length'?[r.lengthMm,...critical,r.vias]:[...critical,r.vias,r.lengthMm];
  return [r.annulusWarnings,...order,r.silkOverlaps];
 };
 return eligible.sort((a,b)=>{
  const x=score(a),y=score(b);
  for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]-y[i];
  return a.route.localeCompare(b.route);
 })[0]??null;
}

// Every native action has an exclusive request file before dispatch. A
// failed write is never issued twice. The managed design flow may verify
// a known created plane, then continue with new steps on that same copy.
export async function autoBoard(request,adapter,hashFile,{signal,log=()=>{},groundNet,profile,resumeStage=false,replay}={}){
 ensure(adapter.headlessOnly,'HEADLESS_ONLY_REQUIRED');
 const p=autoBoardInput.parse(request),sourcePath=await realpath(p.sourcePath);
 const sourceCheckpointPath=await realpath(p.sourceCheckpointPath??path.join(path.dirname(sourcePath),'work-project.json'));
 const sourceSha256=await hashFile(sourcePath),checkpointSha256=await hashFile(sourceCheckpointPath);
 const history=await read(sourceCheckpointPath);
 ensure(history.circuit&&history.path===sourcePath&&/\.eprj2$/i.test(sourcePath),'SOURCE_CHECKPOINT_REQUIRED');
 ensure(!history.finish||history.finish.state==='closed'&&history.finish.sourceSha256===sourceSha256,'SOURCE_NOT_CLOSED');
 const directory=path.join(await realpath(path.dirname(p.outputDirectory)),path.basename(p.outputDirectory));
 if(!resumeStage)await mkdir(directory,{mode:0o700});
 else ensure(groundNet==='GND'&&p.action==='run'&&p.routing==='joint'&&p.placement==='auto'&&
   await realpath(directory)===directory,'BOARD_RESUME_SCOPE');
 const identity={sourceSha256,params:p};
 if(groundNet)identity.groundNet=groundNet;
 if(profile)identity.profile=profile;
 const key='board-'+boardDigest(identity).slice(0,16);
 const engine=adapter.env.JLCEDA_PLACEMENT_ENGINE;
 const verifySource=async()=>ensure(await hashFile(sourcePath)===sourceSha256&&await hashFile(sourceCheckpointPath)===checkpointSha256,'SOURCE_CHANGED');
 const info={pluginVersion:VERSION,renderMode:'headless',sourceSha256,checkpointSha256,directory,requestId:key,
    action:p.action,routing:p.routing,priority:p.priority,productionReady:false,results:[]};
 const inputReceipt={...p,sourcePath,sourceCheckpointPath,sourceSha256,checkpointSha256,groundNet,profile};
 let resume,priorGrid=false;
 const saveResult=(dir,value)=>store(dir,resumeStage?'resumed':'result',value);
 if(resumeStage){
  const prior=await read(path.join(directory,'result.json')),failed=prior.results[0];
  const clean=x=>JSON.parse(JSON.stringify(x));
  ensure(equal(await read(path.join(directory,'input.json')),clean(inputReceipt))&&prior.requestId===key&&
    prior.status==='blocked'&&prior.results.length===1&&prior.pluginVersion===VERSION&&failed?.status==='blocked'&&
    failed.name==='joint'&&((['ground-2','ground-1'].includes(failed.phase)&&failed.code==='PLANE_VERIFICATION_INCOMPLETE')||
      (failed.phase==='joint-trial'&&['CRITICAL_EXISTING_TRACE_JUNCTION','JOINT_TRIAL_FAILED'].includes(failed.code))),'BOARD_RESUME_EVIDENCE');
  resume=failed.phase;
  priorGrid=failed.code==='JOINT_TRIAL_FAILED';
 }
 const run=async(dir,label,cmd,input)=>{
  signal?.throwIfAborted();await verifySource();
  if(resume){
   const old=await read(path.join(dir,label+'-request.json')),response=await read(path.join(dir,label+'.json'));
   ensure(old.tool===cmd&&equal(old.input,JSON.parse(JSON.stringify(input))),'BOARD_RESUME_INPUT');
   if(label!==resume){
    ensure(response.status==='ok','BOARD_RESUME_INCOMPLETE');return response;
   }
   ensure(cmd==='route_pcb'&&input.phase==='plane'&&response.code==='PLANE_VERIFICATION_INCOMPLETE'&&
     response.creation?.status==='ok'&&response.rebuild?.status==='ok'&&response.priorCopper?.status==='matched'&&
     response.boundary?.primitiveId===response.creation.id,'BOARD_RESUME_NO_REPLAY');
   label='verify-'+label;input={...input,phase:'verify_plane'};resume=null;
  }
  await store(dir,label+'-request',{tool:cmd,input,at:new Date().toISOString()});
  log(path.basename(dir),label,'started');
  const r=await adapter.dispatch('jlc_eda_'+cmd,input);
  await store(dir,label,r);log(path.basename(dir),label,r.status,r.code);
  ensure(r.status==='ok',r.code??('FAILED_'+label.toUpperCase()));
  return r;
 };
 if(!resumeStage)await store(directory,'input',inputReceipt);
 try{
  const doc=await run(directory,'doctor','doctor',{});
  ensure(doc.editorConnected&&doc.backgroundCalling?.headlessOnly,'HIDDEN_EDITOR_UNAVAILABLE');
  info.editorVersion=doc.installedVersion;
  const opened=await run(directory,'capture','read_board_snapshot',{path:sourcePath});
  ensure(opened.sourceSha256===sourceSha256&&opened.resourceCleanup?.status==='ok'&&
    opened.resourceCleanup?.sessionNoLongerAlive&&opened.layers===2&&opened.lines===0&&opened.vias===0,'BOARD_CAPTURE_UNVERIFIED');
  const frame=await read(resumeStage?path.join(directory,'snapshot.json'):opened.snapshotPath);
  ensure(frame.sourceSha256===sourceSha256&&frame.fingerprint===opened.fingerprint,'SNAPSHOT_CHANGED');
  if(!resumeStage)await store(directory,'snapshot',frame);
  const constraints=resolveBoardConstraints(frame,p.constraints);
  if(!resumeStage)await store(directory,'constraints',constraints);
  const report=resumeStage?await read(path.join(directory,'placement.json')):
    replay?replay.placement(frame):await placementPreview(frame,constraints,{engine,signal,preferred:p.placement,keepPoses:p.placement==='compare',profile});
  if(!resumeStage)await store(directory,'placement',report);
  if(!resumeStage&&report.status==='preview')await writeFile(path.join(directory,'placement.html'),previewHtml(report),{flag:'wx',mode:0o600});
  const variants=boardVariants(report,p.placement,p.routing);
  ensure(variants.length,report.code??report.candidates?.[0]?.trial?.code??'NO_VERIFIED_PLACEMENT');
  for(const {pick} of variants)qualifyTransfer(frame,constraints,report,pick,sourceSha256,profile);
  info.placement={mode:p.placement,variants:variants.map(({pick,route,name})=>({source:pick.source,
    fingerprint:pick.fingerprint,trial:pick.trial.selection,route,name})),
    alternatives:report.candidates.map(c=>({source:c.source,status:c.trial.status}))};
  const rules=unchangedRules(frame.rules);
  if(p.action==='preview'){
   await verifySource();
   const preview={...info,status:'preview',nativeDesignMutationRequested:false};
   await store(directory,'result',preview);return preview;
  }
  const circuit=history.circuit;
  for(const {pick,route,name} of variants){
   signal?.throwIfAborted();
   const dir=path.join(directory,name),work=path.join(dir,'work'),fab=path.join(dir,'manufacturing'),id=key+'-'+name;
   if(!resumeStage)await mkdir(dir,{mode:0o700});
   else ensure(await realpath(dir)===dir&&await realpath(work)===work,'BOARD_RESUME_SCOPE');
   let phase='derive';
   const call=(label,cmd,params)=>{phase=label;return run(dir,label,cmd,params);};
   const entry={name,placement:pick.source,route,work,renderMode:'headless',status:'pending',productionReady:false};
   info.results.push(entry);
   try{
    const derived=await call('derive','derive_work_project',{renderMode:'headless',sourcePath,sourceCheckpointPath,
     sourcePcbState:'synchronized_unrouted',outputDirectory:work,circuit,requestId:id});
    const j=await read(path.join(work,'work-project.json'));
    ensure(derived.derivationVerified&&j.requestId===id&&j.renderMode==='headless'&&j.path===path.join(work,'work.eprj2'),
      'DERIVATION_NOT_VERIFIED');
    const target=bind(j,work);
    let rb;
    for(const mode of ['plan','apply','verify'])rb=await call('layout-'+mode,'layout_pcb',
     {...target,phase:mode,requestId:id+'-layout',strategy:'manual',layout:pick.layout});
    const preflightResume=resume==='joint-trial';
    if(preflightResume){
     // The offline batch planner stopped before any route request. Prove
     // that no write was even submitted, then re-read the live placement.
     const entries=await readdir(dir);
     const rejected=priorGrid&&clearanceRejection(await read(path.join(dir,'joint.json')),
       await read(path.join(dir,'measured.json')),pick);
     ensure((!priorGrid||rejected)&&canResumeUnsent(j,id,entries,rejected),'BOARD_RESUME_UNSENT_REQUIRED');
     resume=null;
     rb=await call('layout-recheck','layout_pcb',{...target,phase:'verify',requestId:id+'-layout',
       strategy:'manual',layout:pick.layout});
    }
    const measured=rebindPlacedBoard(frame,report,pick,rb,sourceSha256,constraints,profile);
    if(preflightResume)ensure(equal(JSON.parse(JSON.stringify(measured)),await read(path.join(dir,'measured.json'))),'BOARD_RESUME_MEASUREMENTS');
    ensure(measured.nativeBinding.projectUuid===target.expectedProjectUuid&&
      measured.nativeBinding.documentUuid===target.pcbDocumentUuid,'TARGET_CHANGED');
    if(!resumeStage)await store(dir,'measured',measured);
    const config=await call(preflightResume?'rules-recheck':'rules','configure_pcb_rules',
      {...target,requestId:id+'-rules',phase:preflightResume?'verify':'apply',rules});
    ensure(equal(config.native.ruleConfiguration,frame.rules)&&equal(config.native.objects,rb.native.objects),'RULE_OR_COPPER_CHANGED');
    let plan,remainingBatch;
    if(route==='native'){
     plan={phase:'native',routing:{nets:frame.nets.filter(n=>n&&frame.components.flatMap(c=>c.terminals).filter(p=>p.net===n).length>1),
       ignoreNets:[],layers:[1,2],existingPrimitiveMode:'keep',cornerStyle:0,optimization:0,waitMs:120000}};
    }else{
     phase='joint-trial';
     const trial=replay?await replay.trial(measured,pick,rb):await planPlacedRoutes(measured,pick,engine,{signal,profile,optimize:p.optimizeSameNet,readback:rb});
     if(!resumeStage||preflightResume)await store(dir,priorGrid?'joint-recheck':'joint',trial);
     ensure(trial.status==='verified'&&trial.check.status==='pass'&&trial.copper.status==='matched','JOINT_TRIAL_FAILED');
     if(trial.optimization)entry.optimization={status:trial.optimization.status,examined:trial.optimization.examined,
       changes:trial.optimization.changes,code:trial.optimization.code};
     plan={phase:'batch',batch:trial.batch};
     remainingBatch=trial.remainingBatch;
    }
    let wire;
    try{
     wire=await call('route','route_pcb',{...target,requestId:id+'-route',unit:'mil',...plan});
    }catch(e){
     if(profile?.composed&&plan.phase==='batch'&&e.code==='PCB_ROUTING_NOT_APPLIED_OR_OUTCOME_UNKNOWN'){
      const state=await read(path.join(work,'work-project.json'));
      if(batchMismatchProof(state,state.pcbActions?.['route/'+id+'-route'])){
       const kept=await run(dir,'preserve-failed-batch','stop_work_project',{...target,circuit,
        requestId:'keep-'+id,routeRequestId:id+'-route',mode:'batch_readback_mismatch'});
       ensure(kept.operationSucceeded===false&&kept.designReady===false&&kept.preservedStageOnly&&
        kept.persistenceVerified&&kept.closed?.sessionNoLongerAlive,'BATCH_PRESERVATION_UNPROVEN');
       entry.failurePreserved=true;
      }
     }
     throw e;
    }
    ensure(wire.fullPreservation?.status==='matched'&&!wire.nonTargetChanges?.length&&!wire.positionChanges?.length,
      'ROUTE_PRESERVATION_UNVERIFIED');
    if(remainingBatch){
     const extra=await call('route-rest','route_pcb',{...target,requestId:id+'-rest',unit:'mil',
       phase:'batch',batch:remainingBatch});
     ensure(extra.fullPreservation?.status==='matched'&&!extra.nonTargetChanges?.length&&!extra.positionChanges?.length,
       'ROUTE_PRESERVATION_UNVERIFIED');
     entry.batchSizes=[plan.batch.paths.length,remainingBatch.paths.length];
    }
    if(groundNet){
     const b=pick.layout.board;
     ensure(groundNet==='GND'&&frame.nets.includes(groundNet)&&pick.layout.unit==='mil'&&b.layers===2&&
       !b.mountingHoles?.length&&!constraints.keepouts?.length&&!b.cornerRadius&&
       !frame.outline&&frame.components.flatMap(c=>c.terminals).filter(t=>t.net===groundNet).length>=2,
       'DESIGN_UNPROVEN_BOUNDARY');
     const bounds=[b.x,b.y-b.height,b.x+b.width,b.y];
     const planes=insetPlanes(config.native.ruleConfiguration.config,bounds,0,groundNet,[2,1]);
     entry.planes=[];
     for(const plane of planes){
      const fill=await call('ground-'+plane.layer,'route_pcb',{...target,phase:'plane',unit:'mil',
        requestId:id+'-gnd-'+plane.layer,plane});
      ensure(fill.priorCopper?.status==='matched'&&fill.fullPreservation?.status==='matched'&&
        fill.rebuild?.status==='ok'&&fill.fills?.length&&fill.boundary?.net===groundNet,'DESIGN_PLANE_PROOF');
      entry.planes.push({layer:plane.layer,net:groundNet,id:fill.boundary.primitiveId,name:plane.name});
     }
    }
    const check=await call('check','check_pcb',{...target,circuit});
    const fin=await call('finish','finish_work_project',{...target,circuit,requestId:id+'-finish'});
    const disk=fin.disk,boardSha256=await hashFile(j.path);
    const persisted=!!(fin.persistenceVerified&&fin.editorWindowDestroyed&&disk?.persistenceVerified&&
      disk.reopened?.sourceSha256===boardSha256&&disk.rulesMatched&&disk.fullArchive?.status==='matched'&&
      disk.copperCheckpoint?.status==='matched'&&disk.layout?.status==='matched');
    Object.assign(entry,{persisted,boardSha256,remaining:disk?.copper?.remainingConnections,strictErrors:disk?.drc?.errors?.length,
      ...copperTotals(disk?.native?.objects??[])});
    ensure(persisted&&check.boardReady&&fin.designReady&&disk.copper.fullyConnected&&entry.remaining===0&&
      disk.drc.strict&&entry.strictErrors===0,'ROUTED_BOARD_NOT_READY');
    if(groundNet)ensure(entry.planes.every(p=>disk.native.objects.some(o=>o.kind==='Pour'&&o.layer===p.layer&&
       o.net===groundNet&&o.pourName===p.name&&o.primitiveId===p.id)&&disk.native.objects.some(o=>
       o.kind==='Poured'&&o.layer===p.layer&&o.pourPrimitiveId===p.id&&o.pourFills?.length)), 'DESIGN_GROUND_REOPEN');
    entry.critical=measureLoops(frame.roles,disk.document,groundNet?
      {...disk.native,objects:disk.native.objects.filter(o=>!['Pour','Poured'].includes(o.kind))}:disk.native);
    const out={sourcePath:j.path,outputDirectory:fab,requestId:id+'-fab'};
    const exp=await call('export','export_manufacturing',{...out,phase:'generate'});
    ensure(exp.sourceUnchanged&&exp.designUnchanged&&exp.deliveryGenerated&&exp.sourceSha256===boardSha256,'EXPORT_UNVERIFIED');
    const review=await call('dfm','export_manufacturing',{...out,phase:'review_dfm'});
    const checks=await read(path.join(fab,'checks.json')),faces=Object.values(review.summary??{});
    const fabSha256=await hashFile(path.join(fab,'fabrication.zip'));
    ensure(review.reviewCompleted&&review.gerberSha256===fabSha256&&checks.sourceSha256===boardSha256&&
      review.sourceSha256===boardSha256&&await hashFile(j.path)===boardSha256&&completeFaces(faces),'DFM_UNVERIFIED');
    const count=code=>checks.issues.filter(q=>q.code===code).length;
    Object.assign(entry,{manufacturing:fab,fabSha256,filesValid:checks.filesValid,drillsMatched:checks.drillCheck?.matched,
      outlineMatched:checks.outlineCheck?.matched,reviewCompleted:review.reviewCompleted,
      blockers:checks.issues.filter(q=>['blocking','error'].includes(q.severity)).length+
       count('OPEN_EXPOSED_PAD_HOLE_PROCESS_CONFIRMATION')+count('VIA_FILL_CAP_CONFIRMATION_REQUIRED'),
      annulusWarnings:count('VIA_ANNULUS_EXPOSED_NEAR_PAD'),
      pasteConflicts:Math.max(count('OPEN_HOLE_UNDER_PASTE'),sum(faces,'openViaInPaste')),
      silkOverlaps:sum(faces,'silkOverlapOpenings'),silkOutside:sum(faces,'silkOutsideBoardAreaMm2'),
      labelMoves:review.silkPlan?.moves?.map(x=>x.ref),status:'verified'});
   }catch(error){
    Object.assign(entry,{status:'blocked',phase,code:error.code??'BOARD_STAGE_FAILED'});
    log(route,phase,'blocked',entry.code);
   }
   await verifySource();if(!resume)await saveResult(dir,entry);
  }
  const winner=chooseBoard(info.results,p.priority);
  const labelsOnly=groundNet&&!winner&&chooseBoard(info.results,p.priority,{pendingSilk:true});
  const result={...info,status:labelsOnly?'silk_pending':!winner?'blocked':info.results.some(v=>v.status==='blocked')?'partial':info.results.length>1?'compared':'verified',
    selected:winner?.name??null,workProject:winner?path.join(winner.work,'work.eprj2'):null,
    nextAction:labelsOnly?'等待位号修复与重新导出。请使用最终复验的制造文件。':'Review silk, hole exposure, assembly orientation and physical fit. No manufacturing approval.'};
  if(!resume)await saveResult(directory,result);
  return result;
 }catch(e){
  const result={...info,status:'blocked',code:e.code??'BOARD_INPUT_UNVERIFIED'};
  if(!resume)await saveResult(directory,result);
  return result;
 }
}
function completeFaces(faces){
 return faces.length===2&&faces.every(f=>['openViaInPaste','silkOverlapOpenings','silkOutsideBoardAreaMm2'].every(k=>Number.isFinite(f[k])));
}
function sum(faces,k){return faces.reduce((s,f)=>s+f[k],0);}

export function canResumeUnsent(j,id,entries,rejected=false){
 const actions=j.pcbActions??{};
 return j.renderMode==='headless'&&j.requestId===id&&j.bindingStatus==='verified'&&
   !j.finish&&!j.pcbCopperBaseline&&!j.pcbRepairBaseline&&Object.keys(actions).length===2&&
   actions['layout/'+id+'-layout']?.state==='completed'&&actions['rules/'+id+'-rules']?.state==='completed'&&
   (!rejected||entries.includes('joint.json'))&&
   !entries.some(k=>(!rejected||k!=='joint.json')&&/^(?:joint[-.]|route[-.]|ground-|check[-.]|finish[-.]|layout-recheck|rules-recheck)/.test(k));
}
