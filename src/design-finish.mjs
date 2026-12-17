import path from 'node:path';
import {autoBoard,autoBoardInput,chooseBoard} from './auto-board.mjs';
import {motionConstraints} from './layout-motion.mjs';
import {busProfile,busMeasures} from './bus-paths.mjs';
import {confirmSupport} from './reference-support.mjs';
import {returnChecks} from './ground-feedback.mjs';
import {controllerBranches,auxiliaryMeasures} from './controller-design.mjs';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {requireDesign as need} from './diy-design.mjs';
import {read,optional,same,shaFile,store,evidenceSet,checkFiles} from './confirmation-record.mjs';
import {copyFile,mkdir,readFile,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {captureSaved} from './accept-capture.mjs';
import {verifySnapshot} from './accept-board.mjs';
import {cam} from './bench-board.mjs';
import {compareNativePair} from './compat-board.mjs';
import {parseNativeBom,bomSummary} from './accept-parameters.mjs';
import {measureBranches} from './loop-length.mjs';

const load=(folder,name)=>read(path.join(folder,name+'.json'));
const cached=(folder,name)=>optional(path.join(folder,name+'.json'));
const plain=value=>JSON.parse(JSON.stringify(value));
async function checkpoint(dir,key,context,fn){
  const saved=await cached(dir,key);
  if(saved){
    const {seal,...data}=saved;
    need(boardDigest(data)===seal&&same(data.context,context)&&data.files?.length,'DESIGN_CHECKPOINT_CHANGED',key);
    await checkFiles(data.files);
    return data.result;
  }
  const proof=evidenceSet();
  const result=await fn(proof);
  const data=plain({context,result,files:proof.rows()});
  need(data.files.length,'DESIGN_EVIDENCE_EMPTY');
  await checkFiles(data.files);
  await store(dir,key,{...data,seal:boardDigest(data)});
  return data.result;
}

export async function routedDesign({root,source,plan,adapter,hash,log,wet,replay}){
  const outputDirectory=path.join(root,'route');
  const profile=plan.spec.circuit.kind==='coffeeAux'?'coffeeAux':plan.spec.circuit.kind==='busBoard'?busProfile(plan):undefined;
  if(wet){
    need(profile?.kind==='busBoard'&&wet.plan===plan.digest,'FEEDBACK_BASE_REQUIRED');
    profile.wet=wet;
  }
  const req={action:'run',placement:'auto',routing:'joint',optimizeSameNet:true,
    constraints:motionConstraints(plan,wet),sourcePath:source.path,sourceCheckpointPath:source.journal,outputDirectory};
  return checkpoint(root,'routed',{source:source.seal,plan:plan.digest,req,...(wet?{wet}:{}),...(replay?{advice:replay.identity}:{})},async proof=>{
    const previous=await cached(outputDirectory,'input');
    const params=autoBoardInput.parse(req);
    const old=previous&&await cached(outputDirectory,'result'),resumed=previous&&await cached(outputDirectory,'resumed');
    if(previous)need(old&&same(previous,{...params,sourceSha256:source.sha256,checkpointSha256:source.checkpoint,groundNet:'GND',profile}),
      'DESIGN_UNKNOWN_RESULT','route');
    // An incomplete plane receipt permits the read-only verification path
    // only. Finished branch receipts are checked again without any writes.
    const failed=old?.results?.[0];
    const resume=!resumed&&(failed?.code==='PLANE_VERIFICATION_INCOMPLETE'||
      failed?.phase==='joint-trial'&&['CRITICAL_EXISTING_TRACE_JUNCTION','JOINT_TRIAL_FAILED'].includes(failed.code));
    const r=previous&&!resume?(resumed??old):await autoBoard(req,adapter,hash,{log,groundNet:'GND',profile,resumeStage:!!previous,replay});
    const issue=r.results.find(x=>x.status==='blocked');
    const win=chooseBoard(r.results,'decoupling',{pendingSilk:true});
    need(win&&r.results.length===1&&win.name==='joint'&&win.planes?.length===2,
      issue?.code??r.code??'DESIGN_ROUTE_UNVERIFIED',{phase:issue?.phase,folder:outputDirectory});
    const dir=path.join(outputDirectory,'joint'),work=path.join(dir,'work','work.eprj2');
    need(win.work===path.dirname(work),'DESIGN_ROUTE_BINDING');
    const review=await load(dir,'dfm'),journal=await load(win.work,'work-project');
    need(r.pluginVersion===VERSION&&r.directory===outputDirectory&&r.renderMode==='headless'&&
      r.sourceSha256===source.sha256&&r.checkpointSha256===source.checkpoint&&
      journal.path===work&&journal.renderMode==='headless'&&journal.finish?.state==='closed'&&
      journal.finish.closed.sessionNoLongerAlive&&journal.finish.sourceSha256===win.boardSha256&&
      win.manufacturing===path.join(dir,'manufacturing')&&same(win,await load(dir,resumed||resume?'resumed':'result')),
      'DESIGN_ROUTE_BINDING');
    reviewBound(review,win.boardSha256,win.fabSha256);
    need((r.status==='verified'&&r.selected==='joint'&&r.workProject===work)||
      (['silk_pending','blocked'].includes(r.status)&&!r.selected&&win.silkOutside>0&&review.silkPlan.moves.length),'DESIGN_NO_CANDIDATE');
    await proof.pinFolder(outputDirectory);
    await proof.pin(work,win.boardSha256);
    for(const file of ['bom.csv','placements.csv','bom-native.csv'])await proof.pin(path.join(win.manufacturing,file));
    return {dir,win,work,sha256:win.boardSha256};
  });
}

function reviewBound(review,source,zip){
  need(review?.status==='ok'&&review.reviewCompleted&&review.sourceSha256===source&&
    review.gerberSha256===zip&&review.silkPlan?.status==='ok'&&review.silkPlan.sourceSha256===source,
    'DESIGN_SILK_UNVERIFIED');
}
export async function finishedArtwork({root,routed,id,call,plan}){
  const work=routed.work,source=routed.sha256,win=routed.win;
  const initial=await load(routed.dir,'dfm');
  const zip=await shaFile(path.join(win.manufacturing,'fabrication.zip'));
  need(source===await shaFile(work)&&zip===win.fabSha256,'DESIGN_ROUTE_CHANGED');
  reviewBound(initial,source,zip);
  const silk=initial.silkPlan,refs=silk.moves.map(m=>m.ref).sort();
  if(!refs.length)return {work,sha256:source,fab:win.manufacturing,review:initial,moved:refs};
  const changes=silk.changes;
  need(same(refs,changes?.labels?.map(l=>l.ref).sort()??[])&&new Set(refs).size===refs.length&&
    refs.every(x=>plan.parts.some(p=>p.ref===x))&&changes.silkBinding?.sourceSha256===source&&
    Object.keys(changes).every(k=>['labels','silkBinding'].includes(k)),'DESIGN_LABEL_SCOPE');
  return checkpoint(root,'artwork',{source,zip,changes},async proof=>{
    const outputDirectory=path.join(root,'marked');
    const args={renderMode:'headless',sourcePath:work,sourceCheckpointPath:path.join(win.work,'work-project.json'),
      outputDirectory,requestId:id+'-silk'};
    await call('silk-derive','incremental_pcb',{...args,phase:'derive'});
    let r;
    for(const phase of ['plan','apply','verify','finish']){
      r=await call('silk-'+phase,'incremental_pcb',{...args,phase,changes});
      if(phase!=='plan')need(r.preservation?.status==='matched'&&r.drc?.strict&&r.drc.errors.length===0,'DESIGN_LABEL_PRESERVATION',phase);
    }
    need(r.persistenceVerified&&r.rulesMatched&&r.closed?.editorWindowDestroyed&&r.closed.sessionNoLongerAlive&&
      r.path===path.join(outputDirectory,'work.eprj2')&&r.disk?.resourceCleanup?.sessionNoLongerAlive&&
      r.disk.persistenceVerified&&r.disk.preservation?.status==='matched'&&r.disk.drc?.strict&&!r.disk.drc.errors.length&&
      r.disk.copper?.remainingConnections===0,'DESIGN_LABEL_REOPEN');
    const sha256=await proof.pin(r.path,r.disk.reopened.sourceSha256);
    const fab=path.join(root,'fabrication'),out={outputDirectory:fab,sourcePath:r.path,requestId:id+'-marked'};
    const gen=await call('fab','export_manufacturing',{...out,phase:'generate'});
    need(gen.sourceUnchanged&&gen.designUnchanged&&gen.deliveryGenerated&&gen.sourceSha256===sha256,'DESIGN_EXPORT');
    const review=await call('dfm','export_manufacturing',{...out,phase:'review_dfm'});
    reviewBound(review,sha256,await proof.pin(path.join(fab,'fabrication.zip')));
    await proof.pinFolder(fab);
    for(const file of ['bom.csv','placements.csv','bom-native.csv'])await proof.pin(path.join(fab,file));
    need(await shaFile(work)===source,'DESIGN_ROUTE_CHANGED');
    return {work:r.path,sha256,fab,review,moved:refs};
  });
}

function passiveBranches(plan){
  const {kind}=plan.spec.circuit,ntc=kind==='ntc';
  const forward=[['J1.1','R1.1'],...(ntc?[['R1.2','J3.1'],['J3.1','R2.1']]:[]),
    [ntc?'R2.2':'R1.2','C1.1'],['C1.1','J2.1']];
  const back=[['J2.2','C1.2'],['C1.2','J1.2']];
  if(ntc)back.push(['J3.2','J1.2']);
  const taps=kind==='divider'?[['R1.2','R2.1'],['R2.2','C1.2']]:[];
  if(plan.spec.testPoints)taps.push(['TP1.1','J1.1'],['TP2.1','J2.1'],['TP3.1','J1.2']);
  return {forward,back,taps};
}
export function connectionsFor(plan){
  const {forward,back,taps}=plan.spec.circuit.kind==='coffeeAux'?controllerBranches():plan.mcu?busProfile(plan):passiveBranches(plan);
  const pairs=[...forward,...back,...taps];
  // A spanning tree per net proves that test points, sensor and shunt have
  // been included; path sums are not the length of unique copper.
  for(const ends of Object.values(plan.nodes)){
    const known=new Set(ends.slice(0,1));
    for(let i=0;i<ends.length;i++)for(const [a,b] of pairs){
      if(known.has(a))known.add(b);
      if(known.has(b))known.add(a);
    }
    need(same([...known].sort(),[...ends].sort()),'DESIGN_BRANCH_GRAPH');
  }
  need(pairs.length===plan.pinCount-Object.keys(plan.nodes).length,'DESIGN_BRANCH_COUNT');
  return {forward,back,taps,pairs};
}
export function checkedPoses(plan,layout,doc){
  const expected=Object.entries(plan.nodes).flatMap(([n,pins])=>pins.map(p=>p+'='+n)).sort();
  const actual=doc.components.flatMap(c=>c.pins.map(p=>c.designator+'.'+p.number+'='+p.net)).sort();
  need(same(expected,actual)&&doc.components.length===plan.parts.length,'DESIGN_NETLIST');
  const b=layout.board,spec=plan.spec.board,near=(a,b)=>Math.abs(a-b)<.001;
  need(b.layers===2&&layout.unit==='mil'&&near(b.x,0)&&near(b.y,0)&&near(b.width*.0254,spec.widthMM)&&
    near(b.height*.0254,spec.heightMM),'DESIGN_FRAME_CHANGED');
  const toMM=n=>+(n*.0254).toFixed(5);
  return plan.parts.map(p=>{
    const c=doc.components.find(c=>c.designator===p.ref),a=layout.components.find(a=>a.uniqueId===c?.uniqueId);
    const angle=+(((c?.rotation%360)+360)%360).toFixed(6)%360;
    need(a&&c&&near(c.x,a.x)&&near(c.y,a.y)&&angle===a.rotation&&a.layer===c.layer&&
      c.supplierId===p.supplierId&&c.manufacturerPart===p.manufacturerPart,'DESIGN_POSE',p.ref);
    const port=plan.constraints.ports.find(x=>x.key===p.ref);
    const box=c.primitiveBounds;
    let gap;
    if(port){
      const gaps={top:b.y-box.maxY,bottom:box.minY-b.y+b.height,left:box.minX-b.x,right:b.x+b.width-box.maxX};
      gap=gaps[port.edge];
      need(angle===port.rotation&&near(gap,Math.min(...Object.values(gaps)))&&gap>=-.001,'DESIGN_PORT',p.ref);
    }
    return {ref:p.ref,layer:c.layer,angle,x:toMM(c.x),y:toMM(c.y),edge:port?.edge,gap:port?toMM(gap):undefined};
  });
}

const sorted=objects=>objects.slice().sort((a,b)=>a.primitiveId.localeCompare(b.primitiveId));
export function verifyReleaseChecks(plan,art,checks){
  const faces=Object.values(art.review.summary??{});
  need(['.GTL','.GBL','.GTS','.GBS','.GTP'].every(layer=>checks.geometryCoverage?.[layer]?.complete===true),
    'DESIGN_INCOMPLETE_GEOMETRY');
  need(checks.filesValid&&checks.sourceSha256===art.sha256&&checks.sourceUnchanged&&checks.designUnchanged&&
    checks.drillCheck?.matched&&checks.outlineCheck?.matched&&checks.padChecks?.matched&&checks.placementCheck?.matched&&
    checks.bomCheck?.matched&&checks.bomCheck.totalQuantity===plan.parts.length&&
    same(checks.bomCheck.coveredRefs.slice().sort(),plan.parts.map(p=>p.ref).sort()),'DESIGN_MANUFACTURING_CHECK');
  need(!checks.issues.some(i=>['blocking','error'].includes(i.severity)||
    ['OPEN_HOLE_UNDER_PASTE','OPEN_EXPOSED_PAD_HOLE_PROCESS_CONFIRMATION','VIA_FILL_CAP_CONFIRMATION_REQUIRED'].includes(i.code)),
    'DESIGN_MANUFACTURING_FINDING',checks.issues.map(i=>i.code));
  need(faces.length===2&&faces.every(f=>f.silkOverlapOpenings===0&&f.silkOutsideBoardAreaMm2===0&&f.openViaInPaste===0)&&
    art.review.silkPlan?.moves?.length===0,'DESIGN_RESIDUAL_SILK');
}

async function finalCapture(root,adapter,art,doc,log){
  const base=path.join(root,'delivery'),source=path.join(base,'trial.eprj2'),dir=path.join(root,'reopened');
  if(!await lstat(base).catch(e=>{if(e.code!=='ENOENT')throw e;})){
    need(adapter,'FEEDBACK_EVIDENCE_REQUIRED');
    await mkdir(base,{mode:0o700});
    await copyFile(art.work,source,constants.COPYFILE_EXCL);
  }
  need(await shaFile(source)===art.sha256,'DESIGN_DELIVERY_CHANGED');
  if(!await cached(dir,'receipt')){
    need(adapter,'FEEDBACK_EVIDENCE_REQUIRED');
    log('reopen');
    await captureSaved(adapter,base,source,art.sha256,doc,dir);
  }
  return {source,dir};
}

function copperPaths(plan,board){
  const {forward,back,pairs}=connectionsFor(plan);
  const branches=measureBranches(board,pairs);
  need(branches.status==='measured','DESIGN_BRANCH_UNRESOLVED',branches);
  return branches.paths.map((p,i)=>({...p,role:i<forward.length?'正向':i<forward.length+back.length?'回地':'分支'}));
}
const eqPos=(a,b)=>same(a.map(r=>[r.ref,r.x,r.y,r.angle,r.layer]),b.map(r=>[r.ref,r.x,r.y,r.angle,r.layer]));
const sortedRows=m=>[...m.values()].sort((a,b)=>a.ref.localeCompare(b.ref));
export async function verifyNewBoard({root,routed,art,plan,adapter,log}){
  const {dir,win}=routed;
  const report=await load(path.dirname(dir),'placement');
  const pick=report.candidates.find(x=>x.trial.status==='pass');
  const {disk}=await load(dir,'finish');
  const before=checkedPoses(plan,pick.layout,disk.document);
  need(disk.persistenceVerified&&disk.reopened.sourceSha256===routed.sha256&&
    disk.resourceCleanup.sessionNoLongerAlive&&disk.drc.strict&&!disk.drc.errors.length&&
    disk.layout.status==='matched'&&disk.copperCheckpoint.status==='matched'&&disk.fullArchive.status==='matched'&&
    disk.copper.remainingConnections===0&&disk.copper.fullyConnected,'DESIGN_DISK');
  const proof=evidenceSet(),fab=art.fab;
  await proof.pin(art.work,art.sha256);
  await proof.pinFolder(fab);
  for(const f of ['bom-native.csv','placements.csv','bom.csv'])await proof.pin(path.join(fab,f));
  const checks=await load(fab,'checks');
  const original=path.join(fab,'fabrication.zip');
  reviewBound(art.review,art.sha256,await proof.pin(original));
  verifyReleaseChecks(plan,art,checks);
  const {source,dir:fresh}=await finalCapture(root,adapter,art,disk.document,log);
  await proof.pin(source,art.sha256);
  const {summary:s}=await verifySnapshot(fresh,art.sha256,proof);
  const [doc,route,drc,conn,sch,pcb]=await Promise.all(
    ['pcb-document','routing','drc','connectivity','schematic-net','pcb-net'].map(k=>load(fresh,k)));
  need(s.sessionId!==disk.reopened.sessionId&&s.comparison==='matched'&&s.strictErrors.length===0&&
    doc.status==='ok'&&!doc.truncated&&doc.documentUuid===disk.document.documentUuid&&
    doc.documentUuid===s.documentUuid&&s.headless&&s.sourceUnchanged&&s.resourceCleanup.sessionNoLongerAlive&&
    conn.comparison?.status==='matched'&&conn.netlist.projectUuid===doc.projectUuid,'DESIGN_FINAL_READ');
  const poses=checkedPoses(plan,pick.layout,doc);
  need(eqPos(before,poses),'DESIGN_FINAL_POSE');
  need(drc.status==='ok'&&drc.userInterface===false&&drc.strict===true&&!drc.errors.length&&
    same(drc.beforeRules,drc.afterRules)&&same(drc.afterRules,disk.native.ruleConfiguration)&&
    same(drc.afterRules,route.ruleConfiguration),'DESIGN_FINAL_RULES');
  need(route.status==='ok'&&route.layers===2&&same(sorted(route.objects),sorted(disk.native.objects)),'DESIGN_FINAL_COPPER');
  const pair=compareNativePair(sch,pcb);
  need(sch.projectId===doc.projectUuid&&pair.matched===plan.pinCount&&
    ['different','overrides','models','extra','missing','onlyPcb','onlySchematic','refs'].every(k=>pair[k].length===0),
    'DESIGN_FINAL_NETLIST',pair);
  const bom=async d=>parseNativeBom(await readFile(path.join(d,'bom-native.csv')));
  const list=await bom(fresh),material=bomSummary(doc,pcb,list);
  need(same(sortedRows(list),sortedRows(await bom(fab)))&&!material.differences.length&&!material.excluded.length&&
    !material.unassigned.length&&material.listed===plan.parts.length&&plan.parts.every(p=>list.get(p.ref)?.supplier===p.supplierId&&
    list.get(p.ref).part===p.manufacturerPart),'DESIGN_FINAL_BOM',material);
  log('films');
  const measuredFilms=await cam({compareFabrication:true,assemblyLayers:true,original,reopened:path.join(fresh,'fabrication.zip')});
  const films={...measuredFilms,differenceMM2:Object.fromEntries(Object.entries(measuredFilms.differenceMM2)
    .filter(([name])=>!/\.(?:GTO|GBO|GTP|GBP|GDD)$/i.test(name)))};
  const layers={source:art.sha256,...measuredFilms};
  need(Object.keys(layers.differenceMM2).length>=7&&Object.values(layers.differenceMM2).every(n=>n===0),'DESIGN_FILM_DELTA');
  if(await cached(root,'manufacturing-layers'))need(same(layers,await load(root,'manufacturing-layers')),'DESIGN_FILM_DELTA');
  else {need(adapter,'FEEDBACK_EVIDENCE_REQUIRED');await store(root,'manufacturing-layers',layers);}
  need(films.hashes.original===art.review.gerberSha256&&films.hashes.reopened===s.sha256&&
    Object.keys(films.differenceMM2).length>=5&&Object.values(films.differenceMM2).every(x=>x===0)&&
    films.nc.unique===checks.drillCheck.expectedHoles&&films.nc.viaSubset===win.vias,'DESIGN_FILM_DELTA',films);
  const returnPairs=pick.trial.module?.ground?returnChecks(pick.parts):undefined;
  const board=await cam({captureDirectory:fresh,referenceNet:'GND',returnPairs});
  if(returnPairs){
    const actual=board.connectivity.reference?.returnPaths;
    need(actual?.length===returnPairs.length&&actual.every((r,i)=>r.start===returnPairs[i][0]&&
      r.end===returnPairs[i][1]&&r.path?.net==='GND'&&r.path.lengthMm>0&&r.path.legs.length&&
      r.path.transitions===r.path.legs.length-1),'DESIGN_GROUND_UNPROVEN',actual?.filter(r=>!r.path).map(r=>r.start));
  }
  const net=board.connectivity;
  need(board.hashes.fabrication===s.sha256&&board.components.length===plan.parts.length&&
    !net.opens.length&&!net.shorts.length&&!net.unresolved.length&&net.slotGaps.every(g=>g.passGap===true)&&
    board.pours===2,'DESIGN_CAM_CONNECTIVITY',{opens:net.opens,shorts:net.shorts,unresolved:net.unresolved,pours:board.pours});
  const paths=copperPaths(plan,board);
  const review=await cached(dir,'joint-recheck')??await load(dir,'joint');
  const reranked=review.gridReview?.attempts.find(a=>a.step===review.gridReview.selected)?.module;
  const functional=plan.spec.circuit.kind==='coffeeAux'?auxiliaryMeasures(paths):plan.mcu?busMeasures(busProfile(plan),paths):undefined;
  const trials=report.candidates.map(c=>({source:c.source,status:c.trial.status,fingerprint:c.fingerprint,
    module:c.trial.module,adjustment:c.adjustment,
    code:c.trial.code,selected:c===pick,lengthMm:c.trial.metrics?+(c.trial.metrics.uniqueLength*.0254).toFixed(4):null,
    vias:c.trial.metrics?.newVias}));
  const fields=plain({status:'verified',manufacturingReady:false,plan:plan.digest,board:source,sha256:art.sha256,
    session:s.sessionId,editor:s.editor,poses,paths,material,films,planes:win.planes,functional,trials,
    ...(review.support?{support:confirmSupport(review.support,doc,route.objects)}:{}),
    ...(reranked?{retry:{stepMil:review.gridReview.selected,module:reranked,attempts:review.gridReview.attempts}}:{}),remaining:disk.copper.remainingConnections,
    strictErrors:drc.errors.length,opens:net.opens.length,shorts:net.shorts.length,unresolved:net.unresolved.length,
    pins:pair.matched,lines:win.lines,vias:win.vias,lengthMm:win.lengthMm,moved:art.moved,fab,issues:checks.issues,
    reference:net.reference,proof:proof.rows()});
  await checkFiles(fields.proof);
  const result={...fields,seal:boardDigest(fields)};
  if(await cached(root,'verification'))need(same(result,await load(root,'verification')),'DESIGN_RESULTS_CHANGED');
  else {need(adapter,'FEEDBACK_EVIDENCE_REQUIRED');await store(root,'verification',result);}
  return result;
}
