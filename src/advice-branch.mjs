// Change one edge of a measured tree. A replacement is allowed only if its
// endpoints are independently derived from the netlist, and removing the
// old edge preserves all named local connections and all net partitions.
import {boardDigest} from './board-snapshot.mjs';
import {demandCoverage,metrics,routeWitness} from './route-feedback.mjs';
import {inspectJointCopper} from './joint-copper.mjs';
import {searchGrid} from './joint-grid.mjs';
import {need,same} from './confirmation-record.mjs';
import {solveOffline} from './board-solve.mjs';
import {controlLoop} from './advice-return.mjs';

const round=n=>+n.toFixed(5);
const pair=(a,b)=>a.length===2&&b.length===2&&a.every(p=>b.includes(p));
const mm=r=>round(metrics([r]).routeLength*.0254);
export function powerLoop(plan,profile){
  const {feed,bypass,gate}=profile.sections;
  if(gate?.length){
    const loop=controlLoop(plan,gate[0]);
    return loop?{...loop,objective:'power',returns:[...loop.returns,feed[1]]}:null;
  }
  if(feed?.length!==2||bypass?.length!==2)return null;
  const end=bypass[1][0],start=feed[1][1];
  if(![start,end].every(p=>plan.nodes.GND.includes(p))||![...feed[0],...bypass[0]].every(p=>plan.nodes.VDD.includes(p)))return null;
  return {drive:feed[0],local:bypass[0],gateNet:'VDD',objective:'power',returns:[[start,end],feed[1]]};
}
export function powerTargets(plan,profile,loop){
  if(!loop)return [];
  const candidates=[...profile.sections.feed,loop.returns[0]];
  return candidates.map(([a,b])=>{
    const net=['VDD','GND'].find(n=>plan.nodes[n]?.includes(a)&&plan.nodes[n].includes(b));
    need(net&&a!==b,'ADVICE_ENDPOINTS');
    return {net,from:a,to:b};
  });
}
function mutable(d,env){
  if(!/^net-\d+$/.test(d.id))return false;
  const ends=[d.from,d.to];
  const pin=p=>p.uniqueId+'.'+p.pin;
  if(env.pick.layout.distanceConstraints.some(c=>pair([pin(c.from),pin(c.to)],ends)))return false;
  return !['entry','gateLocal','gateOff','reset','ldoIn','ldoOut','bypass'].some(k=>
    env.input.profile.sections[k]?.some(ab=>pair(ab,ends)));
}
export function branchRequest(env,id,t){
  const {s,req}=env;
  const d=req.routing.demands.find(r=>r.id===id);
  if(!d||d.net!==t.net||!mutable(d,env))return null;
  const replacement={...d,from:t.from,to:t.to};
  const demands=req.routing.demands.map(x=>x===d?replacement:x);
  if(demandCoverage(s,demands).status!=='complete')return null;
  return {...req,routing:{...req.routing,demands}};
}
export function constructBranch(env,edit){
  const {s,old,selected}=env,{target:r,edge,requestHash}=edit;
  need(selected.edges.some(t=>same(t,edge))&&/^[a-f0-9]{64}$/.test(requestHash),'ADVICE_SCOPE');
  const request=branchRequest(env,r.demandId,edge);
  need(request,'ADVICE_ENDPOINTS');
  const original=old.candidate.routes,prior=original.find(q=>q.demandId===r.demandId);
  const routes=original.map(q=>q===prior?r:q);
  const hash=boardDigest(routes);
  const candidate={...old.candidate,id:'edge-'+hash.slice(0,18),requestHash,routes,metrics:metrics(routes)};
  need(prior&&routeWitness(s,request,candidate),'ADVICE_ENDPOINTS');
  const copper=inspectJointCopper(s,routes);
  if(copper.status!=='matched'||copper.connectedNets!==old.copper.connectedNets)return null;
  const fixed=original.filter(t=>t!==prior);
  const oldDemand=env.req.routing.demands.find(o=>o.id===r.demandId);
  const summary={hash,protectedHash:boardDigest(fixed),fixed:fixed.length,net:edge.net,supply:[edge.from,edge.to],
    replaced:[oldDemand.from,oldDemand.to],previousMm:mm(prior),targetMm:mm(r),totalMm:round(copper.lengthMil*.0254),
    vias:copper.holes.length,marginMil:copper.minimumForeignCopperMarginMil};
  return {identity:hash,candidate,copper,summary,adjustedDemands:request.routing.demands};
}
export function effectiveRequest(req,r){
  if(!r.adjustedDemands)return req;
  const next=r.adjustedDemands;
  need(next.length===req.routing.demands.length&&next.every((v,i)=>{
    const d=req.routing.demands[i];return same(v,{...d,from:v.from,to:v.to});
  }),'ADVICE_CHANGED');
  return {...req,routing:{...req.routing,demands:next}};
}

export async function searchBranches(env,prove,preflight,log){
  const {old,req,s,pick,readback}=env;
  const out={options:[],windows:[],attempts:0,states:0,limited:false};
  const {board,routes}=old.candidate;
  const pads=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
  for(const edge of env.selected.edges){
    const windows=routes.map(r=>({r,q:branchRequest(env,r.demandId,edge)})).filter(v=>v.q)
      .sort((a,b)=>mm(b.r)-mm(a.r));
    // Replacing a long cross-board link before a short local one also
    // frees its existing vias. Try the next cut when this cannot route.
    const options=[];
    for(const {r:q,q:request}of windows.slice(0,2)){
      const rest=routes.filter(t=>t!==q);
      const d=request.routing.demands.find(t=>t.id===q.demandId);
      const a=pads.get(edge.from),b=pads.get(edge.to);
      const row={edge,old:q.demandId,accepted:0,hits:0};
      out.windows.push(row);
      const seen=new Set();let requestHash;
      for(const pitch of [10,8,6,5,4,3])for(const reverse of [false,true]){
        const result=searchGrid(board,d,reverse?b:a,reverse?a:b,rest,req.routing,d.maxVias,80000,pitch,{guided:true,weight:1.08});
        out.attempts++;out.states+=result.states;
        const target=result.route;
        if(!target)continue;
        if(reverse){
          for(const l of target.routes.reverse())l.points.reverse();
          for(const v of target.vias?.reverse()??[])[v.fromLayer,v.toLayer]=[v.toLayer,v.fromLayer];
        }
        const key=boardDigest(target);
        if(seen.has(key)||same(target,q))continue;
        seen.add(key);row.hits++;
        requestHash??=(await solveOffline(s,request,env.engine)).report.requestHash;
        const edit={target,edge,requestHash,pitch,reverse};
        const r=await prove(env,edit);
        if(!r||r.copper.holes.length>old.copper.holes.length+2)continue;
        const check=preflight(s,pick,request,readback,r);
        if(check.blocked)continue;
        options.push({...edit,summary:r.summary,check:r.check,blocked:null});
        row.accepted++;
      }
      if(row.accepted)break;
    }
    options.sort((a,b)=>a.summary.vias-b.summary.vias||a.summary.totalMm-b.summary.totalMm);
    out.limited||=options.length>4;
    out.options.push(...options.slice(0,4));
  }
  log('branch-search',out.attempts,out.options.length);
  return out;
}
