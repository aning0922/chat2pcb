import {fingerprint} from './drawing.mjs';
import {persist} from './workflow.mjs';
import {toMil} from './layout.mjs';
import {pcbSnapshot} from './pcb.mjs';
import {boardCopperLayers,auditCopper,compareRefilledGroups} from './copper.mjs';
import {checkPlannedCopper} from './repair-geometry.mjs';
import {capturePlacementArchives} from './placement-evidence.mjs';
import {compareRouteArchives} from './route-archive-evidence.mjs';
import {ruleCheckpointEqual} from './rules.mjs';
import {closedByVerifiedBridge} from './route-state.mjs';
import {verifyLayoutSnapshot,unresolvedActions} from './pcb-validation.mjs';

const same=(a,b)=>fingerprint(a)===fingerprint(b);
const close=(a,b)=>Math.abs(a-b)<.00011;
const meets=(a,b)=>close(a[0],b[0])&&close(a[1],b[1]);
const start=o=>[o.startX,o.startY],end=o=>[o.endX,o.endY];
function fail(message){throw Error(message);}
function through(document,native,net,p){
  return native.objects.some(o=>o.kind==='Via'&&o.net===net&&o.viaType===0&&meets([o.x,o.y],p))||
    document.components.some(c=>c.pins.some(pin=>pin.net===net&&pin.layer===12&&pin.metallization===true&&meets([pin.x,pin.y],p)));
}
function coordsMatch(a,b){
  if(!a||!b||a.kind!==b.kind||a.net!==b.net||a.primitiveLock!==b.primitiveLock)return false;
  if(a.kind==='Via')return a.viaType===b.viaType&&['x','y','diameter','holeDiameter'].every(k=>close(a[k],b[k]));
  return a.layer===b.layer&&['startX','startY','endX','endY','lineWidth'].every(k=>close(a[k],b[k]));
}
export function findAdjacentMerge(newLines,originals){
  const active=new Set(newLines);
  const endpoints=new Map();
  for(const o of [...originals,...newLines]){
    if(o.kind!=='Line')continue;
    for(const [at,other] of [[start(o),end(o)],[end(o),start(o)]]){
      const key=[o.net,o.layer,o.lineWidth.toFixed(5),...at.map(v=>v.toFixed(3))].join('/');
      const entries=endpoints.get(key)??[];
      for(const entry of entries){
        if(!active.has(o)&&!active.has(entry.o)||!meets(at,entry.at))continue;
        const ax=other[0]-at[0],ay=other[1]-at[1],bx=entry.other[0]-entry.at[0],by=entry.other[1]-entry.at[1];
        const dot=ax*bx+ay*by,angle=Math.atan2(Math.abs(ax*by-ay*bx),-dot)*180/Math.PI;
        if(dot<0&&angle<1.25)return {code:'DETOUR_ADJACENT_NATIVE_MERGE',first:o.primitiveId,second:entry.o.primitiveId,angle};
      }
      entries.push({o,at,other});endpoints.set(key,entries);
    }
  }
  return null;
}


export function planDetour(input,record,document,native,unit='mm'){
  if(input.sourceSha256!==record.continuation?.sourceSha256)fail('DETOUR_SOURCE_MISMATCH');
  const moves=[],created=[],retired=[],ids=new Set(),known=boardCopperLayers(native.layers);
  for(const c of input.chains){
    if(c.layers.length!==c.points.length-1||c.layers.some(l=>!known.includes(l)))fail('DETOUR_SECTION_COUNT');
    const originals=c.originals.map(id=>{
      const o=native.objects.find(x=>x.primitiveId===id);
      if(ids.has(id)||o?.kind!=='Line'||o.net!==c.net||!o.primitiveLock||!known.includes(o.layer))fail('DETOUR_ORIGINAL_UNVERIFIED');
      ids.add(id);return o;
    });
    let keep=originals;
    if(originals.length>c.layers.length){
      const origin=record.continuation?.selectedStage?.native?.objects;
      if(!Array.isArray(origin))fail('DETOUR_ORIGINAL_CHECKPOINT_REQUIRED');
      const priorIds=new Set(origin.map(o=>o.primitiveId));
      const owned=new Set(Object.values(record.pcbActions??{}).filter(a=>a.state==='completed'&&!a.invalidation&&a.result?.fullPreservation?.status==='matched')
        .flatMap(a=>(a.result.added??[]).filter(v=>v.kind==='Line'&&originals.some(o=>o.primitiveId===v.primitiveId&&coordsMatch(o,v))).map(v=>v.primitiveId)));
      const required=originals.filter(o=>priorIds.has(o.primitiveId)||!owned.has(o.primitiveId));
      if(required.length>c.layers.length)fail('DETOUR_ORIGINAL_IDENTITY_REQUIRED');
      const retained=new Set([...required,...originals.filter(o=>!required.includes(o)).slice(0,c.layers.length-required.length)]);
      keep=originals.filter(o=>retained.has(o));retired.push(...originals.filter(o=>!retained.has(o)));
    }
    const first=originals[0],ps=c.points.map(p=>p.map(x=>toMil(x,unit)));
    let at=ps[0];
    for(let i=0;i<originals.length;i++){
      const o=originals[i];
      if(o.layer!==first.layer||!close(o.lineWidth,first.lineWidth))fail('DETOUR_ORIGINAL_PROPERTIES');
      if(i){
        const others=native.objects.filter(x=>x.net===c.net&&!c.originals.includes(x.primitiveId));
        if(through(document,native,c.net,at)||others.some(x=>x.kind==='Line'&&x.layer===o.layer&&(meets(start(x),at)||meets(end(x),at)))||
           document.components.some(comp=>comp.pins.some(p=>p.net===c.net&&(p.layer===o.layer||p.layer===12)&&meets([p.x,p.y],at))))fail('DETOUR_INTERMEDIATE_JUNCTION');
      }
      if(meets(start(o),at))at=end(o);
      else if(meets(end(o),at))at=start(o);
      else fail('DETOUR_CHAIN_DISCONTIGUOUS');
    }
    if(!meets(at,ps.at(-1))||meets(ps[0],at))fail('DETOUR_ENDPOINT_CHANGED');
    if((c.layers[0]!==first.layer&&!through(document,native,c.net,ps[0]))||
       (c.layers.at(-1)!==first.layer&&!through(document,native,c.net,ps.at(-1))))fail('DETOUR_UNPLATED_TRANSFER');
    for(let i=0;i<c.layers.length;i++){
      const [a,b]=ps.slice(i,i+2);
      if(Math.hypot(a[0]-b[0],a[1]-b[1])<.1)fail('DETOUR_DEGENERATE');
      if(i&&c.layers[i]!==c.layers[i-1])created.push({kind:'Via',primitiveId:'@detour-via/'+created.length,net:c.net,x:a[0],y:a[1],
        viaType:0,diameter:toMil(input.via.diameter,unit),holeDiameter:toMil(input.via.holeDiameter,unit),primitiveLock:true});
      const original=keep[i];
      const line={...(original??first),primitiveId:original?.primitiveId??'@detour-line/'+created.length,
        layer:c.layers[i],startX:a[0],startY:a[1],endX:b[0],endY:b[1]};
      if(original)moves.push({before:original,after:line});
      else created.push(line);
    }
  }
  const stripped={...native,objects:native.objects.filter(o=>!ids.has(o.primitiveId))};
  const changed=[...moves.map(m=>m.after),...created];
  const refillInnerPlanes=native.objects.filter(o=>o.kind==='Pour'&&o.layer>2&&changed.some(x=>x.kind==='Line'&&x.layer===o.layer)).map(o=>o.pourName);
  const clearance=checkPlannedCopper(changed,document,stripped,record,{preserveExistingRoutes:true,avoidParallelSnap:true,refillInnerPlanes});
  const merge=findAdjacentMerge(changed,stripped.objects);
  if(merge){clearance.status='mismatch';clearance.issues.push(merge);}
  return {moves,created,retired,clearance};
}

export async function detourTracks(adapter,p,{dir,r},{rawRead,readDoc,routingScript,repairScript,compareRoutingCheckpoint}){
  const key='detour/'+p.requestId,hash=fingerprint([p.detour,p.unit]);let action=r.pcbActions[key];
  if(action&&action.hash!==hash)return {status:'failed',code:'REQUEST_CONFLICT'};
  if(action&&closedByVerifiedBridge(r,key,action))return {status:'repaired',originalReadbackCode:action.lastReadback.code,repairRequestId:action.repairedBy,nativeMutationReplayed:false};
  const native=await rawRead(adapter,p),doc=await readDoc(adapter,p);
  if(r.renderMode!=='headless'||native.status!=='ok'||doc.status!=='ok'||
     !ruleCheckpointEqual(native.ruleConfiguration,r.pcbRuleBaseline)||verifyLayoutSnapshot(r.pcbLayoutBaseline.plan,doc,native,r.pcbLayoutBaseline.outline).status!=='matched')
    return {status:'unknown',code:'DETOUR_TARGET_CHANGED',mutationRequested:false};
  if(!action){
    if(p.phase==='verify_detour'||unresolvedActions(r).length||compareRoutingCheckpoint(r.pcbCopperBaseline.native,native).status!=='matched')
      return {status:'unknown',code:'DETOUR_BASELINE_REQUIRED',mutationRequested:false};
    let plan;
    try{plan=planDetour(p.detour,r,doc,native,p.unit);}
    catch(e){return {status:'failed',code:e.message,mutationRequested:false};}
    if(plan.clearance.status!=='matched')return {status:'failed',code:'DETOUR_CLEARANCE',clearance:plan.clearance,mutationRequested:false};
    if(p.phase==='plan_detour')return {status:'ok',plan,mutationRequested:false};
    const archives=await capturePlacementArchives(adapter,p);
    if(!same(archives.pcb,r.pcbCopperBaseline.archives.pcb)||!same(archives.schematicPages??null,r.pcbCopperBaseline.archives.schematicPages??null))
      return {status:'unknown',code:'DETOUR_ARCHIVE_CHANGED',mutationRequested:false};
    action={state:'pending',hash,plan,beforeNative:native,beforeDocument:pcbSnapshot(doc),beforeArchives:archives};
    r.pcbActions[key]=action;await persist(dir,r);
    if(plan.retired.length){
      action.retirement=await adapter.invoke(p.sessionId,routingScript({...p,operation:'drop_owned_detour_lines',lines:plan.retired}),60000);
      await persist(dir,r);
      if(action.retirement.status!=='ok')return {status:'unknown',code:'DETOUR_RETIREMENT_UNCONFIRMED',retirement:action.retirement,nativeMutationReplayed:false};
    }
    action.move=await adapter.invoke(p.sessionId,routingScript({...p,operation:'retarget_trace',moves:plan.moves}),60000);await persist(dir,r);
    if(action.move.status==='ok'){
      action.add=plan.created.length?await adapter.invoke(p.sessionId,repairScript({...p,objects:plan.created}),60000):{status:'ok',log:[]};
      await persist(dir,r);
      if(action.add.status==='ok'){
        const borders=native.objects.filter(o=>o.kind==='Pour').map(({primitiveId,layer})=>({primitiveId,layer}));
        action.refill=await adapter.invokeLossless(p.sessionId,routingScript({...p,operation:'refresh_planes',layers:[...new Set(borders.map(b=>b.layer))],borders}),60000);
        await persist(dir,r);
      }
    }
    return detourTracks(adapter,{...p,phase:'verify_detour'},{dir,r},{rawRead,readDoc,routingScript,repairScript,compareRoutingCheckpoint});
  }
  const {moves,created,retired=[]}=action.plan;
  const moved=moves.map(m=>native.objects.find(o=>o.primitiveId===m.before.primitiveId));
  const logged=(action.add?.log??[]).map(item=>item.actual);
  const added=logged.map(o=>o&&native.objects.find(x=>x.primitiveId===o.primitiveId));
  const ids=new Set(added.map(o=>o?.primitiveId));
  if(retired.some(q=>native.objects.some(o=>o.primitiveId===q.primitiveId))||retired.length&&action.retirement?.status!=='ok'||action.move?.status!=='ok'||action.add?.status!=='ok'||action.refill?.status!=='ok'||
     !moves.every((m,i)=>coordsMatch(m.after,moved[i]))||logged.length!==created.length||ids.size!==created.length||
     !created.every((q,i)=>coordsMatch(q,logged[i])&&coordsMatch(q,added[i])&&!action.beforeNative.objects.some(o=>o.primitiveId===added[i].primitiveId)))
    return {status:'unknown',code:'DETOUR_READBACK_INCOMPLETE',move:action.move?.status,add:action.add?.status,refill:action.refill?.status,nativeMutationReplayed:false,
      changedLines:moves.map((m,i)=>({id:m.before.primitiveId,matched:coordsMatch(m.after,moved[i])})),created:created.map((o,i)=>({id:logged[i]?.primitiveId,matched:coordsMatch(o,added[i])}))};
  const refilled=action.beforeNative.objects.filter(o=>o.kind==='Poured').map(before=>({before,after:native.objects.find(o=>o.kind==='Poured'&&o.pourPrimitiveId===before.pourPrimitiveId&&o.layer===before.layer)}));
  if(refilled.some(v=>!v.after))return {status:'unknown',code:'DETOUR_FILL_MISSING',nativeMutationReplayed:false};
  const normalized={...native,objects:native.objects.filter(o=>!ids.has(o.primitiveId)).map(o=>moves.find(m=>m.before.primitiveId===o.primitiveId)?.before??refilled.find(v=>v.after===o)?.before??o).concat(retired)};
  const unaffected=compareRoutingCheckpoint(action.beforeNative,normalized),archives=await capturePlacementArchives(adapter,p);
  const fullPreservation=compareRouteArchives(action.beforeArchives,archives,{documentUuid:p.pcbDocumentUuid,added,refilled,moved:moves,removed:retired});
  const {checkFilledClearance}=await import('./copper-plane.mjs');
  const before=auditCopper(doc,action.beforeNative),after=auditCopper(doc,native);
  const priorCopperGroups=compareRefilledGroups(before,after),planeClearance=checkFilledClearance(native,[...moved,...added],r.pcbRuleBaseline);
  const drc=await adapter.invokeLossless(p.sessionId,routingScript({...p,operation:'check'}),60000);
  const clean=drc.status==='ok'&&drc.strict&&Array.isArray(drc.errors)&&drc.errors.every(v=>v.name==='Connection Error')&&
    ruleCheckpointEqual(drc.beforeRules,drc.afterRules)&&ruleCheckpointEqual(drc.afterRules,native.ruleConfiguration);
  const oldDocument=action.beforeDocument;
  const expectedCounts={...oldDocument.counts,lines:oldDocument.counts.lines+added.filter(o=>o.kind==='Line').length-retired.length,
    viaObjects:oldDocument.counts.viaObjects+added.filter(o=>o.kind==='Via').length};
  const documentMatched=same({...oldDocument,counts:expectedCounts},pcbSnapshot(doc));
  const ok=clean&&!before.issues.length&&!after.issues.length&&[unaffected,fullPreservation,priorCopperGroups,planeClearance].every(v=>v.status==='matched')&&documentMatched;
  const result={status:ok?'ok':'unknown',code:ok?undefined:'DETOUR_VERIFICATION_INCOMPLETE',moves,added,retired,unaffected,fullPreservation,priorCopperGroups,planeClearance,
    documentMatched,copperIssues:{before:before.issues,after:after.issues},strictDrc:{verified:clean,errors:drc.errors?.map(v=>({name:v.name,count:v.count}))},nativeMutationReplayed:false};
  if(!ok&&action.state!=='completed'&&clean&&documentMatched&&!before.issues.length&&!after.issues.length&&
     [unaffected,fullPreservation,planeClearance].every(v=>v.status==='matched')&&priorCopperGroups.split?.length===1){
    result.code='PCB_DETOUR_PRIOR_COPPER_GROUP_SPLIT';
    // Retain the incomplete refill as evidence for a separate, bounded outer-layer bridge.
    action.state='unknown';action.lastReadback={...result,native,document:doc};await persist(dir,r);
  }
  if(ok&&action.state!=='completed'){
    action.state='completed';action.result=result;r.pcbCopperBaseline={native,after:pcbSnapshot(doc),archives};await persist(dir,r);
  }
  return result;
}
