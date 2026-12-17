import {z} from 'zod/v3';
import {boardDigest,relocatedPad} from './board-snapshot.mjs';
import {planLayout} from './layout.mjs';

const n=z.number().finite().min(-300).max(300);
const dimension=n.positive();
const angle=z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]);
const key=z.string().min(1).max(160);
const box=z.object({x:n,y:n,width:dimension,height:dimension}).strict();
export const constraintsSchema=z.object({
  board:box.optional(),edgeClearance:n.nonnegative(),componentClearance:n.nonnegative(),
  locks:z.array(z.object({key,x:n,y:n,rotation:angle}).strict()).max(30).default([]),
  ports:z.array(z.object({key,edge:z.enum(['left','right','top','bottom']),rotation:angle}).strict()).max(30).default([]),
  keepouts:z.array(box.extend({id:key}).strict()).max(32).default([]),
  distances:z.array(z.object({from:key,to:key,maximum:dimension}).strict()).max(64).default([]),
}).strict();
const mil=mm=>mm/0.0254;
const round=x=>Math.round(x*10000)/10000;
const edges=({x,y,width,height})=>({minX:mil(x),maxY:mil(y),maxX:mil(x+width),minY:mil(y-height)});
const overlaps=(u,v,gap)=>u.minX<v.maxX+gap&&u.maxX>v.minX-gap&&u.minY<v.maxY+gap&&u.maxY>v.minY-gap;
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const samePose=(p,q)=>p.layer===q.layer&&Math.abs(p.x-q.x)<1e-6&&Math.abs(p.y-q.y)<1e-6&&
  Math.abs((p.rotation-q.rotation)%360)<1e-6;
const deny=(code,details={})=>({status:'blocked',code,...details,writable:false});
const entry=(c,x,y,rotation,fixed=false)=>({uniqueId:c.key,x,y,rotation,layer:c.layer,fixed,group:c.key});

function project(c,pose){
  const {minX:l,maxX:r,minY:b,maxY:t}=c.bbox;
  const transform=p=>relocatedPad(p,c,pose);
  const corners=[[l,b],[l,t],[r,t],[r,b]].map(([x,y])=>transform({x,y,rotation:0,layer:c.layer}));
  const xs=corners.map(v=>v.x),ys=corners.map(v=>v.y);
  const bounds={minX:Math.min(...xs),maxX:Math.max(...xs),minY:Math.min(...ys),maxY:Math.max(...ys)};
  const terminals=c.terminals.map(p=>({...p,...transform(p)}));
  return {...pose,bounds,terminals,ref:c.ref};
}

function distancePairs(snapshot,config){
  const terminals=new Map();
  for(const c of snapshot.components)for(const p of c.terminals)
    terminals.set(p.padId,{uniqueId:c.key,pin:p.number});
  return config.distances.map(({from,to,maximum})=>{
    if(!terminals.has(from)||!terminals.has(to))throw Error('DISTANCE_ENDPOINT_NOT_FOUND');
    return {from:terminals.get(from),to:terminals.get(to),maximum:mil(maximum),reason:'explicit terminal distance'};
  });
}

export function placementContext(snapshot,options){
  const {fingerprint,...data}=snapshot;
  if(fingerprint!==boardDigest(data))return deny('STALE_LOCAL_BOARD');
  const config=constraintsSchema.parse(options);
  const {components,copper,roles}=snapshot;
  const standalone=new Set(snapshot.detachedBenchmark?components.filter(c=>c.locked&&
    snapshot.standaloneRefs?.includes(c.ref)).map(c=>c.key):[]);
  const bodies=components.length-standalone.size;
  if(snapshot.layerCount!==2||!snapshot.projectedRules||bodies<3||bodies>(snapshot.detachedBenchmark?40:30)||standalone.size>64)
    return deny('UNSUPPORTED_LAYOUT_INPUT');
  const missing=!snapshot.outline&&copper.polylines?.length===0&&config.board;
  if(!snapshot.outline&&!config.board&&copper.polylines?.length===0)return deny('BOARD_OUTLINE_REQUIRED');
  if(snapshot.issues.some(x=>x!=='OUTLINE_UNAVAILABLE_OR_UNSUPPORTED'||!missing)||
    ['lines','arcs','vias','pours','poured','regions','fills'].some(k=>copper[k]?.length!==0))
    return deny('PROTECTED_OR_UNCERTAIN_BOARD',{issues:snapshot.issues});
  const bounds=snapshot.outline?.bbox??(missing?edges(config.board):null);
  if(!bounds)return deny('BOARD_OUTLINE_REQUIRED');
  if(config.board&&Object.entries(edges(config.board)).some(([k,v])=>Math.abs(v-bounds[k])>.001))
    return deny('BOARD_OUTLINE_CONFLICT');
  const {minX:x,maxY:y,minY,maxX}=bounds;
  const board={x,y,width:maxX-x,height:y-minY,layers:2,outlineWidth:copper.polylines[0]?.lineWidth??mil(.1)};
  const byId=new Map(components.map(c=>[c.key,c]));
  const fixed=new Map(),ports=new Map();
  for(const c of components)if(c.locked)fixed.set(c.key,entry(c,c.x,c.y,((c.rotation%360)+360)%360,true));
  for(const l of config.locks){
    const c=byId.get(l.key);
    if(!c)return deny('UNKNOWN_LOCK',{key:l.key});
    const pose=entry(c,mil(l.x),mil(l.y),l.rotation,true);
    if(fixed.has(c.key)&&!samePose(fixed.get(c.key),pose))return deny('LOCK_CONFLICT',{key:c.key});
    fixed.set(c.key,pose);
  }
  for(const p of config.ports){
    if(!byId.has(p.key)||ports.has(p.key)||fixed.has(p.key))return deny('PORT_CONFLICT',{key:p.key});
    ports.set(p.key,p);
  }
  for(const p of roles.interfaces)if(!fixed.has(p.key)&&!ports.has(p.key))return deny('PORT_DIRECTION_REQUIRED',{key:p.key});
  const distanceConstraints=distancePairs(snapshot,config);
  const clearance=Math.max(mil(config.edgeClearance),snapshot.projectedRules.copperToEdgeMil);
  const gap=Math.max(mil(config.componentClearance),snapshot.projectedRules.clearanceMil);
  const doc={status:'ok',truncated:false,counts:{components:components.length},components:components.map(c=>({
    ...c,id:c.instanceId,uniqueId:c.key,primitiveBounds:c.bbox,pins:c.terminals}))};
  return {status:'ok',snapshot,config,byId,fixed,ports,standalone,bounds,doc,clearance,gap,
    keepouts:config.keepouts.map(k=>({id:k.id,...edges(k)})),
    layout:{unit:'mil',board,edgeClearance:clearance,componentClearance:gap,distanceConstraints},
    inputDigest:boardDigest({fingerprint,config})};
}

// The board is a rounded rectangle. Eroding it by the requested margin
// tests a point, a circular drill or either cap of a slot with the same rule.
function contains(ctx,x,y,margin){
  const {minX,minY,maxX,maxY}=ctx.bounds,r=ctx.snapshot.outline?.radius??0;
  const dx=Math.max(minX-x,x-maxX)+r,dy=Math.max(minY-y,y-maxY)+r;
  return Math.hypot(Math.max(0,dx),Math.max(0,dy))+Math.min(0,Math.max(dx,dy))<=r-margin+1e-6;
}

function landBox(t){
  const a=t.rotation*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
  const w=(t.width*c+t.height*s)/2,h=(t.width*s+t.height*c)/2;
  return {minX:t.x-w,minY:t.y-h,maxX:t.x+w,maxY:t.y+h};
}

function landInside(ctx,t){
  if(!(t.width>0&&t.height>0))return false;
  const theta=t.rotation*Math.PI/180,c=Math.cos(theta),s=Math.sin(theta);
  if(t.polygon)return t.polygon.every(([dx,dy])=>
    contains(ctx,t.x+c*dx-s*dy,t.y+s*dx+c*dy,ctx.snapshot.projectedRules.copperToEdgeMil+.0021));
  const r=t.shape==='C'||t.shape==='O'?Math.min(t.width,t.height)/2:0;
  const x=t.width/2-r,y=t.height/2-r;
  return [-x,x].every(dx=>[-y,y].every(dy=>
    contains(ctx,t.x+c*dx-s*dy,t.y+s*dx+c*dy,ctx.snapshot.projectedRules.copperToEdgeMil+r)));
}

function retainedBody(ctx,p){
  const c=ctx.byId.get(p.uniqueId);
  // Only the detached benchmark may preserve a pre-existing shell overhang.
  // This cannot grant a native layout write or waive a pad clearance.
  return ctx.snapshot.detachedBenchmark&&c?.locked&&p.fixed&&samePose(c,p)&&
    p.terminals.length>0&&p.terminals.every(t=>landInside(ctx,t));
}

function fits(ctx,part,existing){
  const b=part.bounds;
  if(!retainedBody(ctx,part)){
    if(![b.minX,b.maxX].every(x=>[b.minY,b.maxY].every(y=>contains(ctx,x,y,ctx.clearance))))return 'board';
  }
  for(const k of ctx.keepouts)if(overlaps(b,k,0))return k.id;
  // A fixed connector may already contain its own tooling holes. Candidate
  // copper against every independent hole is also verified in the CAM pass.
  if(!part.fixed)for(const k of ctx.snapshot.fixedLands??[]){
    if(overlaps(b,k.bounds,ctx.gap))return k.ref;
  }
  for(const p of existing){
    if(!overlaps(b,p.bounds,ctx.gap))continue;
    if(p.fixed&&part.fixed&&(ctx.standalone.has(p.uniqueId)||ctx.standalone.has(part.uniqueId)))continue;
    if(p.layer===part.layer)return p.ref;
    // Opposite faces can share XY space, but a through land or a pad on the
    // other face still reserves its projection against the opposite body.
    const intrudes=(a,b)=>a.terminals.some(t=>t.layer!==a.layer&&
      (!(t.width>0&&t.height>0)||overlaps(landBox(t),b.bounds,ctx.gap)));
    if(intrudes(part,p)||intrudes(p,part))return p.ref;
  }
  return null;
}

// Any external or generated candidate goes through a fresh projection from the
// source geometry. Solver-provided pads and bounds never replace native ones.
export function qualifyPlacement(ctx,poses,source){
  if(ctx.status!=='ok')return ctx;
  const input={...ctx.layout,components:poses};
  const plan=planLayout(input,ctx.doc);
  // Fixed drill graphics are not package bodies. The candidate CAM check
  // still includes their real XY, layer and drill geometry.
  const issues=plan.issues.filter(i=>!(i.code==='LAYOUT_BOUNDS_OVERLAP_OR_CLEARANCE'&&
    i.ids.some(id=>ctx.standalone.has(id))&&i.ids.every(id=>ctx.fixed.has(id)))),retainedShells=[];
  const parts=[];
  for(const pose of poses){
    const c=ctx.byId.get(pose.uniqueId);
    if(!c||c.layer!==pose.layer)continue;
    const projected=project(c,pose);
    const fixed=ctx.fixed.get(c.key), port=ctx.ports.get(c.key);
    if((fixed&&!samePose(fixed,pose))||Boolean(fixed)!==pose.fixed)issues.push({code:'LOCK_CHANGED',key:c.key});
    if(port){
      const k={left:'minX',right:'maxX',top:'maxY',bottom:'minY'}[port.edge];
      const inset=Math.abs(ctx.bounds[k]-projected.bounds[k]);
      if(Math.abs(inset-ctx.clearance)>.01||pose.rotation!==port.rotation)issues.push({code:'EDGE_ORIENTATION_CHANGED',key:c.key});
    }
    if(retainedBody(ctx,projected)){
      const idx=issues.findIndex(i=>i.code==='LAYOUT_OUTSIDE_BOARD_MARGIN'&&i.uniqueId===c.key);
      if(idx>=0){issues.splice(idx,1);retainedShells.push(c.ref);}
    }
    const obstacle=fits(ctx,projected,parts);
    if(obstacle&&!issues.some(i=>i.uniqueId===c.key))
      issues.push({code:ctx.keepouts.some(k=>k.id===obstacle)?'KEEPOUT_OVERLAP':'PLACEMENT_CONFLICT',key:c.key,id:obstacle});
    parts.push(projected);
  }
  if(issues.length)return deny('CANDIDATE_REJECTED',{source,issues});
  const lengths=ctx.layout.distanceConstraints.map(d=>{
    const pin=q=>parts.find(c=>c.uniqueId===q.uniqueId).terminals.find(p=>p.number===q.pin);
    return {...d,length:distance(pin(d.from),pin(d.to))};
  });
  const fingerprint=boardDigest({input:ctx.inputDigest,poses});
  return {status:'candidate',source,fingerprint,inputDigest:ctx.inputDigest,board:ctx.layout.board,
    parts,lengths,retainedShells,layout:input,writable:false,issues:[]};
}

function grid(lo,hi,step){
  const n=Math.min(48,Math.max(2,Math.ceil((hi-lo)/step)));
  return Array.from({length:n+1},(_,i)=>lo+(hi-lo)*i/n);
}

function locations(ctx,c,rotation,spacing){
  const b=ctx.bounds,edge=ctx.ports.get(c.key)?.edge;
  const frame=project(c,entry(c,0,0,rotation)).bounds;
  const l=b.minX+ctx.clearance-frame.minX+.0002,r=b.maxX-ctx.clearance-frame.maxX-.0002;
  const t=b.maxY-ctx.clearance-frame.maxY-.0002,d=b.minY+ctx.clearance-frame.minY+.0002;
  if(l>r||d>t)return [];
  const xs=edge==='left'?[l]:edge==='right'?[r]:grid(l,r,spacing);
  const ys=edge==='top'?[t]:edge==='bottom'?[d]:grid(d,t,spacing);
  return xs.flatMap(x=>ys.map(y=>entry(c,round(x),round(y),rotation)));
}

function cost(ctx,placed,p,variant) {
  const {board:b}=ctx.layout;
  const middle={x:b.x+b.width/2,y:b.y-b.height/2};
  let rank=0.16*distance(p,middle);
  const port=ctx.ports.get(p.uniqueId);
  if(port){
    const vertical=['left','right'].includes(port.edge);
    const delta=vertical?(p.y-middle.y)/b.height:(p.x-middle.x)/b.width;
    return Math.abs(delta-variant*.15);
  }
  for(const t of p.terminals){
    if(!t.net)continue;
    let nearest=Infinity;
    for(const other of placed)for(const q of other.terminals)if(t.net===q.net)nearest=Math.min(nearest,distance(t,q));
    if(Number.isFinite(nearest))rank+=nearest;
  }
  for(const d of ctx.layout.distanceConstraints){
    const endpoint=q=>q.uniqueId===p.uniqueId?p.terminals.find(t=>t.number===q.pin):
      placed.find(o=>o.uniqueId===q.uniqueId)?.terminals.find(t=>t.number===q.pin);
    const a=endpoint(d.from),b=endpoint(d.to);
    if(a&&b){
      const length=distance(a,b);
      if(length>d.maximum)return Infinity;
      rank+=length*4;
    }
  }
  for(const pair of ctx.snapshot.roles.links.filter(x=>x.intent==='decouplingCandidate'&&x.key===p.uniqueId)){
    const pin=p.terminals.find(q=>q.padId===pair.returnPad);
    const other=placed.find(x=>x.uniqueId===pair.owner)?.terminals.find(q=>q.padId===pair.chipReturn);
    if(pin&&other)rank+=distance(pin,other);
  }
  return rank;
}

// In a crowded outline a centered first component can split the only large
// empty region. Try the corners of the board and the current obstacles first.
// Limit the search and reproject all winners through the ordinary layout gate.
function compactPlacement(ctx,ordered,variant){
  const {bounds:b}=ctx,boardGap=Math.max(ctx.clearance,ctx.snapshot.projectedRules.copperToEdgeMil)+.01;
  const gap=ctx.gap+.01;
  let tests=0,furthest=0;
  const poses=[],placed=[];
  function search(i){
    if(i===ordered.length){
      const plan=qualifyPlacement(ctx,poses.slice(),'compact');
      return plan.status==='candidate'?plan:null;
    }
    furthest=Math.max(furthest,i);
    const c=ordered[i],lock=ctx.fixed.get(c.key),port=ctx.ports.get(c.key);
    const choices=[],seen=new Set();
    const consider=pose=>{
      if(++tests>120000)return;
      const p=project(c,pose);
      if(fits(ctx,p,placed))return;
      const rank=cost(ctx,placed,p,0);
      if(!Number.isFinite(rank))return;
      const x=variant&1?b.maxX-p.bounds.maxX:p.bounds.minX-b.minX;
      const y=variant&2?b.maxY-p.bounds.maxY:p.bounds.minY-b.minY;
      const small=c.terminals.length<=2&&Math.max(p.bounds.maxX-p.bounds.minX,p.bounds.maxY-p.bounds.minY)<170;
      choices.push({pose,p,score:lock||port||small?rank:rank*.16+(variant&4?x+3*y:3*x+y)});
    };
    if(lock)consider(lock);
    else if(port)locations(ctx,c,port.rotation,mil(.55)).forEach(consider);
    else for(const angle of [0,90,180,270]){
      const rect=project(c,entry(c,0,0,angle)).bounds;
      const axis=(lo,hi)=>{
        const low=b[lo]+boardGap-rect[lo],high=b[hi]-boardGap-rect[hi];
        const values=[low,high];
        if(c.terminals.length===2){
          const axis=lo==='minX'?'x':'y';
          const pins=project(c,entry(c,0,0,angle)).terminals;
          for(const p of placed)for(const t of p.terminals)for(const pin of pins){
            if(t.net&&t.net===pin.net)values.push(t[axis]-pin[axis]);
          }
        }
        for(const r of [...placed.map(p=>p.bounds),...ctx.keepouts]){
          values.push(r[hi]+gap-rect[lo],r[lo]-gap-rect[hi]);
        }
        return [...new Set(values.filter(x=>x>=low-.0001&&x<=high+.0001).map(round))];
      };
      const ys=axis('minY','maxY');
      for(const x of axis('minX','maxX'))for(const y of ys)consider(entry(c,x,y,angle));
    }
    for(const {p,pose} of choices.sort((a,b)=>a.score-b.score)){
      // Opposite orientations of the same enclosure reserve the same space.
      const key=Object.values(p.bounds).map(round).join(',');
      if(tests>120000)break;
      if(seen.has(key)&&!ctx.layout.distanceConstraints.length)continue;
      seen.add(key);
      placed.push(p);poses.push(pose);
      const candidate=search(i+1);
      poses.pop();placed.pop();
      if(candidate)return candidate;
    }
  }
  return search(0)??deny('NO_COMPACT_POSITION',{ref:ordered[furthest]?.ref,tested:tests});
}

export function initialPlacement(ctx,variant=0,strategy='local',reference){
  if(ctx.status!=='ok')return ctx;
  const {roles,components}=ctx.snapshot;
  const order=c=>ctx.fixed.has(c.key)?0:ctx.ports.has(c.key)?1:roles.supplies.some(p=>p.key===c.key)?2:
    roles.links.some(x=>x.key===c.key&&x.intent==='decouplingCandidate')?3:
    /^R\d+/i.test(c.footprint.name)?4:c.terminals.length===1?6:5;
  const area=c=>(c.bbox.maxX-c.bbox.minX)*(c.bbox.maxY-c.bbox.minY);
  const sizeFirst=strategy==='area'||strategy==='compact';
  const spacing=mil(sizeFirst ? .55 : 1.25);
  const ordered=components.slice().sort((a,b)=>Math.min(2,order(a))-Math.min(2,order(b))||
    (sizeFirst?area(b)-area(a):0)||order(a)-order(b)||a.key.localeCompare(b.key,'en'));
  if(strategy==='compact')return compactPlacement(ctx,ordered,variant);
  const placed=[],poses=[];
  for(const c of ordered){
    const port=ctx.ports.get(c.key),lock=ctx.fixed.get(c.key);
    const angles=port?[port.rotation]:[0,90,180,270];
    const options=lock?[lock]:angles.flatMap(a=>locations(ctx,c,a,spacing));
    // Explicit repair runs have an existing placement. Preserve clearance
    // around large neighbours before packing smaller parts into the gaps.
    const prior=reference&&!lock&&!port?reference.components.find(v=>v.key===c.key):null;
    if(prior){
      const angle=(prior.rotation%360+360)%360;
      for(const delta of [0,2,4,8,16,32,64]){
        for(const dx of [-1,0,1])for(const dy of [-1,0,1]){
          if((!delta&&(dx||dy))||(delta&&!dx&&!dy))continue;
          options.push(entry(c,prior.x+dx*delta,prior.y+dy*delta,angle));
        }
      }
    }
    const blockers=new Set();
    let best=null,score=Infinity;
    for(const pose of options){
      const p=project(c,pose);
      const obstacle=fits(ctx,p,placed);
      if(obstacle){blockers.add(obstacle);continue;}
      const movement=prior?Math.hypot(prior.x-pose.x,prior.y-pose.y)+
        ((prior.rotation-pose.rotation)%360===0?0:spacing):0;
      const candidate=cost(ctx,placed,p,variant)+movement*(sizeFirst?2:10);
      if(!Number.isFinite(candidate)){blockers.add('distance');continue;}
      if(candidate<score){best={pose,p};score=candidate;}
    }
    if(!best)return deny(lock?'FIXED_CONFLICT':'NO_GRID_POSITION',{key:c.key,ref:c.ref,
      blockers:options.length?[...blockers].sort():['board'],tested:options.length});
    placed.push(best.p);poses.push(best.pose);
  }
  return qualifyPlacement(ctx,poses,strategy);
}

// Ref-based local groups for a powered controller. The module names the
// neighbours, never XY coordinates. Try different core angles and move
// external headers along their own board edges before filling the gaps.
export function modulePlacement(ctx,profile,rotation,offset=0,verticalShift=0){
  if(ctx.status!=='ok')return ctx;
  const index=new Map(ctx.snapshot.components.map(c=>[c.ref,c]));
  const label='modules';
  if(index.size!==profile.order.length||new Set(profile.order).size!==index.size||
    profile.order.some(ref=>!index.has(ref)))return deny('MODULE_INVENTORY',{source:label});
  const b=ctx.layout.board,mid={x:b.x+b.width/2,y:b.y-b.height/2};
  const poses=[],placed=[],pads=new Map();
  const sorted=profile.order.map(ref=>index.get(ref)).sort((a,b)=>Number(ctx.fixed.has(b.key))-Number(ctx.fixed.has(a.key)));
  for(const c of sorted){
    const port=ctx.ports.get(c.key),lock=ctx.fixed.get(c.key),core=c.ref===profile.core;
    const target=core?{x:mid.x+offset*b.width,y:mid.y+verticalShift*b.height}:null;
    const angles=port?[port.rotation]:core?[rotation]:[0,90,180,270];
    const options=lock?[lock]:core?[entry(c,round(target.x),round(target.y),rotation)]:
      angles.flatMap(a=>locations(ctx,c,a,mil(port ? .45 : .8)));
    const local=profile.links.flatMap(([a,b,w])=>{
      const key=[a,b].find(t=>t.startsWith(c.ref+'.'));
      if(!key)return [];
      const other=pads.get(key===a?b:a);
      return other?[{number:key.split('.')[1],other,w}]:[];
    });
    const anchor=pads.get(profile.portAnchors[c.ref]);
    let winner,best=Infinity;
    for(const pose of options){
      const p=project(c,pose);
      if(fits(ctx,p,placed))continue;
      let score=cost(ctx,placed,p,offset);
      if(!Number.isFinite(score))continue;
      if(port&&anchor){
        const vertical=['left','right'].includes(port.edge);
        score+=(vertical?Math.abs(p.y-anchor.y):Math.abs(p.x-anchor.x))*5;
      }
      for(const link of local){
        const pad=p.terminals.find(t=>t.number===link.number);
        if(!pad||pad.net!==link.other.net)return deny('MODULE_NET_BINDING',{source:label,ref:c.ref});
        score+=link.w*distance(pad,link.other);
      }
      if(score<best){best=score;winner={p,pose};}
    }
    if(!winner)return deny('MODULE_NO_LOCATION',{source:label,ref:c.ref,rotation,offset});
    placed.push(winner.p);poses.push(winner.pose);
    for(const p of winner.p.terminals)pads.set(c.ref+'.'+p.number,p);
  }
  return qualifyPlacement(ctx,poses,label);
}
