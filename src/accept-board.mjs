// Three independent outcomes. This entry never approves manufacturing or changes
// an existing board. Only the capture half has access to the hidden editor.
import path from 'node:path';
import {mkdir,readFile,writeFile,lstat} from 'node:fs/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {captureAcceptance,snapshotFiles} from './accept-capture.mjs';
import {compareNativePair,compatibilityBoard} from './compat-board.mjs';
import {reviewReroute} from './bench-reopen.mjs';
import {criticalLoops,measureCopper} from './bench-trials.mjs';
import {edgeScope,verifyEdge,requireEdgeGeometry} from './edge-board.mjs';
import {readStatus,need,file,read,store,same,evidenceSet,checkFiles,shaFile} from './confirmation-record.mjs';
import {parseNativeBom,bomSummary,parameterReview} from './accept-parameters.mjs';

import {parameterEvidence} from './parameter-evidence.mjs';
import {powerAudit} from './power-audit.mjs';
import {inferConstraints,designTarget} from './design-constraints.mjs';

const origin={directory:file,source:file,originalCapture:file};
const options={
  captureDirectory:file,outputDirectory:file,edgeOriginal:file.optional(),caseDirectory:file.optional(),
  proposal:z.object({...origin,previous:z.array(z.object(origin).strict()).max(8).optional()}).strict().optional(),
  targets:z.array(designTarget).max(32).default([]),records:file.optional()
};
export const assessmentInput=z.discriminatedUnion('action',[
  z.object({...options,action:z.literal('check'),freshDirectory:file}).strict(),
  z.object({...options,action:z.literal('run')}).strict()
]);
const load=(d,key)=>read(path.join(d,key+'.json'));
const byId=(a,b)=>a.id.localeCompare(b.id);
const inventory=doc=>doc.components.map(c=>({
  id:c.id,ref:c.designator,uid:c.uniqueId,layer:c.layer,x:c.x,y:c.y,angle:c.rotation,lock:c.primitiveLock,
  footprint:c.footprint?.uuid,supplier:c.supplierId,part:c.manufacturerPart,properties:c.properties,
  mirror:c.mirror,name:c.name,pins:c.pins.slice().sort(byId)
})).sort(byId);
const copper=r=>r.objects.slice().sort((a,b)=>a.primitiveId.localeCompare(b.primitiveId));

export async function verifySnapshot(dir,expected,proof){
  const f=name=>path.join(dir,name);
  await proof.pin(f('receipt.json'));
  const {seal,...record}=await load(dir,'receipt');
  need(record.status==='captured'&&record.sourceSha256===expected&&seal===boardDigest(record),
    'ACCEPT_SNAPSHOT_BINDING');
  for(const name of ['intent.json','summary.json',...snapshotFiles]){
    need(/^[a-f0-9]{64}$/.test(record.files[name]??''),'ACCEPT_SNAPSHOT_INCOMPLETE');
    await proof.pin(f(name),record.files[name]);
  }
  const [s,i]=await Promise.all(['summary','intent'].map(k=>load(dir,k)));
  need(s.status==='ok'&&s.headless===true&&s.sessionId&&s.sessionId===s.resourceCleanup?.sessionId&&
    s.resourceCleanup.status==='ok'&&s.resourceCleanup.sessionNoLongerAlive&&s.sourceUnchanged&&
    s.sha256===record.files['fabrication.zip']&&s.sourceSha256===expected&&i.sourceSha256===expected&&
    s.documentUuid===record.documentUuid&&s.documentUuid===i.document&&s.layers===2,'ACCEPT_SNAPSHOT_BINDING');
  return {summary:s,files:record.files};
}

// Historical design decisions can be replayed as evidence. They never resume
// a different version's write journal or grant production approval.
async function priorDecision(q,kind,digest,proof){
  need(q.caseDirectory,'ACCEPT_DECISION_REQUIRED');
  const dir=q.caseDirectory;
  for(const k of ['case','decision','result'])await proof.pin(path.join(dir,k+'.json'));
  const c=await load(dir,'case'),{reviewId,...fields}=c;
  need(c.caseDirectory===dir&&c.mode==='user'&&c.kind===kind&&reviewId===boardDigest(fields),'ACCEPT_DECISION_CHANGED');
  const status=await readStatus(c);
  need(status.reused===true&&status.reviewId===reviewId&&status.status==='design_verified'&&
    status.diskHash===digest&&status.manufacturingReady===false,'ACCEPT_DECISION_MISMATCH');
  return {kind,reviewId,choice:status.choice,resolved:status.resolvedChoice,actor:status.decidedBy,
    userConfirmed:status.userConfirmed,controlErrors:status.controlErrors,localExceptions:status.localExceptions,
    minGapMM:status.minGapMM,movedMM:status.movedMM};
}

async function routeProof(q,digest,dir,cam,proof){
  const cap=q.captureDirectory,root=path.dirname(cap);
  const original=q.edgeOriginal??cap,planRoot=path.dirname(original);
  const req=path.join(planRoot,'review.json');
  await proof.pin(req);
  const request=await read(req);
  const comparison=request.comparisonDirectory;
  need(request.captureDirectory===original&&['comparison','inspection'].some(k=>path.join(planRoot,k)===comparison),
    'ACCEPT_PLAN_LOCATION');
  for(const f of ['trials.json','result.json'])await proof.pin(path.join(comparison,f));
  const review=await reviewReroute(await store(dir,'audit-request',{captureDirectory:original,
    comparisonDirectory:comparison,outputDirectory:path.join(dir,'audit')}),cam);
  const trials=await load(comparison,'trials');
  const target=await load(original,'target');
  const plan=trials.groups.find(t=>t.tag===review.tag);
  need(plan&&plan.coverage?.status==='complete'&&plan.connections.length===plan.coverage.demands&&
    plan.coverage.demands>0&&review.persisted.matched&&review.comparison==='matched'&&
    !review.remaining.length&&!review.copper.shorts.length&&!review.copper.unresolved.length&&
    review.loops.status!=='unresolved'&&(!review.inspectionOnly||review.local?.matched),'ACCEPT_ROUTE_INCOMPLETE');
  const prepared=path.join(planRoot,'prepared');
  await proof.pin(path.join(prepared,'receipt.json'));
  const sourceHash=(await load(prepared,'receipt')).sourceSha256;
  await proof.pin(path.join(planRoot,'prepare.json'));
  const prep=await load(planRoot,'prepare');
  need(prep.sourceSha256===sourceHash&&path.isAbsolute(prep.source),'ACCEPT_SOURCE_BINDING');
  await proof.pin(prep.source,sourceHash);
  let decision=null,edge=null;
  if(q.edgeOriginal){
    decision=await priorDecision(q,'edge',digest,proof);
    const intent=await load(root,'intent');
    const scope=edgeScope(review,plan,intent.intent);
    need(intent.action==='trial'&&!intent.controlId&&intent.sourceHash===review.diskHash&&
      same(intent.scope,scope)&&decision.userConfirmed&&decision.choice==='scoped'&&
      decision.localExceptions===scope.length*2,'ACCEPT_EDGE_SCOPE');
    requireEdgeGeometry(review.mechanical.castellations,scope);
    edge=await verifyEdge(cap,original,review,scope,scope,shaFile);
    need(edge.status==='scoped_verified'&&edge.diskHash===digest&&edge.unchangedHoles&&edge.unchangedNetlist&&
      !edge.pending.length&&edge.strictErrors===0,'ACCEPT_EDGE_REPLAY');
  }else{
    need(review.diskHash===digest&&!review.strictErrors.length,'ACCEPT_REVIEW_ERRORS');
    if(target.mechanicalTrial){
      decision=await priorDecision(q,'fit',digest,proof);
      need(same(review.geometryIssues,['MECHANICAL_APPROVAL_REQUIRED'])&&
        decision.movedMM===target.mechanicalTrial.moveMM&&decision.minGapMM>=target.mechanicalTrial.requiredMM,
        'ACCEPT_FIT_REPLAY');
    }else need(!q.caseDirectory&&!review.geometryIssues.length&&['inspected','verified'].includes(review.status),
      'ACCEPT_UNREVIEWED_GEOMETRY');
  }
  return {review,decision,edge,motion:target.mechanicalTrial,sourceHash,source:prep.source,
    proposalRequired:path.basename(prep.source)==='candidate.epro',links:trials.links,
    connections:plan.coverage.demands,grounds:(await load(comparison,'result')).profile.groundNets};
}

async function changesFor(q,route,dir,proof){
  const spec=q.proposal;
  if(!spec){
    need(!route.proposalRequired&&!route.motion,'ACCEPT_PROPOSAL_REQUIRED');
    return {changes:[]};
  }
  const steps=[spec,...(spec.previous??[])],changes=[],assembly=[],history=[];
  let expected=route.sourceHash,expectedPath=route.source,prior;
  for(const [i,step] of steps.entries()){
    const {directory:d,originalCapture,source}=step;
    const one=await replayStep(d,originalCapture,source,expected,expectedPath,dir,proof,i);
    // Earlier stages may repair representation, never hide an intermediate
    // change in part identity, placement or electrical intent.
    if(i)need(one.changes.every(x=>x.kind==='wire-segment-format'),'ACCEPT_UNSUPPORTED_HISTORY');
    else prior=one.prior;
    changes.unshift(...one.changes);
    assembly.unshift(...one.assembly);
    history.unshift({source:one.sourceHash,result:expected});
    expected=one.sourceHash;expectedPath=source;
  }
  need(path.basename(expectedPath)!=='candidate.epro','ACCEPT_INCOMPLETE_HISTORY');
  return {changes,assembly,prior,history};
}

async function replayStep(d,originalCapture,source,expected,expectedPath,dir,proof,i){
  for(const k of ['result','intent'])await proof.pin(path.join(d,k+'.json'));
  const proposal=await load(d,'result'),intent=await load(d,'intent');
  need(proposal.status==='proposed'&&proposal.sha256===expected&&proposal.copy===expectedPath&&proposal.sourceHash===intent.sourceHash&&
    proposal.copy===path.join(d,'candidate.epro'),'ACCEPT_PROPOSAL_BINDING');
  await proof.pin(proposal.copy,expected);
  await proof.pin(source,proposal.sourceHash);
  await proof.pin(path.join(originalCapture,'result.json'));
  const again=await compatibilityBoard({action:'prepare',source,captureDirectory:originalCapture,
    outputDirectory:path.join(dir,'proposal-'+i),edits:intent.edits,boardName:proposal.boardName});
  need(again.sha256===expected&&same(again.changes,proposal.changes)&&same(again.assemblyParts??[],proposal.assemblyParts??[]),'ACCEPT_PROPOSAL_CHANGED');
  const sourceRecord=await load(originalCapture,'result');
  need(sourceRecord.sourceHash===proposal.sourceHash,'ACCEPT_ORIGIN');
  for(const key of Object.keys(sourceRecord.files)){
    need(/^[a-z-]+$/.test(key),'ACCEPT_ORIGIN_FILE');
    await proof.pin(path.join(originalCapture,key+'.json'),sourceRecord.files[key]);
  }
  return {sourceHash:proposal.sourceHash,changes:again.changes,assembly:again.assemblyParts??[],prior:await load(originalCapture,'pcb-net')};
}

export async function verifyEngineering(q,dir,cam){
  const proof=evidenceSet(),base=q.captureDirectory,fresh=q.freshDirectory;
  need(path.resolve(base)!==path.resolve(fresh),'ACCEPT_FRESH_COPY_REQUIRED');
  const digest=await proof.pin(path.join(base,'trial.eprj2'));
  const {summary,files}=await verifySnapshot(fresh,digest,proof);
  const ref=await load(base,'summary');
  need(ref.headless&&ref.status==='ok'&&ref.sourceSha256===digest&&ref.sha256&&ref.sourceUnchanged&&
    ref.resourceCleanup?.sessionNoLongerAlive&&ref.resourceCleanup.sessionId!==summary.sessionId,
    'ACCEPT_REOPEN_SCOPE');
  await proof.pin(path.join(base,'fabrication.zip'),ref.sha256);
  for(const name of ['pcb-document','routing','drc','connectivity','summary','open','close','save'])
    await proof.pin(path.join(base,name+'.json'));
  const route=await routeProof(q,digest,dir,cam,proof);
  const context=await changesFor(q,route,dir,proof);
  const {review,decision,edge,motion}=route;
  const evidence=async d=>Promise.all(['pcb-document','routing','drc','connectivity'].map(k=>load(d,k)));
  const [doc,routing,drc,conn]=await evidence(fresh);
  const [previous,tracks,checks,initial]=await evidence(base);
  need(doc.status==='ok'&&!doc.truncated&&doc.documentUuid===previous.documentUuid&&
    summary.documentUuid===doc.documentUuid&&doc.components.length===summary.components&&
    same(inventory(doc),inventory(previous)),'ACCEPT_POSE_OR_TERMINALS');
  need(routing.status==='ok'&&routing.layers===2&&same(copper(routing),copper(tracks)),'ACCEPT_COPPER_CHANGED');
  need(drc.status==='ok'&&drc.userInterface===false&&drc.strict===true&&drc.errors?.length===0&&
    summary.strictErrors?.length===0&&same(drc.beforeRules,drc.afterRules)&&same(drc.beforeRules,checks.afterRules)&&
    same(routing.ruleConfiguration,drc.beforeRules),'ACCEPT_DRC_OR_RULES');
  need(conn.status==='ok'&&conn.netlist.projectUuid===doc.projectUuid&&conn.comparison?.status==='matched'&&
    summary.comparison==='matched'&&same(conn.netlist.components,initial.netlist.components)&&
    same(conn.comparison.assemblyOnly??[],initial.comparison.assemblyOnly??[]),'ACCEPT_GRAPH_CHANGED');
  const logical=await load(fresh,'schematic-net'),electrical=await load(fresh,'pcb-net');
  const pair=compareNativePair(logical,electrical);
  need(logical.projectId===doc.projectUuid&&pair.matched>0&&
    ['missing','extra','onlyPcb','onlySchematic','different','refs','overrides'].every(k=>!pair[k].length)&&
    pair.models.every(m=>m.field==='Footprint'&&review.bindings.models.some(b=>b.ref===m.ref&&b.uniqueId===m.uid&&
       b.pcb===m.pcb&&b.schematic===m.schematic)),'ACCEPT_RAW_NETLIST');
  const films=await cam({compareFabrication:true,original:path.join(base,'fabrication.zip'),reopened:path.join(fresh,'fabrication.zip')});
  need(films.hashes.original===ref.sha256&&films.hashes.reopened===files['fabrication.zip']&&
    Object.values(films.differenceMM2).every(x=>x===0),'ACCEPT_FILM_DELTA');
  const referenceNet=route.grounds.length===1?route.grounds[0]:undefined;
  const current=await cam({captureDirectory:fresh,referenceNet});
  const prior=await cam({captureDirectory:base,referenceNet});
  need(current.hashes.fabrication===summary.sha256&&prior.hashes.fabrication===ref.sha256&&
    ['bounds','radius','components','lines','vias','connectivity'].every(k=>same(current[k],prior[k])),
    'ACCEPT_CAM_CHANGED');
  const net=current.connectivity;
  need(!net.opens.length&&!net.shorts.length&&!net.unresolved.length&&
    net.slotGaps.every(g=>g.passGap===true),'ACCEPT_PHYSICAL_CONNECTIVITY');
  const loops=criticalLoops(current,route.links),metrics=measureCopper(current,route.grounds);
  need(same(metrics,review.metrics)&&same(loops,review.loops),'ACCEPT_LOOP_OR_METRICS');
  const bom=parseNativeBom(await readFile(path.join(fresh,'bom-native.csv')));
  const material=bomSummary(doc,electrical,bom);
  need(!material.differences.length,'ACCEPT_BOM_MISMATCH');
  const assessed=parameterReview({doc,conn,bom,material,pair,logical,electrical,context,review,decision,edge,motion,current});
  for(const t of q.targets??[]){
    need(t.sourceSha256===(context.history?.[0]?.source??route.sourceHash),'DESIGN_TARGET_SOURCE');
    await proof.pin(t.evidence,t.sha256);
  }
  const power=powerAudit(current,logical,route.links,loops,route.grounds);
  const constraints=inferConstraints(logical,electrical,assessed,context.prior,q.targets);
  const guidance=parameterEvidence(logical,bom,current,constraints);
  await checkFiles(proof.rows());
  const software={status:'passed',digest,board:summary.boardName,pcb:doc.documentUuid,source:route.sourceHash,
    components:doc.components.length,connections:route.connections,unconnected:0,pinAssignments:pair.matched,strictErrors:0,
    opens:0,shorts:0,unresolved:0,headless:true,closed:true,films,metrics,loops,material,
    history:context.history??[],rawModelDifferences:pair.models,priorDecision:decision,session:summary.sessionId,editor:summary.editor,
    pth:current.identity.pth,npth:current.identity.npth,slots:current.identity.slots,platedSlots:current.identity.platedSlots,
    pairLengths:review.pairLengths??[],protectedArtwork:review.protectedArtwork,
    drillRecords:films.drills,geometry:review.mechanical?.assembly,retainedCopper:copper(routing).length};
  return {software,...assessed,power,constraints,guidance,proof:proof.rows(),bom};
}

const hash=z.string().regex(/^[0-9a-f]{64}$/);
const entry=z.object({id:hash,category:z.enum(['design','physical']),by:z.string().trim().min(1).max(128),
  outcome:z.enum(['keep_as_designed','verified_in_process','requires_change']),
  finding:z.string().trim().min(1).max(2048),proofFile:file,sha256:hash}).strict();
const recordInput=z.object({reviewId:hash,entries:z.array(entry).min(1).max(512)}).strict();
const clean=o=>JSON.parse(JSON.stringify(o));

// Item IDs follow the actual file, manufacturing intent and issue, not a path,
// a session ID or a project UUID allocated by a new editor session.
export async function classify(result,recordFile){
  const {software,design,physical,automatic,materials,supplements}=result;
  const reviewId=boardDigest(clean({version:VERSION,board:software.digest,source:software.source,pcb:software.pcb,
    constraints:result.constraints,guidance:result.guidance,history:software.history??[],priorDecision:software.priorDecision??null,automatic,materials,supplements,design,physical}));
  const items=(category,rows)=>rows.map(row=>({...row,category,id:boardDigest(clean({reviewId,category,row}))}));
  const a=items('design',design),b=items('physical',physical);
  const index=new Map([...a,...b].map(r=>[r.id,r]));
  need(index.size===a.length+b.length,'ACCEPT_AMBIGUOUS_ITEMS');
  const evidence=evidenceSet();
  if(recordFile){
    await evidence.pin(recordFile);
    const records=recordInput.parse(await read(recordFile));
    need(records.reviewId===reviewId,'ACCEPT_STALE_RECORD');
    for(const r of records.entries){
      const issue=index.get(r.id);
      need(issue&&issue.category===r.category&&!issue.record,'ACCEPT_RECORD_SCOPE');
      need(!issue.requiresChange||r.outcome==='requires_change','DESIGN_CONFLICT_NOT_WAIVABLE');
      need(r.outcome==='requires_change'||r.outcome===(r.category==='design'?'keep_as_designed':'verified_in_process'),
        'ACCEPT_RECORD_KIND');
      await evidence.pin(r.proofFile,r.sha256);
      need(path.resolve(recordFile)!==path.resolve(r.proofFile)&&(await lstat(r.proofFile)).size>0,
        'ACCEPT_RECORD_EVIDENCE');
      issue.record=r;
    }
    await checkFiles(evidence.rows());
  }
  function group(rows,empty){
    const pending=rows.filter(r=>!r.record&&!r.requiresChange).length;
    const rejected=rows.filter(r=>r.requiresChange||r.record?.outcome==='requires_change').length;
    return {status:!rows.length?empty:rejected?'requires_change':pending?'pending':'recorded',
      pending,rejected,items:rows};
  }
  const d=group(a,'checked'),p=group(b,'no_open_items');
  return {reviewId,status:d.rejected+p.rejected?'review_failed':
    d.pending+p.pending?'needs_confirmation':'verified',design:d,physical:p,externalEvidence:evidence.rows()};
}

const csvField=value=>{
  const raw=String(value??'');
  return '"'+(/^[\s\u0000-\u001f]*[=+@-]/.test(raw)?"'":'')+raw.replaceAll('"','""')+'"';
};
const csv=(dir,name,rows)=>writeFile(path.join(dir,name+'.csv'),'\ufeff'+
  rows.map(r=>r.map(csvField).join(',')).join('\r\n')+'\r\n',{flag:'wx',mode:0o600});
async function exportLists(dir,r,bom){
  await csv(dir,'power',[['IC pin','Function','Net','Endpoints','Measured supply mm','Measured return mm','Transitions','Status'],
    ...r.power.rails.flatMap(p=>(p.candidates.length?p.candidates:[{status:'no_candidate'}]).map(c=>
      [p.pin,p.function,p.net,c.pads?.join(' '),c.loop?.supply.lengthMm,c.loop?.return.lengthMm,c.loop?.transitions,c.status]))]);
  await csv(dir,'parameter-actions',[['Ref','Rule','Status','Risk','Options','Evidence','Materials','Paths','Analysis','Sources'],
    ...r.guidance.rows.map(t=>[t.ref,t.rule,t.status,t.risk,t.choices.join(' / '),t.evidence.join(' / '),
      JSON.stringify(t.items),JSON.stringify(t.paths),JSON.stringify(t.analysis),t.sources.join(' ')])]);
  await csv(dir,'parameters',[['Ref','Rule','Status','Action','Facts'],
    ...r.constraints.findings.map(f=>[f.ref,f.rule,f.status,f.check,JSON.stringify(f.facts)])]);
  const supplement=r.supplements.map(x=>[x.ref,1,x.part,x.package,x.supplier,'socket',x.socket,'']);
  const byRef=new Map(r.materials.map(m=>[m.ref,m]));
  await csv(dir,'combined-bom',[['Designator','Quantity','Part or label','Footprint','Supplier Part','Source','Socket','Review'],
    ...[...bom.values()].map(x=>[x.ref,1,x.part||x.value||x.comment,x.footprint,x.supplier,'native','',
      byRef.get(x.ref)?.status??'']),...supplement]);
  for(const category of ['design','physical']){
    await csv(dir,category,[['Review','ID','Code','Refs','Source','Current','Nets','Check','Record','Evidence'],
      ...r[category].items.map(i=>[r.reviewId,i.id,i.code,i.refs.join(' '),
        i.comparison?.from||i.comparison?.beforeName,i.comparison?.to||i.comparison?.comment,
        i.nets?.join(' '),i.check,i.record?.outcome??(i.requiresChange?'requires_change':'pending'),JSON.stringify(i)])]);
  }
}

export async function acceptBoard(input,adapter,cam){
  if(input.action==='capture')return captureAcceptance(input,adapter);
  const q=assessmentInput.parse(input),dir=q.outputDirectory;
  await mkdir(dir,{mode:0o700});
  let stage='engineering',software;
  try{
    if(q.action==='run'){
      q.freshDirectory=path.join(dir,'fresh');
      await captureAcceptance({action:'capture',captureDirectory:q.captureDirectory,outputDirectory:q.freshDirectory},adapter);
    }
    const {bom,design,physical,...checked}=await verifyEngineering(q,dir,cam);
    software=checked.software;
    stage='records';
    const assessed=await classify({...checked,design,physical},q.records);
    const fields=clean({version:VERSION,...assessed,...checked,manufacturingReady:false,nativeMutationRequested:false,
      freshDirectory:q.freshDirectory,outputDirectory:dir});
    stage='publish';
    await exportLists(dir,fields,bom);
    await checkFiles([...fields.proof,...fields.externalEvidence]);
    const result={...fields,seal:boardDigest(fields)};
    await store(dir,'result',result);
    return result;
  }catch(e){
    await store(dir,'failure',{status:'blocked',stage,code:e.code??'INVALID_ACCEPTANCE_INPUT',
      software:stage==='records'?software:{status:'unverified'},manufacturingReady:false});
    throw e;
  }
}
