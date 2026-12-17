import {boardDigest} from './board-snapshot.mjs';
import {placementContext,qualifyPlacement} from './placement.mjs';

const round=x=>+x.toFixed(5);
const name=pin=>pin.split('.')[0];

// Scan the endpoints of the actual long/via-bearing paths, including
// passives without a distance-constrained owner. Never move a port.
export function jointDirections(before,wet,mechanics,plan){
  const {groups,locked}=mechanics,index=new Map(before.poses.map(p=>[p.ref,p]));
  const options=[],seen=new Set(),port=wet.measured[0].port;
  const push=(anchor,dxMM,dyMM,turn,reason,otherFace=false)=>{
    const p=index.get(anchor),key=boardDigest([anchor,dxMM,dyMM,turn,otherFace]);
    if(seen.has(key))return;
    seen.add(key);
    options.push({anchor,dxMM,dyMM,turn,port,reason,rotation:(p.angle+turn)%360,
      ...(otherFace?{otherFace:true}:{}),index:options.length});
  };
  const core=groups.find(g=>g.kind==='controller').anchor;
  const p=index.get(core),destination=index.get(port);
  const move=(r,x,y,fraction,turn,reason,side=false)=>{
    const delta=Math.hypot(x,y),scale=delta?Math.min(fraction,3/delta):0;
    push(r,round(x*scale),round(y*scale),turn,reason,side);
  };
  push(core,0,0,0,'control');
  for(const turn of [0,90,180,270])for(const fraction of [.08,.18]){
    move(core,destination.x-p.x,destination.y-p.y,fraction,turn,'group-return');
  }
  const optionsFor=g=>before.paths.filter(t=>[t.from,t.to].some(s=>g.members.includes(name(s)))&&
    ![t.from,t.to].every(s=>g.members.includes(name(s)))).map(t=>{
    const end=g.members.includes(name(t.from))?t.to:t.from;
    return {end,path:t,score:(t.lengthMm+6*t.vias)*(wet.priority.includes(t.net)?3:1)};
  }).sort((a,b)=>b.score-a.score);
  const free=groups.filter(g=>g.members.length===1&&['resistor','capacitor'].includes(g.kind)&&!locked.includes(g.anchor))
    .map(g=>({anchor:g.anchor,t:optionsFor(g)[0]})).filter(x=>x.t)
    .sort((a,b)=>b.t.score-a.t.score||a.anchor.localeCompare(b.anchor));
  // Pull resistors on the MCU's signal nets can physically block a
  // otherwise legal group move. Also compare carrying them with the MCU.
  const supports=plan?free.map(o=>o.anchor).filter(ref=>{
    const pose=index.get(ref);
    return groups.some(g=>g.anchor===ref&&g.kind==='resistor')&&pose.layer===p.layer&&Math.hypot(pose.x-p.x,pose.y-p.y)<12&&
      Object.entries(plan.nodes).some(([n,pins])=>!['VDD','VIN','GND'].includes(n)&&
        pins.some(pin=>name(pin)===ref)&&pins.some(pin=>name(pin)===core));
  }).sort():[];
  if(supports.length)for(const turn of [0,90,180,270])for(const side of [0,-.1,.1]){
    const dx=destination.x-p.x,dy=destination.y-p.y;
    const scale=Math.min(.18,5/Math.max(1,Math.hypot(dx,dy)));
    options.push({anchor:core,turn,port,rotation:(p.angle+turn)%360,index:options.length,
      dxMM:round(scale*dx-side*dy),dyMM:round(scale*dy+side*dx),supports,reason:'signal-group'});
  }
  if(supports.length)for(const fraction of [.055,.095,.13])for(const side of [0,-.035,.035]){
    const dx=destination.x-p.x,dy=destination.y-p.y;
    options.push({anchor:core,turn:0,port,rotation:p.angle,index:options.length,supports,
      dxMM:round(fraction*dx-side*dy),dyMM:round(fraction*dy+side*dx),reason:'short-offset'});
  }
  for(const {anchor,t}of free.slice(0,2)){
    const a=index.get(anchor),b=index.get(name(t.end));
    const dx=b.x-a.x,dy=b.y-a.y;
    push(anchor,0,0,180,'pin-order');
    for(const turn of [0,90,180,270])move(anchor,dx,dy,.16,turn,'branch-offset');
    push(anchor,0,0,0,'reverse-side',true);
    move(anchor,dx,dy,.16,180,'reverse-side',true);
  }
  return options;
}

// Back-face feasibility is a solver-only comparison. Require a centred,
// axis-symmetric SMD land pattern. A reflected package has the same local
// pad centres, even if the opposite pad order needs a 180 degree turn.
// An unproven courtyard, through-hole or custom copper never enters it.
export function projectedPassive(part){
  if(!part||part.layer!==1||part.locked||part.obstacles?.length!==0||part.terminals?.length!==2||
    part.rotation%90||!part.origin?.every(Number.isFinite))return null;
  const [a,b]=part.terminals;
  const [x,y]=part.origin;
  for(const t of [a,b]){
    const m=t.model;
    if(!m||m.pad?.padType!=='RECT'||t.shape?.[0]!=='RECT'||t.layer!==1||t.hole||m.hole||
      m.angle%180!==0||m.center?.[1]!==y||m.offset?.[1]!==0||m.special?.length!==0||
      ![m.pad.width,m.pad.height,m.center[0],m.offset[0]].every(Number.isFinite)||
      !(m.pad.width>0&&m.pad.height>0))return null;
  }
  if(a.net===b.net||a.number===b.number||a.padId===b.padId||!a.net||!b.net||
     a.model.center[0]===b.model.center[0]||a.model.center[0]+b.model.center[0]!==2*x||
     a.model.offset[0]!==-b.model.offset[0]||boardDigest(a.shape)!==boardDigest(b.shape)||
     boardDigest(a.model.pad)!==boardDigest(b.model.pad))return null;
  const box=part.bbox;
  if(Math.max(Math.abs(box.minX+box.maxX-2*part.x),Math.abs(box.minY+box.maxY-2*part.y))>.21)return null;
  return {...part,layer:2,terminals:part.terminals.map(t=>({...t,layer:2}))};
}

export function alternateFace(ctx,wet,m,poses){
  const g=wet.mechanics.groups.find(g=>g.anchor===m.anchor);
  const c=ctx.byId.get(m.anchor),other=projectedPassive(c);
  if(!other||!g||g.members.length!==1||!['resistor','capacitor'].includes(g.kind)||
     wet.mechanics.locked.includes(m.anchor)||ctx.fixed.has(m.anchor))return null;
  const {fingerprint,...body}=ctx.snapshot;
  const frame={...body,components:body.components.map(t=>t===c?other:t),sideStudy:{source:fingerprint,key:c.key}};
  const projected=placementContext({...frame,fingerprint:boardDigest(frame)},ctx.config);
  if(projected.status!=='ok')return null;
  const adjusted=poses.map(t=>t.uniqueId===m.anchor?{...t,layer:2}:t);
  const q=qualifyPlacement(projected,adjusted,'modules');
  if(q.status!=='candidate')return null;
  return {candidate:{...q,adjustment:{...m,origin:wet.base}},ctx:projected};
}
