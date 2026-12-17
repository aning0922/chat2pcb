import {boardDigest,relocatedPad} from './board-snapshot.mjs';
import {need} from './confirmation-record.mjs';

const device=new Set(['controller','regulator','nmos']);
const passive=new Set(['capacitor','resistor']);
const order=(a,b)=>a.localeCompare(b,'en',{numeric:true});

// Distance constraints are explicit local pin requirements. Merely sharing
// a rail or a designator prefix never makes a part a group member.
export function functionalGroups(plan){
  const parts=new Map(plan.parts.map(p=>[p.ref,p]));
  const nets=new Map(Object.entries(plan.nodes).flatMap(([net,pins])=>pins.map(p=>[p,net])));
  const owner=new Map(),evidence=[];
  const ports=new Set(plan.constraints.ports.map(p=>p.key));
  need(parts.size===plan.parts.length&&nets.size===plan.pinCount,'GROUP_INVENTORY');
  for(const p of parts.values()){
    need(ports.has(p.ref)===(p.kind==='header')&&Array.from({length:p.pins},(_,i)=>nets.get(p.ref+'.'+(i+1))).every(Boolean),
      'GROUP_PIN_BINDING');
  }
  for(const {from,to,maximum} of plan.constraints.distances){
    const ends=[from,to].map(s=>parts.get(s.split('.')[0]));
    const target=ends.find(p=>p&&device.has(p.kind)),local=ends.find(p=>p&&passive.has(p.kind));
    need(nets.has(from)&&nets.get(from)===nets.get(to)&&ends.every(Boolean)&&maximum>0,'GROUP_PIN_BINDING');
    if(!target||!local)continue;
    const prior=owner.get(local.ref);
    need(!prior||prior===target.ref,'GROUP_MULTIPLE_OWNERS');
    owner.set(local.ref,target.ref);
    evidence.push({target:target.ref,local:local.ref,net:nets.get(from),from,to,maximum});
  }
  const groups=[];
  for(const p of parts.values()){
    if(owner.has(p.ref)||ports.has(p.ref))continue;
    const members=[p.ref,...[...owner].filter(([,r])=>r===p.ref).map(([k])=>k).sort(order)];
    const links=evidence.filter(t=>t.target===p.ref);
    const group={anchor:p.ref,kind:p.kind,members,links};
    groups.push({...group,id:boardDigest({plan:plan.digest,group})});
  }
  return groups.sort((a,b)=>order(a.anchor,b.anchor));
}

const round=x=>+x.toFixed(4);
export function rotateGroup(poses,group,move,locks=[]){
  const {anchor,members}=group;
  const pivot=poses.find(p=>p.uniqueId===anchor);
  need(pivot&&move.anchor===anchor&&members.includes(anchor)&&members.length===new Set(members).size&&
    members.every(ref=>poses.filter(t=>t.uniqueId===ref).length===1),'GROUP_POSE_MISSING');
  need([0,90,180,270].includes(move.turn)&&[move.dxMM,move.dyMM].every(Number.isFinite),'GROUP_MOTION');
  const next={...pivot,x:pivot.x+move.dxMM/.0254,y:pivot.y+move.dyMM/.0254,rotation:pivot.rotation+move.turn};
  return poses.map(p=>{
    if(!members.includes(p.uniqueId))return {...p};
    need(!p.fixed&&!locks.includes(p.uniqueId),'GROUP_LOCKED');
    need(p.layer===pivot.layer,'GROUP_SIDE_MISMATCH');
    const q=relocatedPad(p,pivot,next);
    return {...p,x:round(q.x),y:round(q.y),rotation:(p.rotation+move.turn)%360};
  });
}
