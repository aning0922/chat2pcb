import {searchGrid} from './joint-grid.mjs';

const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const rounded=n=>+n.toFixed(5);
export const sensitiveNet=/^(?:SDA|SCL|SCK|CS_N|MOSI|MISO|TX|RX|SWIO|UPDI|NRST|DC)$/;
export function returnAccess(components,holes){
 const lands=components.flatMap(c=>c.terminals.filter(t=>t.net==='GND'&&t.layer===12&&t.plated)
   .map(t=>({type:'pad',pin:c.ref+'.'+t.number,point:[t.x,t.y]})));
 const sites=lands.concat(holes.filter(t=>t.net==='GND').map(t=>({type:'via',point:[t.x,t.y]})));
 const signals=holes.filter(h=>sensitiveNet.test(h.net)).map(h=>{
   const point=[h.x,h.y];
   const near=sites.map(s=>({...s,mm:rounded(dist(point,s.point)*.0254)})).sort((a,b)=>a.mm-b.mm)[0];
   if(!near)throw Error('GROUND_CONTACT_MISSING');
   return {net:h.net,point,near};
 }).sort((a,b)=>b.near.mm-a.near.mm);
 return {signals,worstMm:signals[0]?.near.mm??0,totalMm:rounded(signals.reduce((n,p)=>n+p.near.mm,0))};
}
const length=leg=>leg.routes.reduce((n,r)=>n+r.points.slice(1).reduce((s,v,i)=>s+dist(r.points[i],v),0),0);
const sameSide=(pad,layer)=>pad.layer===layer||pad.layer===12;
// Exclude pads and existing drill barrels before trying any paths. All
// distances here are in mil. The full native clearance matrix is rechecked.
function available(q,rad,space,pads,holes,lines){
 if(holes.some(h=>dist(q,[h.x,h.y])<rad+space+h.diameter/2))return false;
 for(const p of pads.values()){
  const [x,y]=p.center;
  const dx=Math.max(0,Math.abs(q[0]-x)-p.width/2),dy=Math.max(0,Math.abs(q[1]-y)-p.height/2);
  if(Math.hypot(dx,dy)<rad+space)return false;
 }
 for(const l of lines){
  const x=l.endX-l.startX,y=l.endY-l.startY;
  const k=Math.max(0,Math.min(1,((q[0]-l.startX)*x+(q[1]-l.startY)*y)/(x*x+y*y)));
  if(dist(q,[l.startX+k*x,l.startY+k*y])<rad+l.lineWidth/2+space)return false;
 }
 return true;
}
function* nearby(point,radius){
 for(const scale of [1,1.5,2.2])for(let i=0;i<8;i++){
  const a=i*Math.PI/4;
  yield [point[0]+radius*scale*Math.cos(a),point[1]+radius*scale*Math.sin(a)].map(n=>+n.toFixed(1));
 }
}
// Keep both original ground terminals and replace one existing vertical
// connection. The via has two routed legs and never relies on a future fill.
export function* supportCandidates(snapshot,req,trial,protectedIds,signal){
 const {candidate:{board,routes},copper}=trial;
 const pads=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
 const demands=req.routing.demands.filter(d=>d.net==='GND'&&/^net-\d+$/.test(d.id)&&!protectedIds.has(d.id));
 const branches=demands.map(d=>({d,old:routes.find(r=>r.demandId===d.id),a:pads.get(d.from),b:pads.get(d.to)}))
   .filter(t=>t.old?.vias?.length===1&&t.a&&t.b);
 const control=returnAccess(snapshot.components,copper.holes);
 const {viaDiameter:diameter,viaDrill:drill,clearance}=board.rules;
 let budget=150000,count=0;
 for(const problem of control.signals.filter(t=>t.near.mm>2).slice(0,5)){
  const [x,y]=problem.point,excess=b=>dist(b.a.center,problem.point)+dist(b.b.center,problem.point)-length(b.old);
  const options=branches.filter(b=>excess(b)<300).sort((a,b)=>excess(a)-excess(b)).slice(0,3);
  if(!options.length)continue;
  const targets=[...nearby([x,y],diameter+clearance+5)].filter(q=>
    available(q,diameter/2,clearance,pads,copper.holes,copper.lines));
  for(const q of targets.slice(0,8))for(const {d,old,a,b} of options){
    const kept=routes.filter(r=>r!==old);
    for(const first of [old.routes[0].layer,3-old.routes[0].layer]){
      if(!sameSide(a,first)||!sameSide(b,3-first))continue;
      signal?.throwIfAborted();
      if(budget<=0||count>=32)return;
      const span=(source,target,layer)=>{
        if(budget<=0)return;
        const r=searchGrid(board,{...d,layers:[layer]},source,target,kept,req.routing,0,
          Math.min(budget,3800),req.routing.step,{weight:1.28});
        budget-=r.states;
        return r.route?.routes[0];
      };
      const start=span(a,{center:q,layer:first},first);
      if(!start)continue;
      const end=span({center:q,layer:3-first},b,3-first);
      if(!end)continue;
      start.id=d.id+'/layer-0';end.id=d.id+'/layer-1';
      const via={...old.vias[0],at:q,diameter,drill,fromLayer:first,toLayer:3-first};
      const leg={demandId:d.id,routes:[start,end],vias:[via]};
      if(length(leg)>length(old)+200)continue;
      const holes=copper.holes.filter(h=>dist([h.x,h.y],old.vias[0].at)>.0001);
      if(holes.length!==copper.holes.length-1)continue;
      const access=returnAccess(snapshot.components,[...holes,{x:q[0],y:q[1],net:'GND'}]);
      const closest=access.signals.find(s=>dist(s.point,problem.point)<.0001)?.near;
      if(!closest||dist(closest.point,q)>.0001||closest.mm>=problem.near.mm-.25)continue;
      if(access.worstMm>control.worstMm+.0001||access.totalMm>=control.totalMm-.25||
         control.signals.some(s=>access.signals.find(t=>dist(t.point,s.point)<.0001)?.near.mm>s.near.mm+.5))continue;
      count++;
      yield {routes:routes.map(r=>r===old?leg:r),review:{id:d.id,from:d.from,to:d.to,net:problem.net,
        signalAt:problem.point,before:old.vias[0].at,after:q,control,access,
        addedMm:rounded((length(leg)-length(old))*.0254)}};
    }
  }
 }
}

// The plane and NC checks run before this proof. A pad qualifies only as
// a plated through contact and each moved via needs both routed layers.
export function confirmSupport(change,document,objects){
 const fail=()=>{throw Object.assign(Error('GROUND_SUPPORT_CHANGED'),{code:'GROUND_SUPPORT_CHANGED'});};
 const components=document.components.map(c=>({ref:c.designator,terminals:c.pins.map(p=>({...p,plated:p.metallization===true}))}));
 const holes=objects.filter(h=>h.kind==='Via');
 const equal=(p,q)=>dist(p,q)<.0002;
 const via=holes.filter(t=>t.net==='GND'&&equal([t.x,t.y],change.after));
 if(via.length!==1||holes.some(t=>equal([t.x,t.y],change.before))||via[0].viaType!==0)fail();
 for(const layer of [1,2]){
   if(!objects.some(t=>t.kind==='Line'&&t.layer===layer&&t.net==='GND'&&
     (equal([t.startX,t.startY],change.after)||equal([t.endX,t.endY],change.after))))fail();
 }
 const actual=returnAccess(components,holes);
 if(actual.signals.length!==change.access.signals.length||
    actual.signals.some(s=>!change.access.signals.some(z=>s.net===z.net&&equal(s.point,z.point)&&Math.abs(s.near.mm-z.near.mm)<.00002)))fail();
 const leg=a=>a.signals.find(s=>s.net===change.net&&equal(s.point,change.signalAt));
 const before=leg(change.control),after=leg(actual);
 if(!before||!after||after.near.type!=='via'||!equal(after.near.point,change.after)||
    after.near.mm>=before.near.mm||actual.totalMm>=change.control.totalMm)fail();
 return {net:change.net,from:change.from,to:change.to,via:via[0].primitiveId,positionMil:change.after,
  signalAtMil:change.signalAt,beforeMm:before.near.mm,afterMm:after.near.mm,
  priorSumMm:change.control.totalMm,sumMm:actual.totalMm};
}
