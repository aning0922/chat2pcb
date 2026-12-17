// All geometry in this module is in mils. It is a detached, non-writable
// experiment. No source fingerprints or work journals are generated for EDA.
import {placementContext,initialPlacement,qualifyPlacement} from './placement.mjs';
import {boardDigest,relocatedPad} from './board-snapshot.mjs';
import {completeDemands,demandCoverage} from './route-feedback.mjs';
import {routeCongestion,trimVias} from './congestion.mjs';
import {routeSequential} from './joint-grid.mjs';
import {measureLoops} from './loop-length.mjs';
import {sharedTrunks} from './inspect-local.mjs';
import {splitTraces} from './joint-copper.mjs';

const MM=.0254;
const snap=x=>Math.round(x*1e5)/1e5+0; // Normalize negative zero after a rotation.
const distance=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y);
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function box(points){
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  return {minX:Math.min(...xs),minY:Math.min(...ys),maxX:Math.max(...xs),maxY:Math.max(...ys)};
}
function dims(t){
  const angle=t.rotation*Math.PI/180,a=Math.abs(Math.cos(angle)),b=Math.abs(Math.sin(angle));
  return [t.width*a+t.height*b,t.width*b+t.height*a];
}
const padBox=ts=>box(ts.flatMap(t=>{
  const [w,h]=dims(t);
  return [{x:t.x-w/2,y:t.y-h/2},{x:t.x+w/2,y:t.y+h/2}];
}));

// Discard every free pose, including its absolute angle, before placement.
// Re-orient its measured local land pattern about the component origin.
export function benchmarkFrame(data,options,reset){
  const locks=new Set([...data.forced,...options.locked]);
  const ids=new Set(),refs=new Set(data.components.map(c=>c.ref));
  need(refs.size===data.components.length&&[...locks,...options.primary].every(r=>refs.has(r)),'BENCH_REF');
  const components=data.components.map(c=>{
    const locked=locks.has(c.ref);
    const shift=reset&&options.mechanicalTrial?.ref===c.ref?options.mechanicalTrial:null;
    if(shift)need(locked&&options.locked.includes(c.ref)&&!data.forced.includes(c.ref)&&
      !data.identity.standalone?.includes(c.ref)&&shift.before[0]===c.x&&shift.before[1]===c.y,
      'MECHANICAL_ANCHOR_MISMATCH');
    const pose=reset&&!locked?{x:0,y:0,rotation:0,layer:c.layer}:
      {x:shift?.after[0]??c.x,y:shift?.after[1]??c.y,rotation:c.rotation,layer:c.layer};
    const transform=t=>{
      const p=relocatedPad(t,c,pose);
      return {...p,x:snap(p.x),y:snap(p.y),rotation:snap(p.rotation)%360};
    };
    const terminals=c.pads.map(t=>{
      const padId=c.ref+'.'+t.number;
      need(!ids.has(padId),'AMBIGUOUS_TERMINAL');ids.add(padId);
      need(t.width>0&&t.height>0&&t.width<3000&&t.height<3000,'BENCH_PAD_DIMENSIONS');
      return {...t,...transform(t),padId};
    }).sort((a,b)=>a.number.localeCompare(b.number,'en'));
    let bbox=padBox(terminals);
    if(c.bounds){
      const b=c.bounds;
      const corners=[b.minX,b.maxX].flatMap(x=>[b.minY,b.maxY].map(y=>transform({x,y,rotation:0,layer:c.layer})));
      bbox=box([...corners,{x:bbox.minX,y:bbox.minY},{x:bbox.maxX,y:bbox.maxY}]);
    }
    return {...pose,locked,key:c.ref,ref:c.ref,instanceId:c.ref,footprint:{name:''},bbox,terminals};
  });
  const nets=[...new Set(components.flatMap(c=>c.terminals.map(t=>t.net).filter(Boolean)))].sort();
  for(const group of options.groups??[]){
    need(new Set(group).size===group.length&&group.length>1&&group.every(key=>refs.has(key)&&!locks.has(key)),'BENCH_MOVE_GROUP');
  }
  for(const net of options.reconnectNets??[]){
    need(nets.includes(net)&&!options.groundNets.includes(net),'BENCH_RECONNECT_NET');
  }
  const [minX,minY,maxX,maxY]=data.bounds;
  if(options.groundPlane){
    const p=options.groundPlane;
    need(options.groundNets.includes(p.net)&&nets.includes(p.net)&&p.monitor.every(v=>v!==p.net&&nets.includes(v))&&
      p.gap>=options.rules.clearance&&p.neck>=options.rules.width,'BENCH_PLANE_RULES');
  }
  need([minX,minY,maxX,maxY].every(Number.isFinite)&&maxX>minX&&maxY>minY&&
    maxX-minX<=12000&&maxY-minY<=12000,'BENCH_OUTLINE');
  const r=options.rules;
  need(r.viaDrill<r.viaDiameter&&options.groundNets.every(x=>nets.includes(x))&&
    Object.keys(r.widths).every(x=>nets.includes(x)),'BENCH_RULES');
  const links=options.loops.map(([chipSupply,supplyPad,returnPad,chipReturn])=>{
    const at=id=>components.find(c=>c.terminals.some(t=>t.padId===id));
    const circuit=id=>at(id)?.terminals.find(t=>t.padId===id)?.net;
    need(at(chipSupply)&&at(supplyPad)&&at(chipSupply)===at(chipReturn)&&at(supplyPad)===at(returnPad)&&
      at(chipSupply)!==at(supplyPad)&&circuit(chipSupply)&&circuit(chipSupply)===circuit(supplyPad)&&
      circuit(returnPad)&&circuit(returnPad)===circuit(chipReturn)&&circuit(chipSupply)!==circuit(returnPad),'BENCH_LOOP');
    return {intent:'decouplingCandidate',key:at(supplyPad).key,owner:at(chipSupply).key,chipSupply,supplyPad,returnPad,chipReturn};
  });
  const frame={components,nets,layerCount:2,detachedBenchmark:true,...(data.identity.viaRegionsMil?{viaRegionsMil:data.identity.viaRegionsMil}:{}),standaloneRefs:data.identity.standalone??[],outline:{bbox:{minX,minY,maxX,maxY},radius:data.radius??0,
      ...(data.identity.contourMil?{contour:data.identity.contourMil}:{})},issues:[],
    roles:{interfaces:[],links,supplies:options.primary.map(key=>({key}))},
    copper:{lines:[],vias:[],pours:[],poured:[],regions:[],polylines:[],arcs:[],fills:[]},
    projectedRules:{trackWidthMil:r.width,trackWidthMinMil:Math.min(r.width,...Object.values(r.widths)),
      clearanceMil:r.clearance,copperToEdgeMil:r.edge},writable:false};
  return {...frame,fingerprint:boardDigest(frame)};
}

export function locate(frame,pose){
  return {...frame,components:frame.components.map(c=>{
    const p=pose.parts.find(q=>q.ref===c.ref);
    return {...c,x:p.x,y:p.y,rotation:p.rotation,terminals:p.terminals,bbox:p.bounds};
  })};
}
export const benchComponent=c=>({ref:c.ref,layer:c.layer,x:c.x,y:c.y,rotation:c.rotation,locked:c.locked,
  pads:c.terminals.map(t=>({x:t.x,y:t.y,number:t.number,net:t.net,layer:t.layer,width:t.width,
    height:t.height,rotation:t.rotation,shape:t.shape,hole:t.hole,...(t.polygon?{polygon:t.polygon}:{}),...(t.escape?{escape:t.escape}:{}),...(t.slot?{slot:t.slot}:{}),...(t.restrict?{restrict:t.restrict}:{}),...(t.drill?{drill:t.drill}:{})}))});

const bareHole=t=>t.net&&t.layer===12&&t.shape==='C'&&t.drill?.[0]>0&&
  Math.max(t.width,t.height)<=t.drill[0]+.01&&Math.hypot(t.drill[1],t.drill[2])<.001;

// Join branches outside a plated hole that has no surviving annulus.
// Only one terminal spur enters the cut. The pad, drill and net stay fixed.
// The face and direction use the connected neighbours and available margin.
function drillAccess(board,demands,pins,step){
  const box=board.outline.bbox,spurs=[];
  for(const c of board.components)for(const pad of c.pads){
    const id=c.ref+'.'+pad.padNumber,t=pins.get(id);
    if(!bareHole(t)||pad.slot||pad.port)continue;
    const edges=demands.filter(d=>d.from===id||d.to===id);
    if(!edges.length)continue;
    const peers=edges.map(d=>pins.get(d.from===id?d.to:d.from));
    const face=peers.reduce((sum,p)=>sum+(p.layer===2?1:p.layer===1?-1:0),0)>0?2:1;
    const width=edges[0].width,r=t.drill[0]/2;
    const radius=r+width/2+step+board.rules.clearance;
    const ports=Array.from({length:8},(_,i)=>{
      const a=Math.PI*i/4,x=snap(t.x+radius*Math.cos(a)),y=snap(t.y+radius*Math.sin(a));
      const margin=Math.min(x-box.minX,box.maxX-x,y-box.minY,box.maxY-y);
      const cost=peers.reduce((s,p)=>s+Math.hypot(x-p.x,y-p.y),0);
      return {x,y,margin,cost};
    }).filter(q=>q.margin>=board.rules.copperToEdge+width/2);
    if(!ports.length)continue;
    const {x,y}=ports.sort((a,b)=>a.cost-b.cost)[0];
    pad.bareRadius=r;
    pad.port=[x,y];
    pad.accessLayer=face;
    spurs.push({id,net:t.net,layer:face,width,points:[pad.center,pad.port]});
  }
  return spurs;
}

export function trial(frame,options,tag,priority,frozen,reserved=[],edgeFirst=false,localRepair=null,trim){
  const {rules,states,step,detour}=options;
  const demands=(frozen??completeDemands(frame)).map(d=>({...d,width:Object.hasOwn(rules.widths,d.net)?rules.widths[d.net]:rules.width}));
  const coverage=demandCoverage(frame,demands);
  need(coverage.status==='complete'&&demands.length,'BENCH_COVERAGE');
  const allPins=new Map(frame.components.flatMap(c=>c.terminals.map(t=>[t.padId,t])));
  const span=d=>distance(allPins.get(d.from),allPins.get(d.to));
  const deferred=demands.filter(d=>!reserved.includes(d.id)&&d.net===options.groundPlane?.net&&!/^supply-/.test(d.id)&&!(options.groundPlane?.routeReturn&&/^return-/.test(d.id)));
  let order=demands.filter(d=>!deferred.includes(d)).sort((a,b)=>{
    const rank=d=>reserved.includes(d.id)?-3:/^(supply|return)-/.test(d.id)?-2:priority&&d.net===priority.net&&(!options.groundNets.includes(d.net)||[d.from,d.to].every(x=>[priority.from,priority.to].includes(x)))?-1:options.groundNets.includes(d.net)?1:0;
    return rank(a)-rank(b)||span(a)-span(b);
  });
  if(edgeFirst){
    // Retain all demands. Prioritize escape from the surviving copper
    // annulus without changing the actual pad centres in the model.
    const atEdge=d=>!!(allPins.get(d.from)?.escape||allPins.get(d.to)?.escape);
    order=demands.slice().sort((a,b)=>Number(atEdge(b))-Number(atEdge(a)));
  }
  const board={outline:frame.outline,rules:{...rules,copperToEdge:rules.edge,trackTrack:rules.clearance,pairs:options.spacingMil,
      denseFeedback:options.denseFeedback,viaRegionsMil:frame.viaRegionsMil},
    components:frame.components.map(c=>({ref:c.ref,pads:c.terminals.map(t=>{
      const [w,h]=dims(t);
      const width=Math.max(t.restrict??0,w),height=Math.max(t.restrict??0,h);
      return {padNumber:t.number,layer:t.restrict?12:t.layer,center:[t.x,t.y],rotation:0,width,height,net:t.net,port:t.escape,slot:t.slot,
        category:t.embedded||t.protectedVia?'via':t.unplated||t.hole&&t.hole>=Math.max(t.width,t.height)-.0001?'hole':t.layer===12?'through':'smd',
        drill:t.drill};
    })}))};
  const spurs=localRepair?drillAccess(board,demands,allPins,step):[];
  const request={maxStates:states+1,routing:{demands,maxStates:states,maxDetour:detour,step}};
  // Reorder competing requests within the same search budget. Discard all
  // tentative copper on retry. Keep the best partial attempt for diagnosis.
  let result,winningOrder;
  const history=[],seen=new Set();
  let remaining=states;
  if(localRepair){
    need(!deferred.length&&!edgeFirst&&!reserved.length,'CONGESTION_SCOPE');
    result=routeCongestion({...board,copper:frame.copper},request,order,{priorityIds:localRepair,spurs,guided:options.guided});
    remaining-=result.states;
    winningOrder=order;
    history.push({order:result.order,failed:result.failed,states:result.states,edges:result.routes.length});
  }
  for(let i=0;!localRepair&&i<5&&remaining>0;i++){
    const token=JSON.stringify(order.map(t=>t.id));
    if(seen.has(token))break;
    seen.add(token);
    const run=routeSequential(board,request,order,{remaining,viaStates:i<2?6000:18000,reverseOnBlock:options.bidirectional});
    remaining-=run.states;
    history.push({order:order.map(t=>t.id),failed:run.failed,states:run.states,edges:run.routes.length});
    if(!result||run.routes.length>result.routes.length){result=run;winningOrder=order;}
    if(edgeFirst||run.status==='found')break;
    const failed=order.find(d=>d.id===run.failed);
    const hits=new Set(run.trace.at(-1).blockers?.map(([id])=>id));
    const pos=order.findIndex(d=>hits.has(d.id)&&!/^supply-|^return-/.test(d.id));
    if(pos<0||pos>=run.routes.length)break;
    order=order.filter(d=>d!==failed);
    order.splice(pos,0,failed);
  }
  order=winningOrder;
  const build=run=>materializeTrial(run,frame,tag,history,deferred,coverage,order,allPins,spurs,span,step,localRepair);
  if(result.changes?.length){
    const moved=new Map(result.changes.map(q=>[q.id,q]));
    order=order.map(d=>{
      const q=moved.get(d.id);
      return q?{...d,from:q.from,to:q.to}:d;
    });
    need(demandCoverage(frame,order).status==='complete','DENSE_REBIND_COVERAGE');
  }
  const group=build(result);
  if(result.changes?.length)group.treeChanges=result.changes;
  if(trim&&result.status==='found'&&group.vias.length){
    const verifiedRequest=result.changes?.length?{...request,routing:{...request.routing,demands:order}}:request;
    const next=trimVias({...board,copper:frame.copper},verifiedRequest,result,{spurs});
    trim.states+=next.states;
    if(next.changes.length){
      const alt={...build(next),states:next.states};
      const a=measureCopper(group,options.groundNets),b=measureCopper(alt,options.groundNets);
      const before=criticalLoops(group,frame.roles.links),after=criticalLoops(alt,frame.roles.links);
      if(b.vias<a.vias&&b.lengthMM<=a.lengthMM*1.03&&before.status===after.status&&
        after.status!=='unresolved'&&after.loops.every((v,i)=>v.transitions<=before.loops[i].transitions&&
          v.supply.lengthMm<=before.loops[i].supply.lengthMm+.00001&&
          v.return.lengthMm<=before.loops[i].return.lengthMm+.00001)){
        trim.group={...alt,tag:tag+'/trim',viaTrim:{parent:tag,changes:next.changes,removed:a.vias-b.vias},
          history:[{order:order.map(d=>d.id),states:next.states,edges:next.routes.length}],
          congestion:{...group.congestion,initial:next.routes.length,repairs:[]}};
      }
    }
  }
  return group;
}

function materializeTrial(result,frame,tag,history,deferred,coverage,order,allPins,spurs,span,step,localRepair){
  const routes=result.routes.flatMap(t=>t.routes),holes=result.routes.flatMap(t=>t.vias??[]).filter(v=>!v.reusedFrom);
  const reached=new Set(result.routes.flatMap(r=>{
    const d=order.find(x=>x.id===r.demandId);
    return [d.from,d.to];
  }));
  const access=spurs.filter(t=>reached.has(t.id));
  routes.push(...access);
  const lines=splitTraces(routes,holes,[...allPins.values()]).map(l=>
    [l.net,l.layer,l.startX,l.startY,l.endX,l.endY,l.lineWidth]);
  const vias=holes.map(v=>[v.net,...v.at,v.drill,v.diameter]);
  const routesById=new Map(result.routes.map(t=>[t.demandId,t]));
  const connections=order.map(d=>{
    const edge=routesById.get(d.id);
    const len=edge?.routes.reduce((s,r)=>s+r.points.slice(1).reduce((n,p,i)=>
      n+Math.hypot(p[0]-r.points[i][0],p[1]-r.points[i][1]),0),0);
    return {...d,directMM:snap(span(d)*MM),traceMM:edge?snap(len*MM):null,vias:edge?.vias?.length??0};
  });
  return {tag,history,deferred,states:history.reduce((n,r)=>n+r.states,0),status:result.status,failed:result.failed,coverage,
    connectedEdges:result.routes.length,components:frame.components.map(benchComponent),
    ...(localRepair?{congestion:{step,priorityIds:localRepair,...(access.length?{access}:{}),initial:result.initial,missing:result.missing,repairs:result.repairs}}:{}),
    lines,vias,connections,trace:result.trace};
}

export function criticalLoops(group,links){
  const components=group.components.map(c=>({uniqueId:c.ref,designator:c.ref,
    pins:c.pads.map(t=>({...t,id:c.ref+'.'+t.number,metallization:t.layer===12}))}));
  const objects=group.lines.map(([net,layer,startX,startY,endX,endY],i)=>
    ({kind:'Line',net,layer,startX,startY,endX,endY,primitiveId:i}));
  group.vias.forEach(([net,x,y],i)=>objects.push({kind:'Via',net,x,y,primitiveId:i}));
  const measured=measureLoops({links},{status:'ok',truncated:false,components},{status:'ok',layers:2,objects});
  if(!links.length||!group.deferred?.some(d=>d.id.startsWith('return-')))return measured;
  const loops=[];
  for(const [i,link] of links.entries()){
    const path=group.check.plane?.returnPaths['return-'+i];
    const feed=group.connections.find(d=>d.id==='supply-'+i);
    if(!path||!feed?.traceMM||feed.from!==link.chipSupply||feed.to!==link.supplyPad||
       path.start!==link.returnPad||path.end!==link.chipReturn)return {status:'unresolved',loops:[]};
    loops.push({supply:{lengthMm:feed.traceMM,net:feed.net},return:{lengthMm:path.lengthMm,net:path.net},
      totalMm:snap(feed.traceMM+path.lengthMm),transitions:feed.vias+path.transitions});
  }
  return {status:'measured',method:'trace-and-plane-witness',loops,worstMm:Math.max(...loops.map(l=>l.totalMm)),
    transitions:loops.reduce((s,l)=>s+l.transitions,0)};
}

export function measureCopper(group,groundNets){
  const length=group.lines.reduce((s,[,,x,y,u,v])=>s+Math.hypot(x-u,y-v),0);
  const ground=group.vias.filter(([net])=>groundNets.includes(net)).length;
  return {lengthMM:snap(length*MM),lines:group.lines.length,groundVias:ground,
    otherVias:group.vias.length-ground,vias:group.vias.length};
}

function changes(frame,focus,ctx,first,step){
  const edits=[];
  const endpoints=focus?[focus.from,focus.to]:[];
  const parts=endpoints.map(id=>frame.components.find(c=>c.terminals.some(t=>t.padId===id)))
    .filter(c=>c&&!c.locked).sort((a,b)=>a.terminals.length-b.terminals.length);
  // Move the small endpoint first, then try a turn or a local shift. A
  // failed net may also be blocked by a movable neighbour in the trace.
  const blocks=first.trace.filter(r=>r.id===focus?.id).flatMap(r=>r.blockers??[]);
  for(const [key] of blocks){
    const path=first.connections.find(d=>d.id===key);
    const labels=path?[path.from,path.to]:[key];
    for(const c of frame.components)if(!c.locked&&!parts.includes(c)&&c.terminals.some(t=>labels.includes(t.padId)))parts.push(c);
  }
  // A fixed standalone land is present in the route graph, but does not
  // represent a movable package in the placement context.
  const allPins=new Map(first.components.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.number,p])));
  const nearest=frame.components.filter(c=>!c.locked&&!parts.includes(c)).sort((c,v)=>{
    const cost=q=>Math.min(...q.terminals.flatMap(t=>endpoints.map(k=>{
      const p=allPins.get(k);
      need(p,'MISSING_FEEDBACK_ENDPOINT');
      return distance(t,p);
    })));
    return cost(c)-cost(v);
  });
  parts.push(...nearest);
  for(const [turn,x,y] of [[180,0,0],[90,0,0],[0,step,0],[0,-step,0],[0,0,step],[0,0,-step],[270,0,0]]){
    for(const c of parts.slice(0,3)){
      const poses=frame.components.map(v=>({uniqueId:v.key,x:v.x,y:v.y,rotation:v.rotation,layer:v.layer,
        fixed:v.locked,group:v.key}));
      const item=poses.find(n=>n.uniqueId===c.key);
      item.x+=x;item.y+=y;item.rotation=(item.rotation+turn)%360;
      const tag=[c.ref,turn,snap(x),snap(y)].join('/');
      const next=qualifyPlacement(ctx,poses,'feedback');
      edits.push({tag,next});
    }
  }
  return edits;
}

// Rigid shifts preserve both anchor-to-cap offsets and all local angles.
// Run the same lock, mechanical and pad constraints as for individual changes.
function *groupShifts(frame,ctx,options){
  const step=options.moveMM/MM;
  for(const [x,y] of [[step,0],[-step,0],[0,step],[0,-step]]){
    for(const keys of options.groups??[]){
      const poses=frame.components.map(c=>({uniqueId:c.key,x:c.x+(keys.includes(c.key)?x:0),
        y:c.y+(keys.includes(c.key)?y:0),rotation:c.rotation,layer:c.layer,fixed:c.locked,group:c.key}));
      yield {tag:['group',keys.join('+'),snap(x),snap(y)].join('/'),next:qualifyPlacement(ctx,poses,'feedback')};
    }
  }
}

// Remove one tree edge. Only a pad still on the same side of that cut may
// replace an endpoint. Never turn a singleton, probe or constraint into a hub.
function *reattach(layout,options,frozen){
  if(!options.reconnectNets?.length)return;
  const protectedIds=new Set([...options.loops.flat(),...options.distances.flatMap(d=>[d.from,d.to])]);
  const pads=new Map(layout.components.flatMap(c=>c.terminals.map(t=>[t.padId,{...t,
    hub:c.terminals.length>1&&!/^(TP|TEST|PAD)\d*$/i.test(c.ref)&&!protectedIds.has(t.padId)}])));
  const variants=[];
  for(const edge of frozen){
    if(!options.reconnectNets.includes(edge.net)||[edge.from,edge.to].some(k=>protectedIds.has(k)))continue;
    const rest=frozen.filter(d=>d!==edge&&d.net===edge.net);
    for(const side of ['from','to']){
      const old=edge[side],other=edge[side==='from'?'to':'from'],seen=new Set([old]);
      for(const key of seen)for(const d of rest){
        if(d.from===key)seen.add(d.to);
        if(d.to===key)seen.add(d.from);
      }
      if(seen.has(other))continue;
      for(const key of seen){
        if(key===old||!pads.get(key).hub)continue;
        const cost=distance(pads.get(key),pads.get(other))-distance(pads.get(old),pads.get(other));
        variants.push({edge,side,old,key,cost});
      }
    }
  }
  for(const {edge,side,old,key} of variants.sort((a,b)=>a.cost-b.cost).slice(0,4)){
    const changed=frozen.map(d=>d===edge?{...d,[side]:key}:d);
    const g=trial(layout,options,['reconnect',edge.id,side,key].join('/'),null,changed);
    yield {...g,reconnect:{net:edge.net,id:edge.id,side,old,key}};
  }
}

const linked=(ids,d)=>ids[d.from]?.some(k=>ids[d.to]?.some(v=>String(v)===String(k)));
export function groundRepairs(data,options,trials,checks){
  const limit=options.groundPlane?.repairRounds;
  if(!limit)return [];
  const attempts=[];
  // The first geometry pass, not the router, identifies the separated ground
  // contacts. Retry only on the same pose and original, complete demand set.
  const blocked=trials.groups.slice(2).flatMap((g,i)=>{
    const p=checks[i+1]?.plane;
    if(g.reconnect||g.status!=='found'||!p||p.returnGroups<2||checks[i+1].issueCount)return [];
    const missing=g.deferred.filter(d=>!linked(p.contactGroups,d));
    return missing.length?[{g,missing}]:[];
  }).sort((a,b)=>a.missing.length-b.missing.length);
  for(const multi of [false,true])for(const {g,missing} of blocked){
    if(multi&&missing.length===1)continue;
    const reserved=(multi?missing:missing.slice(0,1)).map(d=>d.id);
    const frame=benchmarkFrame({...data,components:g.components},options,false);
    const frozen=[...g.connections,...g.deferred];
    const retry=trial(frame,options,'repair/'+g.tag+'/'+reserved.join('+'),null,frozen,reserved);
    attempts.push({...retry,strategy:g.strategy,repair:{source:g.tag,reserved}});
    if(attempts.length===limit)return attempts;
  }
  return attempts;
}

export function compareLayouts(data,options,feedback){
  const source=benchmarkFrame(data,options,false);
  const blank=benchmarkFrame(data,options,true);
  // Standalone lands, tooling holes and surface marks are fixed features,
  // not package bodies. Keep their lands and copper restrictions in the
  // router and the independent geometry check, even inside package bounds.
  const marks=blank.components.filter(c=>c.locked&&(data.identity.standalone?.includes(c.ref)||
    (data.identity.source==='eagle-xml'&&c.terminals.length===1&&!c.terminals[0].net&&!c.terminals[0].hole)));
  const {fingerprint,...body}=blank;
  const placed={...body,components:body.components.filter(c=>!marks.includes(c)),
    fixedLands:marks.filter(c=>data.identity.standalone?.includes(c.ref)).map(c=>({ref:c.ref,bounds:c.bbox}))};
  const physical={...placed,fingerprint:boardDigest(placed)};
  const restore=s=>({...s,components:blank.components.map(c=>marks.includes(c)?c:s.components.find(t=>t.key===c.key))});
  const ctx=placementContext(physical,{edgeClearance:options.edgeGapMM,componentClearance:options.partGapMM,
    distances:options.distances,keepouts:options.keepouts});
  need(ctx.status==='ok',ctx.code);
  const a={tag:'A',components:source.components.map(benchComponent),lines:data.lines,vias:data.vias,connectivity:data.connectivity};
  const b=trial(source,options,'B');
  const result={links:source.roles.links,sourceHashes:data.hashes,blindGeometryDigest:blank.fingerprint,bounds:data.bounds,
    radius:data.radius,identity:data.identity,pours:data.pours,groups:[a,b],rejected:[]};
  result.strategies=[];
  for(const strategy of options.strategies??['local']){
    const seed=initialPlacement(ctx,strategy==='compact'?options.compactVariant??0:0,strategy,options.mechanicalTrial?source:undefined);
    if(seed.status!=='candidate'){
      result.strategies.push({strategy,blocked:{code:seed.code,ref:seed.ref,issues:seed.issues,blockers:seed.blockers}});
      continue;
    }
    const run=explorePlacement(physical,restore,ctx,options,seed);
    const prefix=result.groups.length===2?'':strategy+'/';
    result.focus??=run.focus;
    result.strategies.push({strategy,retainedShells:seed.retainedShells,focus:run.focus,initialTag:prefix+'C'});
    for(const g of run.groups)result.groups.push({...g,strategy,tag:prefix+g.tag});
    for(const g of run.rejected)result.rejected.push({...g,strategy,tag:prefix+g.tag});
  }
  if(data.identity.edgeContacts?.some(t=>t.portMil)&&!options.groundPlane){
    for(const base of result.groups.filter(g=>g.tag==='B'||result.strategies.some(s=>s.initialTag===g.tag))){
      const frame=base.tag==='B'?source:benchmarkFrame({...data,components:base.components},options,false);
      const order=base.connections.map(({directMM,traceMM,vias,...d})=>d);
      for(const step of new Set([options.step,Math.max(2,options.step*.75)])){
        const tag='edge/'+base.tag+'/'+step;
        const check=trial(frame,{...options,step,bidirectional:true},tag,null,order,[],true);
        result.groups.push({...check,edgeOnlyReview:{base:base.tag,step}});
      }
    }
  }
  if(feedback){
    const extra=feedbackTrials(ctx,restore,options,feedback);
    result.groups.push(...extra.groups);
    result.rejected.push(...extra.rejected);
  }
  if(!result.strategies.some(s=>s.initialTag))result.blocked=result.strategies[0].blocked;
  // Keep original-position and blind-placement controls unchanged. Each grid
  // gets one separately reported budget, including rollback and failed work.
  if(options.congestion&&options.congestion!=='off'&&!options.groundPlane){
    const bases=result.groups.filter(g=>g.tag==='B'||result.strategies.some(s=>s.initialTag===g.tag));
    for(const base of bases){
      if(options.congestion!=='always'&&base.status==='found'&&
        !base.components.some(c=>c.pads.some(bareHole)))continue;
      const frame=base.tag==='B'?source:benchmarkFrame({...data,components:base.components},options,false);
      const byId=new Map(base.connections.map(d=>[d.id,d]));
      const frozen=base.history[0].order.map(id=>byId.get(id));
      // Curved cut-ins can obstruct connections on a fixed pitch. Compare a
      // fresh sequential control at the nominal trace width before rip-up.
      const pitch=snap(Math.min(30,Math.max(2,options.rules.width)));
      if(options.nativeSpacing&&frame.outline.contour&&base.tag==='B'&&
         base.connectedEdges<base.coverage.demands){
        for(const step of new Set([pitch,snap(Math.max(2,pitch*.75))])){
          const reverse=step!==pitch||options.bidirectional;
          if(step===options.step&&reverse===options.bidirectional)continue;
          const g=trial(frame,{...options,step,bidirectional:reverse},'contour/B/'+step);
          const missing=g.connections.filter(x=>x.traceMM===null).map(x=>x.id);
          const congestion={method:'sequential',base:'B',step,reverse,initial:g.connectedEdges,missing,repairs:[],access:[]};
          result.groups.push({...g,congestion});
          const clean=g.status==='found'&&sharedTrunks(g);
          if(clean)result.groups.push({...g,tag:g.tag+'/shared',lines:clean.lines,congestion:{
            ...congestion,shared:{parent:g.tag,removed:clean.removed}}});
        }
      }
      for(const step of new Set([1,1.125,.75,1.5].map(f=>snap(Math.min(30,Math.max(2,f*options.step)))))){
        const tag='congestion/'+base.tag+'/'+step;
        const add=(name,priorityIds)=>{
          const trim=options.trimVias?{states:0}:null;
          const g=trial(frame,{...options,step},name,null,frozen,[],false,priorityIds,trim);
          for(const row of [g,trim?.group].filter(Boolean))
            result.groups.push({...row,strategy:base.strategy,congestion:{...row.congestion,base:base.tag}});
          if(trim)result.trimStates=(result.trimStates??0)+trim.states;
          return g.congestion.missing;
        };
        const missing=add(tag,[]);
        // A short list of stubborn edges can still have a path if they
        // reserve it before the general fan-out. Keep both results.
        if(missing.length&&missing.length<=3)add(tag+'/retry',missing);
      }
    }
  }
  if(options.denseFeedback&&!feedback&&!options.groundPlane&&(b.coverage.demands>=40||(data.identity.viaRegionsMil||options.strategies?.includes('compact'))&&b.coverage.demands>=16)&&
     !result.groups.some(g=>g.status==='found')&&!data.identity.edgeContacts?.length){
    const poses=new Set(),bases=result.groups.filter(g=>g.congestion&&g.connectedEdges>0)
      .sort((a,b)=>b.connectedEdges-a.connectedEdges||a.vias.length-b.vias.length);
    const stats=result.dense={tested:0,rejected:0,bases:[]};
    for(const base of bases){
      const key=boardDigest(base.components);
      if(poses.has(key))continue;
      if(poses.size>=2)break;
      poses.add(key);
      const active=base.connections.filter(d=>d.traceMM===null).sort((a,b)=>
        Number(options.groundNets.includes(a.net))-Number(options.groundNets.includes(b.net))||b.directMM-a.directMM);
      const missing=active.map(d=>d.id);
      if(!missing.length)continue;
      const demands=base.connections.map(({directMM,traceMM,vias,...d})=>d);
      const cfg={...options,states:Math.min(300000,Math.max(options.states,220000)),step:base.congestion.step};
      const summary={parent:base.tag,missing,accepted:0};
      stats.bases.push(summary);
      const carry=base.components.filter(c=>ctx.byId.has(c.ref));
      const byPin=new Map(carry.flatMap(c=>c.pads.map(p=>[c.ref+'.'+p.number,c])));
      const visits=new Set();
      const targets=active.flatMap(d=>[byPin.get(d.from),byPin.get(d.to)].filter(c=>c&&!c.locked)
        .sort((a,b)=>a.pads.length-b.pads.length).map(c=>({c,d})));
      const delta=options.moveMM/MM;
      const limit=Math.max(3,Math.min(7,options.rounds));
      // Spend one bounded budget on earlier escape of blocked connections
      // and a separate one on each physically valid perturbation.
      const attempt=(frame,tag,priority,change)=>{
        const g=trial(frame,cfg,tag,null,demands,[],false,priority);
        result.groups.push({...g,strategy:change?'feedback':base.strategy,
          congestion:{...g.congestion,base:change?tag:base.congestion.base},
          dense:{parent:base.tag,missing,change,step:cfg.step}});
        stats.tested++;
        return g.status==='found';
      };
      const frame=benchmarkFrame({...data,components:base.components},options,false);
      if(attempt(frame,'dense/'+base.tag+'/order',missing.slice(0,4),null))continue;
      let done=false;
      for(const [turn,dx,dy]of [[0,-.5,0],[0,.5,0],[0,0,-.5],[0,0,.5],[180,0,0],[90,0,0],[270,0,0]]){
        if(done||summary.accepted>=limit)break;
        for(const {c,d}of targets){
          const tag=['dense',base.tag,c.ref,turn,dx,dy].join('/');
          if(visits.has(tag))continue;
          visits.add(tag);
          const proposed=carry.map(q=>({uniqueId:q.ref,group:q.ref,layer:q.layer,fixed:q.locked,
            x:c===q?snap(q.x+dx*delta):q.x,y:c===q?snap(q.y+dy*delta):q.y,
            rotation:c===q?(q.rotation+turn)%360:q.rotation}));
          const pose=qualifyPlacement(ctx,proposed,'feedback');
          if(pose.status!=='candidate'){
            stats.rejected++;
            if(result.rejected.length<256)result.rejected.push({tag,code:pose.code,issues:pose.issues});
            continue;
          }
          summary.accepted++;
          done=attempt(restore(locate(physical,pose)),tag,summary.accepted%2?[d.id]:[],
            {ref:c.ref,connection:d.id,turn,dxMil:snap(dx*delta),dyMil:snap(dy*delta)});
          if(done||summary.accepted>=limit||summary.accepted%2===0)break;
        }
      }
    }
  }
  return result;
}

// Reproject from the untouched snapshot. Only the last set of poses and
// measured diagnostics survive between experiments, never their copper.
function feedbackTrials(ctx,restore,options,{previous,reason}){
  const {links}=ctx.snapshot.roles;
  const link=links[reason.long?.[0]?.index];
  const keys=link?[link.key,link.owner]:previous.components.filter(c=>c.pads.some(p=>reason.nets.includes(p.net)))
    .map(c=>c.ref);
  const targets=previous.components.filter(c=>keys.includes(c.ref)&&!c.locked&&ctx.byId.has(c.ref));
  targets.sort((a,b)=>a.pads.length-b.pads.length);
  const limit=Math.min(16,Math.max(6,options.rounds*2));
  const groups=[],rejected=[];
  const delta=options.moveMM/MM;
  for(const c of targets.slice(0,2)){
    const moves=[[180,0,0],[90,0,0],[270,0,0]];
    const mate=previous.components.find(p=>p.ref===(c.ref===link?.key?link.owner:link?.key));
    if(mate){
      const length=Math.max(1,distance(c,mate));
      const dx=(mate.x-c.x)/length,dy=(mate.y-c.y)/length;
      for(const f of [1,.5,1.5])for(const r of [0,180])
        moves.push([r,dx*delta*f,dy*delta*f]);
    }
    for(const f of [.5,1])for(const [x,y]of [[-1,0],[1,0],[0,-1],[0,1]])
      moves.push([0,x*delta*f,y*delta*f]);
    for(const [turn,x,y]of moves){
      if(groups.length>=limit)break;
      const tag=['feedback',c.ref,turn,snap(x),snap(y)].join('/');
      const poses=previous.components.filter(q=>ctx.byId.has(q.ref)).map(q=>({
        uniqueId:q.ref,group:q.ref,layer:q.layer,fixed:q.locked,x:q.x+(q===c?snap(x):0),
        y:q.y+(q===c?snap(y):0),rotation:(q.rotation+(q===c?turn:0))%360}));
      const checked=qualifyPlacement(ctx,poses,'feedback');
      if(checked.status!=='candidate'){rejected.push({tag,code:checked.code,issues:checked.issues});continue;}
      const frame=restore(locate(ctx.snapshot,checked));
      groups.push({...trial(frame,options,tag),strategy:'feedback'});
    }
  }
  return {groups,rejected};
}

function explorePlacement(physical,restore,ctx,options,seed){
  const result={groups:[],rejected:[]};
  const layout=restore(locate(physical,seed));
  // Keep the topology and identifiers frozen across C, order-only and every
  // motion candidate. Otherwise a new spanning tree can mask a bad placement.
  const frozen=completeDemands(layout);
  const c=trial(layout,options,'C',null,frozen);
  result.groups.push(c);
  const burden=d=>d.vias*1000+(d.traceMM??0)-d.directMM;
  if(!c.connections.length)return result;
  const focus=c.connections.find(d=>d.id===c.failed)??c.connections.slice().sort((a,b)=>burden(b)-burden(a))[0];
  result.focus=focus;
  result.groups.push(trial(layout,options,'priority',focus,frozen));
  for(const {tag,next} of changes(locate(physical,seed),focus,ctx,c,options.moveMM/MM)){
    if(next.status!=='candidate'){result.rejected.push({tag,code:next.code,issues:next.issues});continue;}
    if(result.groups.length>=options.rounds+1)break;
    result.groups.push(trial(restore(locate(physical,next)),options,tag,focus,frozen));
  }
  let left=options.groupRounds??4;
  for(const {tag,next} of groupShifts(locate(physical,seed),ctx,options)){
    if(!left)break;
    if(next.status!=='candidate'){result.rejected.push({tag,code:next.code,issues:next.issues});continue;}
    result.groups.push(trial(restore(locate(physical,next)),options,tag,focus,frozen));
    left--;
  }
  result.groups.push(...reattach(layout,options,frozen));
  return result;
}

// Follow the best physically checked placement with a fixed, bounded grid
// sweep. Preserve the full terminal tree and the priority of the source trial.
// Only the best few candidates go to the separate CAM verifier.
export function denseRescue(data,options,trials,checks){
  if(!options.denseFeedback||!trials.dense||checks.some(c=>c.eligible))return [];
  const entries=trials.groups.slice(1).map((g,i)=>({g,c:checks[i]}))
    .filter(({g,c})=>g.congestion&&g.status==='incomplete'&&!c.issueCount&&g.connectedEdges>=g.coverage.demands*.65)
    .sort((a,b)=>b.g.connectedEdges-a.g.connectedEdges||a.c.remaining-b.c.remaining);
  if(!entries.length)return [];
  const base=entries[0].g,frame=benchmarkFrame({...data,components:base.components},options,false);
  const ds=base.connections.map(({traceMM,vias,directMM,...d})=>d);
  const priority=base.congestion.priorityIds??[];
  const span=options.rules.width;
  const grid=new Set(Array.from({length:21},(_,i)=>snap(Math.min(30,Math.max(2,span*(.5+.35*i/20))))));
  const history=[],candidates=[];
  const attempt=(step,ids)=>{
    const tag='refine/'+base.tag+'/'+history.length;
    const g=trial(frame,{...options,guided:true,step},tag,null,ds,[],false,ids);
    history.push({tag,step,priorityIds:ids,missing:g.congestion.missing,states:g.states});
    candidates.push({...g,strategy:base.strategy,congestion:{...g.congestion,base:base.congestion.base},
      refinement:{parent:base.tag,step,priorityIds:ids}});
    return g.status==='found';
  };
  for(const step of grid)if(attempt(step,priority))break;
  const rank=(a,b)=>b.connectedEdges-a.connectedEdges||a.vias.length-b.vias.length;
  const top=candidates.sort(rank)[0];
  if(top&&top.status!=='found'&&top.congestion.missing.length<=8){
    const step=top.congestion.step;
    const missing=top.congestion.missing;
    const alternatives=[...missing.map(id=>priority.concat(id)),priority.concat(missing),
      ...missing.map((id,k)=>priority.filter((_,i)=>k!==i).concat(id))];
    for(const ids of alternatives.slice(0,10))if(attempt(step,[...new Set(ids)]))break;
  }
  trials.dense.refinement={parent:base.tag,history};
  return candidates.sort(rank).slice(0,3).flatMap(g=>{
    const clean=g.status==='found'&&sharedTrunks(g,true);
    if(!clean)return [g];
    const {lines,...change}=clean;
    return [g,{...g,lines,tag:g.tag+'/shared',congestion:{...g.congestion,shared:{parent:g.tag,...change}}}];
  });
}

// After a complete dense solution, preserve its terminal tree, layer choices
// and search order. Examine smaller offsets at both ends of the longest loop.
// Every retained shape must still pass independent CAM and a native reopen.
export function polishDense(data,options,trials,checks){
  if(!options.nativeSpacing||!options.denseFeedback||!options.trimVias||options.groundPlane||
     options.mechanicalTrial||options.polishDense===false||data.identity.viaRegionsMil||
     data.identity.edgeContacts?.length)return [];
  const all=trials.groups;
  const candidates=all.slice(1).filter((g,i)=>g.congestion&&checks[i]?.eligible&&
    g.status==='found'&&g.connectedEdges>=40&&!g.viaTrim&&g.vias.length);
  const seed=candidates.find(g=>g.refinement&&!g.congestion.shared)??candidates.find(g=>g.refinement)??
    candidates.sort((a,b)=>a.vias.length-b.vias.length)[0];
  if(!seed)return [];
  const parent=seed.refinement?all.find(r=>r.tag===seed.refinement.parent):seed;
  if(!parent)return [];
  const frame=benchmarkFrame({...data,components:parent.components},options,false);
  const step=seed.congestion.step,priority=seed.congestion.priorityIds??[];
  const tree=parent.connections.map(({traceMM,vias,directMM,...d})=>d);
  const original=criticalLoops(seed,trials.links);
  if(original.status==='unresolved')return [];
  const report=trials.quality={parent:seed.tag,viaCount:seed.vias.length,originalMM:measureCopper(seed,options.groundNets).lengthMM,loops:original,attempts:[],rejected:0};
  if(trials.powerBaseline)report.baseline=trials.powerBaseline;
  const results=[];
  const tryFrame=(fr,pitch,move=[])=>{
    const tag='quality/'+report.attempts.length,trim={states:0};
    const g=trial(fr,{...options,guided:!!seed.refinement,step:pitch},tag,null,tree,[],false,priority,trim);
    const audit={tag,pitch,move,connected:g.connectedEdges,demands:g.coverage.demands,states:g.states+trim.states};
    report.attempts.push(audit);
    if(g.status!=='found')return;
    const choices=[g,trim.group].filter(Boolean);
    audit.candidates=[];
    for(const candidate of choices){
      const clean=sharedTrunks(candidate,true);
      const forms=[candidate];
      if(clean){
        const {lines,...change}=clean;
        forms.push({...candidate,lines,tag:candidate.tag+'/shared',
          congestion:{...candidate.congestion,shared:{parent:candidate.tag,...change}}});
      }
      for(const form of forms){
        const metrics=measureCopper(form,options.groundNets);
        const loops=criticalLoops(form,trials.links);
        const better=qualityGain(seed,original,metrics,loops,options.groundNets)&&
          (!report.baseline||powerGain(report.baseline,metrics,loops));
        audit.candidates.push({tag:form.tag,metrics,loops,better});
        if(!better)continue;
        results.push({...form,treeChanges:g.treeChanges??[],strategy:move.length?'feedback':seed.strategy,
          quality:{parent:seed.tag,move,step:pitch,priorityIds:priority},
          congestion:{...form.congestion,base:move.length?tag:seed.congestion.base}});
      }
    }
  };
  tryFrame(frame,step);
  const span=options.rules.width;
  for(const offset of [.105,-.07,.07,-.105]){
    const pitch=snap(step+offset*span);
    if(pitch>=2&&pitch<=30)tryFrame(frame,pitch);
  }
  if(options.powerRefine&&seed.congestion.base==='B'){
    // A retained pose can be preferable or mechanically constrained. Search
    // on both sides of the best complete coarse pitch before moving parts.
    const complete=report.attempts.flatMap(a=>(a.candidates??[]).map(c=>({...c,pitch:a.pitch})))
      .filter(c=>c.loops.status==='measured').sort((a,b)=>a.loops.transitions-b.loops.transitions||
        a.loops.worstMm-b.loops.worstMm||a.metrics.vias-b.metrics.vias||a.metrics.lengthMM-b.metrics.lengthMM);
    const nominal=complete[0]?.pitch??step;
    for(const offset of [-1,1,-.5,.5,-1.5,1.5,-2,2]){
      const pitch=snap(nominal+offset*span/80);
      if(pitch>=2&&pitch<=30&&!report.attempts.some(a=>a.pitch===pitch))tryFrame(frame,pitch);
    }
  }
  const index=original.loops.findIndex(v=>v.totalMm===original.worstMm);
  if(index<0)return results;
  const link=trials.links[index];
  const c=parent.components.find(x=>x.ref===link.key),owner=parent.components.find(x=>x.ref===link.owner);
  if(!c||!owner||c.locked&&owner.locked)return results;
  const blank=benchmarkFrame(data,options,true),{fingerprint,...body}=blank;
  const marks=blank.components.filter(t=>data.identity.standalone?.includes(t.ref));
  const placed={...body,components:body.components.filter(q=>!marks.includes(q)),
    fixedLands:marks.map(q=>({ref:q.ref,bounds:q.bbox}))};
  const physical={...placed,fingerprint:boardDigest(placed)};
  const ctx=placementContext(physical,{edgeClearance:options.edgeGapMM,componentClearance:options.partGapMM,
    distances:options.distances,keepouts:options.keepouts});
  if(ctx.status!=='ok')return results;
  const poses=parent.components.filter(p=>ctx.byId.has(p.ref));
  const visited=new Set();
  const offset=options.moveMM/MM/4;
  const axes=['x','y'].sort((a,b)=>Math.abs(owner[b]-c[b])-Math.abs(owner[a]-c[a]));
  const edit=(p,q,axis,n=1)=>({ref:p.ref,axis,delta:Number((Math.sign(q[axis]-p[axis])*offset*n).toFixed(4))});
  // First retain the original bounded search. Then try smaller increments
  // toward the IC and across shared capacitor links. Keep the same named
  // supply and return endpoints even when the far load is a connector.
  const refine=options.powerRefine&&original.loops.length>0;
  const shared=trials.links.filter(x=>x.key===link.key&&x.owner!==link.owner);
  const queue=[];
  for(const n of [1,2,3,4]){
    const a=axes.map(axis=>edit(c,owner,axis,n)),b=axes.map(axis=>edit(owner,c,axis,n));
    queue.push(...[[a[0]],[b[0]],[a[1]],[b[1]],[a[0],b[1]],[a[1],b[0]],[a[0],b[0]]]);
  }
  if(refine){
    report.powerRefine={capacitor:link.key,loads:[link.owner,...shared.map(l=>l.owner)],limit:38};
    const fine=[];
    // Near the clearance boundary a full placement increment may fail.
    // Keep the dominant successful move and bisect the remaining grid.
    const powerAxis=axes[0],crossAxis=axes[1];
    const cross=edit(owner,c,crossAxis);
    for(const fraction of [1/8,1/16,1/32,1/64]){
      const extra=edit(owner,c,powerAxis,fraction);
      const cap=edit(c,owner,powerAxis,1+fraction);
      fine.push([cap,cross],[cap],[cap,cross,extra],[cap,cross,edit(owner,c,powerAxis,1.5*fraction)]);
    }
    for(const n of [1.25,1.5,.5,.75,2.25,2.5]){
      const a=edit(c,owner,axes[0],n),b=edit(owner,c,axes[1]);
      fine.push([a,b],[a],[edit(c,owner,axes[1],n)],[edit(c,owner,axes[0]),edit(owner,c,axes[1],n)]);
    }
    queue.splice(7,0,...fine);
  }
  for(const move of queue){
      if(report.attempts.length>=(refine?38:14))return results;
      if(move.some(m=>!m.delta||!poses.some(p=>p.ref===m.ref&&!p.locked)))continue;
      if(refine&&[c,owner].some(p=>Math.hypot(...move.filter(m=>m.ref===p.ref).map(m=>m.delta))*MM>options.moveMM+.00001))continue;
      const proposed=poses.map(p=>{
        const target={uniqueId:p.ref,group:p.ref,layer:p.layer,fixed:p.locked,x:p.x,y:p.y,rotation:p.rotation};
        for(const m of move)if(m.ref===p.ref)target[m.axis]=Number((target[m.axis]+m.delta).toFixed(4));
        return target;
      });
      const token=boardDigest(proposed);
      if(visited.has(token))continue;
      visited.add(token);
      const pose=qualifyPlacement(ctx,proposed,'feedback');
      if(pose.status!=='candidate'){report.rejected++;continue;}
      const next=locate(physical,pose);
      tryFrame({...next,components:blank.components.map(q=>marks.includes(q)?q:next.components.find(v=>v.key===q.key))},step,move);
  }
  return results;
}

export function powerGain(baseline,metrics,loops){
  const before=baseline.loops;
  if(before.status!=='measured'||loops.status!=='measured'||before.loops.length!==loops.loops.length||
    metrics.vias>baseline.viaCount||metrics.lengthMM>baseline.originalMM*1.02+.001)return false;
  let shorter=false;
  for(const [i,old] of before.loops.entries()){
    const now=loops.loops[i];
    if(now.transitions>old.transitions)return false;
    for(const side of ['supply','return']){
      const a=old[side],b=now[side];
      if(['from','to','net'].some(k=>a[k]!==b[k])||b.lengthMm>a.lengthMm+.001||
        b.vias+b.throughPads>a.vias+a.throughPads)return false;
      if(b.lengthMm<a.lengthMm-.001)shorter=true;
    }
  }
  return shorter||metrics.vias<baseline.viaCount||loops.transitions<before.transitions;
}

export function qualityGain(seed,before,metrics,loops,groundNets){
  if(loops.status!==before.status||loops.status==='unresolved'||before.loops.length!==loops.loops.length||
    metrics.vias>seed.vias.length||metrics.lengthMM>measureCopper(seed,groundNets).lengthMM*1.02)return false;
  const paths=loops.loops.every((v,i)=>['supply','return'].every(leg=>{
    const old=before.loops[i][leg],actual=v[leg];
    return ['from','to','net'].every(k=>old[k]===actual[k])&&actual.lengthMm<=old.lengthMm+.00001;
  })&&v.transitions<=before.loops[i].transitions);
  return paths&&(metrics.vias<seed.vias.length||loops.worstMm<before.worstMm-.001||loops.transitions<before.transitions);
}
