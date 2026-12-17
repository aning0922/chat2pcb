// Only newly generated, disposable paths participate in local rip-up.
// The resulting copper still needs the independent whole-board geometry pass.
import {boardDigest} from './board-snapshot.mjs';
import {searchGrid} from './joint-grid.mjs';

const critical=d=>/^(supply|return)-/.test(d.id);
function reversePath(route){
  for(const line of route.routes.reverse())line.points.reverse();
  for(const via of route.vias?.reverse()??[])[via.fromLayer,via.toLayer]=[via.toLayer,via.fromLayer];
}

export function routeCongestion(board,request,order=request.routing.demands,
  {remaining=request.routing.maxStates,signal,priorityIds=[],spurs=[],guided=false}={}){
  signal?.throwIfAborted();
  if(board.copper&&Object.values(board.copper).some(v=>!Array.isArray(v)||v.length))
    throw Error('CONGESTION_EMPTY_BOARD_REQUIRED');
  const byId=new Map(order.map(d=>[d.id,d]));
  if(!order.length||byId.size!==order.length||byId.size!==request.routing.demands.length||
     new Set(request.routing.demands.map(d=>d.id)).size!==order.length||
     request.routing.demands.some(d=>!byId.has(d.id)||boardDigest(d)!==boardDigest(byId.get(d.id))))throw Error('CONGESTION_COVERAGE');
  const pins=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
  const budget=Math.min(remaining,request.routing.maxStates,request.maxStates-1);
  if(!Number.isSafeInteger(budget)||budget<0)throw Error('CONGESTION_BUDGET');
  for(const d of order)if(!d.net||pins.get(d.from)?.net!==d.net||pins.get(d.to)?.net!==d.net)
    throw Error('CONGESTION_TERMINALS');
  const trace=[],repairs=[];
  // Treat unconnected exits as a cost, never as hard obstacles. Distances
  // scale with the trace and clearance rules, not the board or pin names.
  const width=board.rules.width??Math.min(...order.map(d=>d.width)),stub=3*width+2*board.rules.clearance;
  const exits=p=>{
    const [x,y]=p.center;
    const near=[...pins.values()].filter(q=>q!==p&&q.layer===p.layer&&q.net!==p.net&&
      Math.hypot(x-q.center[0],y-q.center[1])<3*width);
    return near.length;
  };
  const load=new Map([...pins].map(([id,p])=>[id,exits(p)]));
  const priority=d=>critical(d)?-100:-Math.max(load.get(d.from),load.get(d.to));
  const keyPins=[...new Set(order.filter(critical).flatMap(d=>[pins.get(d.from),pins.get(d.to)]))];
  const trapped=p=>keyPins.filter(q=>p!==q&&p.layer===q.layer&&
    Math.hypot(p.center[0]-q.center[0],p.center[1]-q.center[1])<3*width).length>=2;
  const rank=d=>priorityIds.includes(d.id)?-105:trapped(pins.get(d.from))||trapped(pins.get(d.to))?-110:priority(d);
  const todo=order.slice().sort((a,b)=>rank(a)-rank(b));
  const guides=[];
  for(const c of board.components){
    const row=c.pads.filter(p=>p.layer!==12&&p.net);
    if(!row.length)continue;
    const xs=row.map(p=>p.center[0]),ys=row.map(p=>p.center[1]);
    const cx=(Math.max(...xs)+Math.min(...xs))/2,cy=(Math.max(...ys)+Math.min(...ys))/2;
    for(const p of row){
      const id=c.ref+'.'+p.padNumber;
      const [x,y]=p.center;
      if(!load.get(id))continue;
      const [w,h]=Math.abs((p.rotation??0)%180)>1e-6?[p.height,p.width]:[p.width,p.height];
      const dx=w>h?Math.sign(x-cx):0,dy=h>w?Math.sign(y-cy):0;
      if(!dx&&!dy)continue;
      guides.push({id,net:p.net,layer:p.layer,x,y,u:x+dx*stub,v:y+dy*stub,r:width+board.rules.clearance,penalty:4});
    }
  }
  const obstacles=spurs.map(s=>({demandId:'access/'+s.id,routes:[s]}));
  let states=0;
  let guideNow=false;
  const attempt=(d,kept,limit,step=request.routing.step)=>{
    const a=pins.get(d.from),b=pins.get(d.to);
    const first=load.get(d.to)>load.get(d.from)||a.layer===12&&b.layer!==12;
    const hits=new Map();
    const busy=new Set(kept.flatMap(c=>{const path=byId.get(c.demandId);return [path.from,path.to];}));
    const reserve=guides.filter(g=>!busy.has(g.id));
    const end=Math.min(states+limit,budget);
    for(const reverse of [first,!first]){
      if(states>=end)break;
      signal?.throwIfAborted();
      const cap=Math.min(2,d.maxVias);
      const available=reverse===first?Math.ceil((end-states)*.65):end-states;
      const run=searchGrid(board,d,reverse?b:a,reverse?a:b,obstacles.length?[...obstacles,...kept]:kept,request.routing,cap,available,step,{guides:reserve,viaCost:35,weight:2,guided:guideNow||guided&&kept.length>=todo.length-failed.length});
      states+=run.states;
      trace.push({id:d.id,net:d.net,states:run.states,reason:run.reason??'found',reverse,blockers:run.blockers});
      if(run.route){
        if(reverse)reversePath(run.route);
        return {route:run.route};
      }
      for(const [id,n]of run.blockers??[])hits.set(id,(hits.get(id)??0)+n);
    }
    return {hits};
  };
  const chosen=[];
  const failed=[];
  for(const [i,d] of todo.entries()){
    const allowance=Math.min(5500,Math.ceil((budget-states)/(todo.length-i)*.8));
    const r=attempt(d,chosen,critical(d)?Math.max(allowance,14000):allowance);
    if(r.route)chosen.push(r.route);
    else failed.push({d,hits:r.hits});
  }
  const initial=chosen.length;
  const pending=failed.slice();
  // Revisit skipped edges without deleting other nets. Only displace paths
  // implicated by the search frontier, never the declared supply/return.
  // A transaction commits iff all removed paths AND the missing path fit.
  for(let round=0;round<3&&pending.length&&states<budget;round++){
    const items=pending.splice(0);
    for(const item of items){
      const {d,hits}=item;
      const step=round===0?request.routing.step:Math.min(30,Math.max(2,request.routing.step*(round===1?.75:1.25)));
      const live=new Set(chosen.map(c=>c.demandId));
      const blocked=[...hits.keys()].filter(id=>live.has(id)&&!critical(byId.get(id))&&byId.get(id).net!==d.net);
      const groups=[[],...blocked.slice(0,2).map(id=>[id]),blocked.slice(0,2),blocked.slice(0,3)];
      const seen=new Set();
      let solved=false;
      for(const group of groups){
        if(seen.has(group.join('/'))||states>=budget)continue;
        seen.add(group.join('/'));
        const keep=chosen.filter(r=>!group.includes(r.demandId));
        const start=states;
        const repair={round,step,id:d.id,removed:group,retained:keep.length,ok:false,
          before:boardDigest(chosen),retainedDigest:boardDigest(keep)};
        repairs.push(repair);
        for(const lead of [d,...group.map(id=>byId.get(id))]){
          const result=attempt(lead,keep,3000,step);
          if(!result.route){repair.blocked=lead.id;break;}
          keep.push(result.route);
        }
        repair.states=states-start;
        if(keep.length===chosen.length+1){
          chosen.splice(0,chosen.length,...keep);
          solved=true;repair.ok=true;
        }
        repair.after=boardDigest(chosen);
        if(!repair.ok&&repair.before!==repair.after)throw Error('CONGESTION_ROLLBACK');
        if(solved)break;
      }
      if(!solved)pending.push(item);
    }
  }
  const changes=[];
  if(guided&&pending.length<=10){
    // Cut the original tree at this missing edge. A replacement is legal
    // only if both new endpoints already reach the original endpoints
    // through actual accepted same-net paths. Never retarget a named loop.
    guideNow=true;
    for(const item of pending.slice()){
      const {d}=item;
      if(critical(d)||states>=budget)continue;
      const reach=id=>{
        const set=new Set([id]);
        let size;
        do{
          size=set.size;
          for(const c of chosen){
            const q=byId.get(c.demandId);
            if(q.net===d.net&&(set.has(q.from)||set.has(q.to))){set.add(q.from);set.add(q.to);}
          }
        }while(size!==set.size);
        return [...set];
      };
      const left=reach(d.from),right=reach(d.to);
      if(left.includes(d.to))continue;
      const choices=left.flatMap(from=>right.flatMap(to=>{
        if(from===d.from&&to===d.to)return [];
        const a=pins.get(from).center,b=pins.get(to).center;
        return [{from,to,cost:Math.hypot(a[0]-b[0],a[1]-b[1])}];
      })).sort((a,b)=>a.cost-b.cost);
      for(const {from,to} of choices.slice(0,8)){
        const edge={...d,from,to};
        let ok=false;
        for(const scale of [1,.75,.5,1.2]){
          if(states>=budget)break;
          const result=attempt(edge,chosen,6500,Math.min(30,Math.max(2,scale*request.routing.step)));
          if(!result.route)continue;
          chosen.push(result.route);
          changes.push({id:d.id,net:d.net,from,to,before:[d.from,d.to]});
          byId.set(d.id,edge);
          pending.splice(pending.indexOf(item),1);
          ok=true;
          break;
        }
        if(ok)break;
      }
    }
  }
  const missing=pending.map(p=>p.d.id);
  return {status:missing.length?'incomplete':'found',failed:missing[0],initial,missing,states,
    ...(changes.length?{changes}:{}),
    order:todo.map(d=>d.id),routes:chosen,repairs,trace};
}

// Try fewer layer changes on each routed demand. Preserve all other copper
// including access spurs. Work on a separate proposal. The caller independently
// checks the complete, split copper graph before including it in the ranking.
const length=path=>path.routes.reduce((sum,r)=>sum+r.points.slice(1).reduce((total,[x,y],i)=>
  total+Math.hypot(x-r.points[i][0],y-r.points[i][1]),0),0);

export function trimVias(board,request,solution,{spurs=[],signal,remaining=request.routing.maxStates,share=true,preserveCritical=false}={}){
  signal?.throwIfAborted();
  if(solution.status!=='found'||board.tracks?.length||board.vias?.length||
    board.copper&&Object.values(board.copper).some(v=>!Array.isArray(v)||v.length))
    throw Error('VIA_TRIM_REQUIRES_DETACHED_SOLUTION');
  const ds=new Map(request.routing.demands.map(d=>[d.id,d]));
  const paths=solution.routes.slice();
  if(paths.length!==ds.size||ds.size!==request.routing.demands.length||
    new Set(paths.map(p=>p.demandId)).size!==ds.size||paths.some(p=>!ds.has(p.demandId)))
    throw Error('VIA_TRIM_COVERAGE');
  const pins=new Map(board.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.padNumber,p])));
  const access=spurs.map(s=>({demandId:'access/'+s.id,routes:[s]}));
  const fixedNets=new Set(request.routing.demands.filter(critical).map(d=>d.net));
  const order=paths.filter(p=>p.vias?.length&&(!preserveCritical||!fixedNets.has(ds.get(p.demandId).net))).sort((a,b)=>b.vias.length-a.vias.length||length(a)-length(b));
  const steps=[...new Set([1,.75,1.25].map(f=>Math.max(2,Math.min(30,request.routing.step*f))))];
  const budget=Math.min(request.maxStates-1,request.routing.maxStates,remaining);
  if(!Number.isSafeInteger(budget)||budget<0)throw Error('VIA_TRIM_BUDGET');
  const changes=[],trace=[];
  let states=0;
  for(const [idx,original] of order.entries()){
    signal?.throwIfAborted();
    if(states>=budget)break;
    const d=ds.get(original.demandId),a=pins.get(d.from),b=pins.get(d.to);
    if(!a||!b||a.net!==d.net||b.net!==d.net)throw Error('VIA_TRIM_TERMINAL');
    const min=a.layer!==12&&b.layer!==12&&a.layer!==b.layer?1:0;
    if(original.vias.length<=min)continue;
    const kept=access.concat(paths.filter(r=>r!==original));
    const oldLen=length(original);
    const end=states+Math.ceil((budget-states)/(order.length-idx));
    let best;
    for(let cap=min;cap<original.vias.length&&!best;cap++){
      for(const step of steps)for(const reverse of [false,true]){
        if(states>=end)break;
        const run=searchGrid(board,d,reverse?b:a,reverse?a:b,kept,request.routing,cap,
          Math.min(2300,end-states),step,{weight:1.35,viaCost:125});
        states+=run.states;
        trace.push({id:d.id,step,cap,reverse,states:run.states,reason:run.reason??'found'});
        if(!run.route)continue;
        if(reverse)reversePath(run.route);
        const newLen=length(run.route);
        if(newLen>oldLen+(critical(d)?0:Math.min(oldLen*.12,40))+1e-6)continue;
        if(!best||newLen<best.distance)best={path:run.route,distance:newLen};
      }
    }
    if(!best)continue;
    const after=best.path;
    paths[paths.indexOf(original)]=after;
    changes.push({id:d.id,from:d.from,to:d.to,net:d.net,oldVias:original.vias.length,newVias:after.vias?.length??0,
      oldMM:oldLen*.0254,newMM:best.distance*.0254});
  }
  // Two opposite-face branches with a common pad can sometimes share
  // an existing via. Keep both complete pad-to-pad paths in the witness.
  // No cross-net, cross-width, chained, or critical-loop sharing.
  const protectedIds=new Set();
  if(share&&!preserveCritical)for(const current of paths.slice()){
    signal?.throwIfAborted();
    if(states>=budget)break;
    const d=ds.get(current.demandId);
    if(current.vias?.length!==1||critical(d)||protectedIds.has(d.id))continue;
    const kept=access.concat(paths.filter(p=>p!==current));
    let best;
    for(const carrier of paths){
      const other=ds.get(carrier.demandId);
      if(other===d||other.net!==d.net||other.width!==d.width||carrier.vias?.length!==1||
         protectedIds.has(other.id)||critical(other))continue;
      const hub=[d.from,d.to].find(id=>id===other.from||id===other.to);
      if(!hub||pins.get(hub).layer===12)continue;
      const opposite=hub===d.from?d.to:d.from;
      const start=pins.get(opposite);
      if(start.layer===12||start.layer===pins.get(hub).layer)continue;
      const via=carrier.vias[0],target={center:via.at,layer:start.layer};
      const shared=carrier.routes[other.to===hub?1:0];
      if(!shared||shared.layer!==pins.get(hub).layer||!d.layers.includes(shared.layer))continue;
      const points=shared.points.slice();
      if(other.from===hub)points.reverse();
      if(points[0].some((v,i)=>Math.abs(v-via.at[i])>1e-6))continue;
      for(const step of steps){
        if(states>=budget)break;
        const run=searchGrid(board,d,start,target,kept,request.routing,0,Math.min(1900,budget-states),step,
          {weight:1.3});
        states+=run.states;
        trace.push({id:d.id,step,carrier:other.id,states:run.states,reason:run.reason??'found'});
        if(!run.route)continue;
        const extra=length(run.route);
        const path={demandId:d.id,routes:[run.route.routes[0],{...shared,points,id:d.id+'/shared-tail'}],
          vias:[{...via,fromLayer:start.layer,toLayer:shared.layer,reusedFrom:other.id}]};
        if(hub===d.from)reversePath(path);
        const old=length(current);
        if(extra>old+1e-5||length(path)>old*1.25+1e-5||best&&extra>=best.extra)continue;
        best={path,extra,carrier:other.id,hub};
      }
    }
    if(!best)continue;
    paths[paths.indexOf(current)]=best.path;
    protectedIds.add(d.id);
    protectedIds.add(best.carrier);
    changes.push({id:d.id,from:d.from,to:d.to,net:d.net,oldVias:1,newVias:0,reusedFrom:best.carrier,
      hub:best.hub,at:best.path.vias[0].at,oldMM:length(current)*.0254,newMM:length(best.path)*.0254});
  }
  return {status:'found',routes:paths,changes,trace,states};
}
