import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {designPlan} from '../src/diy-design.mjs';
import {assessBoard,parallelSpan,saveQuality} from '../src/design-quality.mjs';

test('parallel measurement clips reversed diagonal projections by layer with line widths',()=>{
 const a={layer:1,net:'TX',startX:0,startY:0,endX:10,endY:10,lineWidth:2};
 const b={layer:1,net:'RX',startX:15,startY:21,endX:0,endY:6,lineWidth:2};
 const q=parallelSpan(a,b);
 assert.ok(Math.abs(q.spanMm-7*Math.SQRT2*.0254)<.00001);
 assert.ok(Math.abs(q.edgeGapMm-(3*Math.SQRT2-2)*.0254)<.00001);
 assert.deepEqual(q.start,[.0762,.0762]);assert.deepEqual(q.end,[.254,.254]);
 for(const d of [{layer:2},{net:'TX'},{endY:8},{endX:16,endY:22}])
  assert.equal(parallelSpan(a,{...b,...d}),null);
});

function sample(){
 const plan=designPlan(JSON.parse(readFileSync(new URL('../examples/design-board/shared.json',import.meta.url))).brief);
 const poses=plan.parts.map(({ref},i)=>({ref,x:(i+1)*2.54,y:-5.08,layer:1,angle:plan.ports.find(p=>p.key===ref)?.rotation??0}));
 const doc={components:poses.map(({ref,angle},i)=>{
   const x=100*(i+1);
   return {uniqueId:ref,designator:ref,x,y:-200,rotation:angle===270?-90:angle,layer:1,
    primitiveBounds:{minX:x-10,minY:-210,maxX:x+10,maxY:-190},
    pins:Object.entries(plan.nodes).flatMap(([net,pins])=>pins.filter(s=>s.startsWith(ref+'.')).map(p=>({number:p.split('.')[1],net,x,y:-200})))};
 })};
 const nets=Object.keys(plan.nodes);
 const objects=nets.map((net,i)=>({kind:'Line',net,layer:1,startX:0,startY:0,endX:10,endY:0,primitiveId:'ln'+i,lineWidth:6}));
 const byNet=Object.fromEntries(nets.filter(n=>n!=='GND').map(n=>[n,{maxSegmentGapMM:n==='SCL'?4:0,coveredPercent:95}]));
 const v={plan:plan.digest,poses,lines:nets.length,vias:0,lengthMm:.254*nets.length,status:'verified',manufacturingReady:false,
  remaining:0,strictErrors:0,opens:0,shorts:0,unresolved:0,films:{nc:{viaSubset:0},differenceMM2:[0,0,0,0,0]},
  trials:[{status:'pass',selected:true,vias:2,fingerprint:'trial'}],functional:{feed:{lengthMm:160,vias:1}},
  reference:{status:'measured',net:'GND',actual:{byNet},returnPaths:[{start:'C1.2',end:'U1.14',
    path:{start:'C1.2',end:'U1.14',net:'GND',projectedMm:3,transitions:0}}]}};
 return {plan,v,doc,routing:{objects}};
}
test('quality separates physical checks from numerical measurements and flags supplied dimensions',()=>{
 const {plan,v,doc,routing}=sample(),q=assessBoard(plan,v,doc,routing);
 assert.equal(q.manufacturingReady,false);
 assert.deepEqual(q.trialViaRange,[2,2]);assert.equal(q.mechanical.minSpace.mm,2.032);
 assert.ok(q.notes.some(x=>x.includes('SCL'))&&q.notes.some(x=>x.includes('储能')));
 assert.ok(q.mechanical.rowsByEdge.some(p=>p.staggerMm>0));
});
test('no credit for stale orientation, incomplete copper, lost drills or missing projections',async()=>{
 for(const mutate of [a=>a.v.strictErrors++,a=>a.doc.components[0].rotation+=90,
   a=>a.doc.components[0].pins[0].net='UNKNOWN',a=>a.routing.objects.pop(),
   a=>a.v.films.nc.viaSubset++,a=>delete a.v.reference.actual.byNet.SCL]){
    const s=sample();mutate(s);assert.throws(()=>assessBoard(s.plan,s.v,s.doc,s.routing),/QUALITY/);
 }
 const {plan,v}=sample();
 await assert.rejects(saveQuality('/not-a-board',plan,{...v,seal:'bad'}),/QUALITY_BINDING/);
});

import {referenceReview} from '../src/design-quality.mjs';
test('the selected copper flags reset and download risks even when the planned gap looked small',()=>{
 const {v}=sample();
 v.sha256='original';
 const byNet=v.reference.actual.byNet;
 byNet.NRST={maxSegmentGapMM:5.28,coveredPercent:55};
 byNet.SWIO={maxSegmentGapMM:1.1,coveredPercent:74.2};
 byNet.UPDI={maxSegmentGapMM:3,coveredPercent:75};
 byNet.VDD={maxSegmentGapMM:7,coveredPercent:5};
 v.trials[0].module={ground:{gaps:{NRST:1}}};
 v.retry={module:{ground:{gaps:{NRST:2}}}};
 const result=referenceReview(v);
 assert.equal(result.sha256,'original');
 assert.deepEqual(result.alerts.find(r=>r.net==='NRST'),{net:'NRST',gapMm:5.28,coveredPercent:55,expectedGapMm:2,reason:['gap','coverage']});
 assert.ok(result.checked.includes('UPDI')&&!result.checked.includes('VDD'));
 assert.ok(result.alerts.some(a=>a.net==='SWIO')&&!result.alerts.some(a=>a.net==='UPDI'));
 byNet.SWIO.coveredPercent=101;assert.throws(()=>referenceReview(v),/QUALITY_REFERENCE/);
});

test('two visits to the same drill do not add two return vias',()=>{
 const {v}=sample();v.sha256='one';
 const path=v.reference.returnPaths[0].path;
 path.legs=[{layer:1},{layer:2,points:[[45,100]]},{layer:1,points:[[55,100]]}];
 path.transitions=2;
 const via={id:'via-1',at:[1.27,2.54],drillMm:.254};
 const q={sha256:'one',nets:[{net:'GND',vias:[via]}]};
 const [r]=referenceReview(v,q).returns;
 assert.deepEqual([r.transitions,r.distinctVias,r.repeatedVia,r.otherTransitions],[2,1,true,0]);
 q.nets[0].vias.push({...via,id:'ambiguous'});
 assert.equal(referenceReview(v,q).returns[0].otherTransitions,2);
 assert.throws(()=>referenceReview(v,{...q,sha256:'wrong'}),/QUALITY_BINDING/);
});

import {boardReview} from '../src/board-review.mjs';
test('measured design export separates pose, materials, copper and evidence and refuses mismatched films',()=>{
 const {plan,v,doc,routing}=sample();
 doc.status='ok';
 for(const c of doc.components){
   const p=plan.parts.find(p=>p.ref===c.designator);
   Object.assign(c,{supplierId:p.supplierId,manufacturerPart:p.manufacturerPart,footprint:{name:p.package,uuid:p.package}});
 }
 v.reference.returnPaths[0].path.legs=[{points:[[5,8],[3,1]]}];
 Object.assign(v,{sha256:'board',seal:'accepted',pins:plan.pinCount,issues:[]});
 v.films.hashes={original:'a',reopened:'b'};
 routing.layers=2;routing.ruleConfiguration={track:10};
 routing.objects.push({kind:'Polyline',layer:11,polygon:['R',0,0,100,200],lineWidth:4});
 const fields={...v.films,source:v.sha256,differenceMM2:Array(9).fill(0)};
 const get=()=>boardReview(plan,v,doc,routing,{sha256:'blank'},fields);
 const r=get();assert.deepEqual(get(),r);
 assert.equal(r.connectors.length,plan.ports.length);
 assert.equal(r.parts.flatMap(p=>p.pins).length,plan.pinCount);
 assert.equal(r.units,'mm');assert.equal(r.manufacturingReady,false);
 routing.ruleConfiguration.track++;
 assert.notEqual(get().identity.rules,r.identity.rules);
 fields.differenceMM2[8]=.001;assert.throws(get,/REVIEW_BINDING/);
 fields.differenceMM2[8]=0;fields.source='other';assert.throws(get,/REVIEW_BINDING/);
 fields.source='board';doc.components[0].manufacturerPart='other';assert.throws(get,/REVIEW_PART/);
});
