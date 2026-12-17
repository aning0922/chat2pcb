// Plane lengths of shortest copper centreline paths. Strict DRC and the
// independent connectivity audit remain authoritative for actual contact.
const at=(x,y)=>[x,y];
const eps=.00011;
const snap=.12; // native pin summaries have 0.1 mil resolution per axis
const mm=x=>Number((x*.0254).toFixed(5));
function graphFor(net,pads,objects){
 const nodes=[],graph=new Map();
 const join=(a,b,cost,via=0,through=0)=>{
  if(a===b)return;
  for(const [x,y] of [[a,b],[b,a]]){
   if(!graph.has(x))graph.set(x,[]);
   graph.get(x).push([y,cost,via,through]);
  }
 };
 const add=(key,x,y,layer,limit)=>nodes.push({key,xy:at(x,y),layer,limit});
 const lines=[];
 for(const o of objects.filter(o=>o.net===net)){
  if(o.kind==='Via'){
   const k='v'+o.primitiveId;
   for(const l of [1,2])add(k+':'+l,o.x,o.y,l,eps);
   join(k+':1',k+':2',0,1);
  }else if(o.kind==='Line'&&[1,2].includes(o.layer)){
   const a=at(o.startX,o.startY),b=at(o.endX,o.endY);
   lines.push({a,b,layer:o.layer});
   add('a'+o.primitiveId,...a,o.layer,eps);
   add('b'+o.primitiveId,...b,o.layer,eps);
  }else return null;
 }
 if(lines.length>1000)return null;
 for(const p of pads.filter(p=>p.net===net)){
  const k='p'+p.id;
  if(p.layer===12&&p.metallization){
   for(const l of [1,2])add(k+':'+l,p.x,p.y,l,snap);
   join(k+':1',k+':2',0,0,1);
  }else add(k,p.x,p.y,p.layer,snap);
 }
 // Split at actual same-layer branch endpoints. A pass on the other
 // layer never produces an edge unless a plated feature joins the nodes.
 for(const {a,b,layer} of lines){
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  if(!Number.isFinite(length)||length<=0)return null;
  const points=[];
  for(const n of nodes){
   if(n.layer!==layer)continue;
   const x=n.xy[0]-a[0],y=n.xy[1]-a[1],t=Math.min(length,Math.max(0,(x*dx+y*dy)/length));
   if(Math.hypot(x-t*dx/length,y-t*dy/length)<=n.limit)points.push([t,n.key]);
  }
  points.sort((a,b)=>a[0]-b[0]);
  for(let i=1;i<points.length;i++)join(points[i-1][1],points[i][1],points[i][0]-points[i-1][0]);
 }
 return graph;
}

function shortest(graph,start,goal){
 const id=p=>'p'+p.id+(p.layer===12?':1':'');
 const source=id(start),end=id(goal);
 const best=new Map([[source,{distance:0,vias:0,plated:0}]]);
 const open=new Set([source]);
 while(open.size){
  let key;
  for(const p of open)if(!key||best.get(p).distance<best.get(key).distance)key=p;
  const current=best.get(key);open.delete(key);
  if(key===end)return {from:start.label,to:goal.label,net:start.net,lengthMm:mm(current.distance),
   vias:current.vias,throughPads:current.plated};
  for(const [to,cost,via,through] of graph.get(key)??[]){
   const distance=current.distance+cost,vias=current.vias+via,plated=current.plated+through,prev=best.get(to);
   if(prev&&(prev.distance<distance||prev.distance===distance&&prev.vias<=vias))continue;
   best.set(to,{distance,vias,plated});open.add(to);
  }
 }
 return null;
}

export function measureLoops(roles,document,native){
 const pairs=roles.links.filter(x=>x.intent==='decouplingCandidate');
 if(!pairs.length)return {status:'not_applicable',loops:[]};
 const unknown={status:'unresolved',loops:[],code:'CRITICAL_CENTRELINE_UNVERIFIED'};
 if(document.status!=='ok'||document.truncated!==false||native.status!=='ok'||native.layers!==2)return unknown;
 const pads=document.components.flatMap(c=>c.pins.map(p=>({...p,owner:c.uniqueId,label:c.designator+'.'+p.number})));
 const index=new Map(pads.map(p=>[p.id,p])),graphs=new Map(),loops=[];
 if(index.size!==pads.length||index.has(undefined))return unknown;
 function path(a,b,from,to){
  const start=index.get(a),goal=index.get(b);
  if(start?.owner!==from||goal?.owner!==to||!start?.net||start.net!==goal?.net)return null;
  if(!graphs.has(start.net))graphs.set(start.net,graphFor(start.net,pads,native.objects));
  const graph=graphs.get(start.net);
  return graph?shortest(graph,start,goal):null;
 }
 for(const pair of pairs){
  const supply=path(pair.chipSupply,pair.supplyPad,pair.owner,pair.key);
  const back=path(pair.returnPad,pair.chipReturn,pair.key,pair.owner);
  if(!supply||!back||supply.net===back.net)return unknown;
  loops.push({supply,return:back,totalMm:Number((supply.lengthMm+back.lengthMm).toFixed(5)),
   transitions:supply.vias+back.vias+supply.throughPads+back.throughPads});
 }
 return {status:'measured',loops,worstMm:Math.max(...loops.map(x=>x.totalMm)),
  transitions:loops.reduce((n,x)=>n+x.transitions,0)};
}

// Measured branches selected by the caller. Do not label a switch or a
// connector as a decoupler, or credit a hidden power plane as a short path.
export function measureBranches(group,pairs){
 const pads=group.components.flatMap(c=>c.pads.map(p=>({...p,id:c.ref+'.'+p.number,
   label:c.ref+'.'+p.number,metallization:p.layer===12&&!p.unplated})));
 const objects=group.lines.map(([net,layer,startX,startY,endX,endY],i)=>
   ({kind:'Line',net,layer,startX,startY,endX,endY,primitiveId:i}));
 group.vias.forEach(([net,x,y],i)=>objects.push({kind:'Via',net,x,y,primitiveId:i}));
 const paths=[],graphs=new Map();
 for(const [from,to]of pairs){
  const a=pads.filter(c=>c.label===from),b=pads.filter(c=>c.label===to);
  if(from===to||a.length!==1||b.length!==1||!a[0].net||a[0].net!==b[0].net||
    new Set(pads.map(p=>p.id)).size!==pads.length)return {status:'unresolved',from,to};
  const net=a[0].net;
  if(!graphs.has(net))graphs.set(net,graphFor(net,pads,objects));
  const graph=graphs.get(net),path=graph&&shortest(graph,a[0],b[0]);
  if(!path)return {status:'unresolved',from,to};
  paths.push(path);
 }
 return {status:paths.length?'measured':'not_applicable',paths};
}
