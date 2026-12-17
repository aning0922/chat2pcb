import {boardDigest} from './board-snapshot.mjs';
import {inspectJointCopper} from './joint-copper.mjs';
import {metrics,routeWitness} from './route-feedback.mjs';
import {searchGrid} from './joint-grid.mjs';
import {groundRules,trialCase} from './ground-feedback.mjs';
import {cam} from './bench-board.mjs';
import {need} from './confirmation-record.mjs';

const round=n=>+n.toFixed(5);
export const buses=['SCK','MISO','MOSI','SDA','SCL','CS_N','DC','TX','RX'];
const length=lines=>lines.reduce((a,l)=>a+Math.hypot(l.endX-l.startX,l.endY-l.startY),0)*.0254;
export function covered(copper,summary){
  return Object.fromEntries(Object.entries(summary).map(([n,s])=>{
    const mm=length(copper.lines.filter(l=>l.net===n));
    need(mm>0&&s.uncovered>=0&&s.uncovered<=mm+.0001,'ADVICE_PROJECTION');
    return [n,{mm:round(mm),gap:s.longest,percent:round(100*(1-s.uncovered/mm)),uncovered:s.uncovered}];
  }));
}
export async function shadows(env,items){
  const rules=groundRules(env.s);
  for(let i=0;i<items.length;i+=24){
    const rows=items.slice(i,i+24);
    const cases=rows.map(r=>trialCase({fingerprint:r.identity,board:env.pick.board,
       parts:env.s.components,trial:{copper:r.copper}},rules,[]));
    const results=await cam({referenceTrials:cases});
    need(results.length===rows.length,'ADVICE_PROJECTION');
    for(const [i,t]of results.entries()){
      const r=rows[i];need(t.id===r.identity,'ADVICE_PROJECTION');
      if(!t.missing.length&&t.groups===1)r.shadow=covered(r.copper,t.gapByNet);
    }
  }
}
export function guides(env,other,d,penalty){
  const all=[],gap=groundRules(env.s).zone.clearance;
  const add=(layer,x,y,u,v,r)=>all.push({net:'',layer,x,y,u,v,r,penalty});
  for(const route of other){
    for(const leg of route.routes){
      if(leg.net==='GND')continue;
      const pts=leg.points;
      for(let j=1;j<pts.length;j++)add(3-leg.layer,...pts[j-1],...pts[j],leg.width/2+gap+d.width*.5);
    }
    for(const via of route.vias??[])for(const l of [1,2])add(l,...via.at,...via.at,via.diameter/2+gap+d.width/2);
  }
  for(const c of env.s.components)for(const p of c.terminals){
    if(p.net==='GND')continue;
    for(const l of [1,2])if(p.layer!==l)add(l,p.x,p.y,p.x,p.y,Math.max(p.shape[1],p.shape[2])/2+gap+d.width/2);
  }
  return all;
}
// The measured score and the estimate use the same units. Never award
// credit for a higher percentage achieved merely by extending a trace.
export function referenceCost(row){
  const metrics=row.signals;
  return round(row.totalMm+6*row.vias+row.targets.reduce((sum,n)=>{
    const t=metrics[n];
    return sum+4*t.uncovered+8*t.gap;
  },0));
}
export function referenceChecks(a,b){
  const reasons=[];
  if(b.vias>a.vias||b.totalMm>a.totalMm*1.05)reasons.push('budget');
  let saved=0;
  for(const n of a.targets){
    const p=a.signals[n],q=b.signals[n];
    if(!q||!p||![q.percent,q.uncovered,q.gap,p.percent,p.uncovered,p.gap].every(Number.isFinite)){
      reasons.push('contact');continue;
    }
    if(q.gap>p.gap+.00001||q.percent<p.percent-.01||q.uncovered>p.uncovered+.01)reasons.push('shadow/'+n);
    saved+=p.uncovered-q.uncovered;
  }
  for(const [n,t]of Object.entries(a.gaps)){
    if(!(b.gaps[n]<=t+.00001))reasons.push('gap/'+n);
  }
  if(!(saved>.1))reasons.push('no-gain');
  if(!(referenceCost(b)<referenceCost(a)-.1))reasons.push('cost');
  return reasons;
}

export function contactWitness(plan,components,nets,contacts){
  const pads=components.flatMap(c=>c.pins.filter(p=>nets.includes(p.net)).map(p=>({...p,pin:c.designator+'.'+p.number})));
  const pins=nets.flatMap(n=>plan.nodes[n]);
  need(contacts&&pins.length===pads.length&&new Set(pads.map(p=>p.pin)).size===pins.length&&
    contacts.length===pads.filter(p=>p.layer===12).length,'ADVICE_CONTACT');
  return pads.map(p=>{
    need(plan.nodes[p.net].includes(p.pin),'ADVICE_CONTACT');
    if([1,2].includes(p.layer)&&!p.hole)return {net:p.net,pin:p.pin,layers:[p.layer],kind:'surface'};
    const hits=contacts.filter(x=>x.pin===p.pin&&x.net===p.net);
    need(p.layer===12&&p.metallization&&p.hole?.[0]==='ROUND'&&p.hole[1]>0&&hits.length===1&&
      Math.hypot(p.x*.0254-hits[0].drill[0],p.y*.0254-hits[0].drill[1])<.004&&
      hits[0].layers.length&&hits[0].layers.every(l=>l===1||l===2)&&
      new Set(hits[0].layers).size===hits[0].layers.length,'ADVICE_CONTACT');
    return {...hits[0],kind:'plated'};
  }).sort((a,b)=>a.pin.localeCompare(b.pin));
}

export function referenceSolution(env,routes){
  const {s,req,old,selected}=env;
  const original=old.candidate.routes;
  const fixed=[],changed=[],nets=new Set();
  need(routes.length===original.length,'ADVICE_SCOPE');
  for(const [i,t]of routes.entries()){
    const x=original[i];
    if(boardDigest(t)===boardDigest(x)){fixed.push(t);continue;}
    const d=req.routing.demands.find(q=>q.id===x.demandId);
    need(t.demandId===x.demandId&&d&&selected.loop.targets.includes(d.net),'ADVICE_SCOPE');
    nets.add(d.net);changed.push(d.id);
  }
  if(!changed.length)return null;
  const hash=boardDigest(routes);
  const candidate={...old.candidate,id:'reference-'+hash.slice(0,18),routes,metrics:metrics(routes)};
  if(!routeWitness(s,req,candidate))return null;
  const copper=inspectJointCopper(s,routes);
  if(copper.status!=='matched'||copper.connectedNets!==old.copper.connectedNets||
     copper.holes.length>old.copper.holes.length||copper.lengthMil>old.copper.lengthMil*1.05)return null;
  const summary={hash,protectedHash:boardDigest(fixed),fixed:fixed.length,changed,nets:[...nets].sort(),
    totalMm:round(copper.lengthMil*.0254),vias:copper.holes.length,marginMil:copper.minimumForeignCopperMarginMil};
  return {identity:hash,candidate,copper,summary,...(old.adjustedDemands?{adjustedDemands:req.routing.demands}:{})};
}

function shape(c,targets){
  const gaps=Object.fromEntries(Object.entries(c.shadow).map(([k,v])=>[k,v.gap]));
  return {totalMm:round(c.copper.lengthMil*.0254),vias:c.copper.holes.length,targets,gaps,signals:c.shadow};
}
function direction(route,reverse){
  if(!route||!reverse)return route;
  for(const seg of route.routes.reverse())seg.points.reverse();
  for(const v of route.vias?.reverse()??[])[v.fromLayer,v.toLayer]=[v.toLayer,v.fromLayer];
  return route;
}

// Move a 45-degree breakout along the Manhattan remainder. Keep the
// exact endpoints and octilinear minimum length, even at the final tick.
export function* slideExit(route){
  if(route.routes.length!==1||route.vias?.length)return;
  const leg=route.routes[0],a=leg.points[0],b=leg.points.at(-1);
  const dx=b[0]-a[0],dy=b[1]-a[1],mx=Math.abs(dx),my=Math.abs(dy);
  const diag=Math.min(mx,my),rest=Math.abs(mx-my);
  if(diag<2||rest<20)return;
  for(let i=1;i<20;i++){
    const start=round(Math.round(rest*i/2)/10);
    const pt=[a[0]+(mx>my?Math.sign(dx)*start:0),a[1]+(my>mx?Math.sign(dy)*start:0)];
    const end=[pt[0]+Math.sign(dx)*diag,pt[1]+Math.sign(dy)*diag];
    yield {...route,routes:[{...leg,points:[a,pt,end,b]}]};
  }
}

// First route clocks/data with common interruptions as a bundle, then
// revisit remaining breakouts and local pull-up taps on the updated plane.
export async function searchReference(env,prove,preflight,log){
  const {old,req,s,selected,readback,pick}=env;
  const {board,routes:src}=old.candidate;
  const pads=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
  const {targets}=selected.loop;
  const ds=req.routing.demands.filter(t=>targets.includes(t.net));
  const out={attempts:0,states:0,limited:false,windows:[],options:[]};
  const base={...old,routes:src};
  await shadows(env,[base]);
  if(!base.shadow)return out;
  const original=shape(base,targets);
  const gaps=targets.filter(n=>base.shadow[n].gap>3);
  const ref=env.base.before.reference.returnPaths.flatMap(q=>q.path.legs.flatMap(({layer,points})=>
    points.slice(1).map(([u,v],i)=>({layer,x:points[i][0],y:points[i][1],u,v,net:'',r:14,penalty:1.5}))));
  let best=base;
  const seen=new Set([boardDigest(src)]),history=[];
  const score=r=>targets.reduce((sum,k)=>{
    const x=r.shadow[k];
    return sum+x.uncovered+2*x.gap+Math.max(0,75-x.percent)*.12+(x.percent<75?1:0);
  },0);
  const probe=(pool,routes)=>{
    const key=boardDigest(routes);
    if(seen.has(key))return;
    seen.add(key);
    const c=referenceSolution(env,routes);
    if(!c||c.summary.marginMil+1e-6<old.copper.minimumForeignCopperMarginMil)return;
    if(routes.some(t=>t.routes.reduce((n,l)=>n+l.points.length-1,0)>31))return;
    const result=preflight(s,pick,req,readback,c);
    if(!result.blocked)pool.push({...c,routes});
  };
  const choose=async(pool,stage)=>{
    const before=score(best);
    // Limit CAM work and preserve the order used for replay.
    if(pool.length>48){out.limited=true;pool.length=48;}
    await Promise.all([0,1].map(i=>shadows(env,pool.filter((_,j)=>j%2===i))));
    const ok=pool.filter(r=>r.shadow&&!referenceChecks(original,shape(r,targets)).length);
    ok.sort((a,b)=>score(a)-score(b)||a.summary.totalMm-b.summary.totalMm);
    if(ok.length&&score(ok[0])<before-.001){
      best=ok[0];
      history.push(best);
    }
    out.windows.push({stage,examined:pool.length,guarded:ok.length,before:round(before),after:round(score(best)),
      remaining:targets.filter(n=>best.shadow[n].gap>3||best.shadow[n].percent<75),hash:best.identity});
    log('reference',stage,pool.length,ok.length,round(score(best)));
  };
  const reroute=(d,other,pitch,reverse,strategy,bottom)=>{
    const pad=t=>bottom&&t.layer===12?{...t,accessLayer:2}:t;
    const a=pad(pads.get(d.from)),b=pad(pads.get(d.to));
    const r=searchGrid(board,d,reverse?b:a,reverse?a:b,other,req.routing,d.maxVias,65000,pitch,{guided:true,...strategy});
    out.attempts++;out.states+=r.states;
    return direction(r.route,reverse);
  };
  const bundle=ds.filter(t=>(gaps.length>=2?gaps:targets).includes(t.net));
  if(bundle.length>1&&bundle.length<=8){
    const pool=[];
    for(const order of [bundle,bundle.slice().reverse()])for(const pitch of [10,8,6,5,4])
      for(const back of [false,true])for(const reverse of [false,true]){
        const other=src.filter(t=>!bundle.some(d=>d.id===t.demandId));
        for(const d of order){
          const r=reroute(d,other,pitch,reverse,{weight:1.07,viaCost:back?160:105,guides:guides(env,other,d,back?8:1.5)},back);
          if(!r)break;
          other.push(r);
        }
        if(other.length===src.length)probe(pool,src.map(t=>other.find(q=>q.demandId===t.demandId)));
      }
    await choose(pool,'bundle');
  }
  const pending=n=>best.shadow[n].percent<75||best.shadow[n].gap>3;
  const tap=d=>pads.get(d.from).layer!==12&&pads.get(d.to).layer!==12;
  const replace=(d,r)=>best.routes.map(t=>t.demandId===d.id?r:t);
  // Resolve short SMD taps before the long through-hole branches.
  const order=ds.slice().sort((a,b)=>Number(tap(b))-Number(tap(a))||
    Number(gaps.includes(a.net))-Number(gaps.includes(b.net))||a.id.localeCompare(b.id));
  const ordinary=async d=>{
    const pool=[],other=best.routes.filter(t=>t.demandId!==d.id);
    for(const pitch of [10,8,6,5,4])for(const reverse of [false,true])for(const penalty of [0,3,9]){
      const r=reroute(d,other,pitch,reverse,{weight:1.08,viaCost:110,
        ...(penalty?{guides:guides(env,other,d,penalty)}:{})});
      if(r)probe(pool,replace(d,r));
    }
    await choose(pool,'branch/'+d.id);
  };
  for(const d of order)if(pending(d.net)&&(tap(d)||gaps.includes(d.net)||targets.length<3||
      best.shadow[d.net].gap>2||best.shadow[d.net].percent<70))await ordinary(d);
  const vias=d=>best.routes.find(t=>t.demandId===d.id).vias?.length??0;
  for(const d of order.filter(t=>!tap(t)).sort((a,b)=>vias(b)-vias(a))){
    if(!pending(d.net))continue;
    const prior=best.routes.find(t=>t.demandId===d.id);
    const pool=[],other=best.routes.filter(t=>t!==prior);
    for(const target of slideExit(prior))probe(pool,replace(d,target));
    if(prior.vias?.length||!pool.length){
      for(const pitch of [10,8,6,11,5,4])for(const reverse of [false,true])for(const radius of [1.15,.85]){
        const r=reroute(d,other,pitch,reverse,{weight:1.18,viaCost:80,
          guides:[...guides(env,other,d,1.4).map(o=>({...o,r:o.r*radius})),...ref]});
        if(r)probe(pool,replace(d,r));
      }
    }
    await choose(pool,'exit/'+d.id);
  }
  for(const d of order.filter(tap)){
    if(!pending(d.net))continue;
    const pool=[],other=best.routes.filter(t=>t.demandId!==d.id);
    for(const pitch of [5,4,3,2.5,2,3.5,4.5])for(const reverse of [true,false]){
      const r=reroute(d,other,pitch,reverse,{weight:1.18,viaCost:40,
        guides:[...guides(env,other,d,1.4).map(o=>({...o,r:o.r*1.15})),...ref]});
      if(r)probe(pool,replace(d,r));
    }
    await choose(pool,'tap/'+d.id);
  }
  for(const r of history.reverse().slice(0,5)){
    const edit={signals:r.routes.filter(t=>r.summary.changed.includes(t.demandId))};
    const verified=await prove(env,edit);
    if(verified)out.options.push({...edit,summary:r.summary,check:verified.check,blocked:null});
  }
  return out;
}
