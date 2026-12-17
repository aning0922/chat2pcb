import test from 'node:test';
import assert from 'node:assert/strict';
import {measuredTarget,compareMeasured,trialCost} from '../src/return-redesign.mjs';
import {designBoard} from '../src/design-board.mjs';
import {readFileSync} from 'node:fs';
const plan={digest:'a',spec:{circuit:{kind:'busBoard'},board:{widthMM:48,heightMM:36}},
  nodes:{GND:['J4.3','J6.3','U1.8'],SCK:['J4.2','U1.7'],UPDI:['J6.2','U1.6'],VDD:['U1.1','J4.1']}};
function measured(long=23){
  const leg=(start,projectedMm)=>({start,projectedMm,transitions:0,proven:true});
  const ground={paths:[leg('J4.3',11),leg('J6.3',20)],gaps:{SCK:1,UPDI:1},missing:0};
  const route=lengthMm=>({lengthMm,vias:0});
  return {plan:'a',status:'verified',sha256:'original',manufacturingReady:false,
    trials:[{selected:true,module:{ground}}],opens:0,shorts:0,remaining:0,strictErrors:0,unresolved:0,
    poses:[{ref:'U1',x:19,y:-14,angle:270},{ref:'J4',x:3,y:-17},{ref:'J6',x:44,y:-28}],
    lengthMm:120,vias:4,functional:{bypass:route(6),entry:route(3),feed:route(5),portJ4:route(11)},
    films:{hashes:{reopened:'abc'},differenceMM2:{top:0,bottom:0}},
    reference:{actual:{byNet:{SCK:{maxSegmentGapMM:1},UPDI:{maxSegmentGapMM:1}}},
      returnPaths:[{start:'J4.3',path:leg('J4.3',long)},{start:'J6.3',path:leg('J6.3',20)}]}};
}
test('real drilled ground loss or a marked IO gap directs moves on a changed outline',()=>{
 const base=measured(),wet=measuredTarget(plan,base);
 assert.equal(wet.measured[0].port,'J4');
 assert.deepEqual(new Set(wet.directions.map(x=>x.rotation)),new Set([0,90,180,270]));
 assert.ok(wet.directions.every(x=>x.x<19/48-.5));
 const other=measured(11);other.reference.actual.byNet.UPDI.maxSegmentGapMM=5;
 assert.equal(measuredTarget(plan,other,['UPDI']).measured[0].port,'J6');
 for(const list of [['VDD'],['OTHER'],['SCK','SCK']])assert.throws(()=>measuredTarget(plan,base,list),/FEEDBACK_NET/);
});
test('real comparison retains the original on no gain, local regressions and missing proof',()=>{
 const a=measured(),w=measuredTarget(plan,a);
 const result=b=>compareMeasured(w,a,b);
 assert.equal(result(measured(14)).selected,'candidate');
 assert.equal(result(measured()).selected,'original');
 for(const mutate of [b=>b.functional.bypass.vias++,b=>b.vias+=3,b=>b.lengthMm*=1.12,
  b=>b.reference.actual.byNet.SCK.maxSegmentGapMM=5,b=>b.functional.bypass.lengthMm+=1.8]){
   const b=measured(13);mutate(b);assert.equal(result(b).selected,'original');
 }
 for(const mutate of [b=>b.strictErrors++,b=>b.opens++,b=>b.plan='b',b=>b.films.differenceMM2.top=1,
  b=>b.reference.returnPaths.pop(),b=>b.unresolved++]){
   const b=measured(13);mutate(b);assert.throws(()=>result(b),/FEEDBACK/);
 }
 assert.equal(trialCost({trial:{module:{ground:{missing:1}}}},w),null);
});
test('new optimization never crosses a profile or honors an unbound priority',async()=>{
 const b=k=>JSON.parse(readFileSync(new URL('../examples/design-board/'+k+'.json',import.meta.url))).brief;
 const task={action:'optimize',outputDirectory:'/missing',blankTemplatePath:'/blank'};
 await assert.rejects(designBoard({...task,brief:b('sensor'),priority:['SCK']},{}),/FEEDBACK_NET/);
 await assert.rejects(designBoard({...task,brief:b('hub')},{}),/HEADLESS_ONLY_REQUIRED/);
});

import {supplyDemands,fixedRequest} from '../src/route-feedback.mjs';
test('a long regulated feed compares both groups and binds the reserved net to its original board',()=>{
 const base=measured(),ldo={...plan,metrics:{ldo:true}};
 base.functional.feed.lengthMm=93;
 base.poses.push({ref:'C3',x:8,y:-6});
 const poses=base.poses.map(({ref})=>({uniqueId:ref}));
 assert.throws(()=>measuredTarget(ldo,base),/FEEDBACK_POSE/);
 const wet=measuredTarget(ldo,base,[],poses);
 assert.ok(!measuredTarget(ldo,base,['SCK']).power);
 assert.deepEqual(new Set(wet.directions.map(x=>x.group)),new Set(['load','source']));
 const profile={wet,sections:{feed:[['C3.1','C1.1'],['C1.2','C3.2']]}};
 const snapshot={roles:{links:[],supplies:['VDD']},projectedRules:{trackWidthMil:6,trackWidthMinMil:5},
  components:['C1','J2','C3'].map((ref,x)=>({ref,terminals:['VDD','GND'].map((net,i)=>({net,x,y:i,number:i+1}))}))};
 const move={...wet.directions.find(d=>d.step===12),origin:base.sha256};
 const {routing}=fixedRequest(snapshot,profile,move);
 assert.equal(routing.step,12);
 assert.deepEqual([routing.demands[0].from,routing.demands[0].to],['C3.1','C1.1']);
 assert.equal(routing.demands.length,4);
 const both=supplyDemands(snapshot,profile,{...wet.directions.find(d=>d.rail==='both'),origin:base.sha256});
 assert.equal(both[1].to,'C3.2');
 for(const change of [{step:7},{origin:'another'},{rail:'unknown'}])
   assert.throws(()=>supplyDemands(snapshot,profile,{...move,...change}),/POWER_MOVE_UNBOUND/);
 profile.sections.feed[0][1]='C1.2';
 assert.throws(()=>supplyDemands(snapshot,profile,move),/POWER_PIN_CHANGED/);
});

import {sharedFanouts} from '../src/shared-fanout.mjs';
test('merge a near-parallel same-pad spur without changing endpoints, locks or the named supply',()=>{
 const demands=[{id:'supply-anchor-0',from:'C4.1',to:'C9.1',net:'3V3'},{id:'net-4',from:'J8.1',to:'C9.1',net:'3V3'}];
 const legs=[[[130,30],[60,30],[30,0],[0,0]],[[120,1],[5,1],[5,0],[0,0]]];
 const routes=legs.map((points,i)=>({demandId:demands[i].id,routes:[{points,layer:1,width:9}]}));
 const original=structuredClone(routes);
 const proposals=(locks=[])=>[...sharedFanouts(demands,routes,locks)];
 const rows=proposals();
 assert.ok(rows.length&&rows.some(r=>r.shareMil===30));
 for(const p of rows){
  assert.equal(p.branch,'net-4');assert.equal(p.pad,'C9.1');
  assert.deepEqual(p.points[0],[120,1]);assert.deepEqual(p.points.slice(-2),[[30,0],[0,0]]);
 }
 assert.deepEqual(routes,original);
 assert.deepEqual(proposals(['net-4']),[]);
 for(const change of [{layer:2},{width:8},{points:[[120,30],[0,0]]}]){
   routes[1].routes[0]={...original[1].routes[0],...change};
   assert.deepEqual(proposals(),[]);
 }
 routes[1].routes[0]=original[1].routes[0];
 for(const change of [{net:'GND'},{to:'C8.1'},{id:'supply-4'}]){
   const ds=[demands[0],{...demands[1],...change}];
   assert.deepEqual([...sharedFanouts(ds,routes)],[]);
 }
 routes[1].vias=[{}];assert.deepEqual(proposals(),[]);
});

import {fitShortJogs} from '../src/shared-fanout.mjs';
import {batchMismatchProof} from '../src/stopping.mjs';
test('a lost native tick is handled before submission and may never move a terminal',()=>{
 const p=[[0,0],[18,0],[30,12],[30,12.1],[39,21.1]];
 const fit=fitShortJogs(p);
 assert.equal(fit.length,3);
 assert.deepEqual(fit[0],p[0]);assert.deepEqual(fit.at(-1),p.at(-1));
 assert.ok(Math.abs(fit[1][0]-17.9)<1e-6);
 assert.equal(fitShortJogs(fit),fit);
 assert.equal(fitShortJogs([[0,0],[0,.1]]),null);
 assert.equal(fitShortJogs([...p].reverse()).length,3);
});
test('preservation is restricted to an isolated failed first batch with a conclusive readback',()=>{
 const r={renderMode:'headless'},a={phase:'batch',state:'unknown',batch:{splitSameNet:true},
  nativeResult:{status:'ok',log:[{}]},lastReadback:{status:'unknown',code:'PCB_ROUTING_NOT_APPLIED_OR_OUTCOME_UNKNOWN',
  nativeMutationReplayed:false,fullPreservation:{status:'matched'},layout:{status:'matched'},native:{status:'ok'},
  document:{status:'ok'},added:[{}],positionChanges:[],nonTargetChanges:[],
  addedComparison:{status:'mismatch',issues:[{code:'PCB_CRITICAL_PATH_COVERAGE_MISMATCH'}]}}};
 assert.ok(batchMismatchProof(r,a));
 for(const delta of [{renderMode:'window'},{pcbCopperBaseline:{}},{finish:{}}])assert.ok(!batchMismatchProof({...r,...delta},a));
 for(const delta of [{positionChanges:[{}]},{status:'ok'},{added:[]},{fullPreservation:{}},{addedComparison:{}}])
   assert.ok(!batchMismatchProof(r,{...a,lastReadback:{...a.lastReadback,...delta}}));
});

test('a bus improvement cannot hide a download detour or an extra signal via',()=>{
 const a=measured(),b=measured(12);
 a.functional.portJ6={lengthMm:20,vias:0};b.functional.portJ6={lengthMm:20,vias:0};
 const w=measuredTarget(plan,a);
 assert.equal(compareMeasured(w,a,b).selected,'candidate');
 b.functional.portJ6.vias=1;
 assert.ok(compareMeasured(w,a,b).reasons.includes('debug'));
 b.functional.portJ6.vias=0;b.reference.returnPaths[1].path.projectedMm+=6;
 assert.ok(compareMeasured(w,a,b).reasons.includes('debug'));
});

test('via-focused moves use measured resistor endpoints and keep controller and bypass paired',()=>{
 const base=measured();
 base.vias=16;
 base.poses.push({ref:'C2',x:22,y:-4},{ref:'R12',x:36,y:-24});
 base.paths=[{from:'R12.2',to:'U4.1',net:'GND',vias:2,lengthMm:5},
  {from:'C1.1',to:'U1.1',net:'VDD',vias:0,lengthMm:3}];
 const spec={...plan,spec:{...plan.spec,circuit:{...plan.spec.circuit,modules:{key:true}}},
  parts:[{ref:'R12',kind:'resistor',pins:2},{ref:'U4',kind:'nmos',pins:3}],metrics:{ldo:false}};
 const w=measuredTarget(spec,base,[],base.poses);
 assert.equal(w.power.viaFocus,true);
 assert.ok(w.directions.every(d=>d.step===10));
 const prior={...base,retry:{stepMil:11,module:base.trials.find(t=>t.selected).module}};
 assert.ok(measuredTarget(spec,prior,[],base.poses).directions.every(d=>d.step===11));
 prior.retry.stepMil=0;
 assert.ok(measuredTarget(spec,prior,[],base.poses).directions.every(d=>d.step===10));
 assert.ok(w.directions.some(d=>d.flip.includes('R12')&&d.dy>0));
 assert.ok(w.directions.every(d=>d.flip.every(n=>n==='R12')));
 assert.ok(!measuredTarget(spec,base,['SCK']).power);
 const after=structuredClone(base);
 after.reference.returnPaths[0].path.projectedMm=8;
 assert.ok(compareMeasured(w,base,after).reasons.includes('via-count'));
 after.vias-=3;
 assert.equal(compareMeasured(w,base,after).selected,'candidate');
 after.functional.feed.lengthMm+=1;
 assert.ok(compareMeasured(w,base,after).reasons.includes('feed'));
});

import {motionScreen} from '../src/return-redesign.mjs';
test('joint screening records a comparison on the actual trial and screens regressions before transfer',()=>{
 const v=measured(),wet={...measuredTarget(plan,v),mechanics:{strategy:'joint',baseline:v}};
 const candidate=reason=>({adjustment:{reason},trial:{status:'pass',metrics:{uniqueLength:110/.0254,newVias:4},
  module:{ground:v.trials[0].module.ground,paths:structuredClone(v.functional)}}});
 const t=candidate('short-offset');
 assert.equal(motionScreen(t,wet).selected,'candidate');assert.equal(t.trial.status,'pass');
 const c=candidate('control');
 motionScreen(c,wet);assert.equal(c.trial.code,'JOINT_NO_GAIN');
 const detour=candidate('branch-offset');detour.trial.module.paths.feed.lengthMm+=2;
 motionScreen(detour,wet);
 assert.equal(detour.trial.status,'screened');assert(detour.trial.screen.reasons.includes('feed'));
});
