import {fingerprint} from './drawing.mjs';
// Keep the first accepted observation immutable. Failure does not erase the
// copper checkpoint, grant replay eligibility, or become a successful rollback.
export function invalidateRouteObservation(action,result){
 if(action.state==='completed'||action.afterNative||action.invalidation){
  action.invalidation??={at:new Date().toISOString(),previousState:action.state,
   acceptedResultFingerprint:action.result?fingerprint(action.result):null,
   acceptedNativeFingerprint:action.afterNative?fingerprint(action.afterNative):null};
  action.state='invalidated';
  action.failureReadbacks??=[];action.failureReadbacks.push(result);
 }
 action.lastReadback=result;
 return result;
}
export function guiParameterCoverage(action){
 if(action.phase!=='prepare_ui')return {transport:'official_api',cornerStyle:'passed_to_api',optimization:'passed_to_api',outputParameterVerification:false};
 return {transport:'native_gui',netsLayersKeep:'actual_copper_scope_readback',
  cornerStyle:'unverified_gui_mapping',optimization:'unverified_gui_mapping',
  allRequestedParametersVerified:false,
  qualification:'Toolbar angle and JRouter engine selection do not prove API cornerStyle/optimization mapping. Copper scope matching is separate.'};
}

export function verifiedSplitSource(action){
 const r=action?.lastReadback;
 if(r?.observedGeometry){
  const {verified,drc}=r.observedGeometry;
  if(!verified?.length||verified.some(v=>v.status!=='matched')||drc?.status!=='ok'||!drc.strict||!Array.isArray(drc.errors)||drc.errors.some(v=>v.name!=='Connection Error'))return false;
 }
 if(r?.code==='PCB_DETOUR_PRIOR_COPPER_GROUP_SPLIT'){
  return action.state==='unknown'&&!action.invalidation&&!action.afterNative&&action.move?.status==='ok'&&action.add?.status==='ok'&&action.refill?.status==='ok'&&
   r.documentMatched===true&&r.strictDrc?.verified===true&&r.unaffected?.status==='matched'&&r.fullPreservation?.status==='matched'&&r.planeClearance?.status==='matched'&&
   r.copperIssues?.before?.length===0&&r.copperIssues?.after?.length===0&&r.priorCopperGroups?.split?.length===1;
 }
 return action?.state==='unknown'&&!action.invalidation&&!action.afterNative&&action.batch?.refillInnerPlanes?.length&&action.nativeResult?.status==='ok'&&
  r?.code==='PCB_ROUTE_PRIOR_COPPER_GROUP_SPLIT'&&r.fullPreservation?.status==='matched'&&r.addedComparison?.status==='matched'&&r.planeClearance?.status==='matched'&&
  r.layout?.status==='matched'&&!r.nonTargetChanges?.length&&!r.positionChanges?.length&&r.priorCopperGroups?.split?.length;
}
export function permittedBridgeLayer(path,refilledLayers=[]){
 const sections=path.segments??[path];
 if(sections.every(s=>s.layer===1||s.layer===2))return true;
 const layer=sections[0]?.layer;
 return !!path.from?.viaAt&&!!path.to?.viaAt&&!path.via&&refilledLayers.includes(layer)&&sections.every(s=>s.layer===layer);
}
export function connectsSplitGroups(paths,split,graph,document,refilledLayers=[]){
 if(graph.issues?.length||split.length!==1||!paths.length)return false;
 const {net,pads}=split[0],groups=graph.nets.find(n=>n.net===net)?.connectedGroups??[];
 const ids=new Set(pads),relevant=groups.filter(g=>g.some(p=>ids.has(p.id)));
 if(relevant.length<2||paths.length!==relevant.length-1)return false;
 const components=relevant.map(g=>new Set(g.map(x=>x.id)));
 const endpoint=e=>{const t=e.anchor??e,c=document.components.filter(c=>c.uniqueId===t.uniqueId);if(c.length!==1)return null;
  const pins=c[0].pins.filter(p=>p.number===t.pin&&p.net===net);return pins.length===1?pins[0].id:null;};
 for(const p of paths){
  if(p.net!==net||!p.to||!permittedBridgeLayer(p,refilledLayers))return false;
  const a=components.find(v=>v.has(endpoint(p.from))),b=components.find(v=>v.has(endpoint(p.to)));
  if(!a||!b||a===b)return false;for(const id of b)a.add(id);components.splice(components.indexOf(b),1);
 }
 return components.length===1;
}
export function closedByVerifiedBridge(record,key,source){
 const detour=key.startsWith('detour/');
 if(!detour&&!key.startsWith('route/'))return false;
 if(source?.state!=='restored_separately'||source.invalidation||source.lastReadback?.code!==(detour?'PCB_DETOUR_PRIOR_COPPER_GROUP_SPLIT':'PCB_ROUTE_PRIOR_COPPER_GROUP_SPLIT'))return false;
 const next=record.pcbActions?.['route/'+source.repairedBy],proof=next?.result?.restoration;
 return next?.state==='completed'&&!next.invalidation&&next.repairOf===key.slice(key.indexOf('/')+1)&&(next.repairSourceKey??'route/'+next.repairOf)===key&&proof?.status==='matched'&&proof.priorRequestHash===source.hash&&
  proof.originalGroups?.status==='matched'&&proof.repairStartGroups?.status==='matched'&&proof.strictDrc?.status==='ok'&&next.result.fullPreservation?.status==='matched'&&next.result.addedComparison?.status==='matched';
}
