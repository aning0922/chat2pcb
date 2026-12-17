// Reuse accepted fanout and pair tuning. Only a terminal spur with a
// traceable exit on both layers can be removed. CAM checks every finalist.
import {boardDigest} from './board-snapshot.mjs';
import {qualifyPlacement,placementContext} from './placement.mjs';
import {benchmarkFrame,benchComponent,locate,criticalLoops,powerGain,measureCopper} from './bench-trials.mjs';
import {parallelRisks} from './inspect-local.mjs';
import {measureBranches} from './loop-length.mjs';
import {need} from './confirmation-record.mjs';
import {powerAudit} from './power-audit.mjs';
import {segmentsIntersect} from './board-geometry.mjs';
import {distanceSegment} from './manufacturing-geometry.mjs';

const point=p=>[p.x,p.y],first=l=>l.slice(2,4),last=l=>l.slice(4,6);
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const near=(a,b)=>dist(a,b)<.00015;
const round=v=>Number(v.toFixed(4));
const legNames=['chipSupply','supplyPad','returnPad','chipReturn'];
const ends=l=>legNames.map(k=>l[k]);
const id=(c,p)=>c.ref+'.'+p.number;
const entry=(pairs,k)=>pairs.find(x=>x.ref===k);

export function parallelLinks(board,logical,links,grounds){
  const audit=powerAudit(board,logical,links,criticalLoops(board,links),grounds);
  const result=links.slice();
  const pins=new Map(board.components.flatMap(c=>c.pads.map(p=>[id(c,p),p])));
  for(const row of audit.rails){
    const anchor=links.find(l=>l.owner===row.pin.slice(0,row.pin.lastIndexOf('.')));
    if(!anchor||links.some(l=>l.chipSupply===row.pin))continue;
    const caps=row.candidates.filter(x=>x.pads[3]===anchor.chipReturn);
    if(caps.length<2||new Set(caps.map(c=>c.pads[1])).size!==caps.length)continue;
    // A shortened candidate list is not a complete set of local bypasses.
    const peers=Object.values(logical.components).filter(c=>/^C\d+[A-Za-z]?$/.test(c.props.Designator)&&
      Object.keys(c.pinInfoMap).length===2&&[row.net,pins.get(anchor.chipReturn)?.net].every(net=>
        Object.values(c.pinInfoMap).some(p=>p.net===net)));
    if(peers.length!==caps.length||caps.some(x=>x.status!=='measured'))continue;
    for(const x of caps){
      const [chipSupply,supplyPad,returnPad,chipReturn]=x.pads;
      const key=supplyPad.slice(0,supplyPad.lastIndexOf('.'));
      const source=Object.values(logical.components).find(c=>c.props.Designator===key);
      const cap=entry(board.components,key);
      const pair=(a,b)=>pins.has(a)&&pins.get(a).net&&pins.get(a).net===pins.get(b)?.net;
      need(source&&cap?.pads.length===2&&pair(chipSupply,supplyPad)&&pair(returnPad,chipReturn)&&
        pins.get(chipSupply).net===row.net&&grounds.includes(pins.get(chipReturn).net)&&
        cap.pads.every(p=>source.pinInfoMap[p.number]?.net===p.net),'BRANCH_NET_MISMATCH');
      result.push({intent:'decouplingCandidate',owner:anchor.owner,key,chipSupply,supplyPad,returnPad,chipReturn});
    }
  }
  need(result.length>links.length&&result.length<=8,'BRANCH_SCOPE');
  return result;
}

const onSegment=(p,l)=>Math.abs(dist(first(l),p)+dist(last(l),p)-dist(first(l),last(l)))<.00001;
const otherEnd=(l,a)=>near(first(l),a)?last(l):near(last(l),a)?first(l):null;
const tracks=(g,a,layer,net)=>g.lines.filter(l=>l[0]===net&&l[1]===layer&&onSegment(a,l));
export function terminalVia(group,cap,pad){
  const {net,layer}=pad,start=point(pad);
  const feed=tracks(group,start,layer,net);
  if(feed.length!==1)return null;
  const tip=otherEnd(feed[0],start);
  if(!tip||tracks(group,tip,layer,net).length!==1)return null;
  const via=group.vias.find(v=>v[0]===net&&near(tip,v.slice(1,3)));
  if(!via)return null;
  const route=[feed[0]];
  const pads=group.components.flatMap(c=>c.pads.filter(p=>p.net===net).map(p=>({name:id(c,p),p})));
  const lands=(side,l)=>pads.filter(({p})=>(p.layer===side||p.layer===12)&&onSegment(point(p),l));
  if(lands(layer,feed[0]).some(x=>x.name!==id(cap,pad)))return null;
  const opposite=3-layer;
  let at=tip;
  for(let i=0;i<5;i++){
    const edges=tracks(group,at,opposite,net).filter(l=>!route.includes(l));
    if(edges.length!==1)return null;
    const l=edges[0],end=otherEnd(l,at);
    if(!end)return null;
    route.push(l);
    const hits=lands(opposite,l);
    if(hits.length){
      if(hits.length!==1||!near(point(hits[0].p),end)||tracks(group,end,opposite,net).length<2)return null;
      // Other returns running through this spur would otherwise be detached.
      const safe=route.every(line=>!group.lines.some(t=>!route.includes(t)&&t[1]===line[1]&&
        ([first(t),last(t)].some(p=>onSegment(p,line)&&!near(p,end))||
         segmentsIntersect(first(t),last(t),first(line),last(line))&&!otherEnd(t,end)))&&
        !group.vias.some(v=>v!==via&&onSegment(v.slice(1,3),line)));
      if(!safe)return null;
      return {via,lines:route,remote:hits[0].name};
    }
    at=end;
  }
  return null;
}

function jogs(a,b,net,face,width,detour=0){
  const dx=b[0]-a[0],dy=b[1]-a[1],span=Math.min(Math.abs(dx),Math.abs(dy));
  const x=Math.sign(dx)*span,y=Math.sign(dy)*span;
  if(dist(a,b)<width/2)return [];
  const generate=points=>points.slice(1).map((p,i)=>[net,face,...points[i],...p,width]);
  const result=[];
  if(detour>0){
    const flip=Math.abs(dx)<Math.abs(dy),axis=flip?1:0,cross=1-axis;
    const sign=Math.sign(b[axis]-a[axis]);
    for(const k of [1,-1]){
      // Two 45 degree corners around adjacent annuli, no corner on a bore.
      const h=k>0?Math.max(a[cross],b[cross])+detour:Math.min(a[cross],b[cross])-detour;
      const p=a.slice(),q=b.slice();
      p[cross]=q[cross]=h;
      p[axis]+=sign*Math.abs(a[cross]-h);q[axis]-=sign*Math.abs(b[cross]-h);
      if((q[axis]-p[axis])*sign>width)result.push(generate([a,p.map(round),q.map(round),b]));
    }
  }
  if(span<.0001||Math.abs(Math.abs(dx)-Math.abs(dy))<.0001)return [...result,generate([a,b])];
  // Skip sub-grid stubs: the editor can coalesce them across a via.
  if(Math.min(span,Math.abs(Math.abs(dx)-Math.abs(dy)))<width/4)return result;
  return result.concat([[a[0]+x,a[1]+y],[b[0]-x,b[1]-y]].map(p=>generate([a,p.map(round),b])));
}
function placements(data,options,g,cap,target,anchors,ret,stats){
  const empty=benchmarkFrame(data,options,true),{fingerprint,...body}=empty;
  const marks=empty.components.filter(p=>data.identity.standalone?.includes(p.ref));
  const project={...body,components:body.components.filter(q=>!marks.includes(q)),
    fixedLands:marks.map(q=>({ref:q.ref,bounds:q.bbox}))};
  const frame={...project,fingerprint:boardDigest(project)};
  const ctx=placementContext(frame,{edgeClearance:options.edgeGapMM,componentClearance:options.partGapMM,
    distances:options.distances,keepouts:options.keepouts});
  need(ctx.status==='ok','BRANCH_PLACEMENT_CONTEXT');
  const tasks=[[0,0,0],[0,0,90],[0,0,180],[0,0,270]];
  const range=options.moveMM/.0254;
  for(const [i,j] of [[1,0],[0,1],[-1,0],[0,-1]]){
    for(const factor of [.125,.25,.5,.75,1])tasks.push([i*factor*range,j*factor*range,0]);
  }
  for(const a of anchors){
    const x=a[0]-ret.x,y=a[1]-ret.y;
    tasks.push([0,y,0],[x,0,0]);
    for(const dx of [range/8,range/4,range/2])tasks.push([dx*Math.sign(target.x-cap.x),y,0]);
  }
  const seen=new Set(),result=[];
  for(const [dx,dy,turn]of tasks){
    if(Math.hypot(dx,dy)>range+.00001)continue;
    const pose={x:round(cap.x+dx),y:round(cap.y+dy),rotation:(cap.rotation+turn)%360};
    const hash=boardDigest(pose);
    if(seen.has(hash))continue;
    seen.add(hash);
    stats.poses++;
    if(turn)stats.rotations++;
    if(!dx&&!dy&&!turn){result.push(cap);continue;}
    const poses=g.components.filter(p=>ctx.byId.has(p.ref)).map(p=>({uniqueId:p.ref,group:p.ref,
      fixed:p.locked,layer:p.layer,x:p.x,y:p.y,rotation:p.rotation,...(p.ref===cap.ref?pose:{})}));
    const candidate=qualifyPlacement(ctx,poses,'feedback');
    if(candidate.status!=='candidate'){stats.mechanicalRejects++;continue;}
    const moved=entry(locate(frame,candidate).components,cap.ref);
    result.push(benchComponent(moved));
  }
  return result;
}

const vector=([x,y])=>({x,y});
const distanceTo=(p,l)=>distanceSegment(vector(p),vector(first(l)),vector(last(l)));
function plausible(g,added,cap,rules){
  for(const q of cap.pads){
    for(const v of g.vias){
      const dx=Math.abs(q.x-v[1]),dy=Math.abs(q.y-v[2]);
      const turn=!!(q.rotation%180);
      const gap=Math.hypot(Math.max(0,dx-(turn?q.height:q.width)/2),Math.max(0,dy-(turn?q.width:q.height)/2));
      if(gap<v[4]/2+(v[0]===q.net?0:rules.clearance)-.001)return false;
    }
    for(const t of g.lines)if(t[1]===q.layer&&t[0]!==q.net&&
      distanceTo(point(q),t)<Math.min(q.width,q.height)/2+t[6]/2+rules.clearance-.001)return false;
  }
  return added.every(t=>{
    for(const v of g.vias){
      const p=v.slice(1,3);
      if(v[0]===t[0]&&(near(first(t),p)||near(last(t),p)))continue;
      if(distanceTo(p,t)<(v[4]+t[6])/2+rules.clearance-.001)return false;
    }
    for(const l of g.lines){
      if(l[1]!==t[1]||l[0]===t[0])continue;
      if(segmentsIntersect(first(t),last(t),first(l),last(l))||
        Math.min(distanceTo(first(l),t),distanceTo(last(l),t),distanceTo(first(t),l),distanceTo(last(t),l))<
        (t[6]+l[6])/2-.001)return false;
    }
    for(const c of g.components)for(const p of c.pads){
      if(p.layer!==12&&p.layer!==t[1]||p.net===t[0])continue;
      if(distanceTo(point(p),t)<Math.min(p.width,p.height)/2+t[6]/2+rules.clearance-.001)return false;
    }
    return true;
  });
}
export function branchTrials(data,options,g,links,base){
  const stats={poses:0,rotations:0,mechanicalRejects:0,paths:0,clear:0,better:0};
  const ordered=links.map((link,i)=>({link,i,loop:base.loops.loops[i]}))
    .sort((a,b)=>b.loop.transitions-a.loop.transitions||b.loop.totalMm-a.loop.totalMm);
  const winners=[],seen=new Set();
  for(const {link,i,loop} of ordered){
    if(!loop.return.vias)continue;
    const cap=entry(g.components,link.key),owner=entry(g.components,link.owner);
    if(!cap||cap.locked||cap.pads.length!==2||!cap.pads.every(p=>p.layer===cap.layer&&!p.hole&&
      ['C','R','O'].includes(p.shape)&&p.rotation%90===0))continue;
    const pad=(item,key)=>item.pads.find(p=>id(item,p)===key);
    const back=pad(cap,link.returnPad),supply=pad(cap,link.supplyPad),face=cap.layer;
    const cut=terminalVia(g,cap,back);
    if(!cut||!options.groundNets.includes(back.net))continue;
    const remote=[[cut.remote,link.chipReturn]];
    const remoteBefore=measureBranches(g,remote).paths?.[0];
    if(!remoteBefore)continue;
    const feed=tracks(g,point(supply),face,supply.net);
    const exit=feed.length===1&&otherEnd(feed[0],point(supply));
    if(!exit)continue;
    const vias=g.vias.filter(v=>v!==cut.via);
    const anchors=vias.filter(v=>v[0]===back.net&&tracks(g,v.slice(1,3),face,back.net).length)
      .map(v=>v.slice(1,3)).sort((a,b)=>dist(point(back),a)-dist(point(back),b)).slice(0,6);
    const target=pad(owner,link.chipReturn);
    if(target.layer===face)anchors.push(point(target));
    if(!anchors.length)continue;
    const lines=g.lines.filter(l=>l!==feed[0]&&!cut.lines.includes(l));
    const poses=placements(data,options,g,cap,target,anchors,back,stats);
    const local=[],riskLimit=parallelRisks(g).length;
    for(const item of poses){
      const moved=point(pad(item,link.supplyPad)),sink=point(pad(item,link.returnPad));
      const up=jogs(moved,exit,supply.net,face,feed[0][6]);
      const components=g.components.map(p=>p===cap?item:p);
      for(const to of anchors)for(const ground of jogs(sink,to,back.net,face,cut.lines[0][6],options.rules.viaDiameter/2+cut.lines[0][6]/2+options.rules.clearance+1))for(const power of up){
        stats.paths++;
        const added=[...power,...ground];
        const key=boardDigest(added);
        if(seen.has(key))continue;
        seen.add(key);
        const test={...g,components,lines:[...lines,...added],vias};
        if(!plausible(test,added,item,options.rules)||parallelRisks(test).length>riskLimit)continue;
        stats.clear++;
        const loops=criticalLoops(test,links),metrics=measureCopper(test,options.groundNets);
        if(!powerGain(base,metrics,loops)||loops.loops[i].totalMm>=loop.totalMm-.001||
          loops.loops[i].transitions>=loop.transitions)continue;
        const remoteAfter=measureBranches(test,remote).paths?.[0];
        if(!remoteAfter||remoteAfter.lengthMm>remoteBefore.lengthMm+.001||
           remoteAfter.vias+remoteAfter.throughPads>remoteBefore.vias+remoteBefore.throughPads)continue;
        stats.better++;
        const change={ref:cap.ref,from:[cap.x,cap.y,cap.rotation],to:[item.x,item.y,item.rotation],
          removedVia:cut.via,remote:cut.remote,remoteBefore,remoteAfter,joinedAt:to,supply:power,return:ground,index:i};
        const tag='parallel/'+stats.paths;
        const result={...test,tag,metrics,loops,quality:{parent:g.tag,change},strategy:'feedback',
          congestion:{...test.congestion,base:tag}};
        delete result.check;
        local.push(result);
      }
    }
    local.sort((a,b)=>a.loops.transitions-b.loops.transitions||
      a.loops.loops[i].totalMm-b.loops.loops[i].totalMm||a.metrics.lengthMM-b.metrics.lengthMM);
    // Keep both control and moved poses for independent geometric validation.
    const fixed=local.find(x=>boardDigest(x.quality.change.from)===boardDigest(x.quality.change.to));
    if(fixed)winners.push(fixed);
    winners.push(...local.filter(x=>x!==fixed).slice(0,11));
    if(winners.length>=20)break;
  }
  return {winners,stats};
}

export function updateTerminalMetrics(g){
  const ids=new Map(g.components.flatMap(c=>c.pads.map(p=>[id(c,p),p])));
  const cap=g.quality.change.ref;
  const touched=g.connections.filter(d=>[d.from,d.to].some(k=>k.startsWith(cap+'.')));
  const measured=measureBranches(g,touched.map(d=>[d.from,d.to]));
  if(measured.status!=='measured'||measured.paths.some((p,i)=>p.vias>touched[i].maxVias))return null;
  const mapped=new Map(touched.map((d,i)=>{
    const leg=measured.paths[i];
    return [d,{...d,directMM:Number((dist(point(ids.get(d.from)),point(ids.get(d.to)))*.0254).toFixed(5)),
      vias:leg.vias,traceMM:leg.lengthMm}];
  }));
  return {...g,connections:g.connections.map(d=>mapped.get(d)??d)};
}

export async function refineParallel({data,options,trials,checks,prior,logical,regions,cam}){
  const {board,old,tag,base}=prior;
  const seed=trials.groups.find(g=>g.tag===tag);
  const same=(a,b)=>boardDigest(a)===boardDigest(b);
  need(seed?.congestion&&seed.status==='found'&&!seed.quality,'BRANCH_NO_SEED');
  need(checks[trials.groups.indexOf(seed)-1]?.eligible,'BRANCH_INVALID_SEED');
  need(!data.identity.contourMil&&regions.length===data.identity.regions&&
    regions.every(r=>r.ruleType?.length===1&&r.ruleType[0]===7)&&!data.identity.viaRegionsMil&&
    !data.identity.edgeContacts?.length,'BRANCH_UNSUPPORTED_BOUNDARY');
  for(const k of ['components','lines','vias','connections'])
    need(same(old[k],seed[k]),'BRANCH_REPLAY_'+k.toUpperCase());
  const links=parallelLinks(board,logical,trials.links,options.groundNets);
  const pairs=options.rules.differentialPairs??[];
  const baseline={...base,loops:criticalLoops(board,links)};
  need(baseline.loops.status==='measured'&&same(baseline.loops,criticalLoops(seed,links))&&
    !pairs.some(p=>baseline.loops.loops.some(x=>[p.positive,p.negative].some(n=>
      x.supply.net===n||x.return.net===n))),'BRANCH_MEASUREMENT_MISMATCH');
  const {winners,stats}=branchTrials(data,options,seed,links,baseline);
  const candidates=winners.map(updateTerminalMetrics).filter(Boolean);
  need(candidates.length,'BRANCH_NO_IMPROVEMENT');
  const verified=await cam({...options,trials:{...trials,groups:[trials.groups[0],...candidates]}});
  const attempts=candidates.map((c,i)=>({tag:c.tag,change:c.quality.change,metrics:c.metrics,loops:c.loops,
    eligible:verified[i].eligible,errors:verified[i].issueCount}));
  need(attempts.some(a=>a.eligible),'BRANCH_GEOMETRY_REJECTED');
  trials.powerBaseline=baseline;
  trials.quality={...baseline,baseline,parent:tag,declared:trials.links.map(ends),
    parallel:links.map(ends),stats,attempts};
  trials.links=links;
  trials.groups.push(...candidates);
  checks.push(...verified);
}
