import {fingerprint} from './drawing.mjs';
import {boardCopperLayers} from './copper.mjs';
import {toMil} from './layout.mjs';
import {segmentsIntersect} from './board-geometry.mjs';
import {provenPlanes,surfaceParts,surfaceDistance,surfaceSegmentDistance} from './copper-surface.mjs';
import {nativeModelRecords} from './file-model-evidence.mjs';
const dist=(p,a,b)=>{const dx=b[0]-a[0],dy=b[1]-a[1],t=(dx*dx+dy*dy)?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy))):0;return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);};
const sd=(a,b,c,d)=>segmentsIntersect(a,b,c,d)?0:Math.min(dist(a,c,d),dist(b,c,d),dist(c,a,b),dist(d,a,b));
function padObstacle(p,bounds,inflate=.055){
 const [shape,w,h]=p.padShape??[],angle=p.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),rot=([x,y])=>[p.x+x*c-y*s,p.y+x*s+y*c];
 if(shape==='POLYGON'&&bounds&&[bounds.minX,bounds.minY,bounds.maxX,bounds.maxY].every(Number.isFinite)&&p.x>=bounds.minX&&p.x<=bounds.maxX&&p.y>=bounds.minY&&p.y<=bounds.maxY){
  try{
   const surfaces=surfaceParts(p.padShape[1]);
   if(surfaces.some(s=>surfaceDistance(s,{x:p.x,y:p.y})<0))return {surfaces,inflate};
  }catch{}
  const {minX,minY,maxX,maxY}=bounds;
  return {poly:[[minX-inflate,minY-inflate],[maxX+inflate,minY-inflate],[maxX+inflate,maxY+inflate],[minX-inflate,maxY+inflate]]};
 }
 if(!['RECT','OVAL','ELLIPSE'].includes(shape)||![p.x,p.y,w,h,p.rotation].every(Number.isFinite)||w<=0||h<=0||shape==='ELLIPSE'&&Math.abs(w-h)>.051)throw Error('REPAIR_OBSTACLE_PAD_UNSUPPORTED');
 if(shape==='RECT'){const poly=[[-w/2-inflate,-h/2-inflate],[w/2+inflate,-h/2-inflate],[w/2+inflate,h/2+inflate],[-w/2-inflate,h/2+inflate]].map(rot);return {poly};}
 const radius=Math.min(w,h)/2+inflate,delta=(Math.max(w,h)-Math.min(w,h))/2,axis=w>=h?[delta,0]:[0,delta];return {a:rot(axis.map(x=>-x)),b:rot(axis),radius};
}
// Native pin summaries round to 0.1 mil. A saved rectangle can resolve a marginal readback.
export function boundRectPad(docs,doc,padId){
 const owners=doc.components.filter(c=>c.pins.some(p=>p.id===padId));if(owners.length!==1)return null;
 const c=owners[0],p=c.pins.find(p=>p.id===padId),pcb=docs.get(doc.documentUuid),model=docs.get(c.footprint?.uuid);
 if(pcb?.docType!=='PCB'||model?.docType!=='FOOTPRINT'||![1,2].includes(c.layer)||p.layer!==c.layer||p.hole||p.padShape?.[0]!=='RECT')return null;
 const one=(rows,predicate)=>{const matches=rows.filter(predicate);return matches.length===1?matches[0]:null;};
 const instance=one(pcb.rows,r=>r.type==='COMPONENT'&&r.id===c.id)?.body,binding=one(pcb.rows,r=>r.type==='ATTR'&&r.body.parentId===c.id&&r.body.key==='Footprint');
 const pad=one(model.rows,r=>r.type==='PAD'&&c.id+r.id===p.id),raw=pad?.body,size=raw?.defaultPad;
 const origin=one(model.rows,r=>r.type==='CANVAS')?.body;
 if(!instance||instance.layerId!==c.layer||instance.attrs?.['Unique ID']!==c.uniqueId||binding?.body.value!==model.uuid||!one(model.rows,r=>r.type==='META'&&r.body.source)||
    origin?.originX!==0||origin.originY!==0||raw?.layerId!==1||raw.num!==p.number||raw.hole||raw.specialPad?.length!==0||raw.padOffsetX!==0||raw.padOffsetY!==0||
    raw.padAngle!==0||raw.relativeAngle!==0||size?.padType!=='RECT'||size.radius!==0)return null;
 if(one(pcb.rows,r=>r.type==='PAD_NET'&&r.id===JSON.stringify(['PAD_NET',c.id,raw.num,pad.id]))?.body.padNet!==p.net)return null;
 const finite=[instance.x,instance.y,instance.angle,c.x,c.y,c.rotation,p.x,p.y,p.rotation,raw.centerX,raw.centerY,size.width,size.height];
 if(!finite.every(Number.isFinite)||size.width<=0||size.height<=0||Math.abs(instance.x-c.x)>.00011||Math.abs(instance.y-c.y)>.00011||
    (instance.angle-c.rotation)%360!==0||instance.angle%90!==0||(p.rotation-instance.angle)%180!==0||
    Math.abs(size.width-p.padShape[1])>.051||Math.abs(size.height-p.padShape[2])>.051)return null;
 const a=instance.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a),centres=[];
 // Keep every possible bottom reflection consistent with the observed pin. Use the worst clearance.
 for(const sx of c.layer===2?[-1,1]:[1])for(const sy of c.layer===2?[-1,1]:[1]){
  const u=sx*raw.centerX,v=sy*raw.centerY,x=instance.x+u*cs-v*sn,y=instance.y+u*sn+v*cs;
  if(Math.abs(x-p.x)<=.051&&Math.abs(y-p.y)<=.051&&!centres.some(q=>Math.hypot(q[0]-x,q[1]-y)<.00001))centres.push([x,y]);
 }
 if(!centres.length)return null;
 return {padId:p.id,footprintUuid:model.uuid,centres,width:size.width,height:size.height,rotation:p.rotation,
  obstacles:centres.map(([x,y])=>padObstacle({...p,x,y,padShape:['RECT',size.width,size.height,0]},undefined,.001))};
}
function separation(a,b){
 if(b.surfaces)return Math.min(...b.surfaces.map(s=>surfaceSegmentDistance(s,a.a,a.b)))-a.radius-b.inflate;
 if(b.poly){const angle=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);if([a.a,a.b].some(p=>b.poly.every((q,i)=>angle(q,b.poly[(i+1)%4],p)>=0)))return -a.radius;return Math.min(...b.poly.map((q,i)=>sd(a.a,a.b,q,b.poly[(i+1)%4])))-a.radius;}
 return sd(a.a,a.b,b.a,b.b)-a.radius-b.radius;
}
export function footprintSlots(docs,document,layers=[1,2]){
 const board=docs.get(document.documentUuid),slots=[];
 for(const c of document.components){
  const model=docs.get(c.footprint?.uuid);
  const cuts=model?.rows.filter(r=>r.type==='FILL'&&r.body.layerId===12)??[];
  if(!cuts.length)continue;
  const instance=board?.rows.find(r=>r.type==='COMPONENT'&&r.id===c.id)?.body;
  const canvas=model.rows.find(r=>r.type==='CANVAS')?.body;
  if(!instance||!canvas||canvas.originX!==0||canvas.originY!==0||c.layer!==1||![instance.x,instance.y,instance.angle].every(Number.isFinite))throw Error('ROUTE_FOOTPRINT_SLOT_TRANSFORM_UNVERIFIED');
  const angle=instance.angle*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  const project=ring=>({...ring,points:ring.points.map(({x,y})=>({x:instance.x+x*cos-y*sin,y:instance.y+x*sin+y*cos}))});
  for(const r of cuts){
   if(r.body.fillStyle!=='SOLID'||r.body.netName)throw Error('ROUTE_FOOTPRINT_SLOT_FORMAT_UNVERIFIED');
   const surfaces=surfaceParts(r.body.path).map(s=>({outer:project(s.outer),holes:s.holes.map(project)}));
   slots.push({surfaces,inflate:.005,net:null,layers,ruleKind:'Slot Region',id:c.id+r.id});
  }
 }
 return slots;
}
// The editor splits or replaces existing tracks when same-net centre lines overlap or meet inside a segment.
function wouldSplitTrace(a,b){
 const same=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1])<.0001;
 const inside=(p,s)=>!same(p,s.a)&&!same(p,s.b)&&dist(p,s.a,s.b)<.0001;
 if(inside(a.a,b)||inside(a.b,b)||inside(b.a,a)||inside(b.b,a))return true;
 const sharedStart=same(a.a,b.a)||same(a.a,b.b),sharedEnd=same(a.b,b.a)||same(a.b,b.b);
 if(sharedStart||sharedEnd)return sharedStart&&sharedEnd&&!same(a.a,a.b);
 return segmentsIntersect(a.a,a.b,b.a,b.b);
}
export function parallelSnap(a,b){
 const dx=a.b[0]-a.a[0],dy=a.b[1]-a.a[1],ex=b.b[0]-b.a[0],ey=b.b[1]-b.a[1],la=Math.hypot(dx,dy),lb=Math.hypot(ex,ey);
 if(la<3||lb<3||Math.abs(dx*ey-dy*ex)>.08*la*lb)return false;
 const t=p=>((p[0]-a.a[0])*dx+(p[1]-a.a[1])*dy)/la,ends=[t(b.a),t(b.b)].sort((x,y)=>x-y);
 return Math.min(la,ends[1])-Math.max(0,ends[0])>2.75&&sd(a.a,a.b,b.a,b.b)<=Math.max(3.2,Math.min(a.radius,b.radius));
}
export function planRepair(input,document,native,record){
 const objects=[],intent=record.continuation?.selectedStage?.intent,board=record.pcbLayoutBaseline?.plan?.board;
 if(!intent||!board)throw Error('REPAIR_KNOWN_PARTIAL_BASELINE_REQUIRED');
 const pin=e=>{const c=document.components.filter(c=>c.uniqueId===e.uniqueId),p=c.length===1?c[0].pins.filter(p=>p.number===e.pin):[];if(p.length!==1)throw Error('REPAIR_ENDPOINT_AMBIGUOUS');return p[0];};
 const mm=v=>toMil(v,input.unit),from=pin(input.from),to=pin(input.to);
 if(!intent.nets.includes(input.net)||from.net!==input.net||to.net!==input.net)throw Error('REPAIR_NET_OR_ENDPOINT_OUTSIDE_INTENT');
 for(const [i,path]of input.paths.entries())for(let j=0;j<path.points.length-1;j++){const [a,b]=[path.points[j],path.points[j+1]].map(p=>p.map(mm));if(Math.hypot(a[0]-b[0],a[1]-b[1])<.1)throw Error('REPAIR_DEGENERATE_SEGMENT');objects.push({kind:'Line',primitiveId:'planned_line_'+i+'_'+j,net:input.net,layer:path.layer,startX:a[0],startY:a[1],endX:b[0],endY:b[1],lineWidth:mm(path.width),primitiveLock:true});}
 for(const [i,v]of input.vias.entries())objects.push({kind:'Via',primitiveId:'planned_via_'+i,net:input.net,x:mm(v.at[0]),y:mm(v.at[1]),diameter:mm(v.diameter),holeDiameter:mm(v.holeDiameter),viaType:0,primitiveLock:true});
 return {...checkPlannedCopper(objects,document,native,record),objects,from,to,sourceFingerprint:fingerprint({document,native,baseline:record.pcbRepairBaseline}),qualification:'Conservative source-pad envelope and actual tracks/vias with current native clearance matrix. Native strict DRC remains mandatory.'};
}
export function checkPlannedCopper(objects,document,native,record,{preserveExistingRoutes=false,avoidParallelSnap=false,avoidPadDrills=false,refillInnerPlanes=[],observedArchive=null}={}){
 const sourcePadReadbacks=[];let precisionModels;
 const issues=[],board=record.pcbLayoutBaseline.plan.board,layers=boardCopperLayers(native.layers);
 if(preserveExistingRoutes){
  if(preserveExistingRoutes)provenPlanes(native.objects);
  const unsupported=native.objects.find(o=>!(o.kind==='Line'&&layers.includes(o.layer)||o.kind==='Via'&&o.viaType===0||preserveExistingRoutes&&['Pour','Poured'].includes(o.kind)||!o.net&&(o.layer===11||o.kind==='Fill'&&o.layer===12&&o.complexPolygon?.[0]==='CIRCLE')));
  if(unsupported)throw Error('CRITICAL_COPPER_OBSTACLE_UNSUPPORTED');
 }
 const spacing=record.pcbRuleBaseline?.config?.Spacing?.['Safe Spacing']?.copperThickness1oz,track=record.pcbRuleBaseline?.config?.Physics?.Track?.copperThickness1oz?.form?.data?.['1'];
 const viaRules=record.pcbRuleBaseline?.config?.Physics?.['Via Size']?.viaSize?.form;
 const otherSpacing=record.pcbRuleBaseline?.config?.Spacing?.['Other Spacing']?.otherClearance;
 const holeSpacing=otherSpacing?.form?.hole2Hole;
 if(otherSpacing&&(otherSpacing.unit!=='mm'||!Number.isFinite(holeSpacing)||holeSpacing<0))throw Error('REPAIR_HOLE_RULE_FORMAT_UNSUPPORTED');
 if(spacing?.unit!=='mm'||spacing.tables?.['1']?.status!==1||track?.minValue==null||track.maxValue==null)throw Error('REPAIR_RULE_FORMAT_UNSUPPORTED');
 const clearance=(ak,bk)=>{const i=spacing.row.indexOf(ak),j=spacing.column.indexOf(bk),v=spacing.tables['1'].content[Math.max(i,j)]?.[Math.min(i,j)];if(i<0||j<0||!Number.isFinite(v))throw Error('REPAIR_SPACING_VALUE_UNAVAILABLE');return toMil(v,'mm');};
 const item=x=>x.kind==='Line'?{a:[x.startX,x.startY],b:[x.endX,x.endY],radius:x.lineWidth/2,net:x.net,layers:[x.layer],ruleKind:'Track',id:x.primitiveId}:{a:[x.x,x.y],b:[x.x,x.y],radius:x.diameter/2,holeDiameter:x.holeDiameter,net:x.net,layers,ruleKind:'Via',id:x.primitiveId};
 const obstacles=native.objects.filter(x=>x.kind==='Via'||x.kind==='Line'&&layers.includes(x.layer)).map(item);
 const archive=record.pcbCopperBaseline?.archives?.pcbData;
 if(preserveExistingRoutes&&archive)obstacles.push(...footprintSlots(nativeModelRecords(archive),document,layers));
 const padDrills=[],hasVia=objects.some(x=>x.kind==='Via');
 for(const c of document.components)for(const p of c.pins){
  obstacles.push({...padObstacle(p,preserveExistingRoutes?c.primitiveBounds:undefined),net:p.net,layers:p.layer===12?layers:[p.layer],ruleKind:p.layer===12?'TH Pad':'SMD Pad',id:p.id});
  if(!hasVia||p.layer!==12&&p.hole==null)continue;
  const hole=p.hole;
  if(!Array.isArray(hole)||hole[0]!=='ROUND'||![2,3].includes(hole.length)||!Number.isFinite(hole[1])||
     hole[1]<=0||hole.length===3&&hole[1]!==hole[2])throw Error('REPAIR_PAD_DRILL_UNVERIFIED');
  if(holeSpacing==null)throw Error('REPAIR_HOLE_RULE_FORMAT_UNSUPPORTED');
  padDrills.push({id:p.id,center:[p.x,p.y],diameter:hole[1]});
 }
 // Inner tracks use unpoured space. Keep the full power-zone boundary clear, including voids that a later refill could close.
 const permitted=new Set(refillInnerPlanes);
 for(const name of permitted){
  const matches=native.objects.filter(o=>o.kind==='Pour'&&[15,16].includes(o.layer)&&o.pourName===name);
  if(native.layers!==4||!preserveExistingRoutes||matches.length!==1||!objects.some(o=>o.kind==='Line'&&o.layer===matches[0].layer))throw Error('REPAIR_INNER_REFILL_TARGET_UNVERIFIED');
 }
 const innerBorders=native.objects.filter(o=>o.kind==='Pour'&&o.layer>2&&!permitted.has(o.pourName)&&objects.some(q=>q.kind==='Line'&&q.layer===o.layer)).map(o=>({layer:o.layer,id:o.primitiveId,surfaces:surfaceParts(o.complexPolygon),inflate:o.lineWidth/2}));
 let minimumMargin=Infinity;
 for(const x of objects){const q=item(x),edge=clearance(q.ruleKind,'Board Outline');for(const pt of [q.a,q.b])if(pt[0]-q.radius<board.x+edge||pt[0]+q.radius>board.x+board.width-edge||pt[1]+q.radius>board.y-edge||pt[1]-q.radius<board.y-board.height+edge)issues.push({code:'REPAIR_COPPER_BOARD_CLEARANCE',id:q.id});
  if(x.kind==='Line'&&!layers.includes(x.layer))issues.push({code:'REPAIR_COPPER_LAYER_UNAVAILABLE',id:q.id,layer:x.layer});
  if(x.kind==='Line')for(const border of innerBorders)if(x.layer===border.layer){
   const margin=separation(q,border)-clearance('Track','Copper/Plane Zone');
   minimumMargin=Math.min(minimumMargin,margin);
   if(margin<0)issues.push({code:'REPAIR_INNER_PLANE_CLEARANCE',id:q.id,obstacle:border.id,marginMil:margin});
  }
  if(preserveExistingRoutes){
   for(const h of board.mountingHoles??[])if(dist([h.x,h.y],q.a,q.b)<q.radius+h.keepoutDiameter/2)issues.push({code:'CRITICAL_MOUNTING_HOLE_KEEPOUT',id:q.id});
   const r=board.cornerRadius??0;
   if(r)for(const [x,y]of [q.a,q.b]){
    const dx=Math.abs(x-board.x-board.width/2)-board.width/2+r,dy=Math.abs(y-board.y+board.height/2)-board.height/2+r;
    if(Math.hypot(Math.max(0,dx),Math.max(0,dy))+Math.min(0,Math.max(dx,dy))>r-edge-q.radius)issues.push({code:'CRITICAL_CORNER_CLEARANCE',id:q.id});
   }
  }
  if(x.kind==='Line'&&(x.lineWidth<toMil(track.minValue,'mm')||x.lineWidth>toMil(track.maxValue,'mm')))issues.push({code:'REPAIR_LINE_WIDTH_OUTSIDE_RULES',id:q.id});
  if(x.kind==='Via'&&(!viaRules||x.holeDiameter>=x.diameter||x.holeDiameter<toMil(viaRules.viaInnerdiameterMin,'mm')||x.holeDiameter>toMil(viaRules.viaInnerdiameterMax,'mm')||x.diameter<toMil(viaRules.viaOuterdiameterMin,'mm')||x.diameter>toMil(viaRules.viaOuterdiameterMax,'mm')))issues.push({code:'REPAIR_VIA_DIMENSIONS_INVALID',id:q.id});
  for(const o of obstacles)if(o.net!==q.net&&o.layers.some(l=>q.layers.includes(l))){
   const required=clearance(q.ruleKind,o.ruleKind);let margin=separation(q,o)-required;
   if(margin<0&&observedArchive&&q.ruleKind==='Track'&&o.ruleKind==='SMD Pad'){
    precisionModels??=nativeModelRecords(observedArchive);
    const exact=boundRectPad(precisionModels,document,o.id);
    if(exact){
     const {obstacles:rectangles,...proof}=exact,gap=Math.min(...rectangles.map(v=>separation(q,v)));
     sourcePadReadbacks.push({...proof,traceId:q.id,summaryMarginMil:margin,requiredMm:required*.0254,lowerBoundMm:gap*.0254});
     margin=gap-required;
    }
   }
   minimumMargin=Math.min(minimumMargin,margin);if(margin<0)issues.push({code:'REPAIR_OBSTACLE_CLEARANCE',id:q.id,obstacle:o.id,net:o.net,marginMil:margin});
  }
  if(q.ruleKind==='Via'){
   // Drills remain distinct even on one net. Bound 0.1 mil pin-centre rounding on both axes.
   for(const d of padDrills){
    const gap=Math.hypot(q.a[0]-d.center[0],q.a[1]-d.center[1])-(q.holeDiameter+d.diameter)/2;
    const required=toMil(holeSpacing,'mm'),margin=gap-required-Math.SQRT2*.051;
    if(margin<0)issues.push({code:'REPAIR_VIA_PAD_HOLE_CLEARANCE',id:q.id,obstacle:d.id,gapMil:gap,requiredMil:required,marginMil:margin});
   }
   // Automatic routes do not assume filled and capped vias. Mask and paste still need CAM review.
   if(avoidPadDrills)for(const o of obstacles)if(o.net===q.net&&['TH Pad','SMD Pad'].includes(o.ruleKind)){
    const margin=separation({...q,radius:q.holeDiameter/2},o);
    if(margin<0)issues.push({code:'AUTO_VIA_DRILL_ON_PAD',id:q.id,obstacle:o.id,marginMil:margin});
   }
  }
  if(q.ruleKind==='Via'&&holeSpacing!=null)for(const o of obstacles.filter(v=>v.ruleKind==='Via')){
   const margin=Math.hypot(q.a[0]-o.a[0],q.a[1]-o.a[1])-(q.holeDiameter+o.holeDiameter)/2-toMil(holeSpacing,'mm');
   if(margin<0)issues.push({code:'REPAIR_VIA_HOLE_CLEARANCE',id:q.id,obstacle:o.id,marginMil:margin});
  }
  if(q.ruleKind==='Via')for(const slot of obstacles.filter(o=>o.ruleKind==='Slot Region')){
   const margin=separation({...q,radius:q.holeDiameter/2},slot)-clearance('Hole','Slot Region');
   minimumMargin=Math.min(minimumMargin,margin);if(margin<0)issues.push({code:'REPAIR_HOLE_SLOT_CLEARANCE',id:q.id,obstacle:slot.id,marginMil:margin});
  }
  if(preserveExistingRoutes){
   for(const o of obstacles)if(o.net===q.net&&['Track','Via'].includes(o.ruleKind)&&o.layers.some(l=>q.layers.includes(l))){
    if(q.ruleKind==='Via'&&o.ruleKind==='Via'&&Math.hypot(q.a[0]-o.a[0],q.a[1]-o.a[1])<(x.holeDiameter+o.holeDiameter)/2)
     issues.push({code:'CRITICAL_OVERLAPPING_VIA_DRILLS',id:q.id,obstacle:o.id});
    else if(wouldSplitTrace(q,o)||avoidParallelSnap&&q.ruleKind==='Track'&&o.ruleKind==='Track'&&parallelSnap(q,o))issues.push({code:'CRITICAL_EXISTING_TRACE_JUNCTION',id:q.id,obstacle:o.id});
   }
   obstacles.push(q);
  }
 }
 return {status:issues.length?'mismatch':'matched',issues,minimumForeignCopperMarginMil:Number.isFinite(minimumMargin)?minimumMargin:null,...(sourcePadReadbacks.length?{sourcePadReadbacks}:{})};
}
