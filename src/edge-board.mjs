// A scoped experiment on an already verified, reopened two-layer route.
// The source and its original strict violations remain immutable.
import path from 'node:path';
import {constants} from 'node:fs';
import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {cam} from './bench-board.mjs';
import {reviewReroute,persistedGeometry} from './bench-reopen.mjs';
import {boardTarget} from './reroute-board.mjs';
import {routingScript,readOwnedRouting} from './p3.mjs';
import {scripts} from './native-scripts.mjs';
import {pcbScript} from './pcb.mjs';
import {withFreshRead} from './resources.mjs';
import {manufactureScript} from './manufacturing.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
export const edgeInput=z.object({
  action:z.enum(['screen','trial']),reviewRequest:file,outputDirectory:file,
  controlId:z.string().min(1).max(100).optional(),
  intent:z.object({sha256:z.string().regex(/^[a-f\d]{64}$/),reason:z.string().trim().min(4).max(512),
    terminals:z.array(z.string().min(1).max(100)).min(1).max(64)}).strict().optional()
}).strict();
const read=async f=>JSON.parse(await readFile(f,'utf8'));
const same=(a,b)=>boardDigest(a)===boardDigest(b);
const need=(pass,code)=>{if(!pass)throw Object.assign(Error(code),{code});};
const ordered=items=>items.slice().sort((x,y)=>x.primitiveId.localeCompare(y.primitiveId));
const record=async(dir,k,d)=>{
  const f=path.join(dir,k+'.json');
  await writeFile(f,JSON.stringify(d,null,2)+'\n',{flag:'wx',mode:0o600});
  return f;
};

export function edgeScope(review,group,intent){
  const mech=review.mechanical;
  const rows=mech.edgeContacts;
  const all=mech.attribution;
  need(rows?.length&&rows.length<=64&&review.comparison==='matched'&&review.persisted?.matched&&review.local?.matched&&
    !review.copper.opens.length&&!review.copper.shorts.length&&!review.copper.unresolved.length&&
    same(review.geometryIssues,['PLATED_EDGE_REVIEW'])&&all.fullyAttributed&&
    !all.waived&&all.paired===rows.length&&all.outsideErrors===0,'EDGE_INDEPENDENT_BLOCKER');
  const scope=rows.map(c=>{
    const match=all.contacts.filter(t=>t.paired&&t.land===c.land&&t.net===c.net);
    const pins=group.components.filter(p=>p.ref===c.ref&&p.locked&&p.pads.length===1);
    const pad=pins[0]?.pads[0];
    need(c.kind==='plated-edge-contact'&&c.retained>=.5-1e-5&&c.net&&c.portMil&&
      match.length===1&&pins.length===1&&pad.number===c.number&&pad.net===c.net&&pad.layer===12&&
      pad.shape==='C'&&Math.abs(pad.width-pad.height)<.001&&!pad.slot&&!pad.unplated&&
      Math.abs(pad.hole*.0254-c.diameterMM)<.0001&&Math.hypot(pad.x-c.xMil,pad.y-c.yMil)<.01,
      'EDGE_TERMINAL_BINDING');
    const id=match[0].primitiveId;
    return {id,land:c.land,net:c.net,x:pad.x,y:pad.y,radius:Math.ceil((pad.width/2+.1)*100)/100};
  });
  for(const c of scope){
    const clear=(x,y,r)=>Math.hypot(c.x-x,c.y-y)-r>c.radius+.01;
    need(scope.every(o=>o===c||clear(o.x,o.y,o.radius))&&group.components.every(part=>part.pads.every(p=>
      part.ref+'.'+p.number===c.land||p.layer!==12||clear(p.x,p.y,Math.hypot(p.width,p.height)/2)))&&
      group.vias.every(([,x,y,drill,diameter])=>clear(x,y,Math.max(drill,diameter)/2)),'EDGE_NOT_ISOLATED');
  }
  if(intent)need(intent.sha256===review.diskHash&&same([...intent.terminals].sort(),scope.map(c=>c.id).sort())&&
    new Set(intent.terminals).size===scope.length,'EDGE_DECLARATION_MISMATCH');
  return scope;
}

// Region precedence must not replace an existing custom net/pair rule.
export function checkSpacingScope(selectors,active){
  need(selectors.status==='ok'&&selectors.rules.length===0&&
    Array.isArray(selectors.pairs?.['Safe Spacing'])&&!selectors.pairs['Safe Spacing'].length&&
    selectors.nets.every(row=>row['Safe Spacing']==='default')&&
    active.every(c=>selectors.nets.filter(row=>row.name===c.net).length===1),'EXISTING_CONSTRAINTS');
}

export function requireEdgeGeometry(screen,active){
  need(screen?.sizeOK&&active.every(c=>{
    const hits=screen.contacts.filter(h=>h.land===c.land&&h.net===c.net);
    if(hits.length!==1)return false;
    const row=hits[0];
    return row.flags.length===0||same(row.flags,['CURVE_OR_CORNER'])&&row.arc?.entirelyOnArc===true&&
      row.arc.crossingMM>0&&row.arc.toTangentMM>=0;
  }),'EDGE_PROCESS_GEOMETRY_REVIEW');
}

export function localSpacing(ruleConfiguration){
  const proposed=structuredClone(ruleConfiguration);
  const rules=proposed.config.Spacing['Safe Spacing'];
  const defaults=Object.values(rules).filter(r=>r.isSetDefault);
  const name='PTH_Edge';
  need(!Object.hasOwn(rules,name)&&defaults.length===1,'EDGE_PROFILE_AMBIGUOUS');
  const profile=structuredClone(defaults[0]);
  need(['mm','mil'].includes(profile.unit)&&same(Object.keys(profile.tables),['1']),'EDGE_PROFILE_UNSUPPORTED');
  profile.editName=name;
  profile.isSetDefault=false;
  const changes=[];
  for(const [row,column]of [['Board Outline','TH Pad'],['Hole','Board Outline']]){
    const i=profile.row.indexOf(row),j=profile.column.indexOf(column),table=profile.tables['1'].content;
    const previous=table[i]?.[j];
    need(Number.isFinite(previous)&&previous>0,'EDGE_RULE_VALUE');
    changes.push({row,column,previous,unit:profile.unit,proposed:0});
    table[i][j]=0;
  }
  rules[name]=profile;
  return {name,proposed,changes};
}

export async function edgeBoard(input,a,hash){
  const q=edgeInput.parse(input),dir=q.outputDirectory;
  if(q.action==='trial')need(q.intent&&a?.headlessOnly,'EDGE_HIDDEN_DECLARATION_REQUIRED');
  const req=await read(q.reviewRequest),original=req.captureDirectory;
  await mkdir(dir,{mode:0o700});
  const review=await reviewReroute(await record(dir,'original',{...req,outputDirectory:path.join(dir,'original')}),cam);
  const trials=await read(path.join(req.comparisonDirectory,'trials.json'));
  need(await hash(path.join(req.comparisonDirectory,'trials.json'))===review.inputs.trials,'EDGE_TRIAL_CHANGED');
  const group=trials.groups.find(t=>t.tag===review.tag);
  const scope=edgeScope(review,group,q.intent);
  const active=q.controlId?scope.filter(c=>c.id===q.controlId):scope;
  need(active.length>0,'EDGE_UNKNOWN_CONTROL');
  const source=path.join(original,'trial.eprj2');
  need(await hash(source)===review.diskHash,'EDGE_SOURCE_CHANGED');
  const base={version:VERSION,originalErrors:review.strictErrors,sourceHash:review.diskHash,
    scope,screen:review.mechanical.castellations,manufacturingReady:false,selected:null,
    originalWaivers:0,localExceptions:q.action==='trial'?2*active.length:0};
  await record(dir,'intent',{...q,...base});
  if(q.action==='screen'){
    const result={...base,status:'screened',nativeMutationRequested:false};
    await record(dir,'result',result);
    return result;
  }
  // A rule experiment must not obscure a diameter, spacing or ring defect.
  // Curved contacts remain explicitly subject to process review.
  requireEdgeGeometry(base.screen,active);
  const sourceDoc=await read(path.join(original,'pcb-document.json'));
  const parent=await read(path.join(original,'project.json'));
  const boards=parent.boards.filter(b=>b.pcbDocumentUuid===sourceDoc.documentUuid);
  need(boards.length===1,'EDGE_SOURCE_BOARD');
  const name=boards[0].name;
  const directory=path.join(dir,'capture');
  await mkdir(directory,{mode:0o700});
  const save=(key,v)=>record(directory,key,v);
  const work=path.join(directory,'trial.eprj2');
  await copyFile(source,work,constants.COPYFILE_EXCL);
  need(await hash(work)===review.diskHash,'EDGE_COPY_CHANGED');
  const doctor=await a.dispatch('jlc_eda_doctor',{});
  need(doctor.editorConnected,'EDITOR_REQUIRED');
  const sessions=async()=>(await a.call(['session','list'])).value;
  const first=await sessions();
  const isolated=async(sid,f)=>{
    const now=await sessions();
    need(!first.some(r=>r.sessionId===sid)&&!now.some(r=>!r.headless&&!first.some(s=>s.sessionId===r.sessionId))&&
      now.some(r=>r.sessionId===sid&&r.path===f&&r.headless===true&&r.origin==='cli'),'HIDDEN_COPY_REQUIRED');
  };
  let sid;
  try{
    const opened=(await a.call(['open','--path',work,'--headless','true'],35000)).value;
    need(opened.headless===true&&opened.path===work&&opened.sessionId&&
      !first.some(s=>s.sessionId===opened.sessionId),'UNOWNED_SESSION');
    sid=opened.sessionId;
    await isolated(sid,work);
    await save('open',opened);
    let info=await a.invoke(sid,scripts.project({waitForReady:true}));
    for(let i=0;info.status!=='ok'&&i<7;i++){
      await delay(300);
      info=await a.invoke(sid,scripts.project({waitForReady:true}));
    }
    need(info.status==='ok','EDGE_PROJECT_NOT_READY');
    const t=await boardTarget(a,info,sid,name);
    // EDA allocates a different project UUID for each isolated path.
    // Bind the session's own project, immutable disk hash and both document IDs.
    await save('project',info);
    need(t.expectedProjectUuid&&t.pcbDocumentUuid===sourceDoc.documentUuid&&t.schematicUuid===boards[0].schematicUuid&&
      same(t.schematicPageUuids,boards[0].schematicPageUuids),'EDGE_WRONG_PROJECT');
    const before=await readOwnedRouting(a,t);
    await save('before',before);
    const baseline=await read(path.join(original,'routing.json'));
    need(same(before.ruleConfiguration,baseline.ruleConfiguration)&&!before.objects.some(v=>v.kind==='Region')&&
      same(ordered(before.objects),ordered(baseline.objects)),'EDGE_BASELINE_CHANGED');
    const drc=await a.invokeLossless(sid,routingScript({...t,operation:'check'}),60000);
    await save('original-drc',drc);
    need(drc.strict&&drc.userInterface===false&&drc.status==='ok'&&same(drc.beforeRules,before.ruleConfiguration)&&
      same(drc.afterRules,before.ruleConfiguration)&&drc.errors.reduce((s,v)=>s+v.count,0)===scope.length*2,'EDGE_ORIGINAL_DRC_CHANGED');
    checkEdgeDrc(drc,scope,before.ruleConfiguration);
    await isolated(sid,work);
    const call=(operation,ext={})=>a.invokeLossless(sid,routingScript({...t,operation,...ext}),45000);
    const selectors=await call('edge_read');
    await save('selectors',selectors);
    checkSpacingScope(selectors,active);
    const zones=await call('edge_regions',{scope:active});
    await save('zones',zones);
    need(zones.status==='ok','EDGE_REGIONS_FAILED');
    const change=localSpacing(before.ruleConfiguration);
    await save('plan',change);
    const config=await call('rules_scoped',{beforeRules:before.ruleConfiguration,beforeProfiles:before.ruleProfiles,
      beforeDefault:before.defaultRuleProfile,afterRules:change.proposed});
    await save('config',config);
    need(config.status==='ok'&&config.nativeResult===true&&same(config.after,change.proposed)&&
      same(config.afterProfiles,before.ruleProfiles)&&config.afterDefault===before.defaultRuleProfile,'EDGE_CONFIG_FAILED');
    const ready=await call('edge_read');
    await save('ready',ready);
    need(ready.status==='ok'&&same(ready.rules,zones.rules)&&same(ready.nets,selectors.nets)&&
      same(ready.pairs,selectors.pairs)&&ready.rules.length===active.length,'EDGE_SELECTORS_CHANGED');
    const assigned=ready.rules.map(r=>{
      need(r.type==='region'&&zones.log.some(z=>z.primitiveId===r.name&&z.name===r.constraintName)&&
        r['Safe Spacing']===null&&Object.entries(r).every(([k,v])=>['type','name','constraintName'].includes(k)||v===null),
        'EDGE_ZONE_UNEXPECTED');
      return {...r,'Safe Spacing':change.name};
    });
    await save('region-plan',assigned);
    const assignment=await call('edge_assign',{before:ready.rules,after:assigned});
    await save('assignment',assignment);
    const checked=await call('check');
    await save('tested-drc',checked);
    need(assignment.status==='ok'&&assignment.applied===true&&same(assignment.rules,assigned)&&
      same(assignment.nets,selectors.nets)&&same(assignment.pairs,selectors.pairs),'EDGE_ASSIGNMENT_FAILED');
    checkEdgeDrc(checked,scope.filter(c=>!active.includes(c)),change.proposed);
    await isolated(sid,work);
    const saved=await a.invoke(sid,pcbScript({...t,operation:'save'}),45000);
    await save('save',saved);
    need(saved.nativeSaveResult===true,'EDGE_SAVE_UNCONFIRMED');
    await save('after',await readOwnedRouting(a,t));
  }finally{
    if(sid){
      const closed=(await a.call(['session','close','--session',sid,'--destroy'],27000)).value;
      await save('close',closed);
      need(closed.status==='closed'&&!(await sessions()).some(s=>s.sessionId===sid&&s.status==='alive'),'CLOSE_FAILED');
    }
  }
  const diskHash=await hash(work);
  need(diskHash!==review.diskHash,'EDGE_UNPERSISTED');
  const summary=await withFreshRead(a,work,async fresh=>{
    need(fresh.inspectionCopy&&fresh.freshDiskContext&&fresh.sourceSha256===diskHash,'FRESH_REOPEN_REQUIRED');
    await isolated(fresh.sessionId,fresh.path);
    const t=await boardTarget(a,fresh,fresh.sessionId,name);
    need(t.pcbDocumentUuid===sourceDoc.documentUuid&&t.schematicUuid===boards[0].schematicUuid,'EDGE_WRONG_PROJECT');
    const doc=await a.jlc_eda_read_document({...t,documentUuid:t.pcbDocumentUuid,kind:'pcb',
      includePins:true,includeGeometry:true,limit:200});
    await save('pcb-document',doc);
    await save('routing',await readOwnedRouting(a,t));
    await save('region-rules',await a.invokeLossless(t.sessionId,routingScript({...t,operation:'edge_read'}),45000));
    await save('drc',await a.invokeLossless(t.sessionId,routingScript({...t,operation:'check'}),60000));
    const f=await a.invoke(t.sessionId,manufactureScript({...t,kind:'gerber'}),60000,18*1024**2);
    need(f.status==='ok','EDGE_FABRICATION_EXPORT');
    const bytes=Buffer.from(f.data,'base64');
    need(bytes.length===f.bytes,'EDGE_GERBER_TRUNCATED');
    const fab=path.join(directory,'fabrication.zip');
    await writeFile(fab,bytes,{flag:'wx',mode:0o600});
    const conn=await a.jlc_eda_read_connectivity(t);
    await save('connectivity',conn);
    return {status:'ok',headless:true,sourceUnchanged:diskHash===await hash(work),sha256:await hash(fab),
      sourceSha256:diskHash,comparison:conn.comparison?.status};
  });
  await save('summary',summary);
  need(await hash(source)===review.diskHash,'EDGE_SOURCE_CHANGED');
  const result=await verifyEdge(directory,original,review,scope,active,hash);
  const final={...base,...result,nativeMutationRequested:true,copyOnly:true,work};
  await record(dir,'result',final);
  return final;
}

export function checkEdgeDrc(drc,expected,rules){
  const rows=drc.errors.flatMap(e=>e.list?.flatMap(g=>g.list??[])??[]);
  const pending=new Set(expected.flatMap(c=>['TH Pad','Hole'].map(kind=>kind+'@'+c.id)));
  need(drc.status==='ok'&&drc.strict===true&&drc.userInterface===false&&same(drc.beforeRules,rules)&&
    same(drc.afterRules,rules)&&rows.length===drc.errors.reduce((s,v)=>s+v.count,0)&&
    rows.length===expected.length*2&&drc.errors.length===(rows.length?1:0),'EDGE_DRC_COUNT');
  for(const row of rows){
    const v=row.explanation?.errData;
    const hit=expected.find(t=>t.id===v?.obj2);
    need(hit&&row.errorType==='Clearance Error'&&v.obj1Type==='Board Outline'&&
      row.errorObjType==='Board Outline to '+v.obj2Type&&v.minDistance===0&&
      v.obj2Suffix==='('+hit.net+'): '+hit.id&&row.objs.includes(hit.id)&&
      Math.hypot(row.pos.x*10-hit.x,row.pos.y*10-hit.y)<hit.radius&&
      pending.delete(v.obj2Type+'@'+hit.id),'EDGE_DRC_TARGET');
  }
  need(!pending.size,'EDGE_DRC_UNRESOLVED');
  return rows.length;
}

export async function verifyEdge(dir,orig,review,scope,active,hash){
  const load=(key,d=dir)=>read(path.join(d,key+'.json'));
  const [op,cl,save,summary,after,before,routing,config,selectors,zones,assigned,actual,drc,doc,conn,initial,oldDoc,oldConn]=
    await Promise.all([...[ 'open','close','save','summary','after','before','routing','config','selectors',
      'zones','assignment','region-rules','drc','pcb-document','connectivity'].map(k=>load(k)),
      ...['routing','pcb-document','connectivity'].map(k=>load(k,orig))]);
  const diskHash=await hash(path.join(dir,'trial.eprj2'));
  need(op.headless&&cl.headless&&op.sessionId===cl.sessionId&&cl.status==='closed'&&save.nativeSaveResult===true&&
    summary.sourceUnchanged&&summary.headless&&summary.sourceSha256===diskHash&&summary.resourceCleanup?.status==='ok'&&
    summary.resourceCleanup.sessionNoLongerAlive&&diskHash!==review.diskHash,'EDGE_DISK_PROOF');
  const {name,proposed,changes}=localSpacing(initial.ruleConfiguration);
  need(same(initial.ruleConfiguration,before.ruleConfiguration)&&same(config.after,proposed)&&
    same(before.ruleProfiles,config.afterProfiles)&&config.beforeDefault===config.afterDefault,'EDGE_PROFILE_DRIFT');
  checkSpacingScope(selectors,active);
  const remaining=scope.filter(c=>!active.some(u=>u.id===c.id));
  checkEdgeDrc(await load('original-drc'),scope,initial.ruleConfiguration);
  checkEdgeDrc(await load('tested-drc'),remaining,proposed);
  const errors=checkEdgeDrc(drc,remaining,proposed);
  const copper=persistedGeometry(initial,routing);
  for(const r of [after,routing]){
    need(same(initial.ruleProfiles,r.ruleProfiles)&&r.defaultRuleProfile===initial.defaultRuleProfile&&
      same(proposed,r.ruleConfiguration),'EDGE_OUTSIDE_RULE_CHANGE');
    need(same(ordered(r.objects.filter(o=>o.kind!=='Region')),ordered(initial.objects)),'EDGE_OBJECT_CHANGE');
    const regions=r.objects.filter(o=>o.kind==='Region');
    need(regions.length===active.length&&zones.log.length===regions.length&&
      new Set(zones.log.map(z=>z.primitiveId)).size===regions.length,'EDGE_COUNT_CHANGED');
    for(const [i,c] of active.entries()){
      const z=zones.log[i],item=regions.find(v=>v.primitiveId===z.primitiveId);
      need(item?.layer===12&&item.primitiveLock===true&&same(item.ruleType,[9])&&
        same(item.complexPolygon,['CIRCLE',c.x,c.y,c.radius]),'EDGE_BOUNDARY_CHANGED');
    }
  }
  const expected=zones.rules.map(row=>({...row,'Safe Spacing':name}));
  for(const m of [actual,assigned]){
    need(m.status==='ok'&&same(orderedRules(m.rules),orderedRules(expected))&&same(m.nets,selectors.nets)&&
      same(m.pairs,selectors.pairs)&&m.rules.length===active.length&&m.rules.every(r=>zones.log.filter(z=>
        z.primitiveId===r.name&&z.name===r.constraintName).length===1),'EDGE_ASSIGNMENT_CHANGED');
  }
  const poses=d=>d.components.map(c=>[c.id,c.designator,c.uniqueId,c.footprint?.uuid,c.x,c.y,c.layer,
    c.rotation,c.primitiveLock,c.pins]);
  need(doc.status==='ok'&&!doc.truncated&&doc.documentUuid===oldDoc.documentUuid&&same(poses(doc),poses(oldDoc))&&
    conn.comparison?.status==='matched'&&same(conn.netlist.components,oldConn.netlist.components),'EDGE_NETLIST_OR_POSE');
  const data=await cam({captureDirectory:dir});
  const films=await cam({compareFabrication:true,original:path.join(orig,'fabrication.zip'),
    reopened:path.join(dir,'fabrication.zip')});
  need(films.hashes.original===(await load('summary',orig)).sha256&&films.hashes.reopened===summary.sha256&&
    data.hashes.fabrication===summary.sha256&&same(data.connectivity,review.copper)&&
    same(data.identity.edgeContacts,review.mechanical.edgeContacts)&&data.identity.pth===review.pth&&
    data.identity.npth===review.npth,'EDGE_FABRICATION_CHANGED');
  return {status:errors?'control_verified':'scoped_verified',diskHash,profile:name,changes,
    strictErrors:errors,assigned:active.map(c=>c.id),pending:remaining.map(c=>c.id),unchangedCopper:copper,
    unchangedNetlist:true,unchangedHoles:true,films,loops:review.loops,metrics:review.metrics,
    nativeScopeOnly:true,requiresProcessReview:true};
}
const orderedRules=rules=>rules.slice().sort((a,b)=>a.name.localeCompare(b.name));
