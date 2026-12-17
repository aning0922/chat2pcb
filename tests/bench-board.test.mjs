import test from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {benchmarkFrame,measureCopper,compareLayouts} from '../src/bench-trials.mjs';
import {rankTrials,summarize,projectPairGaps} from '../src/bench-board.mjs';
import {persistedGeometry,checkPlacedGeometry,rankReopened} from '../src/bench-reopen.mjs';
import {rerouteInput,rerouteBoard} from '../src/reroute-board.mjs';
import {chooseTrial,tryControl,feedbackOptions,pickNative,poseKey,trigger,variants} from '../src/reroute-feedback.mjs';
import {benchHtml} from '../src/bench-report.mjs';

function example(){
  const smd=(x,net,number='1')=>({number,x,y:230,layer:1,rotation:0,width:20,height:20,net,hole:0,shape:'R'});
  const components=[['J1',100,[smd(100,'A')]],['R1',210,[smd(190,'A'),smd(230,'B','2')]],
    ['J2',350,[smd(350,'B')]]].map(([ref,x,pads])=>({ref,x,y:230,rotation:0,layer:1,pads}));
  const data={components,forced:['J1'],bounds:[0,0,480,460],radius:0,pours:0,lines:[],vias:[],identity:{},
    hashes:{fabrication:'example'},connectivity:{opens:[],shorts:[],unresolved:[],holesWithoutAnnulus:[]}};
  const options={locked:['J2'],primary:[],loops:[],distances:[],keepouts:[],partGapMM:.2,edgeGapMM:.3,
    rules:{width:6,clearance:6,edge:8,viaDiameter:18,viaDrill:9,widths:{}},
    states:8000,step:8,moveMM:1,rounds:3,detour:100,groundNets:[]};
  return {data,options};
}

const diagnostic=(distance=6)=>({
  status:'verified',strictErrors:[],comparison:'matched',diskHash:'digest',persisted:{matched:true,copperObjects:2,maxDeltaMil:0},
  copper:{shorts:[],opens:[],unresolved:[],slotGaps:[]},metrics:{vias:1,otherVias:1,lengthMM:100},
  loops:{status:'measured',worstMm:distance,transitions:0,loops:[{
    totalMm:distance,supply:{from:'IC.V',to:'C.1',net:'V',lengthMm:2},
    return:{from:'C.2',to:'IC.G',net:'RT',lengthMm:distance-2}}]}
});
test('only retryable native failures may switch from congestion to an independent control',()=>{
  const plan={congestion:{base:'C'}},reason={type:'slot',retry:true},failed=[{status:'incomplete'}];
  assert.equal(tryControl(plan,reason,failed),true);
  assert.equal(tryControl(plan,{type:'drc',retry:true},failed),true);
  assert.equal(tryControl({},reason,failed),false);
  assert.equal(tryControl(plan,reason,[...failed,{status:'verified'}]),false);
  for(const type of ['logical','manual','loop','audit','unmeasured'])
    assert.equal(tryControl(plan,{type,retry:true},failed),false);
  assert.equal(tryControl(plan,{...reason,retry:false},failed),false);
});

test('feedback binds the long return to its actual endpoints and distinguishes a netlist mismatch',()=>{
  const policy=feedbackOptions.parse({}),v=diagnostic(17),plan=diagnostic(6);
  assert.equal(trigger(plan,plan,policy).retry,false);
  const reason=trigger(v,plan,policy);
  assert.equal(reason.long[0].leg,'return');
  assert.equal(reason.long[0].from,'C.2');
  assert.ok(variants({step:8},reason).every(p=>Object.keys(p).sort().join()==='bidirectional,step'));
  assert.equal(trigger({...v,comparison:'mismatch'},plan,policy).retry,false);
  v.strictErrors=[{name:'Netlist Error'}];
  assert.equal(trigger(v,plan,policy).retry,false);
  v.strictErrors=[];v.loops.loops[0].supply.net='other';
  assert.throws(()=>trigger(v,plan,policy),/LOOP_BINDING_CHANGED/);
});
test('slot witness rejects a nominal success, operator limit is enforced, and a later failure preserves the best reopen',()=>{
  const a=diagnostic(18),b=diagnostic(12),lost=diagnostic(4),bad=diagnostic(2);
  bad.copper.slotGaps=[{slot:'D1',net:'DATA',passGap:false}];
  const policy=feedbackOptions.parse({});
  assert.equal(trigger(bad,a,policy).type,'slot');
  lost.persisted={matched:false,code:'REOPEN_COUNT'};
  assert.equal(pickNative([a,b,lost,bad],policy),b);
  assert.equal(pickNative([a,b,lost,bad],{maxLoopMM:10}),null);
  assert.equal(pickNative([{...b,strictErrors:[{name:'Clearance Error'}]}],policy),null);
  assert.throws(()=>feedbackOptions.parse({maxAttempts:0}));
});
test('same placement with another label or line order cannot consume another native try',()=>{
  const {data,options}=example(),trials=compareLayouts(data,options);
  const [a,b]=trials.groups;
  b.loops=diagnostic().loops;
  b.metrics={lengthMM:44,vias:0};b.status='found';
  b.check={remaining:0,issueCount:0,eligible:true};
  const seen=new Set([poseKey(a)]);
  const copy={...b,tag:'alternative',components:b.components.slice().reverse()};
  assert.equal(chooseTrial([copy],{type:'slot'},a,seen),undefined);
  const next=structuredClone(b);next.components[1].x+=1;
  assert.equal(chooseTrial([copy,next],{type:'slot'},a,seen),next);
});

test('retained locked shell can overhang, but a moved or out-of-board land cannot',()=>{
  const {data,options}=example();
  data.components[0].bounds={minX:-60,maxX:120,minY:200,maxY:260};
  const run=compareLayouts(data,{...options,strategies:['local','area']});
  assert.equal(run.strategies.length,2);
  for(const v of run.strategies){
    assert.deepEqual(v.retainedShells,['J1']);
    assert.ok(run.groups.find(g=>g.tag===v.initialTag));
  }
  data.components[0].pads[0].x=5;
  assert.equal(compareLayouts(data,options).blocked.code,'FIXED_CONFLICT');
});

test('opposite surface bodies may overlap in XY, through pads and rounded edges stay protected',()=>{
  const {data,options}=example();
  const [j,,other]=data.components;
  j.bounds={minX:80,minY:190,maxX:380,maxY:250};
  other.layer=other.pads[0].layer=2;
  assert.ok(compareLayouts(data,options).groups.length>2);
  other.pads[0].layer=12;
  assert.equal(compareLayouts(data,options).blocked.code,'FIXED_CONFLICT');
  other.pads[0].layer=2;
  data.radius=95;
  j.pads[0].x=20;j.pads[0].y=20;
  assert.equal(compareLayouts(data,options).blocked.code,'FIXED_CONFLICT');
});

test('reopen tolerates storage rounding but rejects changed copper, layers, pads and identities',()=>{
  const doc={status:'ok',layers:2,objects:[{kind:'Line',primitiveId:'w',layer:1,net:'sig',startX:30}]};
  const copy=structuredClone(doc);
  copy.objects[0].startX+=.00005;
  assert.equal(persistedGeometry(doc,copy).copperObjects,1);
  for(const patch of [{startX:30.01},{net:'else'},{primitiveId:'x'},{layer:2}]){
    assert.throws(()=>persistedGeometry(doc,{...copy,objects:[{...copy.objects[0],...patch}]}));
  }
  const {data}=example(),fresh=structuredClone(data);
  checkPlacedGeometry(data,fresh);
  fresh.components[0].pads[0].net='tampered';
  assert.throws(()=>checkPlacedGeometry(data,fresh),/REOPEN_PAD_BINDING/);
});

test('full reroute requires explicit run, a new copy and a headless-only adapter',async()=>{
  const request={source:'/a.epro',benchmarkRequest:'/bench.json',hostProject:'/host.eprj2',outputDirectory:'/new'};
  assert.equal(rerouteInput.safeParse(request).success,false);
  assert.equal(rerouteInput.safeParse({...request,action:'run',renderMode:'visible'}).success,false);
  await assert.rejects(rerouteBoard({...request,action:'run'},{headlessOnly:false}),/HEADLESS_ONLY_REQUIRED/);
});

test('an edge-port diagnostic retains physical centres and all demands without qualifying an exception',()=>{
  const {data,options}=example();
  const terminal={ref:'CAST',x:3,y:340,layer:1,rotation:0,pads:[{x:3,y:340,width:70,height:70,hole:28,
    shape:'C',number:'7',net:'A',layer:12,rotation:0,escape:[27,340]}]};
  data.components.push(terminal);
  data.identity.standalone=['CAST'];data.identity.edgeContacts=[{land:'CAST.7',portMil:[27,340]}];
  data.forced.push('CAST');
  const trials=compareLayouts(data,options),edges=trials.groups.filter(g=>g.edgeOnlyReview);
  assert.ok(edges.length>=2);
  for(const g of edges){
    assert.equal(g.coverage.demands,3);
    assert.equal(g.components.at(-1).pads[0].x,3);
    assert.ok(g.connections[0].from==='CAST.7'||g.connections[0].to==='CAST.7');
  }
  const checks=trials.groups.slice(1).map(g=>({eligible:!!g.edgeOnlyReview,remaining:0,issueCount:0,
    disconnected:{},edgeApproaches:[{land:'CAST.7',landed:true}]}));
  const report=summarize(data,{...options,groundNets:[]},trials,checks);
  assert.equal(report.edgeReview.landed,1);
  assert.equal(report.preferred,null);
});

test('standalone lands remain frozen and visible to feedback after filtering package bodies',()=>{
  const {data,options}=example();
  const c=structuredClone(data.components[0]);
  c.ref='PAD70';c.x=c.pads[0].x=401;c.pads[0].layer=12;
  data.components.push(c);
  data.identity.standalone=[c.ref];
  data.forced.push(c.ref);
  const {groups}=compareLayouts(data,options);
  assert.ok(groups.length>3);
  for(const g of groups){
    assert.deepEqual(g.components[3],groups[0].components[3]);
    if(g.tag!=='A')assert.equal(g.coverage.demands,3);
  }
});

test('removing free poses hides original origin, angle and copper while preserving local land geometry',()=>{
  const {data,options}=example();
  const before=benchmarkFrame(data,options,true);
  const r=data.components[1];
  r.x=300;r.y=370;r.rotation=90;
  r.pads.forEach((p,i)=>{p.x=300;p.y=i?390:350;p.rotation=90;});
  data.lines.push(['A',1,130,0,100,0,8]);
  assert.deepEqual(benchmarkFrame(data,options,true),before);
  assert.notEqual(benchmarkFrame(data,options,false).fingerprint,before.fingerprint);
  r.pads[0].width+=1;
  assert.notEqual(benchmarkFrame(data,options,true).fingerprint,before.fingerprint);
});

test('frozen source and blind trials stay isolated with known locks and equal budgets',()=>{
  const {data,options}=example();
  const copy=structuredClone(data),result=compareLayouts(data,options);
  assert.deepEqual(data,copy);
  const [a,b,c]=result.groups;
  assert.deepEqual(a.components,b.components);
  assert.notEqual(c.components[1].x,a.components[1].x);
  assert.equal(c.coverage.demands,2);
  for(const g of result.groups.slice(1)){
    assert.ok(g.states<=options.states);
    for(const index of [0,2])assert.deepEqual(g.components[index],a.components[index]);
  }
  const endpoints=g=>g.connections.map(({id,from,to,net,width})=>[id,from,to,net,width]).sort();
  for(const row of result.groups.slice(3))assert.deepEqual(endpoints(row),endpoints(c));
  assert.deepEqual(compareLayouts(data,options),result);
});

test('blocked initial placement retains the reference and original-placement rows',()=>{
  const {data,options}=example();
  options.keepouts=[{id:'wall',x:0,y:12,width:13,height:14}];
  const res=compareLayouts(data,options);
  assert.equal(res.groups.length,2);
  assert.ok(res.blocked);
});

test('unknown lock, rule, ambiguous land or invented supply loop cannot be evaluated',()=>{
  const {data,options}=example();
  for(const patch of [{locked:['invalid']},{groundNets:['missing']},{loops:[['J1.1','J2.1','R1.2','R1.1']]}]){
    assert.throws(()=>benchmarkFrame(data,{...options,...patch},true));
  }
  data.components[1].pads[1].number='1';
  assert.throws(()=>benchmarkFrame(data,options,true),/AMBIGUOUS_TERMINAL/);
});

test('partial copper and failed geometry never beat a longer complete result',()=>{
  const base={tag:'C',status:'found',check:{eligible:true},loops:{status:'not_applicable'},
    metrics:{otherVias:2,vias:3,lengthMM:29}};
  const invalid=[{...base,status:'incomplete'},{...base,loops:{status:'unresolved'}},{...base,check:{eligible:false}}];
  assert.equal(rankTrials(invalid),null);
  assert.equal(rankTrials([...invalid,base]),base);
  assert.equal(rankTrials([base,{...base,tag:'tie'}]),base);
});

test('the same verified pool allows separate length, loop and hole comparisons',()=>{
  const item=(worstMm,vias,lengthMM)=>({status:'found',check:{eligible:true},loops:{status:'measured',worstMm},
    metrics:{otherVias:vias,vias,lengthMM}});
  const a=item(3,2,38),b=item(4,1,45),c=item(5,3,30),pool=[a,b,c];
  assert.equal(rankTrials(pool),a);
  assert.equal(rankTrials(pool,'vias'),b);
  assert.equal(rankTrials(pool,'length'),c);
});

test('separate ground and non-ground hole counts, without counting barrel lengths',()=>{
  assert.deepEqual(measureCopper({lines:[['X',1,0,0,30,40,6]],vias:[['G'],['G'],['S']]},['G']),
    {lines:1,groundVias:2,otherVias:1,vias:3,lengthMM:1.27});
});

test('standalone report escapes labels and never asserts native acceptance',()=>{
  const {data,options}=example();
  const trials=compareLayouts(data,options);
  const checks=trials.groups.slice(1).map(()=>({eligible:true,remaining:0,issueCount:0}));
  const report=summarize(data,options,trials,checks);
  assert.equal(report.strictDrc,null);
  assert.equal(report.manufacturingReady,false);
  assert.equal(report.writable,false);
  assert.equal(report.nativeMutationRequested,false);
  report.review.push('</script><img onerror=alert(1)>');
  const page=benchHtml(report,trials,null);
  assert.equal(page.match(/<\/script>/g).length,1);
  assert.ok(!page.includes('<img onerror'));
  // Optional variants become null in standalone JSON, including an absent inspection.
  const element=()=>({value:0,parentElement:{},dataset:{},children:[],append(child){this.children.push(child);},
    replaceChildren(){this.children=[];},setAttribute(){}});
  const nodes=new Map();
  const document={createElement:element,createElementNS:element,getElementById(id){
    if(!nodes.has(id))nodes.set(id,element());
    return nodes.get(id);
  }};
  runInNewContext(page.split('<script>')[1].split('</script>')[0],{document},{timeout:1000});
  assert.ok(nodes.get('limits').children.some(child=>child.textContent===report.review.at(-1)));
});

test('group moves keep the initial offset and the original demand tree',()=>{
  const {data,options}=example();
  const part=structuredClone(data.components[1]);
  part.ref='R2';part.y+=100;
  for(const pad of part.pads)pad.y+=100;
  data.components.push(part);
  options.groups=[['R1','R2']];
  options.reconnectNets=['A'];
  const t=compareLayouts(data,options);
  const c=t.groups[2];
  const shift=t.groups.filter(g=>g.tag.startsWith('group/'));
  assert.ok(shift.length>0);
  const links=g=>g.connections.map(({net,from,to})=>[net,from,to]).sort();
  for(const g of shift){
    assert.deepEqual(links(g),links(c));
    for(const key of ['x','y','rotation'])assert.ok(Math.abs((g.components[1][key]-c.components[1][key])-
      (g.components[3][key]-c.components[3][key]))<1e-4);
  }
  const forks=t.groups.filter(g=>g.reconnect);
  assert.ok(forks.length>0);
  for(const g of forks){
    assert.equal(g.coverage.status,'complete');
    assert.deepEqual(g.components,c.components);
    assert.notDeepEqual(links(g),links(c));
    assert.equal(g.reconnect.net,'A');
    assert.ok(!g.reconnect.key.startsWith('J1.'));
  }
  const checks=t.groups.slice(1).map(g=>({eligible:!!g.reconnect,issueCount:0,remaining:0}));
  const s=summarize(data,options,t,checks);
  assert.equal(s.D,null);
  assert.ok(s.E);
  assert.equal(s.reconnectAttempts.length,forks.length);
  assert.throws(()=>compareLayouts(data,{...options,groups:[['J1','R1']]}),/BENCH_MOVE_GROUP/);
});

test('plane rules and protected ground are enforced before the search',()=>{
  const {data,options}=example();
  const plane={net:'A',gap:6,neck:6,monitor:['B']};
  Object.assign(options,{groundPlane:plane,groundNets:['A']});
  for(const item of [{gap:5},{neck:5},{monitor:['A']},{monitor:['X']}]){
    assert.throws(()=>compareLayouts(data,{...options,groundPlane:{...plane,...item}}),/BENCH_PLANE_RULES/);
  }
  assert.throws(()=>compareLayouts(data,{...options,reconnectNets:['A']}),/BENCH_RECONNECT_NET/);
  const t=compareLayouts(data,options);
  const checks=t.groups.slice(1).map(()=>({eligible:true,remaining:0,issueCount:0,
    plane:{contactGroups:{'J1.1':[[1,1]],'R1.1':[[2,1]]},stitches:[],spokes:[]}}));
  const s=summarize(data,options,t,checks);
  assert.equal(s.C.geometryPass,false);
  assert.equal(s.C.connected,1);
  assert.equal(s.D,null);
});

import {agentProjection,agentRequest,agentSummary,capturedRules} from '../src/bench-agent.mjs';

test('reference projection preserves plus-suffixed identities, shape, original order and physical endpoints',()=>{
  const {data,options}=example();
  data.components[0].ref='BAT+';
  data.forced=['BAT+'];
  data.components[1].ref='XREF0';
  const t=compareLayouts(data,options);
  const source=benchmarkFrame(data,options,false);
  const p=agentProjection(source,source.projectedRules,20);
  assert.equal(p.aliases.get('XREF0_'),'BAT+');
  assert.equal(p.aliases.get('XREF0'),'XREF0');
  assert.equal(p.board.components[0].pads[0].shape[0],'RECT');
  assert.ok(p.board.outline.points.length>20);
  assert.equal(source.components[0].ref,'BAT+');
  const c=t.groups[1];
  const {request,coverage}=agentRequest(p,source,options,c);
  assert.equal(coverage.status,'complete');
  assert.deepEqual(request.routing.demands.map(d=>d.id),c.history[0].order);
  assert.equal(request.routing.maxStates,options.states);
  assert.ok(request.routing.demands.some(d=>[d.from,d.to].includes('XREF0_.1')));
  assert.throws(()=>agentRequest(p,source,options,c,['BAT+'],{fixed:new Set(['BAT+'])}),/AGENT_GROUP_LOCK/);
});

test('partial reference paths and mixed success never turn into a reference pass',()=>{
  const run={tag:'fixed-original',group:{coverage:{demands:7},connectedEdges:0},
    solve:{report:{status:'incomplete',states:999}},partialCount:5};
  const r=agentSummary({version:'test',placements:[],runs:[run],
    hybrids:[{tag:'mixed/neutral/spread',coverage:{demands:7},connectedEdges:7,loops:{},check:{eligible:true}}]});
  assert.equal(r.routes[0].partialCount,5);
  assert.equal(r.routes[0].checked,false);
  assert.equal(r.routes[0].returned,0);
  assert.equal(r.hybrids[0].eligible,true);
  assert.equal(r.fixedOriginalVerified,false);
  assert.equal(r.independentReplanVerified,false);
  assert.equal(r.manufacturingReady,false);
});

test('a synthetic scalar profile cannot qualify as a native rule capture',async()=>{
  const {data,options}=example();
  await assert.rejects(capturedRules(data,options),/AGENT_RULE_CAPTURE_REQUIRED/);
});

import {localObjects,checkLocalCopper,parallelRisks,inspectTrackRules,sharedTrunks} from '../src/inspect-local.mjs';
import {boardDigest} from '../src/board-snapshot.mjs';

test('new trials keep all control poses and comparison sets distinct',()=>{
  const {data,options}=example(),plain=compareLayouts(data,options);
  const t=compareLayouts(data,{...options,congestion:'always'});
  assert.deepEqual(t.groups.filter(g=>!g.congestion),plain.groups);
  for(const g of t.groups.filter(g=>g.congestion)){
    const ref=plain.groups.find(x=>x.tag===g.congestion.base);
    assert.deepEqual(g.components,ref.components);
    const keys=q=>q.connections.map(x=>[x.id,x.net,x.from,x.to]).sort();
    assert.deepEqual(keys(g),keys(ref));
    assert.ok(g.states<=options.states);
  }
  const checks=t.groups.slice(1).map(g=>({eligible:g.congestion?.base==='B',
    disconnected:{},remaining:0,issues:[],issueCount:0}));
  const r=summarize(data,options,t,checks);
  assert.ok(r.congestion.attempts.length>=8);
  assert.equal(r.D,null);
  assert.ok(r.preferred.tag.startsWith('congestion/B/'));
  const g=t.groups.find(x=>x.tag===r.preferred.tag);
  assert.ok(localObjects(g,r).length);
  g.lines[0][2]+=1;
  assert.throws(()=>localObjects(g,r),/PLAN_CHANGED/);
});

test('a local inspection requires exact evidence at every edge contact and cannot waive other errors',async()=>{
  const {data,options}=example();
  const t=compareLayouts(data,{...options,congestion:'always'});
  const g=t.groups.find(x=>x.congestion);
  g.check={remaining:0,disconnected:{},issues:[['PLATED_EDGE_REVIEW','pad']],issueCount:1,eligible:false,
    edgeApproaches:[{land:'pad',landed:true}]};
  g.loops={status:'not_applicable'};
  const report=()=>({congestion:{diagnostic:{tag:g.tag},planDigest:boardDigest(g)},
    identity:{edgeContacts:[{land:'pad',portMil:[23,34]}]}});
  assert.ok(localObjects(g,report()).length);
  g.check.edgeApproaches[0].landed=false;
  assert.throws(()=>localObjects(g,report()),/EDGE_CHECK/);
  g.check.edgeApproaches[0].landed=true;
  g.check.issues[0][0]='EDGE';
  assert.throws(()=>localObjects(g,report()),/EDGE_CHECK/);
  g.check.disconnected={GND:['x']};
  assert.throws(()=>localObjects(g,report()),/INCOMPLETE/);
  await assert.rejects(rerouteBoard({action:'inspect-local'},{headlessOnly:false}),/HEADLESS_ONLY_REQUIRED/);
});

test('native line joining requires identical coverage, width, layer, net and multiplicity',()=>{
  const line=(startX,endX)=>({kind:'Line',layer:1,net:'sig',startX,startY:4,endX,endY:4,lineWidth:6});
  const plan=[line(0,4),line(4,10)];
  const route={status:'ok',engine:'local',sha256:boardDigest(plan),ids:['a','b']};
  const actual={...line(10,0),primitiveId:'new',primitiveLock:true};
  const check=(...objects)=>checkLocalCopper(plan,route,{objects}).matched;
  assert.ok(check(actual));
  for(const patch of [{endX:.001},{lineWidth:7},{layer:2},{net:'other'},{primitiveLock:false},{startY:4.1}])
    assert.ok(!check({...actual,...patch}));
  assert.ok(!check(actual,{...actual,primitiveId:'dup'}));
  assert.ok(!check({...actual,endX:5},{...actual,primitiveId:'other',startX:4}));
  assert.throws(()=>checkLocalCopper(plan,{...route,nativeResult:{success:true}},{objects:[]}),/LOCAL_RECEIPT/);
});

test('a netted bore with no annulus gets one external junction without changing terminal position',()=>{
  const {data,options}=example();
  const pad={x:155,y:230,net:'A',width:22,height:22,number:'1',rotation:0,hole:22,shape:'C',drill:[22,0,0],layer:12};
  data.components.push({ref:'X93',x:155,y:230,layer:1,rotation:0,pads:[pad]});
  data.forced.push('X93');
  const t=compareLayouts(data,{...options,congestion:'auto'});
  const candidates=t.groups.filter(g=>g.congestion?.base==='B'&&g.status==='found');
  assert.ok(candidates.length);
  for(const g of candidates){
    const [spur]=g.congestion.access;
    assert.equal(spur.id,'X93.1');
    assert.deepEqual(spur.points[0],[155,230]);
    const [x,y]=spur.points[1];
    assert.ok(Math.hypot(x-155,y-230)>11+spur.width/2);
    const hits=g.lines.filter(([net,,a,b,u,v])=>net==='A'&&
      (Math.hypot(a-155,b-230)<1e-6||Math.hypot(u-155,v-230)<1e-6));
    assert.equal(hits.length,1);
    assert.deepEqual(g.components,t.groups[0].components);
  }
});

test('fixed-width inspection respects native units, explicit overrides and the offline baseline',()=>{
  const track={unit:'mm',isSetDefault:true,form:{data:{1:{minValue:.6096,maxValue:.6096}}}};
  const config={config:{Physics:{Track:{track}}}};
  const rules={width:10,widths:{}};
  assert.deepEqual(inspectTrackRules(config,rules),{min:24,max:24,requested:10,width:24});
  assert.equal(rules.width,10);
  assert.throws(()=>inspectTrackRules(config,{...rules,widths:{'A':10}}),/NET_WIDTH_CONFLICT/);
  assert.throws(()=>inspectTrackRules(config,{...rules,width:30}),/WIDTH_CONFLICT/);
  track.unit='mil';
  track.form.data[1]={minValue:5,maxValue:100};
  assert.equal(inspectTrackRules(config,rules).width,10);
  track.form.data[2]=track.form.data[1];
  assert.equal(inspectTrackRules(config,rules),null);
  assert.equal(inspectTrackRules({},rules),null);
});

test('avoid native snapping only for nearby same-net parallel tracks on the same face',()=>{
  const lines=[['A',1,0,0,30,0,10],['A',1,3,1,21,1,10],['A',2,3,1,21,1,10],
    ['B',1,3,1,21,1,10],['A',1,35,0,60,0,10],['A',1,8,-10,8,10,10]];
  assert.deepEqual(parallelRisks({lines}),[[1,0]]);
});

import {diagnoseBindings,originalRefs,edgeReview,mechanicalReview} from '../src/board-diagnostics.mjs';
test('opposite-side through land and an ordinary hole have separate mechanical evidence',()=>{
  const data={identity:{edgeContacts:[],edgeRulesMM:{through:.28,hole:.2},mechanicalHoles:[
    {ref:'fixture',plated:true,crossesOutline:false,gapMM:.25}]},components:[
    {ref:'A',layer:1,bounds:{minX:50,minY:50,maxX:120,maxY:90},pads:[]},
    {ref:'B',layer:2,pads:[{number:'2',net:'X',layer:12,x:60,y:60,rotation:90,width:10,height:20},
      {number:'3',net:'X',layer:2,x:60,y:60,rotation:0,width:10,height:10}]}]};
  const r=mechanicalReview(data,{partGapMM:.1},{code:'FIXED_CONFLICT',ref:'B',blockers:['A']});
  assert.equal(r.holes[0].shortfallMM,.03);
  assert.equal(r.edgeContacts,0);
  assert.deepEqual(r.intrusions.map(t=>t.land),['B.2']);
  assert.equal(r.requiresAssemblyReview,true);
});

test('edge error pairs require an NC witness, two faces, an approach and the exact primitive',()=>{
  const p={id:'K1',number:'a',net:'sig',xMil:100,yMil:600};
  const e={...p,land:'P.a',kind:'plated-edge-contact',ringCoverage:[1,1],retained:.6,diameterMM:1,portMil:[135,600]};
  const contact={land:'P.a',net:'sig',port:[135,600],landed:true};
  const make=(type,id='K1')=>({errorType:'Clearance Error',errorObjType:'Board Outline to '+type,
    objs:['frame',id],pos:{x:10,y:60},explanation:{errData:{obj1Type:'Board Outline',obj2Type:type,
      obj2Suffix:'(sig): '+id,obj2:id,minDistance:0}}});
  const review=(list,actual=e,approach=contact)=>edgeReview([e],[actual],[p],{status:'ok',strict:true,userInterface:false,errors:[{count:list.length,list:[{list}]}]},[approach]);
  const errors=[make('TH Pad'),make('Hole')];
  const ok=review(errors);
  assert.equal(ok.paired,1);assert.ok(ok.fullyAttributed);assert.equal(ok.waived,0);
  for(const wrong of [[make('Hole','K2'),errors[0]],errors.slice(1),errors.concat(errors[1]),
    [errors[0],{...errors[1],pos:{x:20,y:60}}]])assert.equal(review(wrong).paired,0);
  assert.equal(review(errors,{...e,ringCoverage:[0,1]}).paired,0);
  assert.equal(review(errors,e,{...contact,landed:false}).paired,0);
  const extra=review([...errors,make('Track')]);
  assert.equal(extra.outsideErrors,1);assert.ok(!extra.fullyAttributed);
});

test('aliases use a one-to-one model and pin mapping, with raw names verified on reopen',()=>{
  const pin={number:'2',net:'D'},a={uniqueId:'x',designator:'S1',pins:[pin],footprintUuid:'pkg',
    convertToPcb:true,supplierId:'part',manufacturerPart:'ref'};
  const b={...a,designator:'NAME',footprint:{uuid:'pkg'},id:'e25',primitiveLock:false};
  const doc={status:'ok',projectUuid:'pp',documentUuid:'doc',truncated:false,components:[b]};
  const n={status:'ok',projectUuid:'pp',netlist:{projectUuid:'pp',components:[a]},comparison:{status:'matched'}};
  const r=diagnoseBindings(doc,n);
  assert.ok(r.canAlign);
  for(const patch of [{uniqueId:''},{primitiveLock:true},{manufacturerPart:'other'},{footprint:{uuid:'other'}},
    {pins:[{...pin,net:'X'}]},{pins:[]}]){
    assert.equal(diagnoseBindings({...doc,components:[{...b,...patch}]},n).canAlign,false);
  }
  assert.equal(diagnoseBindings({...doc,components:[b,b]},n).canAlign,false);
  assert.throws(()=>diagnoseBindings({...doc,projectUuid:'other'},n),/SOURCE_MISMATCH/);
  const changed={...doc,components:[{...b,designator:'S1'}]};
  assert.deepEqual(originalRefs(changed,r.aliases),doc);
  assert.equal(changed.components[0].designator,'S1');
  assert.throws(()=>originalRefs(doc,r.aliases),/ALIGNED_IDENTITY/);
  const absent=diagnoseBindings({...doc,components:[{...b,pins:[]}]},{...n,netlist:{...n.netlist,
    components:[{...a,pins:[{number:'A',net:'',name:'CC'}]}]}});
  assert.equal(absent.absent[0].assignment,'no-net-listed');assert.ok(!absent.canAlign);
});

test('only two-engine, same-pose disk evidence can rank loop, length and via alternatives',()=>{
  const live={...diagnostic(10),comparisonKey:{placement:'aa',source:'bb',nativeRules:'cc'},geometryIssues:[],
    metrics:{lengthMM:120,vias:7}};
  const local={...diagnostic(7),comparisonKey:live.comparisonKey,geometryIssues:[],inspectionOnly:true,
    status:'inspected',diskHash:'copy',local:{matched:true},metrics:{lengthMM:90,vias:12}};
  const choose=(q={},a=live,b=local)=>rankReopened([a,b],{priority:'loop',...q});
  const trial=choose();
  assert.deepEqual(trial.byPriority,{loop:1,vias:0,length:1});
  assert.equal(trial.recommended,1);assert.equal(trial.selected,null);
  assert.equal(trial.manufacturingReady,false);
  assert.equal(choose({maxVias:8}).recommended,0);
  assert.equal(choose({maxVias:4}).recommended,null);
  assert.equal(choose({maxLoopMM:6}).status,'incomplete');
  assert.equal(choose({},live,{...local,strictErrors:[{count:1}]}).recommended,0);
  assert.equal(choose({},live,{...local,local:{matched:false}}).recommended,0);
  assert.equal(choose({},live,{...local,loops:{status:'unresolved'}}).recommended,0);
  assert.throws(()=>choose({},live,{...local,diskHash:live.diskHash}),/DUPLICATE_COMPARISON/);
  assert.throws(()=>choose({},live,{...live,diskHash:'alt'}),/BOTH_ENGINES/);
  for(const key of ['placement','source','nativeRules']){
    const comparisonKey={...local.comparisonKey,[key]:'different'};
    assert.throws(()=>choose({},live,{...local,comparisonKey}),/SAME_BOARD_AND_POSE/);
  }
});

import {compareNativePair,compatInput,compatibilityBoard,remapBenchmark,verifyProposalDelta,verifyReimport} from '../src/compat-board.mjs';
import {matchDrillRecords,checkNoPourRegions,protectedViaIds} from '../src/board-diagnostics.mjs';

test('compatibility writes only via an explicit hidden capture or test and rejects unknown edits',async()=>{
  const c={action:'capture',source:'/a.epro',hostProject:'/seed.eprj2',outputDirectory:'/new'};
  await assert.rejects(compatibilityBoard(c,{}),/HEADLESS_ONLY_REQUIRED/);
  const q={action:'prepare',source:c.source,outputDirectory:'/new',captureDirectory:'/old'};
  for(const edits of [{},{ignoreDRC:true},{alignDesignators:false},{boreTrial:{ref:'D1',maxMM:2}},
    {clearOrphanOverrides:['U','U']},{restoreLands:['J'],linkHeader:'H'}])
    assert.equal(compatInput.safeParse({...q,edits}).success,false);
  assert.equal(compatInput.safeParse({...q,edits:{linkHeader:'J',boreTrial:{ref:'D',maxMM:.07}}}).success,true);
});

test('native pairing separates missing unassigned pads, changed nets and orphan overrides',()=>{
  const s={version:'2.0.0',projectId:'x',components:{u:{props:{Designator:'X',Footprint:'F',Device:'D'},
    pinInfoMap:{1:{number:'1',net:'G'},2:{number:'2',net:'',name:'X'}}}}};
  const p=structuredClone(s),u=p.components.u;
  u.props.Designator='Y';
  u.props['Standardization Check']='false';
  delete u.pinInfoMap['2'];
  const pair=compareNativePair(s,p);
  assert.deepEqual([pair.matched,pair.refs.length,pair.overrides.length,pair.missing[0].net],[1,1,1,'']);
  u.pinInfoMap[1].net='V';u.props['Standardization Check']='true';
  assert.equal(compareNativePair(s,p).different.length,1);
  assert.equal(compareNativePair(s,p).overrides.length,0);
  assert.throws(()=>compareNativePair(s,{...p,projectId:'other'}),/PAIR_SCOPE/);
  assert.throws(()=>compareNativePair(s,{...p,components:{}}),/EMPTY_NETLIST/);
});

test('compatibility checks actual preserved copper, logical pins, models, property, placement and new pads',()=>{
  const c={designator:'J',id:'j',uniqueId:'u',properties:{K:'Y'},x:5,y:5,layer:2,rotation:90,
    footprint:{uuid:'land'},device:{uuid:'d'},pins:[{number:'1',net:'A',layer:2,x:7}]};
  const old={doc:{documentUuid:'b',components:[c]},routing:{ruleConfiguration:{gap:5},objects:[{kind:'Line',x:1}]},
    connectivity:{comparison:{status:'matched'},netlist:{components:[{uniqueId:'u',pin:'1'}]}}};
  const fresh=structuredClone(old),changes=[{kind:'unassigned-land',ref:'J',pin:'2'}];
  fresh.doc.components[0].pins.push({number:'2',net:'',layer:2});
  assert.equal(verifyProposalDelta(old,fresh,changes).components[0].kept,1);
  for(const mutate of [c=>c.layer=1,c=>c.device.uuid='bad',c=>c.properties.K='N',c=>c.pins[0].x=1,
    c=>c.pins[1].net='A',c=>c.rotation=270]){
    const altered=structuredClone(fresh);
    mutate(altered.doc.components[0]);
    assert.throws(()=>verifyProposalDelta(old,altered,changes),/COMPAT_/);
  }
  const altered=structuredClone(fresh);
  altered.routing.objects[0].x=9;
  assert.throws(()=>verifyProposalDelta(old,altered,changes),/GEOMETRY_CHANGED/);
  fresh.connectivity.netlist.components[0].pin='5';
  assert.throws(()=>verifyProposalDelta(old,fresh,changes),/SCHEMATIC_CHANGED/);
});

test('reimport binds archive hash and a unique drill, rejects unproven model overrides',()=>{
  const old={boardName:'b',sourceHash:'old',holes:[{ref:'D',plated:true,diameterMM:2,xMil:1,yMil:2,gapMM:.2}]};
  const plan={boardName:'b',sourceHash:'old',sha256:'new',changes:[{kind:'mounting-hole-hypothesis',
    ref:'D',diameterMM:2,beforeMil:[1,2],afterMil:[1,4],requiredMM:.25}]};
  const pair={matched:4,models:[],onlyPcb:[],onlySchematic:[],refs:[],different:[],overrides:[],missing:[],extra:[]};
  const fresh={...old,sourceHash:'new',holes:[{...old.holes[0],yMil:4,gapMM:.25}],pair};
  verifyReimport(old,fresh,plan);
  assert.throws(()=>verifyReimport(old,{...fresh,sourceHash:'other'},plan),/BINDING/);
  for(const diff of [{xMil:1.01},{gapMM:.22},{diameterMM:1.5},{plated:false}])
    assert.throws(()=>verifyReimport(old,{...fresh,holes:[{...fresh.holes[0],...diff}]},plan),/HOLE_CHANGED/);
  pair.models.push({field:'Device'});
  assert.throws(()=>verifyReimport(old,fresh,plan),/UNPROVEN_MODEL/);
});

test('aliasing propagates through critical endpoints without unlocking repaired connectors',()=>{
  const input={locked:['S'],primary:['S'],loops:[['S.2','X.1']],groups:[['A','S']],distances:[{from:'S.2',to:'X.1'}]};
  const out=remapBenchmark(input,[{kind:'align-designator',from:'S',to:'SW1'},
    {kind:'schematic-counterpart',ref:'H'},{kind:'unassigned-land',ref:'J'}]);
  assert.deepEqual(out.locked,['SW1','H','J']);
  assert.deepEqual(out.groups,[['A','SW1']]);
  assert.deepEqual(out.loops,[['SW1.2','X.1']]);
  assert.equal(out.distances[0].from,'SW1.2');
  assert.deepEqual(input.locked,['S']);
});

test('a drill alias requires matching NC witnesses without net, annulus, slot or ambiguity',()=>{
  const part=ref=>({ref,locked:true,layer:12,x:5,y:1,pads:[{number:'1',x:5,y:1,net:'',layer:12,shape:'C',
    hole:20,width:20,height:20}]});
  const id=ref=>({standalone:[ref],mechanical:{[ref]:true},mechanicalHoles:[{ref,number:'1',xMil:5,yMil:1,
    plated:true,diameterMM:.508,crossesOutline:false}]});
  const old={components:[part('DR')]},report={identity:id('DR'),authorCopper:{holesWithoutAnnulus:['DR.1']}};
  const ex={components:[part('PAD')],identity:id('PAD'),connectivity:{holesWithoutAnnulus:['PAD.1']}};
  assert.equal(matchDrillRecords(old,report,ex).normalized.components[0].ref,'DR');
  for(const diff of [{net:'A'},{width:30},{x:5.1},{slot:true},{unplated:true},{drill:[20,0,2]}]){
    const other=structuredClone(ex);
    Object.assign(other.components[0].pads[0],diff);
    assert.deepEqual(matchDrillRecords(old,report,other).aliases,[]);
  }
  ex.identity.mechanicalHoles[0].plated=false;
  assert.deepEqual(matchDrillRecords(old,report,ex).aliases,[]);
});

test('trace-only regions must be unchanged, single no-pour rules on an unpoured board',()=>{
  const r={kind:'Region',primitiveId:'id',ruleType:[7],complexPolygon:[0,0,'L',2,3,0,0],layer:1,lineWidth:0,primitiveLock:true};
  checkNoPourRegions([r],{objects:[structuredClone(r)]});
  for(const diff of [{ruleType:[7,2]},{complexPolygon:[0,1,'L',2,3,0,0]},{layer:2},{primitiveLock:false}])
    assert.throws(()=>checkNoPourRegions([r],{objects:[{...r,...diff}]}),/RETAINED_REGION/);
  assert.throws(()=>checkNoPourRegions([r],{objects:[r,{kind:'Pour'}]}),/POUR_REQUIRES/);
  assert.throws(()=>checkNoPourRegions([r],{objects:[]}),/REGION_COUNT/);
});

import {edgeBoard,edgeScope,checkEdgeDrc,localSpacing,checkSpacingScope,requireEdgeGeometry} from '../src/edge-board.mjs';
import {motionGrid,pickAlternatives,fitBoard} from '../src/fit-board.mjs';
import {measureBranches} from '../src/loop-length.mjs';
import {recheckClosedFit} from '../src/reroute-board.mjs';

test('native experiments require hidden adapter and explicit bounded intent before touching any files',async()=>{
  const q={action:'trial',reviewRequest:'/origin.json',outputDirectory:'/new'};
  await assert.rejects(edgeBoard(q,{headlessOnly:true}),/EDGE_HIDDEN_DECLARATION/);
  await assert.rejects(edgeBoard({...q,intent:{reason:'edge',sha256:'a'.repeat(64),terminals:['a']}},{}),/EDGE_HIDDEN/);
  await assert.rejects(fitBoard({action:'test',source:'/input',outputDirectory:'/new',captureDirectory:'/old',
    hostProject:'/seed',benchmarkRequest:'/origin',motion:{ref:'X',axis:'x',maxMM:1,stepMM:.1}},{}),/FIT_HIDDEN_ONLY/);
  await assert.rejects(recheckClosedFit({}),/HEADLESS_ONLY/);
});

test('a local exception changes only outline-to-TH and outline-to-drill in a cloned nondefault rule',()=>{
  const original={config:{Spacing:{'Safe Spacing':{s:{unit:'mm',isSetDefault:true,editName:'s',
    row:['Track','TH Pad','Board Outline','Hole'],column:['Track','TH Pad','Board Outline'],
    tables:{1:{content:[[.1],[.11,.12],[.31,.32],[.4,.45,.6]]}}}}},Physics:{Track:'same'}}};
  const saved=structuredClone(original);
  const {proposed,name:label,changes}=localSpacing(original);
  const fresh=proposed.config.Spacing['Safe Spacing'][label];
  assert.deepEqual(changes.map(x=>x.previous),[.32,.6]);
  assert.deepEqual(fresh.tables[1].content,[[.1],[.11,.12],[.31,0],[.4,.45,0]]);
  assert.equal(fresh.isSetDefault,false);
  assert.deepEqual(original,saved);
  assert.throws(()=>localSpacing(proposed),/PROFILE_AMBIGUOUS/);
  delete proposed.config.Spacing['Safe Spacing'][label];
  assert.deepEqual(proposed,original);
  const selectors={status:'ok',rules:[],nets:[{name:'P','Safe Spacing':'default'}],pairs:{'Safe Spacing':[]}};
  checkSpacingScope(selectors,[{net:'P'}]);
  assert.throws(()=>checkSpacingScope(selectors,[{net:'T'}]),/EXISTING_CONSTRAINTS/);
  assert.throws(()=>checkSpacingScope({...selectors,rules:[{}]},[]),/EXISTING_CONSTRAINTS/);
  assert.throws(()=>checkSpacingScope({...selectors,nets:[{'Safe Spacing':'mine'}]},[]),/EXISTING_CONSTRAINTS/);
  selectors.pairs['Safe Spacing'].push({});
  assert.throws(()=>checkSpacingScope(selectors,[]),/EXISTING_CONSTRAINTS/);
});

test('a named edge treatment binds actual preserved IDs and excludes nearby holes and vias',()=>{
  const c={ref:'X',number:'2',net:'n',land:'X.2',xMil:1,yMil:8,diameterMM:.508,kind:'plated-edge-contact',
    retained:.625,portMil:[5,8]};
  const review={comparison:'matched',diskHash:'abc',persisted:{matched:true},local:{matched:true},
    copper:{opens:[],shorts:[],unresolved:[]},geometryIssues:['PLATED_EDGE_REVIEW'],
    mechanical:{edgeContacts:[c],attribution:{fullyAttributed:true,waived:0,paired:1,outsideErrors:0,
      contacts:[{primitiveId:'z',paired:true,land:c.land,net:'n'}]}}};
  const pad={x:1,y:8,number:'2',net:'n',layer:12,shape:'C',hole:20,width:38,height:38};
  const g={components:[{ref:'X',locked:true,pads:[pad]}],vias:[]};
  const proof={sha256:'abc',terminals:['z']};
  assert.equal(edgeScope(review,g,proof)[0].id,'z');
  assert.throws(()=>edgeScope(review,g,{...proof,sha256:'else'}),/DECLARATION_MISMATCH/);
  assert.throws(()=>edgeScope(review,g,{...proof,terminals:['w']}),/DECLARATION_MISMATCH/);
  assert.throws(()=>edgeScope(review,{...g,vias:[['n',15,10,10,15]]},proof),/NOT_ISOLATED/);
  g.components.push({ref:'Y',pads:[{...pad,x:10}]});
  assert.throws(()=>edgeScope(review,g,proof),/NOT_ISOLATED/);
  review.copper.opens.push('x');
  assert.throws(()=>edgeScope(review,g,proof),/INDEPENDENT_BLOCKER/);
});

test('the same error count on different pads cannot pass an edge control',()=>{
  const q={status:'ok',strict:true,userInterface:false,beforeRules:{},afterRules:{},errors:[]};
  const scope=[{id:'p',net:'X',x:100,y:300,radius:24}];
  const row=type=>({errorType:'Clearance Error',errorObjType:'Board Outline to '+type,pos:{x:10,y:30},objs:['p'],
    explanation:{errData:{obj1Type:'Board Outline',obj2Type:type,obj2:'p',obj2Suffix:'(X): p',minDistance:0}}});
  const group={list:[row('TH Pad'),row('Hole')]};
  q.errors.push({count:2,list:[group]});
  assert.equal(checkEdgeDrc(q,scope,{}),2);
  assert.throws(()=>checkEdgeDrc(q,[],{}),/DRC_COUNT/);
  group.list[1]=row('TH Pad');
  assert.throws(()=>checkEdgeDrc(q,scope,{}),/DRC_TARGET/);
  group.list[1]=row('Hole');
  group.list[1].explanation.errData.obj2='other';
  assert.throws(()=>checkEdgeDrc(q,scope,{}),/DRC_TARGET/);
});

test('mechanical sweep keeps orientation, respects axis, bounds and never overrides a native lock',()=>{
  const pin={x:120,y:120,width:20,height:20,rotation:0,net:'A',layer:12,hole:10};
  const bounds={minX:108,minY:107,maxX:132,maxY:133};
  const a={ref:'J',x:120,y:120,layer:2,pads:[pin],bounds};
  const b={ref:'X',x:120,y:120,layer:1,pads:[],bounds};
  const data={components:[a,b],forced:[],identity:{standalone:[]},bounds:[0,0,300,300]};
  const profile={partGapMM:.2,edgeGapMM:.3,rules:{edge:10,clearance:6},locked:['J','X']};
  const q={ref:'J',axis:'x',maxMM:1.27,stepMM:.254,samples:3};
  const moves=motionGrid(data,profile,q);
  assert.equal(moves.length,3);
  assert.ok(moves.every(x=>x.before[0]===120&&x.after[1]===120&&x.moveMM<=1.27&&x.fixedGapMM>=.2));
  assert.deepEqual(motionGrid(data,profile,{...q,maxMM:.25}),[]);
  assert.throws(()=>motionGrid({...data,forced:['J']},profile,q),/ANCHOR_LOCKED/);
  assert.throws(()=>motionGrid(data,{...profile,locked:['X']},q),/ANCHOR_LOCKED/);
});

test('a deterministic shortlist considers via count, displacement and routed length only among eligible options',()=>{
  const rows=[[1,9,3],[3,6,1],[2,4,2],[0,2,.3]].map(([vias,lengthMM,moveMM],index)=>
    ({index,vias,lengthMM,moveMM,eligible:index<3}));
  assert.deepEqual(pickAlternatives(rows,3).map(x=>x.index),[0,1,2]);
  assert.deepEqual(pickAlternatives(rows,1),[rows[0]]);
  assert.deepEqual(pickAlternatives([rows[3]],2),[]);
});

test('actual branch measurement requires a real layer transition and matching pin nets',()=>{
  const v={components:[{ref:'J',pads:[{x:0,y:5,number:'1',net:'Z',layer:1}]},
    {ref:'K',pads:[{x:100,y:5,number:'2',net:'Z',layer:2}]}],lines:[['Z',1,0,5,50,5],['Z',2,50,5,100,5]],vias:[]};
  const legs=[['J.1','K.2']];
  assert.equal(measureBranches(v,legs).status,'unresolved');
  v.vias.push(['Z',50,5,10,20]);
  const r=measureBranches(v,legs);
  assert.equal(r.paths[0].vias,1);
  assert.equal(r.paths[0].lengthMm,2.54);
  v.components[1].pads[0].net='Y';
  assert.equal(measureBranches(v,legs).status,'unresolved');
});

test('corner process trials require a complete arc crossing and keep all manufacturing flags',()=>{
  const pad={land:'Z.7',net:'IN'};
  const row={...pad,flags:['CURVE_OR_CORNER'],arc:{crossingMM:1.21,toTangentMM:.6,entirelyOnArc:true}};
  const guard=contact=>requireEdgeGeometry({sizeOK:true,contacts:[contact]},[pad]);
  guard(row);
  assert.throws(()=>guard({...row,arc:{...row.arc,entirelyOnArc:false}}),/GEOMETRY_REVIEW/);
  assert.throws(()=>guard({...row,flags:['BORE_DIAMETER']}),/GEOMETRY_REVIEW/);
  assert.throws(()=>guard({...row,flags:['CURVE_OR_CORNER','HOLE_SPACING']}),/GEOMETRY_REVIEW/);
  assert.throws(()=>guard({...row,land:'Z.8'}),/GEOMETRY_REVIEW/);
});

test('retained holes need unique locked unowned through vias at the exact drill positions',()=>{
  const proof={id:'x',x:20,y:30,hole:10,diameter:20};
  const via={kind:'Via',primitiveId:'x',primitiveLock:true,net:'',x:20,y:30,viaType:0,holeDiameter:10,diameter:20};
  const check=(...objects)=>protectedViaIds([proof],{objects});
  assert.deepEqual([...check(via)],['x']);
  for(const patch of [{net:'VCC'},{componentOwnership:{}},{x:20.001},{primitiveLock:false},{primitiveId:'y'},
    {holeDiameter:9},{diameter:21},{viaType:1},{kind:'Line'}])
    assert.throws(()=>check({...via,...patch}),/PROTECTED_VIA_CHANGED/);
  assert.throws(()=>check(via,via),/PROTECTED_VIA_CHANGED/);
  assert.throws(()=>check(),/PROTECTED_VIA_CHANGED/);
});

test('closed region equivalence permits a changed winding but no vertex shift',()=>{
  const r={kind:'Region',primitiveId:'x',ruleType:[7],complexPolygon:[0,0,'L',3,0,3,4,0,4,0,0],
    layer:1,lineWidth:0,primitiveLock:true};
  const check=complexPolygon=>checkNoPourRegions([r],{objects:[{...r,complexPolygon}]});
  check([3,4,'L',3,0,0,0,0,4,3,4]);
  assert.throws(()=>check([3,4,'L',3,0,0,0,0,3.999,3,4]),/RETAINED_REGION/);
});

test('an equal-width duplicate trunk needs both bridges and no intervening pin or via',()=>{
  const lines=[[0,0,10,0],[0,1,10,1],[0,0,0,1],[10,0,10,1]].map(p=>['N',1,...p,6]);
  const components=[{pads:[{x:0,y:0},{x:10,y:1}]}];
  const g={lines,components,vias:[]};
  assert.deepEqual(sharedTrunks(g).lines,[lines[0],lines[3]]);
  assert.equal(sharedTrunks({...g,lines:lines.slice(0,3)}),undefined);
  assert.equal(sharedTrunks({...g,vias:[['N',0,1],['N',10,0]]}),undefined);
  for(const patch of [{0:'S'},{1:2},{6:5}]){
    const other=structuredClone(g);
    Object.assign(other.lines[1],patch);
    assert.equal(sharedTrunks(other),undefined);
  }
});

test('reversed diagonal intersection can round to either nearest half-grid tie only',()=>{
  const planned={kind:'Line',net:'N',layer:1,lineWidth:6,startX:0,startY:0,endX:2.00005,endY:2.00005};
  const expect=(line,patch)=>{
    const route={status:'ok',engine:'local',sha256:boardDigest([line]),ids:['old']};
    return checkLocalCopper([line],route,{objects:[{...line,primitiveId:'new',primitiveLock:true,
      startX:2.0001,startY:2,endX:0,endY:0,...patch}]});
  };
  assert.equal(expect(planned).halfGridEndpoints,1);
  assert.ok(expect(planned).matched);
  assert.ok(!expect({...planned,endY:2.0001}).matched);
  for(const patch of [{startX:2.0002},{net:'B'},{lineWidth:5},{primitiveLock:false},{layer:2}]){
    assert.ok(!expect(planned,patch).matched);
  }
});

test('differential spacing needs the declared polarity, one active table and a legal pair width',()=>{
  const table=data=>({status:1,data:{1:data}});
  const form={strokeWidthTables:table({minValue:.127,maxValue:.508}),diffPairSpacingTables:table({minValue:.1524})};
  const defaults={a:{unit:'mm',isSetDefault:true,form}};
  const config={config:{Physics:{'Differential Pair':defaults}}};
  const pair={name:'data',positive:'$anon1',negative:'D-'};
  const project=(pairs=[pair],widths={})=>projectPairGaps(pairs,config,{width:10,widths});
  assert.equal(project()[0].minGapMil,6);
  assert.throws(()=>project([pair,pair]),/DIFFERENTIAL_WIDTH_OR_NET/);
  assert.throws(()=>project([pair],{'D-':22}),/DIFFERENTIAL_WIDTH_OR_NET/);
  defaults.b=defaults.a;
  assert.throws(()=>project(),/DIFFERENTIAL_RULE/);
  delete defaults.b;
  form.diffPairSpacingTables.status=0;
  assert.throws(()=>project(),/DIFFERENTIAL_RULE/);
});

import {compareAssignments} from '../src/facts.mjs';
import {sourceAdvice} from '../src/compat-board.mjs';
import {denseSeed,placementSeeds} from '../src/reroute-feedback.mjs';

test('only explicitly excluded, separately identified all-NC parts may be assembly only',()=>{
  const component={uniqueId:'ic',designator:'U2',addIntoPcb:false,device:{uuid:'dev'},footprint:{uuid:'f'},
    supplierId:'C1',manufacturerPart:'amp',pins:[{number:'1',net:null,noConnected:true}]};
  const holder={uniqueId:'sock',designator:'SK1',pins:[{number:'1',net:'V'}]};
  const netlist={issues:[],counts:{pins:1},components:[{...holder,convertToPcb:true}]};
  const check=(extra,pcb=[holder])=>compareAssignments(netlist,[{components:[holder,extra]}],{components:pcb});
  assert.equal(check(component).status,'matched');
  assert.equal(check(component).assemblyOnly[0].bomVerified,false);
  for(const diff of [{addIntoPcb:null},{addIntoPcb:true},{pins:[{number:'1',net:'V',noConnected:true}]},
    {pins:[{number:'1',net:''}]},{supplierId:null},{designator:'SK1'}])
    assert.equal(check({...component,...diff}).status,'unknown');
  assert.notEqual(check(component,[holder,component]).status,'matched');
});

test('socket proposals require all labelled pins on one distinct holder',()=>{
  const part=(ref,names,wired)=>({props:{Designator:ref,'Supplier Footprint':'DIP-4'},
    pinInfoMap:Object.fromEntries(names.map((name,i)=>[String(i+1),{name,net:wired?name:'',number:String(i+1)}]))});
  const names=['IN','OUT','VCC','GND'];
  const a={version:'2.0.0',projectId:'id',components:{u:part('U2',names,false),s:part('SK1',names,true)}};
  const b=structuredClone(a);delete b.components.u;
  const hints=()=>sourceAdvice(a,b,compareNativePair(a,b),{});
  assert.deepEqual(hints()[0].edits.socketed,{part:'U2',socket:'SK1'});
  a.components.u.pinInfoMap['1'].net='live';assert.deepEqual(hints(),[]);
  a.components.u.pinInfoMap['1'].net='';b.components.s.pinInfoMap['2'].net='GND';
  assert.deepEqual(hints(),[]);
});

test('length projection respects tolerance units and cannot infer an absent rule',()=>{
  const table=data=>({status:1,data:{1:data}});
  const form={strokeWidthTables:table({minValue:5,maxValue:20}),diffPairSpacingTables:table({minValue:6}),
    toleranceUnit:'mm',differentailPairLenTolerMax:.254};
  const config={config:{Physics:{'Differential Pair':{d:{unit:'mil',isSetDefault:true,form}}}}};
  const run=()=>projectPairGaps([{positive:'a',negative:'b'}],config,{width:6,widths:{}});
  assert.equal(run()[0].toleranceMil,10);
  form.toleranceUnit='unknown';assert.throws(run,/DIFFERENTIAL_RULE_REQUIRED/);
  delete form.differentailPairLenTolerMax;assert.equal(run()[0].toleranceMil,undefined);
});

test('a dense placement-only trial cannot authorize partial copper or bypass a bad netlist',()=>{
  const g={tag:'trial',status:'incomplete',congestion:{},coverage:{status:'complete',demands:60},connectedEdges:52,
    connections:Array.from({length:60},(_,i)=>({id:String(i),from:'a'+i,to:'b'+i,net:'x'})),
    check:{eligible:false,remaining:8,issueCount:0},components:[],loops:{status:'measured',loops:[{}]},metrics:{vias:1}};
  const report={profile:{denseFeedback:true,nativeSpacing:true},bindings:{comparison:'matched'},identity:{},authorCopper:{}};
  assert.ok(denseSeed(g));
  assert.equal(placementSeeds(report,{groups:[g]})[0].placementOnly,true);
  assert.equal(placementSeeds({...report,bindings:{comparison:'unknown'}},{groups:[g]}).length,0);
  for(const patch of [{check:{eligible:false,remaining:1,issueCount:1}},{connections:[]},{connectedEdges:10},
    {deferred:['x']},{loops:{status:'unresolved'}}])assert.ok(!denseSeed({...g,...patch}));
});

test('trunk fanout preserves layer and pins and only removes a via spur with interior contact',()=>{
  const lines=[[0,0,40,0],[1,1,22,1],[0,0,1,1]].map(p=>['X',2,...p,8]);
  const g={lines,vias:[['X',22,1,6,14]],components:[{pads:[{x:0,y:0}]}]};
  assert.equal(sharedTrunks(g,true).lines.length,1);
  for(const via of [['X',22,1,5,9],['Y',22,1,6,14],['X',20,1,6,14]])
    assert.notEqual(sharedTrunks({...g,vias:[via]},true)?.lines.length,1);
  const out=sharedTrunks({...g,vias:[],components:[]},true);
  assert.ok(out.added.length===2&&out.added.every(l=>l[0]==='X'&&l[1]===2&&l[6]===8));
});

import {qualityGain} from '../src/bench-trials.mjs';

test('compact placement is deterministic and retains connectors and both components of the net tree',()=>{
  const {data,options}=example();
  const a=compareLayouts(data,{...options,strategies:['compact'],compactVariant:3});
  const b=compareLayouts(data,{...options,strategies:['compact'],compactVariant:3});
  assert.equal(a.strategies[0].initialTag,'C');
  assert.deepEqual(a.groups[2].components,b.groups[2].components);
  for(const ref of ['J1','J2']){
    const get=g=>g.components.find(c=>c.ref===ref);
    assert.deepEqual(get(a.groups[2]),get(a.groups[0]));
  }
  assert.equal(a.groups[2].coverage.demands,a.groups[1].coverage.demands);
});

test('via count cannot mask longer supply or return legs or a changed terminal',()=>{
  const supply={from:'U.1',to:'C.1',net:'V',lengthMm:6};
  const back={from:'C.2',to:'U.2',net:'G',lengthMm:5};
  const original={status:'measured',worstMm:11,transitions:1,loops:[{supply,return:back,transitions:1}]};
  const seed={lines:[['G',1,0,0,100,0,6]],vias:[['G'],['V']]};
  const wins=(leg,changes={},lengthMM=2.54)=>qualityGain(seed,original,{vias:1,lengthMM},
    {...original,loops:[{supply:{...supply,...leg},return:{...back,...changes},transitions:1}]},['G']);
  assert.equal(wins({}),true);
  assert.equal(wins({lengthMm:2},{lengthMm:5.1}),false);
  assert.equal(wins({from:'U.2'}),false);
  assert.equal(wins({lengthMm:6.01},{lengthMm:1}),false);
  assert.equal(wins({},{},3),false);
});

test('contact trials and passive relinks cannot be silently combined with unrelated edits',()=>{
  const q={action:'prepare',source:'/a.epro',captureDirectory:'/capture',outputDirectory:'/new'};
  const flexContacts={insetMM:.08};
  const allowed=edits=>compatInput.safeParse({...q,edits}).success;
  assert.ok(allowed({flexContacts})&&allowed({reconcilePassives:true,backPassives:['C6']}));
  for(const edits of [{flexContacts,backPassives:['C5']},{flexContacts:{insetMM:.5}},{flexContacts,alignDesignators:true},
    {backPassives:['C5','C5']},{reconcilePassives:true,unwrapWireSegments:true},{reconcilePassives:true,ignoreNames:true}])
    assert.equal(allowed(edits),false);
});

import {retainedQuality} from '../src/bench-reopen.mjs';
test('fresh copper must retain the measured gain even when connectivity is unchanged',()=>{
  const leg={from:'Q.1',to:'R.2',net:'V',lengthMm:3};
  const loops={status:'measured',loops:[{supply:leg,return:{...leg,net:'G'},transitions:0}],transitions:0,worstMm:6};
  const ref={viaCount:6,originalMM:30,loops};
  assert.ok(retainedQuality(ref,{vias:5,lengthMM:30},loops));
  assert.ok(!retainedQuality(ref,{vias:6,lengthMM:30},loops));
  assert.ok(!retainedQuality(ref,{vias:5,lengthMM:31},loops));
  const moved=structuredClone(loops);
  moved.loops[0].return.lengthMm+=.05;
  assert.ok(!retainedQuality(ref,{vias:5,lengthMM:30},moved));
});
