import test from 'node:test';
import assert from 'node:assert/strict';
import {routeSequential} from '../src/joint-grid.mjs';
import {splitTraces} from '../src/joint-copper.mjs';
import {isImprovement,reliefTarget} from '../src/placement-preview.mjs';

function crossing(){
  const components=[['left','A',30,100],['right','A',270,100],['south','B',150,85],['north','B',150,115]]
    .map(([ref,net,x,y])=>({ref,locked:true,pads:[{padNumber:'1',center:[x,y],layer:1,width:10,height:10,rotation:0,net}]}));
  const board={components,outline:{bbox:{minX:0,minY:0,maxX:300,maxY:220}},
    rules:{clearance:5,trackTrack:5,copperToEdge:5,viaDiameter:16,viaDrill:8}};
  const d=(net,from,to)=>({id:net,net,from:from+'.1',to:to+'.1',width:4,layers:[1],maxVias:0});
  const demands=[d('A','left','right'),d('B','north','south')];
  return {board,request:{maxStates:60000,routing:{maxStates:50000,step:10,maxDetour:40,demands}}};
}
test('two individually legal traces compete for a channel, a changed order solves it without a via',()=>{
  const {board,request}=crossing(),ds=request.routing.demands;
  for(const d of ds)assert.equal(routeSequential(board,request,[d]).status,'found');
  const first=routeSequential(board,request);
  assert.equal(first.status,'incomplete');
  assert.equal(first.failed,'B');
  assert.ok(first.trace.at(-1).blockers.some(([id])=>id==='A'));
  const second=routeSequential(board,request,ds.slice().reverse());
  assert.equal(second.status,'found');
  assert.equal(second.routes.length,2);
  assert.equal(second.routes.flatMap(x=>x.vias??[]).length,0);
  request.routing.maxDetour=0;
  assert.equal(routeSequential(board,request,ds.slice().reverse()).status,'incomplete');
});
test('grid never upgrades a zero-via success or treats exhausted work as complete',()=>{
  const {board,request}=crossing();
  request.routing.demands=request.routing.demands.slice(0,1);
  Object.assign(request.routing.demands[0],{maxVias:2,layers:[1,2]});
  const v=routeSequential(board,request);
  assert.equal(v.status,'found');
  assert.deepEqual(v.trace.map(r=>r.cap),[0]);
  const stop=routeSequential(board,request,undefined,{remaining:0});
  assert.equal(stop.status,'incomplete');assert.equal(stop.states,0);
  const abort=new AbortController();abort.abort();
  assert.throws(()=>routeSequential(board,request,undefined,{signal:abort.signal}),{name:'AbortError'});
});
test('same-net overlaps, pad and via junctions split once, different layers stay separate',()=>{
  const route=(points,layer=1)=>({net:'OUT',width:8,layer,points});
  const lines=splitTraces([route([[0,0],[30,0]]),route([[30,0],[10,0]]),
    route([[15,-5],[15,5]]),route([[10,-10],[10,10]],2)],[{net:'OUT',at:[25,0]}],[{net:'OUT',layer:1,x:5,y:0}]);
  assert.equal(lines.length,8);
  assert.equal(lines.filter(l=>l.layer===2).length,1);
  assert.equal(lines.reduce((n,l)=>n+Math.hypot(l.endX-l.startX,l.endY-l.startY),0),60);
});
test('a via reduction cannot override an increased critical return or a missing verification',()=>{
  const a={critical:{return:{length:50,vias:0}},newVias:4,bends:10,uniqueLength:700};
  assert.equal(isImprovement({...a,newVias:3},a),true);
  assert.equal(isImprovement({...a,newVias:3,critical:{return:{length:55,vias:0}}},a),false);
  assert.equal(isImprovement(null,a),false);
  assert.equal(isImprovement(a,a),false);
});
test('movable supply cap selected by observed via usage, never by designator or by a fixed position',()=>{
  const cap={key:'part',ref:'Z77',terminals:[{},{}]};
  const snapshot={components:[cap,{key:'port',ref:'X8'}],roles:{links:[{key:'part',type:'supplyCapacitor',intent:'supplyCapacitor'}],interfaces:[{key:'port'}]}};
  const request={routing:{demands:[{id:'rail',net:'power',from:'Z77.2',to:'X8.3'}]}};
  const routes=[{demandId:'rail',vias:[{}]}];
  assert.equal(reliefTarget(snapshot,request,[]),undefined);
  assert.equal(reliefTarget(snapshot,request,routes).key,'part');
  cap.locked=true;
  assert.equal(reliefTarget(snapshot,request,routes),undefined);
});

test('a legal drill must not launch a wider track from a blocked cell on the destination layer',()=>{
  const part=(ref,net,layer,x,width,height)=>({ref,pads:[{padNumber:'1',layer,center:[x,60],net,width,height,rotation:0}]});
  const board={outline:{bbox:{minX:0,minY:0,maxX:340,maxY:120}},
    components:[part('A','V',2,40,12,12),part('B','V',1,170,10,10),part('C','X',1,65,113,98)],
    rules:{viaDiameter:24,viaDrill:12,trackTrack:6,clearance:6,copperToEdge:6}};
  const trial=(width,maxDetour=65)=>routeSequential(board,{maxStates:30001,routing:{step:10,maxStates:30000,maxDetour,
    demands:[{id:'link',from:'A.1',to:'B.1',net:'V',layers:[1,2],width,maxVias:1}]}});
  // At (140,60) the annulus clears C by 6.5 mil. The 25.6 mil trace
  // emerging on layer 1 would leave only 5.7 mil. With one narrow lane
  // other sites are blocked. A wider search can move the via sideways.
  const moved=trial(25.6);
  assert.equal(moved.status,'found');
  assert.ok(moved.routes[0].vias[0].at[0]-121.5>=6+25.6/2);
  assert.equal(trial(25.6,5).status,'incomplete');
  assert.equal(trial(8,5).status,'found');
});

import {routeCongestion} from '../src/congestion.mjs';
import {boardDigest} from '../src/board-snapshot.mjs';

test('an obstructed exit commits only after it and the displaced connection fit together',()=>{
  const {board,request}=crossing(),before=boardDigest({board,request});
  const result=routeCongestion(board,request);
  assert.equal(result.initial,1);
  assert.equal(result.status,'found');
  assert.deepEqual(result.routes.map(r=>r.demandId).sort(),['A','B']);
  const last=result.repairs.at(-1);
  assert.ok(last.ok);
  assert.deepEqual(last.removed,['A']);
  assert.equal(last.after,boardDigest(result.routes));
  assert.equal(result.states,result.trace.reduce((s,r)=>s+r.states,0));
  assert.deepEqual(routeCongestion(board,request),result);
  assert.equal(boardDigest({board,request}),before);
});

test('an unsuccessful restoration rolls back and a declared critical route cannot be displaced',()=>{
  const {board,request}=crossing();
  request.routing.maxDetour=0;
  const partial=routeCongestion(board,request);
  assert.equal(partial.status,'incomplete');
  assert.deepEqual(partial.missing,['B']);
  assert.ok(partial.repairs.some(t=>t.removed.length&&t.blocked==='A'));
  assert.ok(partial.repairs.every(t=>!t.ok&&t.before===t.after&&t.after===boardDigest(partial.routes)));
  request.routing.maxDetour=40;
  for(const kind of ['return-0','supply-0']){
    request.routing.demands[0].id=kind;
    const r=routeCongestion(board,request);
    assert.ok(r.repairs.every(t=>!t.removed.length));
    assert.equal(r.routes[0].demandId,kind);
  }
});

test('congestion uses a single state cap per trial and rejects occupied boards or incomplete demand sets',()=>{
  const {board,request}=crossing();
  for(const remaining of [0,1,24,90]){
    const r=routeCongestion(board,request,undefined,{remaining});
    assert.ok(r.states<=remaining);
    assert.equal(r.routes.length+r.missing.length,2);
  }
  const abort=new AbortController();abort.abort();
  assert.throws(()=>routeCongestion(board,request,undefined,{signal:abort.signal}),{name:'AbortError'});
  const [d]=request.routing.demands;
  for(const order of [[d],[d,d]])assert.throws(()=>routeCongestion(board,request,order),/COVERAGE/);
  assert.throws(()=>routeCongestion({...board,copper:{lines:[{net:'A'}]}},request),/EMPTY_BOARD/);
  d.net='other';
  assert.throws(()=>routeCongestion(board,request),/TERMINALS/);
});

import {trimVias} from '../src/congestion.mjs';

test('post-route minimization uses only the remaining same-board geometry and keeps the control intact',()=>{
  const {board,request}=crossing();
  board.components=board.components.slice(0,2);
  const d={...request.routing.demands[0],maxVias:2,layers:[1,2]};
  request.routing.demands=[d];
  const leg=(layer,x,y)=>({layer,points:[[x,100],[y,100]],width:4,net:'A'});
  const original={status:'found',routes:[{demandId:'A',routes:[leg(1,30,90),leg(2,90,180),leg(1,180,270)],
    vias:[90,180].map(x=>({net:'A',at:[x,100],diameter:16,drill:8}))}]};
  const before=boardDigest(original);
  const reduced=trimVias(board,request,original);
  assert.equal(reduced.changes[0].newVias,0);
  assert.equal(reduced.routes[0].routes[0].layer,1);
  assert.equal(before,boardDigest(original));
  assert.equal(reduced.states,reduced.trace.reduce((s,t)=>s+t.states,0));
  assert.throws(()=>trimVias({...board,tracks:[{}]},request,original),/DETACHED/);
  assert.throws(()=>trimVias(board,request,{...original,routes:[]}),/COVERAGE/);
  const ac=new AbortController();ac.abort();
  assert.throws(()=>trimVias(board,request,original,{signal:ac.signal}),{name:'AbortError'});
});

test('a shared via belongs to an existing equal-width branch, never a critical or cross-net route',()=>{
  const component=(ref,x,y,layer)=>({ref,pads:[{net:'V',padNumber:'1',center:[x,y],width:8,height:8,layer,rotation:0}]});
  const {board,request}=crossing();
  board.components=[component('P',230,100,1),component('A',50,70,2),component('B',50,130,2)];
  const build=(id,width=4)=>{
    const demands=['A','B'].map((ref,i)=>({net:'V',id:i?id:'lead',from:ref+'.1',to:'P.1',width:i?width:4,layers:[1,2],maxVias:1}));
    const routes=demands.map((d,i)=>{
      const y=i?130:70;
      return {demandId:d.id,routes:[{net:'V',width:d.width,layer:2,points:[[50,y],[125,y]]},
        {net:'V',width:d.width,layer:1,points:[[125,y],[155,100],[230,100]]}],
        vias:[{fromLayer:2,toLayer:1,net:'V',diameter:16,drill:8,at:[125,y]}]};
    });
    request.routing.demands=demands;
    return trimVias(board,request,{status:'found',routes});
  };
  const r=build('other');
  assert.equal(r.changes.length,1);
  assert.ok(r.changes[0].reusedFrom);
  assert.deepEqual(r.routes[0].vias[0].at,r.routes[1].vias[0].at);
  assert.equal(r.routes.flatMap(p=>p.vias).filter(q=>!q.reusedFrom).length,1);
  assert.equal(build('return-0').changes.length,0);
  assert.equal(build('other',6).changes.length,0);
});
