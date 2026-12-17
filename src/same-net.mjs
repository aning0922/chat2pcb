import {auditCopper} from './copper.mjs';
import {criticalRuns} from './pcb-validation.mjs';
import {connectionPrimitives} from './pcb-connections.mjs';
import {checkPlannedCopper} from './repair-geometry.mjs';
import {toMil} from './layout.mjs';
import {boardDigest} from './board-snapshot.mjs';

const fail=code=>{throw Object.assign(Error(code),{code});};
const id=e=>JSON.stringify([e.uniqueId,e.pin]);
const len=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const distance=pts=>pts.slice(1).reduce((sum,p,i)=>sum+len(pts[i],p),0);
const side=(p,l)=>p.layer===l||p.layer===12&&p.metallization===true;

// Removing an edge partitions a tree. A new anchor may only come from
// the component of the old anchor, never from the destination subtree.
export function connectedSide(paths,index,start){
 const reachable=new Set([id(start)]);
 const net=paths[index].net;
 for(let n=0;n<paths.length;n++){
  const before=reachable.size;
  for(const [i,p] of paths.entries()){
   if(i===index||p.net!==net)continue;
   const a=id(p.from),b=id(p.to);
   if(reachable.has(a))reachable.add(b);
   if(reachable.has(b))reachable.add(a);
  }
  if(before===reachable.size)break;
 }
 return reachable;
}

function corners(a,b){
 const dx=b[0]-a[0],dy=b[1]-a[1],d=Math.min(Math.abs(dx),Math.abs(dy));
 const x=Math.sign(dx)*d,y=Math.sign(dy)*d;
 if(d<1e-7||Math.abs(Math.abs(dx)-Math.abs(dy))<1e-7)return [[]];
 return [[a[0]+x,a[1]+y],[b[0]-x,b[1]-y],[a[0],b[1]],[b[0],a[1]]]
   .filter(p=>len(a,p)>=.1&&len(b,p)>=.1).map(p=>[p]);
}

// Measure the planned path graph, not the straight gap between pins.
// A shorter final edge is a loss if the new anchor lengthens the
// route to a functional terminal on the source side of the cut.
function distances(paths,cut,points,convert,start){
 const cost=new Map([[start,0]]);
 const edges=paths.flatMap((p,i)=>{
  if(i===cut||p.net!==paths[cut].net)return [];
  const a=id(p.from),b=id(p.to);
  return [[a,b,distance([points.get(a).xy,...p.waypoints.map(convert),points.get(b).xy])]];
 });
 for(let n=0;n<edges.length;n++){
  let changed=false;
  for(const [a,b,d] of edges){
   const x=cost.get(a)??Infinity,y=cost.get(b)??Infinity;
   if(x+d<y){cost.set(b,x+d);changed=true;}
   if(y+d<x){cost.set(a,y+d);changed=true;}
  }
  if(!changed)break;
 }
 return cost;
}

function candidates(batch,points,unit,eligible,skipped){
 const result=[],convert=p=>p.map(x=>toMil(x,unit)),out=p=>p.map(v=>unit==='mm'?v*.0254:v);
 for(const index of eligible){
  const old=batch.paths[index],layers=old.segments?.map(x=>x.layer)??[old.layer];
  const width=old.width??old.segments[0].width;
  if(old.segments?.some(s=>s.width!==width))continue;
  const original=distance([points.get(id(old.from)).xy,...old.waypoints.map(convert),points.get(id(old.to)).xy]);
  const group=connectedSide(batch.paths,index,old.from);
  if(group.has(id(old.to)))continue;
  const prior=distances(batch.paths,index,points,convert,id(old.from));
  for(const key of group){
   if(key===id(old.from))continue;
   const a=points.get(key),b=points.get(id(old.to));
   const proposed=distances(batch.paths,index,points,convert,key);
   const newTransit=a.singlePad&&batch.paths.filter(q=>id(q.from)===key||id(q.to)===key).length===1;
   for(const layer of new Set(layers)){
    if(!side(a,layer)||!side(b,layer))continue;
    for(const turn of corners(a.xy,b.xy)){
     const length=distance([a.xy,...turn,b.xy]);
     if(original-length<.1/.0254)continue;
     if(newTransit||[...group].some(k=>!points.get(k).singlePad&&
       proposed.get(k)+length>prior.get(k)+original+.0001)){
      const code=newTransit?'SINGLE_PAD_TRANSIT':'LONGER_FUNCTIONAL_PATH';
      skipped[code]=(skipped[code]??0)+1;continue;
     }
     result.push({index,old,original,length,viaSaving:layers.slice(1).filter((l,i)=>l!==layers[i]).length,
       path:{net:old.net,from:a.endpoint,to:old.to,width,layer,waypoints:turn.map(out)}});
    }
   }
  }
 }
 return result.sort((a,b)=>b.viaSaving-a.viaSaving||(b.original-b.length)-(a.original-a.length)||a.index-b.index);
}

export function inspectBatch(document,native,plan,batch,unit){
 const raw=connectionPrimitives(batch,document,unit,native);
 const objects=criticalRuns(raw).map(r=>r.object);
 const check=checkPlannedCopper(objects,document,native,{pcbRuleBaseline:native.ruleConfiguration,
   pcbLayoutBaseline:{plan}},{preserveExistingRoutes:true,avoidParallelSnap:true,avoidPadDrills:true});
 if(check.status!=='matched')return {status:'rejected',code:check.issues[0]?.code??'PREFLIGHT',issues:check.issues};
 const copper=auditCopper(document,{...native,objects:[...native.objects,...objects]});
 if(!copper.fullyConnected||copper.remainingConnections!==0||copper.issues.length)
   return {status:'rejected',code:'BATCH_NOT_CONNECTED'};
 const lines=objects.filter(x=>x.kind==='Line');
 return {status:'verified',nets:copper.nets.length,lines:lines.length,vias:objects.filter(x=>x.kind==='Via').length,
  lengthMil:lines.reduce((s,x)=>s+Math.hypot(x.endX-x.startX,x.endY-x.startY),0)};
}

// Only uncommitted pad-to-pad paths on a verified two-layer blank. The
// caller selects eligible indices. No copper object is changed here.
export function optimizeConnections({document,native,plan,batch,unit,eligible,signal}){
 if(document?.status!=='ok'||document.truncated!==false||native?.status!=='ok'||native.layers!==2||
    native.objects?.length!==1||native.objects[0].kind!=='Polyline'||native.objects[0].layer!==11||
    !native.ruleConfiguration||plan?.board?.layers!==2||!['mm','mil'].includes(unit)||
    batch.fanouts?.length||batch.refillInnerPlanes||batch.paths.length>32||
    batch.paths.some(p=>p.from.viaAt||p.to.viaAt))fail('SAME_NET_EMPTY_TWO_LAYER_BATCH_REQUIRED');
 const points=new Map();
 for(const c of document.components)for(const pin of c.pins){
  const endpoint={uniqueId:c.uniqueId,pin:pin.number},k=id(endpoint);
  if(points.has(k))fail('AMBIGUOUS_PAD_LABEL');
  if(pin.net)points.set(k,{...pin,xy:[pin.x,pin.y],endpoint,singlePad:c.pins.length===1});
 }
 if(!Array.isArray(eligible)||new Set(eligible).size!==eligible.length||
    eligible.some(i=>!Number.isInteger(i)||i<0||i>=batch.paths.length))fail('INVALID_CHANGEABLE_PATH');
 for(const p of batch.paths){
  if(!p.net||points.get(id(p.from))?.net!==p.net||points.get(id(p.to))?.net!==p.net)
   fail('UNBOUND_ENDPOINT');
 }
 const before=inspectBatch(document,native,plan,batch,unit);
 if(before.status!=='verified')fail(before.code);
 const skipped={},changes=[];
 let examined=0,best=before,current=batch;
 const remaining=new Set(eligible);
 for(let pass=0;pass<3&&remaining.size&&examined<96;pass++){
  let winner=null;
  const list=candidates(current,points,unit,remaining,skipped);
  for(const c of list){
   signal?.throwIfAborted();
   if(examined>=96)break;
   examined++;
   const proposed={...current,paths:current.paths.map((p,i)=>i===c.index?c.path:p)};
   let next;
   try{next=inspectBatch(document,native,plan,proposed,unit);}
   catch(e){next={status:'rejected',code:e.code??'UNSUPPORTED_GEOMETRY'};}
   if(next.status!=='verified'||next.nets!==before.nets||next.vias>best.vias||next.lengthMil>best.lengthMil-.1/.0254){
    const code=next.code??'NO_NET_GAIN';skipped[code]=(skipped[code]??0)+1;continue;
   }
   if(!winner||next.vias<winner.next.vias||next.vias===winner.next.vias&&next.lengthMil<winner.next.lengthMil)
    winner={next,c,proposed};
  }
  if(!winner)break;
  const {next,c,proposed}=winner;
  changes.push({index:c.index,net:c.path.net,previousFrom:c.old.from,from:c.path.from,to:c.path.to,
    oldPathMil:c.original,newPathMil:c.length,savedMil:best.lengthMil-next.lengthMil,removedVias:best.vias-next.vias});
  current=proposed;best=next;remaining.delete(c.index);
 }
 return {status:changes.length?'improved':'retained',batch:current,changes,examined,skipped,before,after:best,
    inputDigest:boardDigest({document,native,plan,batch,unit,eligible}),nativeMutationRequested:false};
}
