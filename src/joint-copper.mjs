import {checkPlannedCopper} from './repair-geometry.mjs';

const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const minus=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const key=p=>p.map(x=>Math.round(x*1e6)).join(',');
const within=t=>t>=-1e-9&&t<=1+1e-9;

// Split same-net intersections before native projection. T junctions, shared
// centre lines and through pads otherwise look like edits to existing traces.
export function splitTraces(paths,vias,pads){
  const lines=[];
  for(const r of paths)for(let i=1;i<r.points.length;i++){
    const a=r.points[i-1],b=r.points[i],v=minus(b,a);
    const cuts=new Map([[key(a),a],[key(b),b]]);
    lines.push({a,b,v,net:r.net,layer:r.layer,width:r.width,cuts});
  }
  function add(l,p){
    const d=minus(p,l.a),axis=Math.abs(l.v[0])>Math.abs(l.v[1])?0:1;
    if(Math.abs(cross(d,l.v))<1e-6&&within(d[axis]/l.v[axis]))l.cuts.set(key(p),p);
  }
  const parts=new Map();
  for(const l of lines){
    for(const r of lines){
      if(l===r||l.net!==r.net||l.layer!==r.layer)continue;
      const det=cross(l.v,r.v),w=minus(r.a,l.a);
      if(Math.abs(det)<1e-7){add(l,r.a);add(l,r.b);continue;}
      const t=cross(w,r.v)/det;
      if(within(t)&&within(cross(w,l.v)/det))add(l,[l.a[0]+t*l.v[0],l.a[1]+t*l.v[1]]);
    }
    for(const v of vias)if(l.net===v.net)add(l,v.at);
    for(const p of pads)if(l.net===p.net&&(p.layer===12||p.layer===l.layer))add(l,[p.x,p.y]);
    const axis=Math.abs(l.v[0])>Math.abs(l.v[1])?0:1;
    const cuts=[...l.cuts.values()].sort((a,b)=>a[axis]-b[axis]);
    for(let i=1;i<cuts.length;i++){
      const [a,b]=cuts.slice(i-1,i+1);
      const id=JSON.stringify([l.net,l.layer,...[key(a),key(b)].sort()]);
      if(parts.has(id)&&parts.get(id).lineWidth!==l.width)throw Error('AMBIGUOUS_SHARED_WIDTH');
      if(!parts.has(id))parts.set(id,{kind:'Line',primitiveId:'line-'+parts.size,net:l.net,layer:l.layer,
        startX:a[0],startY:a[1],endX:b[0],endY:b[1],lineWidth:l.width});
    }
  }
  return [...parts.values()];
}

export function inspectJointCopper(snapshot,routes){
  const paths=routes.flatMap(r=>r.routes),vias=routes.flatMap(r=>r.vias??[]);
  const doc={components:snapshot.components.map(c=>({pins:c.terminals.map(t=>({...t,id:t.padId,padShape:t.shape}))}))};
  const pads=doc.components.flatMap(c=>c.pins);
  const lines=splitTraces(paths,vias,pads);
  const holes=vias.map(v=>({kind:'Via',primitiveId:v.id,net:v.net,x:v.at[0],y:v.at[1],
    diameter:v.diameter,holeDiameter:v.drill,viaType:0}));
  const {minX:x,maxY:y,maxX,minY}=snapshot.outline.bbox;
  const board={x,y,width:maxX-x,height:y-minY};
  const rules=checkPlannedCopper([...lines,...holes],doc,{objects:[],layers:snapshot.layerCount},
    {pcbRuleBaseline:snapshot.rules,pcbLayoutBaseline:{plan:{board}}},{preserveExistingRoutes:true,avoidPadDrills:true});
  const issues=rules.issues.slice(),parent=new Map();
  function find(k){
    if(!parent.has(k))parent.set(k,k);
    const p=parent.get(k);
    if(k!==p)parent.set(k,find(p));
    return parent.get(k);
  }
  const join=(a,b)=>parent.set(find(a),find(b));
  const node=(net,layer,p)=>JSON.stringify([net,layer,key(p)]);
  for(const l of lines){
    join(node(l.net,l.layer,[l.startX,l.startY]),node(l.net,l.layer,[l.endX,l.endY]));
    if(Math.hypot(l.endX-l.startX,l.endY-l.startY)<.1)issues.push({code:'SUB_MINIMUM_SEGMENT',id:l.primitiveId});
  }
  for(const v of vias)join(node(v.net,1,v.at),node(v.net,2,v.at));
  for(const p of pads)if(p.net&&p.layer===12)join(node(p.net,1,[p.x,p.y]),node(p.net,2,[p.x,p.y]));
  const nets=new Map();
  for(const p of pads){
    if(!p.net)continue;
    const root=find(node(p.net,p.layer===12?1:p.layer,[p.x,p.y]));
    if(!nets.has(p.net))nets.set(p.net,new Set());
    nets.get(p.net).add(root);
  }
  for(const [net,roots]of nets)if(roots.size!==1)issues.push({code:'DISCONNECTED_COPPER',net,groups:roots.size});
  const lengthMil=lines.reduce((sum,l)=>sum+Math.hypot(l.endX-l.startX,l.endY-l.startY),0);
  return {status:issues.length?'mismatch':'matched',issues,lines,holes,lengthMil,
    connectedNets:[...nets.values()].filter(roots=>roots.size===1).length,totalNets:nets.size,
    minimumForeignCopperMarginMil:rules.minimumForeignCopperMarginMil,writable:false};
}
