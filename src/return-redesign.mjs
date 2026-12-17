// Costs are expressed in equivalent millimetres, not electrical ratings.
// Reuse this objective for trial ranking and for the two *reopened* boards.
import {confirmedMotion} from './layout-motion.mjs';
const stop=code=>{throw Object.assign(Error(code),{code});};
const round=x=>+x.toFixed(5);
const portOf=p=>p.split('.')[0];
const groundOf=v=>v.retry?.module?.ground??v.trials.find(t=>t.selected)?.module?.ground;
const demand=(n)=>Number.isFinite(n)&&n>=0?n:stop('FEEDBACK_MEASUREMENT_MISSING');

// Use measured pad-to-pad paths to find passive orientation candidates.
// A two-via detour on a short local return takes priority over long trunks.
export function viaDirections(plan,v,core){
  const refs=new Map();
  for(const t of v.paths.filter(t=>t.vias>0)){
    for(const ref of [portOf(t.from),portOf(t.to)]){
      const part=plan.parts.find(p=>p.ref===ref);
      if(part?.kind!=='resistor'||part.pins!==2)continue;
      refs.set(ref,(refs.get(ref)??0)+t.vias/Math.max(1,t.lengthMm));
    }
  }
  const rank=[...refs.keys()].sort((a,b)=>refs.get(b)-refs.get(a)||a.localeCompare(b)).slice(0,3);
  const bank=v.poses.find(p=>p.ref===(plan.metrics.ldo?'C3':'C2'))??stop('FEEDBACK_POSE');
  const {widthMM,heightMM}=plan.spec.board;
  const pitch=Math.min(3,Math.round(Math.min(widthMM,heightMM)*.1)/2);
  const dx=bank.x-core.x,dy=bank.y-core.y;
  const step=Math.min(pitch,Math.max(Math.abs(dx),Math.abs(dy))*.25);
  const along=Math.abs(dx)>Math.abs(dy)?[Math.sign(dx)*step,0]:[0,Math.sign(dy)*step];
  const cross=[-along[1],along[0]];
  const shifts=[[0,0],along,cross,cross.map(n=>-n)];
  // Start from the grid that survived the measured board. The placed
  // solve still rechecks the native geometry on all five pitches.
  const grid=[8,9,10,11,12].includes(v.retry?.stepMil)?v.retry.stepMil:10;
  const turns=[[],...rank.map(r=>[r]),...(rank.length>1?[rank.slice(0,2)]:[])];
  const directions=[];
  for(const flip of turns)for(const [x,y]of (flip.length>1||flip.length&&rank.indexOf(flip[0])>=2?shifts.slice(0,1):shifts)){
    for(const rail of ['VDD','both']){
      directions.push({port:'J1',reason:'via-return',group:'load',rotation:core.angle,
        flip,rail,step:grid,dx:round(x),dy:round(y)});
    }
  }
  return directions;
}

export function measuredTarget(plan,v,priority=[],poses){
  if(plan.spec.circuit.kind!=='busBoard'||v.plan!==plan.digest||v.status!=='verified'||
    [v.opens,v.shorts,v.remaining,v.strictErrors,v.unresolved].some(n=>n!==0))stop('FEEDBACK_BASE_REQUIRED');
  const est=groundOf(v),actual=v.reference?.actual?.byNet;
  if(!actual||!est||!v.reference.returnPaths?.length)stop('FEEDBACK_MEASUREMENT_MISSING');
  const pos=ref=>v.poses.find(p=>p.ref===ref)??stop('FEEDBACK_POSE');
  const core=pos('U1');
  const signals=Object.keys(plan.nodes).filter(n=>!['VIN','VDD','GND'].includes(n));
  if(new Set(priority).size!==priority.length||priority.some(n=>!signals.includes(n)))stop('FEEDBACK_NET');
  const measured=v.reference.returnPaths.filter(r=>portOf(r.start).startsWith('J')).map(({start,path})=>{
    const port=portOf(start),header=pos(port);
    const prediction=est.paths.find(p=>p.start===start);
    const length=demand(path.projectedMm),expected=prediction?.proven?demand(prediction.projectedMm):length;
    const extra=prediction?.proven?Math.max(0,demand(path.transitions)-demand(prediction.transitions)):0;
    const gap=signals.filter(n=>plan.nodes[n].some(p=>portOf(p)===port)).map(net=>{
      const mm=demand(actual[net]?.maxSegmentGapMM);
      return {net,mm,weight:priority.includes(net)?6:net==='SCK'?3:['SDA','SCL','MISO','MOSI'].includes(net)?1.7:.45};
    });
    const strongest=gap.sort((a,b)=>b.weight*b.mm-a.weight*a.mm)[0];
    const penalty=round(Math.max(0,length-expected)+4*extra+.15*length+
      (strongest?strongest.weight*strongest.mm:0));
    return {port,start,expected,length,transitions:path.transitions,penalty,gap,header};
  }).sort((a,b)=>b.penalty-a.penalty||a.start.localeCompare(b.start));
  const {widthMM:w,heightMM:h}=plan.spec.board;
  const longFeed=!!plan.metrics?.ldo&&priority.length===0&&v.functional?.feed?.lengthMm>1.5*Math.hypot(w,h);
  const viaFocus=!longFeed&&priority.length===0&&!!plan.spec.circuit.modules&&v.vias>=12&&v.paths?.some(t=>t.vias>=2);
  const power=longFeed||viaFocus;
  if(power&&(!Array.isArray(poses)||poses.length!==v.poses.length))stop('FEEDBACK_POSE');
  if(power)measured.sort((a,b)=>Number(b.port==='J1')-Number(a.port==='J1'));
  const target=measured[0];
  if(!target)stop('FEEDBACK_TARGET');
  const x=core.x/w-.5,y=core.y/h+.5,u=(target.header.x-core.x)/w,t=(target.header.y-core.y)/h;
  const directions=[];
  for(const delta of [0,90,180,270]){
    for(const [fraction,side]of [[.13,0],[.26,0],[.18,.09],[.18,-.09]]){
      const dx=round(x+u*fraction-side*t),dy=round(y+t*fraction+side*u);
      if(Math.max(Math.abs(dx),Math.abs(dy))>.4)continue;
      directions.push({port:target.port,reason:'measured-return',x:dx,y:dy,rotation:(core.angle+delta)%360,fraction,side});
    }
  }
  if(viaFocus){
    directions.splice(0,directions.length,...viaDirections(plan,v,core));
  }else if(power){
    const bank=pos('C3'),dx=bank.x-core.x,dy=bank.y-core.y;
    // Keep the connector locations and the relative pose of each local
    // bypass pair. Compare moving either end of the measured long feed.
    directions.length=0;
    for(const group of ['source','load'])for(const side of [0,-.08,.08])
      for(const fraction of (group==='source'?[.22,.44,.72]:[.1,.2,.3])){
        const sign=group==='source'?-1:1;
        for(const [rail,step]of group==='source'?[['VDD',10]]:[['VDD',10],['both',10],['VDD',12]]){
          directions.push({port:'J1',reason:'storage-feed',group,rail,step,rotation:core.angle,fraction,side,
            dx:round(sign*(dx*fraction-dy*side)),dy:round(sign*(dy*fraction+dx*side))});
        }
      }
  }
  if(!directions.length)stop('FEEDBACK_PLACEMENT_RANGE');
  return {base:v.sha256,films:v.films.hashes.reopened,plan:plan.digest,priority,core,measured,directions,...(power?{
    power:{...(viaFocus?{viaFocus:true}:{}),poses,lengthMm:v.lengthMm,vias:v.vias,initial:v.functional.feed.lengthMm,
      guard:Object.fromEntries(['SCL','SDA','SCK','UPDI','SWIO','NRST',...(viaFocus?['MISO','MOSI','DC','CS_N']:[])].filter(n=>actual[n]).map(n=>[n,actual[n].maxSegmentGapMM]))}
  }:{})};
}

const prices={bypass:10,reset:5,ldoIn:5,ldoOut:5,feed:1.2,entry:1,gateLocal:6,gateOff:2,gate:1};
export function boardCost(wet,paths,returns,metrics,gaps){
  const target=wet.measured[0],port=target.port;
  let score=demand(metrics.lengthMm)+6*demand(metrics.vias);
  let localHops=0;
  for(const [k,w]of Object.entries(prices)){
    if(!paths[k]&&(k==='reset'||k.startsWith('ldo')||k.startsWith('gate')))continue;
    const {lengthMm,vias}=paths[k]??{};
    score+=w*(demand(lengthMm)+3*demand(vias));
    if(w>=5)localHops+=vias;
  }
  for(const [k,v]of Object.entries(paths))if(k.startsWith('port')){
    score+=(k==='port'+port?1:.28)*(demand(v.lengthMm)+4*demand(v.vias));
  }
  let targetCost=0;
  for(const t of wet.measured){
    const p=returns.find(r=>r.start===t.start);
    const back=demand(p?.projectedMm)+3*demand(p?.transitions);
    const gapCost=t.gap.reduce((sum,g)=>sum+g.weight*demand(gaps[g.net]),0);
    score+=gapCost+(t===target?3+Math.min(2,Math.max(0,target.length-target.expected)/5):.33)*back;
    if(t===target)targetCost=back+gapCost;
  }
  if(wet.power){
    // A move that only transfers a detour to VIN earns no credit.
    const feed=paths.feed.lengthMm+3*paths.feed.vias,entry=paths.entry.lengthMm+3*paths.entry.vias;
    targetCost+=feed+entry;
    if(wet.power.viaFocus){
      targetCost+=8*metrics.vias;
      score+=8*metrics.vias;
    }
    score+=1.2*(feed+entry);
  }
  return {localHops,score:round(score),targetCost:round(targetCost)};
}
export function trialCost(c,wet){
  const t=c.trial,m=t.module,g=m?.ground;
  if(!g||g.missing||!g.gaps)return null;
  if(wet.power?.viaFocus&&(t.metrics.newVias>=wet.power.vias||
      m.paths.feed?.lengthMm>wet.power.initial+.1))return null;
  if(wet.power&&Object.entries(wet.power.guard).some(([n,old])=>g.gaps[n]>old+Math.max(.75,old*.15)))return null;
  return boardCost(wet,m.paths,g.paths,{lengthMm:t.metrics.uniqueLength*.0254,vias:t.metrics.newVias},g.gaps);
}
function measuredCost(v,wet){
  const actual=v.reference.actual;
  return boardCost(wet,v.functional,v.reference.returnPaths.map(t=>t.path),v,
    Object.fromEntries(Object.entries(actual.byNet).map(([n,g])=>[n,g.maxSegmentGapMM])));
}
export function compareMeasured(wet,before,after){
  if(before.sha256!==wet.base||before.films.hashes.reopened!==wet.films||
    [before,after].some(v=>v.plan!==wet.plan||v.status!=='verified'||v.manufacturingReady!==false||
      [v.opens,v.shorts,v.remaining,v.unresolved,v.strictErrors].some(n=>n!==0)||
      !v.films?.hashes?.reopened||Object.values(v.films.differenceMM2).some(n=>n!==0)))stop('FEEDBACK_COPPER');
  return compareCosts(wet,before,after,wet.mechanics?confirmedMotion(wet.mechanics,before,after):[]);
}

// Projected measurements never acquire a disk status or qualify a release.
// Use identical electrical and routing guards before spending a native trial.
export function motionScreen(c,wet){
  const t=c.trial,g=t.module.ground;
  const projected={functional:t.module.paths,lengthMm:t.metrics.uniqueLength*.0254,vias:t.metrics.newVias,
    reference:{actual:{byNet:Object.fromEntries(Object.entries(g.gaps).map(([k,n])=>[k,{maxSegmentGapMM:n}]))},
      returnPaths:g.paths.map(p=>({start:p.start,end:p.end,path:p}))}};
  const review=compareCosts(wet,wet.mechanics.baseline,projected,[]);
  t.screen=review;
  if(!c.adjustment.otherFace&&(review.reasons.length||c.adjustment.reason==='control')){
    t.status='screened';t.code='JOINT_NO_GAIN';
  }
  return review;
}

function compareCosts(wet,before,after,reasons){
  const initial=measuredCost(before,wet),next=measuredCost(after,wet);
  if(wet.mechanics?.strategy==='joint'){
    for(const key of ['feed','entry','gateOff','gate']){
      const a=before.functional[key],b=after.functional[key];
      if(a&&(!b||b.lengthMm+3*b.vias>a.lengthMm+3*a.vias+.1))reasons.push(key);
    }
  }
  if(next.localHops>initial.localHops)reasons.push('local-hops');
  for(const k of ['bypass','ldoIn','ldoOut','gateLocal','reset']){
    const a=before.functional[k],b=after.functional[k];
    if(a&&(!b||b.vias>a.vias||b.lengthMm>a.lengthMm*1.12+.1))reasons.push(k);
  }
  if(after.lengthMm>before.lengthMm*1.10||after.vias>before.vias+2)reasons.push('board-budget');
  for(const net of new Set([...wet.priority,'SCK','SDA','SCL','UPDI','SWIO','NRST',...Object.keys(wet.power?.guard??{})])){
    const a=before.reference.actual.byNet[net],b=after.reference.actual.byNet[net];
    if(a&&(!b||b.maxSegmentGapMM>a.maxSegmentGapMM+Math.max(.75,.15*a.maxSegmentGapMM)))reasons.push(net);
  }
  for(const t of wet.measured.filter(t=>t.gap.some(g=>['UPDI','SWIO','NRST'].includes(g.net)))){
    const k='port'+t.port;
    const a=before.functional[k],b=after.functional[k];
    if(!a)continue;
    const p=after.reference.returnPaths.find(h=>h.start===t.start)?.path;
    if(!p||!b||b.vias>a.vias||b.lengthMm>a.lengthMm*1.12+.1||
      b.lengthMm+p.projectedMm+3*(b.vias+p.transitions)>
        1.05*(a.lengthMm+t.length+3*(a.vias+t.transitions))+.1)reasons.push('debug');
  }
  if(wet.power?.viaFocus){
    if(after.vias>=before.vias)reasons.push('via-count');
    for(const name of ['gateOff','feed','entry']){
      const a=before.functional[name],b=after.functional[name];
      if(a&&(!b||b.vias>a.vias||b.lengthMm+3*b.vias>a.lengthMm+3*a.vias+.1))reasons.push(name);
    }
  }else if(wet.power&&after.functional.feed.lengthMm+after.functional.entry.lengthMm>=
    before.functional.feed.lengthMm+before.functional.entry.lengthMm-.1)reasons.push('power-chain');
  if(next.targetCost>=initial.targetCost-.1)reasons.push('target');
  if(next.score>=initial.score-.1)reasons.push('overall');
  return {initial,next,reasons,selected:reasons.length?'original':'candidate'};
}
