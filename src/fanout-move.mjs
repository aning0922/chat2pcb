import {fingerprint} from './drawing.mjs';
import {toMil} from './layout.mjs';
import {pcbSnapshot} from './pcb.mjs';
import {persist} from './workflow.mjs';
import {criticalRuns,unresolvedActions,verifyLayoutSnapshot} from './pcb-validation.mjs';
import {connectionPrimitives,fanoutContacts} from './pcb-connections.mjs';
import {checkPlannedCopper} from './repair-geometry.mjs';
import {checkFilledClearance} from './copper-plane.mjs';
import {auditCopper,compareRefilledGroups} from './copper.mjs';
import {capturePlacementArchives} from './placement-evidence.mjs';
import {compareRouteArchives} from './route-archive-evidence.mjs';
import {ruleCheckpointEqual} from './rules.mjs';
const same=(a,b)=>fingerprint(a)===fingerprint(b);
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<.0001;
const point=(a,b)=>a.length===2&&b.length===2&&a.every((x,i)=>near(x,b[i]));
const fields=o=>o.kind==='Line'?['startX','startY','endX','endY']:['x','y'];
function geometryMatches(a,b){
 if(!a||!b||a.kind!==b.kind||a.primitiveId!==b.primitiveId)return false;
 const copy={...a};for(const k of fields(b)){if(!near(a[k],b[k]))return false;copy[k]=b[k];}
 return same(copy,b);
}
function planTrackViaMove(input,source,origin,record,document,native,unit){
 const via=source.result.added.find(o=>o.kind==='Via'&&o.primitiveId===input.viaId&&o.net===input.net&&o.viaType===0);
 const old=input.oldAt.map(x=>toMil(x,unit)),at=input.at.map(x=>toMil(x,unit));
 if(!via||!point([via.x,via.y],old)||point(old,at)||(source.moveHistory??[]).some(m=>m.viaId===input.viaId))throw Error('TRACK_VIA_MOVE_ORIGIN_UNVERIFIED');
 const attached=native.objects.filter(o=>o.kind==='Line'&&(point([o.startX,o.startY],old)||point([o.endX,o.endY],old)));
 if(attached.length!==2||attached[0].layer===attached[1].layer||attached.some(o=>o.net!==via.net))throw Error('TRACK_VIA_MOVE_JUNCTION_UNSUPPORTED');
 const before=[via,...attached];
 if(before.some(o=>origin.objects.some(q=>q.primitiveId===o.primitiveId)||!source.result.added.some(q=>geometryMatches(o,q))||!native.objects.some(q=>geometryMatches(o,q))))throw Error('TRACK_VIA_MOVE_OWNERSHIP_UNVERIFIED');
 const moves=[{before:via,after:{...via,x:at[0],y:at[1]}},...attached.map(line=>{
  const end=point([line.endX,line.endY],old);
  const far=end?[line.startX,line.startY]:[line.endX,line.endY];
  if(Math.hypot(far[0]-at[0],far[1]-at[1])<.1)throw Error('TRACK_VIA_MOVE_ZERO_LENGTH');
  return {before:line,after:{...line,...(end?{endX:at[0],endY:at[1]}:{startX:at[0],startY:at[1]})}};
 })];
 const stripped={...native,objects:native.objects.filter(o=>!before.some(old=>old.primitiveId===o.primitiveId))};
 const refills=stripped.objects.filter(o=>o.kind==='Pour'&&o.layer>2&&attached.some(line=>line.layer===o.layer)).map(o=>o.pourName);
 const clearance=checkPlannedCopper(moves.map(x=>x.after),document,stripped,record,{preserveExistingRoutes:true,avoidParallelSnap:true,refillInnerPlanes:refills});
 if(clearance.status!=='matched')throw Error('TRACK_VIA_MOVE_CLEARANCE');
 const copper=auditCopper(document,native,{viaMembership:true}),owner=copper.viaMembers?.[via.primitiveId];
 if(copper.issues.length||!owner)throw Error('TRACK_VIA_MOVE_NOT_CONNECTED');
 return {moves,clearance,viaId:via.primitiveId,owner};
}
export function planFanoutMove(input,record,document,native,unit){
 const source=record.pcbActions?.['route/'+input.sourceRequestId],origin=record.continuation?.selectedStage?.native;
 if(source?.state!=='completed'||source.invalidation||source.result?.fullPreservation?.status!=='matched'||!origin?.objects)throw Error('FANOUT_MOVE_SOURCE_UNVERIFIED');
 if(input.viaId)return planTrackViaMove(input,source,origin,record,document,native,unit);
 const endpoints=source.moveHistory??[];
 if(endpoints.some(m=>same(m.pad,input.from)))throw Error('FANOUT_ALREADY_MOVED');
 const candidates=source.batch?.fanouts?.filter(f=>same(f.from,input.from)&&f.net===input.net)??[];
 if(candidates.length!==1||candidates[0].waypoints.length)throw Error('FANOUT_MOVE_SINGLE_SEGMENT_REQUIRED');
 const f=candidates[0],oldUnit=['mm','mil'].find(u=>source.hash===fingerprint({critical:null,routing:null,unit:u,batch:source.batch}));
 if(!oldUnit)throw Error('FANOUT_MOVE_ORIGINAL_UNIT_UNVERIFIED');
 const oldAt=f.at.map(x=>toMil(x,oldUnit)),at=input.at.map(x=>toMil(x,unit));
 if(!point(oldAt,input.oldAt.map(x=>toMil(x,unit)))||point(oldAt,at))throw Error('FANOUT_MOVE_PRIOR_POINT');
 const pad=document.components.find(c=>c.uniqueId===f.from.uniqueId)?.pins.find(p=>p.number===f.from.pin&&p.net===f.net&&p.layer===f.layer);
 if(!pad)throw Error('FANOUT_MOVE_PAD_UNVERIFIED');
 const start=[pad.x,pad.y],matches=source.result.added.filter(o=>o.net===f.net);
 const vias=matches.filter(o=>o.kind==='Via'&&o.viaType===0&&point([o.x,o.y],oldAt));
 const lines=matches.filter(o=>o.kind==='Line'&&o.layer===f.layer&&((point([o.startX,o.startY],start)&&point([o.endX,o.endY],oldAt))||(point([o.endX,o.endY],start)&&point([o.startX,o.startY],oldAt))));
 if(vias.length!==1||lines.length!==1)throw Error('FANOUT_MOVE_OWNED_GEOMETRY_UNVERIFIED');
 const before=[vias[0],lines[0]];
 if(before.some(o=>origin.objects.some(p=>p.primitiveId===o.primitiveId)||!native.objects.some(p=>same(o,p))))throw Error('FANOUT_MOVE_PRIOR_GEOMETRY_CHANGED');
 const [via,line]=before,forward=point([line.endX,line.endY],oldAt);
 const moves=[{before:via,after:{...via,x:at[0],y:at[1]}},{before:line,after:{...line,...(forward?{endX:at[0],endY:at[1]}:{startX:at[0],startY:at[1]})}}];
 const fanout={...f,at:at.map(x=>oldUnit==='mm'?x*.0254:x)};
 const stripped={...native,objects:native.objects.filter(o=>!before.some(b=>b.primitiveId===o.primitiveId))};
 const planned=criticalRuns(connectionPrimitives({paths:[],fanouts:[fanout]},document,oldUnit,stripped)).map(r=>r.object);
 const clearance=checkPlannedCopper(planned,document,stripped,record,{preserveExistingRoutes:true,avoidParallelSnap:true});
 if(clearance.status!=='matched')throw Error('FANOUT_MOVE_CLEARANCE');
 return {moves,fanout,unit:oldUnit,clearance};
}
export async function moveFanout(adapter,p,{dir,r},{readDoc,rawRead,routingScript,compareRoutingCheckpoint}){
 const key='fanout-move/'+p.requestId,hash=fingerprint([p.move,p.unit]);let a=r.pcbActions?.[key];
 if(a&&a.hash!==hash)return {status:'failed',code:'REQUEST_CONFLICT'};
 const native=await rawRead(adapter,p),doc=await readDoc(adapter,p);
 if(r.renderMode!=='headless'||native.status!=='ok'||doc.status!=='ok'||!ruleCheckpointEqual(native.ruleConfiguration,r.pcbRuleBaseline)||verifyLayoutSnapshot(r.pcbLayoutBaseline.plan,doc,native,r.pcbLayoutBaseline.outline).status!=='matched')return {status:'unknown',code:'FANOUT_MOVE_TARGET_CHANGED'};
 if(!a){
  if(p.phase!=='move_fanout'||unresolvedActions(r).length||compareRoutingCheckpoint(r.pcbCopperBaseline.native,native).status!=='matched')return {status:'unknown',code:'FANOUT_MOVE_BASELINE_REQUIRED'};
  let plan;try{plan=planFanoutMove(p.move,r,doc,native,p.unit);}catch(err){return {status:'failed',code:err.message,mutationRequested:false};}
  const archives=await capturePlacementArchives(adapter,p);
  if(!same(archives.pcb,r.pcbCopperBaseline.archives.pcb)||!same(archives.schematicPages??null,r.pcbCopperBaseline.archives.schematicPages??null))return {status:'unknown',code:'FANOUT_MOVE_ARCHIVE_CHANGED'};
  a={state:'pending',hash,plan,beforeNative:native,beforeDocument:pcbSnapshot(doc),beforeArchives:archives};r.pcbActions[key]=a;await persist(dir,r);
  a.change=await adapter.invoke(p.sessionId,routingScript({...p,operation:'retarget_fanout',moves:plan.moves}),15000);await persist(dir,r);
  if(a.change.status==='ok'){
   const borders=native.objects.filter(o=>o.kind==='Pour').map(({primitiveId,layer})=>({primitiveId,layer}));
   a.refill=await adapter.invokeLossless(p.sessionId,routingScript({...p,operation:'refresh_planes',layers:[...new Set(borders.map(b=>b.layer))],borders}),60000);await persist(dir,r);
  }
  return moveFanout(adapter,{...p,phase:'verify_fanout_move'},{dir,r},{readDoc,rawRead,routingScript,compareRoutingCheckpoint});
 }
 const updates=a.plan.moves,actual=updates.map(x=>native.objects.find(o=>o.primitiveId===x.before.primitiveId));
 const updated=actual.every((o,i)=>geometryMatches(o,updates[i].after));
 const changedFills=a.beforeNative.objects.filter(o=>o.kind==='Poured').map(before=>({before,after:native.objects.find(o=>o.kind==='Poured'&&o.pourPrimitiveId===before.pourPrimitiveId&&o.layer===before.layer)}));
 if(!updated||changedFills.some(p=>!p.after)||a.refill?.status!=='ok')return {status:'unknown',code:'FANOUT_MOVE_INCOMPLETE',updated,nativeMutationReplayed:false,changed:a.change?.status,refill:a.refill?.status};
 const normalized={...native,objects:native.objects.map(o=>updates.find(x=>x.before.primitiveId===o.primitiveId)?.before??changedFills.find(x=>x.after===o)?.before??o)};
 const unaffected=compareRoutingCheckpoint(a.beforeNative,normalized),archives=await capturePlacementArchives(adapter,p);
 const fullPreservation=compareRouteArchives(a.beforeArchives,archives,{documentUuid:p.pcbDocumentUuid,added:[],refilled:changedFills,moved:updates});
 const priorCopperGroups=compareRefilledGroups(auditCopper(doc,a.beforeNative),auditCopper(doc,native));
 const contacts=a.plan.fanout?fanoutContacts({fanouts:[a.plan.fanout]},native,a.plan.unit):[];
 if(a.plan.viaId){
  const copper=auditCopper(doc,native,{viaMembership:true}),owner=copper.viaMembers?.[a.plan.viaId];
  const groups=copper.nets.find(x=>x.net===p.move.net)?.connectedGroups??[];
  contacts.push({viaId:a.plan.viaId,matched:copper.issues.length===0&&!!owner&&groups.some(g=>g.some(x=>x.id===owner)&&g.some(x=>x.id===a.plan.owner))});
 }
 const planeClearance=checkFilledClearance(native,actual,r.pcbRuleBaseline);
 const ok=unaffected.status==='matched'&&fullPreservation.status==='matched'&&priorCopperGroups.status==='matched'&&planeClearance.status==='matched'&&contacts.every(x=>x.matched)&&same(a.beforeDocument,pcbSnapshot(doc));
 const result={status:ok?'ok':'unknown',code:ok?undefined:'FANOUT_MOVE_VERIFICATION_INCOMPLETE',moves:updates,unaffected,fullPreservation,priorCopperGroups,planeClearance,contacts,nativeMutationReplayed:false};
 if(ok&&a.state!=='completed'){
  a.state='completed';a.result=result;
  const source=r.pcbActions['route/'+p.move.sourceRequestId];(source.moveHistory??=[]).push({requestId:p.requestId,...(p.move.viaId?{viaId:p.move.viaId}:{pad:p.move.from})});
  r.pcbCopperBaseline={native,after:pcbSnapshot(doc),archives};await persist(dir,r);
 }return result;
}
