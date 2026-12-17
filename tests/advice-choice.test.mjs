import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackSignature} from '../src/advice-replay.mjs';
import {chooseMeasured,measuredReasons} from '../src/advice-choice.mjs';

const facts={id:0,sha256:'base',session:'a',board:'base',net:'EN',vias:8,targetVias:2,transitions:2,totalMm:110,
  driveMm:23,gaps:{EN:6,D:1},targetCoverage:44,cost:200,issues:[],loops:{bypass:{lengthMm:4,vias:0}},
  returns:[{start:'Q3.2',end:'U2.4',mm:9,transitions:0}]};
const improved={...facts,id:5,sha256:'new',session:'b',board:'new',targetCoverage:93,driveMm:24,transitions:0,
  vias:6,targetVias:0,totalMm:113,gaps:{EN:.6,D:1},cost:187};

test('copper geometry survives line reversal and identity changes only',()=>{
 const line={kind:'Line',primitiveId:'a',net:'P',layer:1,lineWidth:6,startX:2,startY:-3,endX:6,endY:-2};
 const via={kind:'Via',viaType:0,x:6,y:-2,diameter:21,holeDiameter:10,net:'P'};
 const sig=trackSignature([line,via]);
 assert.deepEqual(sig,trackSignature([via,{...line,primitiveId:'b',startX:6,startY:-2,endX:2,endY:-3}]));
 for(const o of [{...line,lineWidth:7},{...line,layer:2},{...line,net:'D'},{...line,endY:-2.0001}])
   assert.notDeepEqual(sig,trackSignature([o,via]));
 assert.notDeepEqual(sig,trackSignature([line,{...via,holeDiameter:9}]));
});

test('a measured gain must survive every reference, path and quality guard',()=>{
 assert.deepEqual(measuredReasons(facts,improved),[]);
 for(const fields of [{vias:8},{transitions:2},{driveMm:29},{targetVias:1},{issues:['paste']},{returns:[]},
    {gaps:{EN:2,D:1.3}},{targetCoverage:0},{loops:{}},{totalMm:132},{cost:200},{gaps:{EN:.2}}]){
  const outcome=chooseMeasured(facts,[{...improved,...fields}],[5]);
  assert.equal(outcome.selected,0);
  assert.equal(outcome.board,'base');
 }
});
test('independent reopens are required and the lowest passing measured cost wins',()=>{
 const alt={...improved,id:8,session:'c',board:'eight',sha256:'other',cost:185};
 assert.equal(chooseMeasured(facts,[improved,alt],[5,8]).selected,8);
 assert.equal(chooseMeasured(facts,[],[]).selected,0);
 for(const list of [[improved],[improved,improved],[improved,{...alt,session:'b'}],[alt,improved]])
   assert.throws(()=>chooseMeasured(facts,list,[5,8]),{code:'ADVICE_INCOMPLETE'});
});

import {powerCost,powerComparison} from '../src/advice-power.mjs';
import {effectiveRequest,powerTargets} from '../src/advice-branch.mjs';
test('a power shortcut must pay for all new transitions and protect each neighboring return',()=>{
 const driver={start:'M4.S',end:'U8.4',mm:34,transitions:0};
 const header={...driver,start:'X1.4',mm:17};
 const leg={lengthMm:6,vias:0};
 const a={totalMm:188,vias:10,returns:[driver,header],loops:{feed:leg,entry:leg,bypass:leg,distribution:leg},gaps:{SCL:1}};
 const b={...a,vias:12,returns:[header,{...driver,mm:11,transitions:2}]};
 assert(powerCost(a)>powerCost(b));assert.deepEqual(powerComparison(a,b).reasons,[]);
 for(const r of [{...header,mm:17.02},{...header,mm:16,transitions:1},{...header,end:'X2'},{...header,mm:NaN},
    {...header,transitions:-1},driver])assert(powerComparison(a,{...b,returns:[b.returns[1],r]}).reasons.length);
 for(const t of [{vias:13},{totalMm:199},{gaps:{}},{loops:{}},{returns:[]}])
    assert(powerComparison(a,{...b,...t}).reasons.length);
});
test('a reattached edge cannot change routing width, layers, via allowance or net',()=>{
 const d={id:'net-7',net:'GND',from:'C5.1',to:'U1.14',width:10,layers:[1,2],maxVias:2};
 const q={routing:{demands:[d]}};
 const adapt=p=>effectiveRequest(q,{adjustedDemands:[{...d,from:'C8.2',...p}]});
 assert.equal(adapt({}).routing.demands[0].from,'C8.2');
 for(const p of [{width:8},{layers:[1]},{net:'TX'},{id:'net-1'},{maxVias:3}])assert.throws(()=>adapt(p));
 const profile={sections:{feed:[['B1.1','B2.1'],['B2.2','B1.2']]}};
 const plan={nodes:{VDD:['B1.1','B2.1'],GND:['B1.2','B2.2','Q4.2','U2.14']}};
 assert.equal(powerTargets(plan,profile,{returns:[['Q4.2','U2.14']]}).length,3);
 assert.throws(()=>powerTargets(plan,profile,{returns:[['Q4.2','U2.15']]}));
});

import {slideExit,contactWitness,referenceChecks} from '../src/advice-reference.mjs';
test('a translated fanout preserves the minimum octilinear length and both land centres',()=>{
 const r={routes:[{points:[[34,17],[0,95]]}]};
 const proposed=[...slideExit(r)];assert.equal(proposed.length,19);
 for(const route of proposed){
  const p=route.routes[0].points;
  assert.deepEqual([p[0],p.at(-1)],r.routes[0].points);
  const length=p.slice(1).reduce((n,b,i)=>n+Math.hypot(p[i][0]-b[0],p[i][1]-b[1]),0);
  assert(Math.abs(length-(44+34*Math.SQRT2))<1e-6);
 }
});
test('an annulus alone or a wrong hole cannot qualify a through-pad signal',()=>{
 const pin={number:'7',layer:12,x:0,y:0,net:'SCL',metallization:true,hole:['ROUND',20]};
 const c=[{designator:'J9',pins:[pin]}],t={pin:'J9.7',net:'SCL',layers:[2],drill:[0,0]};
 const run=x=>contactWitness({nodes:{SCL:['J9.7']}},c,['SCL'],x);
 assert.deepEqual(run([t])[0].layers,[2]);
 for(const bad of [[],[t,t],[{...t,drill:[1,0]}],[{...t,layers:[12]}],[{...t,layers:[]}]])
  assert.throws(()=>run(bad),/ADVICE_CONTACT/);
 pin.metallization=false;assert.throws(()=>run([t]),/ADVICE_CONTACT/);
});
test('coverage cannot be gamed by extending a trace or damaging adjacent references',()=>{
 const a={targets:['SCK'],gaps:{D:1},vias:3,totalMm:60,signals:{SCK:{uncovered:7,gap:4,percent:60}}};
 const b={...a,signals:{SCK:{uncovered:4,gap:1,percent:80}}};
 assert.deepEqual(referenceChecks(a,b),[]);
 assert(referenceChecks(a,{...b,gaps:{D:1.1}}).length);
 assert(referenceChecks(a,{...b,signals:{SCK:{...b.signals.SCK,uncovered:7.1}}}).length);
});
