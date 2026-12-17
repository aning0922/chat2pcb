import {jointDirections,alternateFace} from './joint-motion.mjs';
import {z} from 'zod/v3';
import {boardDigest} from './board-snapshot.mjs';
import {functionalGroups,rotateGroup} from './functional-groups.mjs';
import {need,same} from './confirmation-record.mjs';
import {qualifyPlacement,constraintsSchema} from './placement.mjs';

const key=z.string().min(1).max(80);
const distance=z.number().finite().min(-100).max(100);
const degree=z.union([z.literal(0),z.literal(90),z.literal(180),z.literal(270)]);
const moveSchema=z.object({anchor:key,dxMM:distance.default(0),dyMM:distance.default(0),turn:degree.default(0)}).strict();
export const motionSchema=z.object({
  strategy:z.literal('joint').optional(),
  locks:z.array(key).max(30).default([]),
  limits:z.array(z.object({ref:key,dxMM:distance.nonnegative(),dyMM:distance.nonnegative(),
    turns:z.array(degree).min(1).max(4).default([0])}).strict()).max(30).default([]),
  keepouts:constraintsSchema.shape.keepouts,
  moves:z.array(moveSchema).min(1).max(32).optional()
}).strict();

const round=x=>+x.toFixed(6);
export function bindMotion(plan,before,poses,wet,request={}){
  const spec=motionSchema.parse(request),groups=functionalGroups(plan);
  const index=new Map(poses.map(p=>[p.uniqueId,p]));
  const ports=plan.constraints.ports.map(t=>t.key);
  const limits=spec.limits,refs=limits.map(t=>t.ref);
  need(before.sha256===wet.base&&wet.plan===plan.digest&&index.size===poses.length&&poses.length===plan.parts.length&&
    before.poses.length===poses.length&&plan.parts.every(({ref})=>{
      const p=index.get(ref),v=before.poses.find(t=>t.ref===ref);
      return p&&v&&p.layer===v.layer&&p.rotation===v.angle&&Math.hypot(p.x*.0254-v.x,p.y*.0254-v.y)<.00005;
    }),'MOTION_INPUT_CHANGED');
  need([spec.locks,refs,spec.keepouts.map(k=>k.id)].every(a=>new Set(a).size===a.length)&&
    [...spec.locks,...refs].every(r=>index.has(r)),'MOTION_TARGET');
  const locked=[...new Set([...ports,...spec.locks,...poses.filter(p=>p.fixed).map(p=>p.uniqueId)])].sort();
  const {widthMM:w,heightMM:h}=plan.spec.board;
  for(const box of spec.keepouts)need(box.x>=0&&box.y<=0&&box.x+box.width<=w&&box.height-box.y<=h,'MOTION_KEEPOUT');
  const controller=groups.find(g=>g.kind==='controller'),regulator=groups.find(g=>g.kind==='regulator');
  need(controller,'MOTION_TARGET');
  const start=index.get(controller.anchor);
  need(!spec.strategy||!spec.moves,'MOTION_CONFLICT');
  const directions=spec.moves?spec.moves.map((m,i)=>{
    need(groups.some(t=>t.anchor===m.anchor),'MOTION_ANCHOR');
    return {...m,index:i,reason:'specified',port:wet.measured[0].port,rotation:(index.get(m.anchor).rotation+m.turn)%360};
  }):wet.directions.map((m,i)=>{
    if(m.rail){
      const g=m.group==='source'?regulator:controller;
      need(g,'MOTION_TARGET');
      return {...m,anchor:g.anchor,turn:0,dxMM:m.dx,dyMM:m.dy,index:i};
    }
    return {...m,anchor:controller.anchor,turn:(m.rotation-start.rotation+360)%360,
      dxMM:round((m.x+.5)*w-start.x*.0254),dyMM:round((m.y-.5)*h-start.y*.0254),index:i};
  });
  const mechanics={poses:structuredClone(poses),groups,locked,ports,limits,keepouts:spec.keepouts};
  if(spec.strategy==='joint'){
    mechanics.strategy=spec.strategy;
    const {functional,lengthMm,vias,reference}=before;
    mechanics.baseline={functional,lengthMm,vias,reference:{
      actual:{byNet:Object.fromEntries(Object.entries(reference.actual.byNet).map(([k,p])=>[k,{maxSegmentGapMM:p.maxSegmentGapMM}]))},
      returnPaths:reference.returnPaths.map(({start,end,path:p})=>({start,end,path:{start,end,projectedMm:p.projectedMm,transitions:p.transitions}}))
    }};
    const search=jointDirections(before,wet,mechanics,plan);
    // Keep existing supply and via repair moves in the comparison. The
    // request identity includes both the rail tree and the routing step.
    if(wet.power)for(const d of directions){
      if(d.flip?.some(ref=>mechanics.locked.includes(ref)))continue;
      search.push({...d,index:search.length});
    }
    return {...wet,mechanics,directions:search};
  }
  return {...wet,mechanics,directions};
}

export function motionConstraints(plan,wet){
  const extra=wet?.mechanics?.keepouts??[];
  return extra.length?{...plan.constraints,keepouts:[...(plan.constraints.keepouts??[]),...extra]}:plan.constraints;
}

export function motionIssues(m,poses){
  const problems=[];
  const seen=new Set();
  for(const p of poses){
    const ref=p.uniqueId,a=m.poses.find(t=>t.uniqueId===ref);
    if(!a||seen.has(ref)||p.layer!==a.layer||![p.x,p.y,p.rotation].every(Number.isFinite)){
      problems.push({ref,code:'MOTION_IDENTITY'});continue;
    }
    seen.add(ref);
    const dx=Math.abs(p.x-a.x)*.0254,dy=Math.abs(p.y-a.y)*.0254,turn=(p.rotation-a.rotation+360)%360;
    if(m.locked.includes(ref)&&(dx>1e-8||dy>1e-8||turn))
      problems.push({ref,code:m.ports.includes(ref)?'MOTION_PORT':'MOTION_LOCKED'});
    const l=m.limits.find(q=>q.ref===ref);
    if(l&&(dx>l.dxMM+.000003||dy>l.dyMM+.000003||!l.turns.includes(turn)))
      problems.push({ref,code:'MOTION_RANGE',dxMM:round(dx),dyMM:round(dy),turn});
  }
  if(seen.size!==m.poses.length)problems.push({code:'MOTION_INVENTORY'});
  return problems;
}

export function moveLayout(ctx,wet,move){
  const m=wet.mechanics;
  need(m&&same(move,wet.directions[move.index]),'MOTION_UNBOUND');
  const base=m.groups.find(g=>g.anchor===move.anchor);
  need(base,'MOTION_ANCHOR');
  if(move.supports)need(m.strategy==='joint'&&move.supports.every(id=>m.groups.some(g=>
    g.anchor===id&&g.members.length===1&&g.kind==='resistor')),'MOTION_ANCHOR');
  const group=move.supports?{...base,members:[...base.members,...move.supports]}:base;
  const refusal=issues=>({status:'blocked',source:'modules',code:issues[0].code,issues,adjustment:move});
  if(move.otherFace&&m.strategy!=='joint')return refusal([{code:'MOTION_SIDE_UNPROVEN'}]);
  const moving=!!(move.dxMM||move.dyMM||move.turn);
  const locked=[...(moving?group.members:[]),...(move.flip??[])].find(ref=>m.locked.includes(ref)||ctx.byId.get(ref)?.locked);
  if(locked)return refusal([{code:'MOTION_LOCKED',ref:locked}]);
  const poses=moving?rotateGroup(m.poses,group,move,m.locked):structuredClone(m.poses);
  for(const ref of move.flip??[]){
    const p=poses.find(t=>t.uniqueId===ref),source=ctx.byId.get(ref);
    need(p&&source?.terminals.length===2&&/^R[0-9]+$/.test(ref)&&!p.fixed&&!group.members.includes(ref),'VIA_POSE_UNBOUND');
    p.rotation=(p.rotation+180)%360;
  }
  const issues=motionIssues(m,poses);
  if(issues.length)return refusal(issues);
  if(move.otherFace){
    const alternate=alternateFace(ctx,wet,move,poses);
    if(!alternate)return refusal([{code:'MOTION_SIDE_UNPROVEN',ref:move.anchor}]);
    return {...alternate.candidate,studyContext:alternate.ctx};
  }
  const c=qualifyPlacement(ctx,poses,'modules');
  if(c.status!=='candidate')return {...c,adjustment:move};
  return {...c,adjustment:{...move,origin:wet.base}};
}

export function motionCandidates(ctx,wet){
  const candidates=[],rejected=[],seen=new Set(),studies=new Map();
  for(const move of wet.directions){
    const proposal=moveLayout(ctx,wet,move);
    const id=boardDigest([proposal.fingerprint??null,move.rail??'',move.step??0]);
    if(proposal.status!=='candidate')rejected.push(proposal);
    else if(seen.has(id))rejected.push({code:'DUPLICATE_MOTION',status:'blocked',adjustment:move});
    else{seen.add(id);
      if(proposal.studyContext){studies.set(proposal.fingerprint,proposal.studyContext);delete proposal.studyContext;}
      candidates.push(proposal);
    }
  }
  return {candidates,rejected,studies};
}

export function checkMotionTransfer(ctx,wet,pick){
  if(!wet?.mechanics)return;
  const move=wet.directions[pick.adjustment?.index];
  need(!move?.otherFace&&!pick.adjustment?.otherFace,'MOTION_SIDE_REVIEW');
  need(move&&pick.adjustment.origin===wet.base,'MOTION_UNBOUND');
  const repeated=moveLayout(ctx,wet,move);
  need(repeated.status==='candidate'&&repeated.fingerprint===pick.fingerprint&&
    same(repeated.adjustment,pick.adjustment)&&same(repeated.layout,pick.layout),'MOTION_UNBOUND');
}

// Reopened coordinates are rounded to 0.00001 mm. Compare frozen parts
// against the original disk readback, not against an estimated angle.
export function confirmedMotion(m,before,after){
  const rows=after.poses.map(p=>({uniqueId:p.ref,x:p.x/.0254,y:p.y/.0254,rotation:p.angle,layer:p.layer}));
  const baseline=before.poses.map(p=>({uniqueId:p.ref,x:p.x/.0254,y:p.y/.0254,rotation:p.angle,layer:p.layer}));
  const issues=motionIssues({...m,poses:baseline},rows);
  return issues.map(t=>t.code+(t.ref?' '+t.ref:''));
}
