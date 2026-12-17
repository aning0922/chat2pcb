// Explicit full-board reroute. Import a verified exchange copy, write only
// to a second, exclusively created local project, then audit a disk reopen.
import path from 'node:path';
import {copyFile,mkdir,mkdtemp,readFile,realpath,stat,writeFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {constants} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {z} from 'zod/v3';
import {boardDigest} from './board-snapshot.mjs';
import {poseKey,trigger,tryControl,feedbackOptions,variants,pickNative,compareScores} from './reroute-feedback.mjs';
import {withFreshRead} from './resources.mjs';
import {scripts} from './native-scripts.mjs';
import {manufactureScript} from './manufacturing.mjs';
import {pcbScript} from './pcb.mjs';
import {routingScript,readOwnedRouting} from './p3.mjs';
import {prepareReroute,benchmarkBoard,cam} from './bench-board.mjs';
import {repairScript} from './local-repair.mjs';
import {protectedViaIds,originalRefs,matchDrillRecords,checkNoPourRegions} from './board-diagnostics.mjs';
import {localObjects,inspectTrackRules} from './inspect-local.mjs';
import {checkPlacedGeometry,reviewReroute} from './bench-reopen.mjs';
import {criticalLoops,measureCopper} from './bench-trials.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
export const rerouteInput=z.object({action:z.enum(['run','inspect-local']),alignDesignators:z.boolean().optional(),benchmarkRequest:file,
  feedback:feedbackOptions,source:file,boardName:z.string().min(1).max(100).optional(),hostProject:file,outputDirectory:file}).strict();
const need=(condition,code)=>{if(!condition)throw Object.assign(Error(code),{code});};
const store=async(dir,name,data)=>{
  const f=path.join(dir,name+'.json');
  await writeFile(f,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
  return f;
};
const load=async file=>JSON.parse(await readFile(file,'utf8'));

function bindDoc(doc,plan,standalone){
  need(doc.status==='ok'&&!doc.truncated&&doc.components.length===plan.components.length-standalone.length,
    'NATIVE_COMPONENT_COUNT');
  const byRef=new Map(plan.components.filter(c=>!standalone.includes(c.ref)).map(c=>[c.ref,c]));
  for(const c of doc.components){
    const p=byRef.get(c.designator);
    need(p&&c.layer===p.layer&&Math.hypot(p.x-c.x,p.y-c.y)<.01&&
      Math.abs((c.rotation-p.rotation+540)%360-180)<.001,'NATIVE_POSE');
    byRef.delete(c.designator);
    const pins=c.pins.slice();
    for(const pad of p.pads){
      if(pad.number.startsWith('@via-'))continue;
      const i=pins.findIndex(v=>String(v.number)===pad.number.split('~')[0]&&
        (v.net??'')===pad.net&&v.layer===pad.layer&&Math.hypot(v.x-pad.x,v.y-pad.y)<.12);
      need(i>=0,'NATIVE_PAD_BINDING');
      pins.splice(i,1);
    }
    need(!pins.length,'NATIVE_EXTRA_PAD');
  }
}

export async function boardTarget(a,info,sid,name){
  const boards=info.boards.filter(b=>b.name===name);
  need(boards.length===1&&boards[0].schematicPageUuids.length===1,'NATIVE_BOARD_AMBIGUOUS');
  const b=boards[0];
  const t={sessionId:sid,expectedProjectUuid:info.project.uuid,pcbDocumentUuid:b.pcbDocumentUuid,
    schematicUuid:b.schematicUuid,schematicPageUuid:b.schematicPageUuids[0],schematicPageUuids:b.schematicPageUuids};
  const active=await a.invoke(sid,scripts.focus({...t,documentUuid:t.pcbDocumentUuid,kind:'pcb'}));
  need(active.status==='ok','NATIVE_PCB_UNAVAILABLE');
  return t;
}

export async function rerouteBoard(request,a,hashFile,mechanicalTrial){
  need(a.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const q=rerouteInput.parse(request),dir=q.outputDirectory;
  need((await stat(q.benchmarkRequest)).size<=262144,'BENCH_REQUEST_SIZE');
  const bench=await load(q.benchmarkRequest);
  if(bench.gapControl)need(q.action==='inspect-local','GAP_INSPECT_ONLY');
  if(bench.powerRefine)need(q.action==='inspect-local','POWER_INSPECT_ONLY');
  need(bench.captureDirectory&&!bench.compareAgent&&!bench.groundPlane,'CAPTURE_TRACE_PROFILE_REQUIRED');
  await mkdir(dir,{mode:0o700});
  if(mechanicalTrial)need(q.action==='inspect-local'&&!q.alignDesignators&&
    await hashFile(q.source)===mechanicalTrial.sourceHash,'MECHANICAL_SOURCE_REQUIRED');
  const evaluate=(file,feedback,motion)=>benchmarkBoard(file,feedback,motion,q);
  let first=await evaluate(await store(dir,'benchmark',{...bench,outputDirectory:path.join(dir,'comparison')}),undefined,mechanicalTrial);
  let track;
  if(q.action==='inspect-local'){
    const routingFile=path.join(bench.captureDirectory,'routing.json');
    const original=await load(routingFile);
    need(await hashFile(routingFile)===first.sourceHashes['routing.json'],'CAPTURE_CHANGED');
    track=inspectTrackRules(original.ruleConfiguration,first.profile.rules);
    const adapt=track&&track.width!==track.requested;
    if(adapt||(!first.congestion&&first.profile.congestion==='auto')){
      const {differentialPairs,...baseRules}=first.profile.rules;
      const adjusted={...bench,rules:{...baseRules,clearance:first.profile.nativeSpacing?'native':first.profile.rules.clearance,
        width:track?.width??first.profile.rules.width},
        congestion:first.profile.congestion==='off'?'off':'always',outputDirectory:path.join(dir,'inspection')};
      const retry=await evaluate(await store(dir,'inspection-request',adjusted),undefined,mechanicalTrial);
      need(boardDigest(first.sourceHashes)===boardDigest(retry.sourceHashes),'CAPTURE_CHANGED');
      first=retry;
    }
  }
  const policy=q.feedback;
  need(!policy.maxLoopMM||first.profile.loops.length,'LOOP_LIMIT_WITHOUT_ENDPOINTS');
  const trialsFile=path.join(first.outputDirectory,'trials.json');
  const digest=await hashFile(trialsFile);
  const initial=await load(trialsFile);
  if(q.action==='inspect-local'){
    const pick=first.congestion?.inspection??first.congestion?.best??first.congestion?.diagnostic;
    const plan=initial.groups.find(g=>g.tag===pick?.tag);
    if(bench.gapControl)need(plan?.tag===initial.reference?.selected&&plan?.check?.eligible,'GAP_NO_GAIN');
    if(bench.powerRefine)need(plan?.quality&&initial.quality?.baseline&&plan.check?.eligible,'NO_POWER_GAIN');
    need(pick&&plan&&digest===await hashFile(trialsFile)&&
      boardDigest(first.sourceHashes)===boardDigest(initial.sourceHashes),'NO_LOCAL_CANDIDATE');
    if(mechanicalTrial){
      const c=plan.components.find(p=>p.ref===mechanicalTrial.ref);
      need(pick.geometryPass&&c?.locked&&c.x===mechanicalTrial.after[0]&&c.y===mechanicalTrial.after[1]&&
        plan.congestion?.base!=='B'&&boardDigest(plan)===mechanicalTrial.planDigest,'MECHANICAL_PLAN_CHANGED');
    }
    let objects;
    try{objects=localObjects(plan,first);}
    catch(error){
      await store(dir,'selection',{status:'blocked',code:error.code,selected:null,inspectionOnly:true,
        manufacturingReady:false,nativeMutationRequested:false,tag:plan.tag,mechanical:first.mechanical,
        blocked:first.blocked,bindings:first.bindings,issues:plan.check.issues,unresolved:plan.check.disconnected});
      throw error;
    }
    await store(dir,'intent',{action:q.action,track,tag:plan.tag,digest,objects:objects.length,
      sha256:boardDigest(objects),selected:null,manufacturingReady:false});
    let result=await runCopy({q,dir,bench,report:first,trials:initial,plan,inputDigest:digest,a,hashFile,objects,track,mechanicalTrial});
    let current={dir,report:first,trials:initial,plan};
    const history=[],seenCopper=new Set([boardDigest(objects)]);
    for(let i=0;i<2&&first.profile.denseFeedback&&first.profile.nativeSpacing&&!mechanicalTrial&&!q.alignDesignators&&
       !first.identity.protectedVias?.length&&!first.identity.edgeContacts?.length&&
       result.status==='incomplete'&&result.persisted.matched&&!result.strictErrors.length&&
       result.comparison==='matched'&&!result.remaining.length&&result.loops.status!=='unresolved'&&
       !result.copper.shorts.length&&!result.copper.unresolved.length&&
       result.geometryIssues.length===1&&result.geometryIssues[0]==='LOCAL_COPPER_CHANGED';i++){
      const proposal=await replayCandidate(current.dir,bench,current.report,current.trials,current.plan,
        result,hashFile,plan,seenCopper);
      if(!proposal)break;
      history.push({tag:current.plan.tag,diskHash:result.diskHash,geometryIssues:result.geometryIssues,
        review:path.join(current.dir,'review','review.json')});
      current=proposal;
      result=await runCopy({q,bench,a,hashFile,track,...proposal});
    }
    if(history.length)result={...result,reprojection:true,history};
    const selection={status:result.status,inspectionOnly:true,selected:null,manufacturingReady:false,
      tag:result.tag,track,strictErrors:result.strictErrors,geometryIssues:result.geometryIssues,diskHash:result.diskHash,
      ...(result.reprojection?{reprojection:true,history,finalDirectory:current.dir}:{})};
    await store(dir,'selection',selection);
    return {...result,...selection};
  }
  const seeds=first.placementSeeds??[];
  if(!first.preferred&&!seeds.length){
    const edge=first.identity.edgeContacts??[];
    const code=edge.length?'PLATED_EDGE_REVIEW':'NO_VERIFIED_PLACEMENT';
    await store(dir,'selection',{status:'blocked',code,selected:null,attempts:[],input:first.sourceHashes,
      mechanical:first.mechanical,bindings:first.bindings,edgeContacts:edge,edgeReview:first.edgeReview,congestion:first.congestion,blocked:first.blocked,issues:initial.groups[1].check.issues,
      unresolved:initial.groups[1].check.disconnected,eligible:false,manufacturingReady:false});
    need(false,code);
  }
  const seen=new Set(),results=[],attempts=[],search=[];
  const sourceHash=await hashFile(q.source);
  let report=first,previous,reason;
  for(let round=1;round<=policy.maxAttempts;round++){
    let folder=dir;
    const seed=seeds[round-1];
    if(seeds.length&&!seed){reason={type:'no-new-verified-pose',retry:false};break;}
    if(round>1){
      folder=path.join(dir,'retry-'+round);
      await mkdir(folder,{mode:0o700});
    }
    if(round>1&&!seed){
      const choices=[];
      if(tryControl(previous,reason,results)){
        const control=await evaluate(await store(folder,'control-input',{...bench,
          congestion:'off',outputDirectory:path.join(folder,'control')}));
        need(boardDigest(control.sourceHashes)===boardDigest(first.sourceHashes),'SOURCE_CHANGED');
        const group=control.preferred&&(await load(path.join(control.outputDirectory,'trials.json')))
          .groups.find(g=>g.tag===control.preferred.tag);
        const distinct=!!group&&!seen.has(poseKey(group));
        search.push({round,kind:'original-search-control',outputDirectory:control.outputDirectory,
          selected:control.preferred,distinct,trigger:reason.type});
        if(distinct)choices.push(control);
      }
      const settings=choices.length?[]:variants(first.profile,reason);
      for(const [i,patch] of settings.entries()){
        const trial=await evaluate(await store(folder,'input-'+i,{...bench,...patch,
          outputDirectory:path.join(folder,'candidate-'+i)}),{reason,previous,seen});
        need(boardDigest(trial.sourceHashes)===boardDigest(first.sourceHashes),'SOURCE_CHANGED');
        search.push({round,...patch,outputDirectory:trial.outputDirectory,selected:trial.preferred,
          targeted:trial.feedback.targetedTrials,score:trial.feedback.score});
        if(trial.preferred)choices.push(trial);
      }
      await store(folder,'search',search.filter(t=>t.round===round));
      if(!choices.length){reason={type:'no-new-verified-pose',retry:false};break;}
      report=choices.length===1?choices[0]:choices.sort((a,b)=>compareScores(a.feedback.score,b.feedback.score))[0];
    }
    const comparisonDirectory=report.outputDirectory;
    const trialsFile=path.join(comparisonDirectory,'trials.json'),inputDigest=await hashFile(trialsFile);
    const trials=await load(trialsFile),plan=trials.groups.find(g=>g.tag===(seed??report.preferred).tag);
    need((seed?seed.digest===boardDigest(plan)&&!report.preferred&&q.action==='run':
      plan?.check?.eligible&&plan.connectedEdges===plan.coverage.demands)&&
      plan.check.issueCount===0&&inputDigest===await hashFile(trialsFile)&&
      boardDigest(trials.sourceHashes)===boardDigest(first.sourceHashes),'ROUTE_PLAN_CHANGED');
    const pose=poseKey(plan);
    need(!seen.has(pose),'DUPLICATE_FEEDBACK_PLACEMENT');
    seen.add(pose);
    const moves=plan.components.flatMap(c=>{
      const old=(previous??initial.groups[0]).components.find(p=>p.ref===c.ref);
      need(old&&old.layer===c.layer&&old.locked===c.locked,'COMPONENT_BINDING_CHANGED');
      const at=p=>[p.x,p.y,p.rotation,p.layer];
      if(boardDigest(at(old))===boardDigest(at(c)))return [];
      need(!old.locked,'LOCK_CHANGED');
      return [{ref:c.ref,before:at(old),after:at(c)}];
    });
    await store(folder,'intent',{round,pose,inputDigest,trigger:reason,comparisonDirectory,moves,seed});
    // A new proposal is dispatched only after the previous copy has been
    // closed, independently reopened, checked and its own session released.
    need(await hashFile(q.source)===sourceHash,'SOURCE_CHANGED');
    let result;
    try{result=await runCopy({q,dir:folder,bench,report,trials,plan,inputDigest,a,hashFile});}
    catch(e){
      if(!seed||e.code!=='NATIVE_ROUTE_FAILED')throw e;
      const receipt=await load(path.join(folder,'capture','route.json'));
      const close=await load(path.join(folder,'capture','close.json'));
      if(receipt.status!=='ok'||receipt.nativeResult?.success!==false||close.status!=='closed')throw e;
      reason={type:'native-incomplete',retry:true,nets:receipt.nativeResult.failedNets??[]};
      attempts.push({round,pose,folder,comparisonDirectory,moves,tag:plan.tag,seed,status:'incomplete',trigger:reason});
      await store(folder,'outcome',attempts.at(-1));
      previous=plan;
      continue;
    }
    reason=trigger(result,plan,policy);
    attempts.push({round,pose,folder,comparisonDirectory,moves,tag:plan.tag,seed,
      status:result.status,diskHash:result.diskHash,trigger:reason,metrics:result.metrics,
      geometryIssues:result.geometryIssues,persisted:result.persisted,
      loops:result.loops,loopDelta:result.comparisonOfLoops,strictErrors:result.strictErrors,
      netlist:result.comparison,slotGaps:result.copper.slotGaps,work:result.work});
    results.push(result);
    await store(folder,'outcome',attempts.at(-1));
    previous=plan;
    if(!reason.retry)break;
  }
  const winner=pickNative(results,policy,first.profile.priority);
  const selected=winner?attempts.find(r=>r.work===winner.work).round:null;
  if(winner)need(await hashFile(winner.work)===winner.diskHash,'SELECTED_COPY_CHANGED');
  const stop=reason.retry?'attempt-limit':reason.type;
  need(await hashFile(q.source)===sourceHash,'SOURCE_CHANGED');
  const selection={status:winner?'verified':'incomplete',selected,stop,policy,attempts,search,sourceHash,
    sourceHashes:first.sourceHashes,manufacturingReady:false,work:winner?.work??null};
  await store(dir,'selection',selection);
  return {...(winner??results.at(-1)),...selection,outputDirectory:dir};
}

// An editor-created branch change invalidates the initial trial. If the
// entire difference lies inside an independently measured same-net corridor,
// propose the actual segments as a NEW candidate. No mutation of the first
// copy or its receipts. At most two distinct proposals, each on a fresh copy.
async function replayCandidate(parent,bench,first,initial,plan,result,hashFile,origin,seen){
  const source=path.join(parent,'capture');
  const actual=await cam({captureDirectory:source,nativeSpacing:true});
  const summary=await load(path.join(source,'summary.json'));
  need(await hashFile(result.work)===result.diskHash&&result.diskHash===summary.sourceSha256&&
    actual.hashes.fabrication===summary.sha256&&await hashFile(path.join(first.outputDirectory,'trials.json'))===
    (await load(path.join(source,'target.json'))).inputDigest,'REPROJECTION_SOURCE_CHANGED');
  const sorted=rows=>rows.map(v=>JSON.stringify(v)).sort();
  const vias=rows=>rows.map(([n,x,y,d,w])=>[n,...[x,y,d,w].map(v=>Math.round(v*10000))]);
  if(boardDigest(sorted(vias(plan.vias)))!==boardDigest(sorted(vias(actual.vias))))return null;
  const screen=await cam({comparePaths:[origin.lines,actual.lines]});
  await store(parent,'reprojection-screen',screen);
  if(!screen.bounded||!screen.changes.length)return null;
  const newPlan={...plan,tag:plan.tag+'/reprojected',lines:actual.lines,vias:actual.vias,
    derivedFrom:{tag:plan.tag,sha256:result.diskHash,hashes:actual.hashes,screen}};
  const trials={...initial,groups:[initial.groups[0],newPlan]};
  const [check]=await cam({...bench,rules:first.profile.rules,nativeSpacing:true,trials});
  if(!check.eligible||check.remaining||check.issueCount)return null;
  newPlan.check=check;
  newPlan.metrics=measureCopper(newPlan,first.profile.groundNets);
  newPlan.loops=criticalLoops(newPlan,trials.links);
  if(newPlan.loops.status==='unresolved'||newPlan.metrics.lengthMM>origin.metrics.lengthMM*1.01||
    newPlan.loops.loops.some((v,i)=>v.totalMm>plan.loops.loops[i].totalMm+.001))return null;
  const dir=path.join(parent,'reprojected'),outputDirectory=path.join(dir,'comparison');
  const inspection={...first.congestion.inspection,tag:newPlan.tag,...newPlan.metrics,loopMm:newPlan.loops.worstMm};
  const report={...first,outputDirectory,preferred:null,congestion:{inspection,planDigest:boardDigest(newPlan)}};
  const objects=localObjects(newPlan,report);
  if(seen.has(boardDigest(objects)))return null;
  seen.add(boardDigest(objects));
  await mkdir(dir,{mode:0o700});
  await mkdir(outputDirectory,{mode:0o700});
  const file=await store(outputDirectory,'trials',trials),inputDigest=await hashFile(file);
  await store(outputDirectory,'result',report);
  await store(dir,'intent',{action:'inspect-local',source:result.diskHash,inputDigest,tag:newPlan.tag,
    sha256:boardDigest(objects),objects:objects.length,manufacturingReady:false});
  return {dir,report,trials,plan:newPlan,inputDigest,objects};
}

async function runCopy({q,dir,bench,report,trials,plan,inputDigest,a,hashFile,objects,track,mechanicalTrial}){
  const comparisonDirectory=report.outputDirectory,captureDirectory=path.join(dir,'capture');
  const original=await cam({source:q.source,boardName:q.boardName,
    fabrication:path.join(bench.captureDirectory,'fabrication.zip')});
  need(original.hashes.fabrication===report.sourceHashes.fabrication,'FABRICATION_CHANGED');
  need(boardDigest(report.identity.contourMil??null)===boardDigest(original.identity.contourMil??null),
    'SOURCE_CONTOUR_CHANGED');
  if(report.profile.sourceRules)need(original.hashes.source===report.profile.sourceRules.sha256&&
    original.identity.boardName===report.profile.sourceRules.boardName,'NATIVE_RULE_SOURCE_CHANGED');
  if(original.identity.flex||report.identity.viaRegionsMil){
    need(q.action==='inspect-local'&&original.identity.flex&&
      boardDigest(original.identity.viaRegionsMil)===boardDigest(report.identity.viaRegionsMil)&&
      plan.components.every(c=>trials.groups[0].components.some(t=>t.ref===c.ref&&t.x===c.x&&t.y===c.y&&
        t.rotation===c.rotation&&t.layer===c.layer)),'FLEX_FIXED_LAYOUT_REQUIRED');
  }
  const protectedVias=original.identity.protectedVias??[];
  need(boardDigest(protectedVias)===boardDigest(report.identity.protectedVias??[]),'PROTECTED_VIA_SOURCE_CHANGED');
  const drills=matchDrillRecords(trials.groups[0],report,original);
  checkPlacedGeometry(trials.groups[0],drills.normalized);
  if(drills.aliases.length)await store(dir,'mechanical-bindings',drills.aliases);
  need(!report.identity.slots?.length||report.identity.slotRulesMM,'SLOT_RULES_UNAVAILABLE');
  const alignment=q.alignDesignators?report.bindings:undefined;
  if(q.alignDesignators)need(q.action==='inspect-local'&&alignment?.canAlign&&
    !original.identity.copperText&&!original.identity.standalonePads&&
    alignment.connectivitySha256===await hashFile(path.join(bench.captureDirectory,'connectivity.json'))&&
    alignment.aliases.length===original.identity.aliases?.length&&
    alignment.aliases.every(a=>original.identity.aliases.some(([sch,pcb])=>a.to===sch&&a.from===pcb)),
    'ALIGNMENT_NOT_PROVEN');
  const prepared=await prepareReroute(await store(dir,'prepare',{source:q.source,sourceSha256:original.hashes.source,
    boardName:q.boardName,outputDirectory:path.join(dir,'prepared')}),alignment,
    original.identity.witnessedDrops?.length||original.identity.flex?{pairedFabrication:path.join(bench.captureDirectory,'fabrication.zip'),
      fabricationSha256:original.hashes.fabrication}:undefined);
  if(alignment)await store(dir,'aligned',{aliases:alignment.aliases,source:prepared.sourceSha256,
    prepared:prepared.copySha256,connectivitySha256:alignment.connectivitySha256});
  const regions=original.identity.regionRecords??[];
  need(regions.length===original.identity.regions&&regions.every(v=>v.ruleType?.length===1&&v.ruleType[0]===7),
    'RETAINED_REGION_REQUIRES_REVIEW');
  need(!report.mechanical?.requiresAssemblyReview||q.action==='inspect-local','FIXED_THROUGH_BODY_REVIEW');
  const doctor=await a.dispatch('jlc_eda_doctor',{});
  need(doctor.editorConnected,'EDITOR_REQUIRED');
  const sessions=async()=>(await a.call(['session','list'])).value;
  const before=await sessions();
  const isolated=async(sid,file,registering=false)=>{
    need(!before.some(s=>s.sessionId===sid),'HIDDEN_COPY_REQUIRED');
    for(let i=0;;i++){
      const list=await sessions();
      need(!list.some(s=>!s.headless&&!before.some(r=>s.sessionId===r.sessionId)),'VISIBLE_SESSION_CHANGED');
      const matches=list.filter(s=>s.sessionId===sid);
      // Registration may trail a successful open. Retry only the read-only
      // inventory and never ignore a conflicting identity or retry a write.
      const [s]=matches;
      const pending=matches.length===1&&s.headless===true&&s.origin==='cli'&&
        (s.path===file&&s.status==='opening'||String(s.path).includes('\uFFFD'));
      if(registering&&(!matches.length||pending)&&i<8){await delay(300);continue;}
      need(matches.length===1&&s.status==='alive'&&s.origin==='cli'&&s.headless===true&&s.path===file,
        'HIDDEN_COPY_REQUIRED');
      return;
    }
  };
  const imported=await withFreshRead(a,q.hostProject,async host=>{
    need(host.inspectionCopy&&host.freshDiskContext,'ISOLATED_IMPORT_REQUIRED');
    await isolated(host.sessionId,host.path);
    need(await hashFile(prepared.copy)===prepared.copySha256,'PREPARED_COPY_CHANGED');
    return a.dispatch('jlc_eda_create_work_project',{outputDirectory:path.join(dir,'import'),
      requestId:'reroute-'+randomUUID(),projectImport:{sourcePath:prepared.copy,
        sessionId:host.sessionId,expectedProjectUuid:host.project.uuid}});
  });
  await store(dir,'imported',imported);
  need(imported.status==='ok'&&imported.resourceCleanup?.status==='ok'&&imported.readback?.resourceCleanup?.status==='ok'&&
    imported.sourceSha256===prepared.copySha256&&await hashFile(imported.path)===imported.outputSha256,
    'IMPORT_READBACK_FAILED');
  await mkdir(captureDirectory,{mode:0o700});
  const save=(key,v)=>store(captureDirectory,key,v);
  const work=path.join(captureDirectory,'trial.eprj2');
  // Long session listings may corrupt multibyte characters in one path.
  // Never accept a partial match. Keep the editor path ASCII, then bind
  // the sealed copy to the exact closed file before fresh readback.
  const staged=!mechanicalTrial&&/[^\x20-\x7e]/.test(work);
  const temp=staged?await realpath(await mkdtemp(path.join(tmpdir(),'pcb-trial-'))):null;
  const editPath=staged?path.join(temp,'trial.eprj2'):work;
  need(!staged||/^[\x20-\x7e]+$/.test(editPath),'ASCII_STAGING_UNAVAILABLE');
  await copyFile(imported.path,editPath,constants.COPYFILE_EXCL);
  need(await hashFile(editPath)===imported.outputSha256,'WORK_HASH_MISMATCH');
  await save('target',{work,...(staged?{editPath}:{}),source:imported.path,sourceHash:imported.outputSha256,
    inputDigest,placement:plan.tag,headless:true,action:q.action,aligned:alignment?.aliases,
    mechanicalTrial,protectedVias,standaloneBindings:original.identity.standaloneBindings,regions,retainedText:prepared.preservedCopperText});
  const readDoc=async(t,group,name)=>{
    const doc=await a.jlc_eda_read_document({...t,documentUuid:t.pcbDocumentUuid,
      kind:'pcb',includePins:true,includeGeometry:true,limit:200});
    await save(name,doc);
    const normalized=originalRefs(doc,alignment?.aliases);
    bindDoc(normalized,group,report.identity.standalone);
    return normalized;
  };
  let sid;
  try{
    const opened=(await a.call(['open','--path',editPath,'--headless','true'],35000)).value;
    need(opened.headless===true&&opened.path===editPath&&opened.sessionId&&
      !before.some(s=>s.sessionId===opened.sessionId),'UNOWNED_SESSION');
    sid=opened.sessionId;
    await isolated(sid,editPath,true);
    await save('open',opened);
    // A new headless render can be registered before the project metadata
    // is ready. Poll read-only metadata only. Writes are never retried.
    let info=await a.invoke(sid,scripts.project({waitForReady:true}));
    for(let i=0;info.status!=='ok'&&i<7;i++){
      await delay(300);
      info=await a.invoke(sid,scripts.project({waitForReady:true}));
    }
    await save('project',info);
    need(info.status==='ok','PROJECT_NOT_READY');
    const t=await boardTarget(a,info,sid,prepared.boardName);
    const empty=await readOwnedRouting(a,t);
    await save('unrouted',empty);
    checkNoPourRegions(regions,empty);
    if(report.profile.nativeSpacing){
      const pinned=await load(path.join(bench.captureDirectory,'routing.json'));
      need(boardDigest(pinned.ruleConfiguration)===boardDigest(empty.ruleConfiguration),'NATIVE_SPACING_CHANGED');
    }
    const retainedVias=protectedViaIds(protectedVias,empty);
    need(empty.status==='ok'&&empty.layers===2&&empty.footprintVias?.status==='matched'&&
      empty.footprintVias.expectedCount===original.identity.embedded.length&&
      !empty.objects.some(o=>['Arc','Line','Poured','Pour'].includes(o.kind)||
        o.kind==='Via'&&!o.componentOwnership&&!retainedVias.has(o.primitiveId)||['Fill','Polyline'].includes(o.kind)&&[1,2].includes(o.layer)),
      'RESIDUAL_ROUTING');
    if(objects){
      const native=inspectTrackRules(empty.ruleConfiguration,report.profile.rules);
      need(!track&&!native||native&&track&&native.min===track.min&&native.max===track.max&&
        native.width===report.profile.rules.width,'LOCAL_WIDTH_CHANGED');
    }
    const doc=await readDoc(t,trials.groups[0],'before');
    if(prepared.preservedCopperText.length){
      const retained=path.join(captureDirectory,'retained');
      await mkdir(retained,{mode:0o700});
      await store(retained,'pcb-document',doc);
      await store(retained,'routing',empty);
      const raw=await a.invoke(sid,manufactureScript({...t,kind:'gerber'}),60000,18*1024**2);
      need(raw.status==='ok','RETAINED_EXPORT_FAILED');
      const buffer=Buffer.from(raw.data,'base64');
      need(buffer.length===raw.bytes,'RETAINED_EXPORT_INCOMPLETE');
      await writeFile(path.join(retained,'fabrication.zip'),buffer,{flag:'wx',mode:0o600});
      const baseline=await cam({captureDirectory:retained});
      checkPlacedGeometry(trials.groups[0],baseline);
      need(baseline.connectivity.isolatedCopper.length&&!baseline.connectivity.shorts.length,
        'RETAINED_GEOMETRY_UNRESOLVED');
      await save('retained-before',{hashes:baseline.hashes,isolated:baseline.connectivity.isolatedCopper});
    }
    if(plan.tag!=='B'&&plan.congestion?.base!=='B'){
      const poses=doc.components.flatMap(c=>{
        const p=plan.components.find(v=>v.ref===c.designator);
        if(p.locked&&mechanicalTrial?.ref!==p.ref)return [];
        if(p.locked)need(c.uniqueId===mechanicalTrial.uniqueId&&c.id===mechanicalTrial.id&&
          p.layer===c.layer&&Math.abs((p.rotation-c.rotation+540)%360-180)<.001,'MECHANICAL_IDENTITY');
        need(!c.primitiveLock,'NATIVE_LOCK_CHANGED');
        return [{id:c.id,uniqueId:c.uniqueId,x:p.x,y:p.y,rotation:p.rotation,layer:p.layer,fixed:false}];
      });
      if(poses.length){
        const move=await a.invoke(sid,routingScript({...t,operation:'layout',preserveOutline:true,
          plan:{board:{layers:2},poses}}),30000);
        await save('placement',move);
        need(move.status==='ok','LAYOUT_REJECTED');
      }
    }
    await readDoc(t,plan,'placed');
    await isolated(sid,editPath);
    if(objects){
      need(q.action==='inspect-local'&&inputDigest===await hashFile(path.join(comparisonDirectory,'trials.json')),
        'LOCAL_INTENT_CHANGED');
      const ids=[];
      for(let i=0;i<objects.length;i+=40){
        await isolated(sid,editPath);
        const chunk=objects.slice(i,i+40);
        await save('intent-'+i,{start:i,sha256:boardDigest(chunk),count:chunk.length});
        const receipt=await a.invokeLossless(sid,repairScript({...t,objects:chunk}),60000);
        await save('created-'+i,receipt);
        need(receipt.status==='ok'&&receipt.log?.length===chunk.length&&receipt.log.every(({actual},j)=>
          actual.primitiveId&&actual.kind===chunk[j].kind&&actual.net===chunk[j].net),'LOCAL_WRITE_UNCONFIRMED');
        ids.push(...receipt.log.map(e=>e.actual.primitiveId));
      }
      need(new Set(ids).size===ids.length,'LOCAL_DUPLICATE_ID');
      await save('route',{status:'ok',engine:'local',sha256:boardDigest(objects),ids});
    }else{
      const props={RoutingNets:[...new Set(plan.connections.map(d=>d.net))],ignoreNets:[],
        layers:[1,2],existingPrimitiveMode:'keep',cornerStyle:0,optimization:0};
      const route=await a.invoke(sid,routingScript({...t,operation:'route',props}),120000);
      await save('route',route);
      need(route.status==='ok'&&route.nativeResult?.success,'NATIVE_ROUTE_FAILED');
    }
    const written=await a.invoke(sid,pcbScript({...t,operation:'save'}),45000);
    await save('save',written);
    need(written.nativeSaveResult===true,'SAVE_UNCONFIRMED');
    const after=await readOwnedRouting(a,t);
    protectedViaIds(protectedVias,after);
    await save('after',after);
  }finally{
    if(sid){
      const closed=(await a.call(['session','close','--session',sid,'--destroy'],27000)).value;
      await save('close',closed);
      need(closed.status==='closed'&&!(await sessions()).some(s=>s.sessionId===sid&&s.status==='alive'),'CLOSE_FAILED');
    }
  }
  if(staged){
    const digest=await hashFile(editPath);
    await copyFile(editPath,work,constants.COPYFILE_EXCL);
    need(await hashFile(work)===digest&&await hashFile(editPath)===digest,'SEALED_COPY_CHANGED');
    await save('seal',{sessionId:sid,editPath,work,digest});
    await unlink(editPath);
    await rmdir(temp);
  }
  const hash=await hashFile(work);
  const summary=await withFreshRead(a,work,async fresh=>{
    need(fresh.inspectionCopy&&fresh.freshDiskContext&&fresh.sourceSha256===hash,'FRESH_REOPEN_REQUIRED');
    await isolated(fresh.sessionId,fresh.path);
    const t=await boardTarget(a,fresh,fresh.sessionId,prepared.boardName);
    await readDoc(t,plan,'pcb-document');
    await save('routing',await readOwnedRouting(a,t));
    const drc=await a.invokeLossless(t.sessionId,routingScript({...t,operation:'check'}),60000);
    await save('drc',drc);
    const gerber=await a.invoke(t.sessionId,manufactureScript({...t,kind:'gerber'}),60000,18*1024**2);
    need(gerber.status==='ok','FABRICATION_EXPORT_FAILED');
    const file=path.join(captureDirectory,'fabrication.zip'),bytes=Buffer.from(gerber.data,'base64');
    need(bytes.length===gerber.bytes,'FABRICATION_EXPORT_INCOMPLETE');
    await writeFile(file,bytes,{flag:'wx',mode:0o600});
    const netlist=await a.jlc_eda_read_connectivity(t);
    await save('connectivity',netlist);
    return {status:'ok',headless:true,sourceUnchanged:hash===await hashFile(work),
      sha256:await hashFile(file),sourceSha256:hash,comparison:netlist.comparison?.status};
  });
  await save('summary',summary);
  need(summary.status==='ok'&&await hashFile(q.source)===prepared.sourceSha256&&
    await hashFile(imported.path)===imported.outputSha256,'REOPEN_OR_SOURCE_CHANGED');
  const result=await reviewReroute(await store(dir,'review',{comparisonDirectory,captureDirectory,
    outputDirectory:path.join(dir,'review')}),cam);
  return {...result,nativeMutationRequested:true,copyOnly:true,work,outputDirectory:dir};
}

// An interrupted read after a confirmed close is recoverable. Never replay
// import, placement, writing or save. Keep the old folder byte-for-byte intact.
export async function recheckClosedFit(a,hashFile,prior,dir,motion,name){
  need(a?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const src=path.join(prior,'capture'),work=path.join(src,'trial.eprj2');
  const get=(key,base=src)=>load(path.join(base,key+'.json'));
  const [open,close,save,route,target,request,intent]=await Promise.all([
    ...['open','close','save','route','target'].map(k=>get(k)),get('prepare',prior),get('intent',prior)]);
  const comparisonDirectory=path.join(prior,'comparison');
  const trials=await get('trials',comparisonDirectory);
  const plan=trials.groups.find(g=>g.tag===target.placement);
  need(open.headless&&close.headless&&open.sessionId===close.sessionId&&close.status==='closed'&&open.path===work&&
    target.work===work&&save.nativeSaveResult===true&&target.headless&&target.action==='inspect-local'&&
    route.status==='ok'&&route.engine==='local'&&intent.digest===target.inputDigest&&route.sha256===intent.sha256&&
    request.sourceSha256===motion.sourceHash&&request.boardName===name&&plan&&
    boardDigest(target.mechanicalTrial)===boardDigest(motion)&&motion.planDigest===boardDigest(plan)&&
    await hashFile(path.join(comparisonDirectory,'trials.json'))===target.inputDigest,'FIT_SAVED_COPY_NOT_CONFIRMED');
  const sessions=async()=>(await a.call(['session','list'])).value;
  const before=await sessions();
  need(!before.some(s=>s.status==='alive'&&(s.sessionId===open.sessionId||s.path===work)),'FIT_SAVED_COPY_BUSY');
  const hash=await hashFile(work),captureDirectory=path.join(dir,'capture');
  await mkdir(dir,{mode:0o700});
  await store(dir,'resume',{prior,sourceHash:hash,motion,nativeMutationRequested:false});
  await mkdir(captureDirectory,{mode:0o700});
  const copy=async key=>copyFile(path.join(src,key),path.join(captureDirectory,key),constants.COPYFILE_EXCL);
  for(const f of ['trial.eprj2','target.json','open.json','close.json','save.json','route.json','unrouted.json',
    'after.json','before.json','placed.json','project.json'])await copy(f);
  const record=(k,v)=>store(captureDirectory,k,v);
  const summary=await withFreshRead(a,work,async fresh=>{
    const sid=fresh.sessionId;
    const live=await sessions();
    need(fresh.freshDiskContext&&fresh.inspectionCopy&&fresh.sourceSha256===hash&&
      !before.some(s=>s.sessionId===sid)&&!live.some(s=>!s.headless&&!before.some(b=>s.sessionId===b.sessionId))&&
      live.some(s=>s.sessionId===sid&&s.headless===true&&s.path===fresh.path&&s.origin==='cli'),'HIDDEN_COPY_REQUIRED');
    const t=await boardTarget(a,fresh,sid,name);
    const doc=await a.jlc_eda_read_document({...t,documentUuid:t.pcbDocumentUuid,kind:'pcb',
      includePins:true,includeGeometry:true,limit:200});
    need(doc.documentUuid===(await get('placed')).documentUuid,'FIT_REOPEN_BOARD_CHANGED');
    bindDoc(doc,plan,trials.identity.standalone);
    await record('pcb-document',doc);
    await record('routing',await readOwnedRouting(a,t));
    await record('drc',await a.invokeLossless(sid,routingScript({...t,operation:'check'}),60000));
    const gerber=await a.invoke(sid,manufactureScript({...t,kind:'gerber'}),60000,18*1024**2);
    need(gerber.status==='ok','FABRICATION_EXPORT_FAILED');
    const file=path.join(captureDirectory,'fabrication.zip'),bytes=Buffer.from(gerber.data,'base64');
    need(bytes.length===gerber.bytes,'FABRICATION_EXPORT_INCOMPLETE');
    await writeFile(file,bytes,{flag:'wx',mode:0o600});
    const conn=await a.jlc_eda_read_connectivity(t);
    await record('connectivity',conn);
    return {status:'ok',headless:true,sourceUnchanged:hash===await hashFile(work),
      sha256:await hashFile(file),sourceSha256:hash,comparison:conn.comparison?.status};
  });
  await record('summary',summary);
  need(summary.status==='ok'&&hash===await hashFile(work),'FIT_RESUME_READ_FAILED');
  return reviewReroute(await store(dir,'review',{comparisonDirectory,captureDirectory,
    outputDirectory:path.join(dir,'review')}),cam);
}
