import test from 'node:test';
import assert from 'node:assert/strict';
import {groundRules,trialCase} from '../src/ground-feedback.mjs';

function matrix(unit='mm'){
 const row=['Track','Via','SMD Pad','TH Pad','Copper/Plane Zone','Board Outline','Hole'];
 const content=row.map((k,i)=>row.slice(0,i+1).map((_,j)=>(i===5&&j===4?11:10)*(unit==='mm'?.0254:1)));
 const defaultMatrix={isSetDefault:true,unit,row,column:row.slice(0,-1),tables:{1:{content}}};
 const snapshot={rules:{config:{Spacing:{'Safe Spacing':{defaultMatrix}}}},
  projectedRules:{clearanceMil:6,trackWidthMil:10,copperToEdgeMil:15,viaDiameterMil:24}};
 return {snapshot,defaultMatrix,content};
}
test('native pour clearance and board setback come from the plane row, including the last triangular row',()=>{
 for(const unit of ['mm','mil']){
  const {snapshot,content}=matrix(unit);
  const r=groundRules(snapshot);
  assert.equal(r.clearanceMil,6);
  assert.equal(r.zone.clearance,10);
  assert.equal(r.zone.edge,17.181102);
  assert.ok(!snapshot.projectedRules.zone);
  const c={parts:[],trial:{copper:{lines:[],holes:[]}}};
  assert.equal(trialCase(c,r,[]).rules.clearance,10);
  content[6][4]*=1.5;
  assert.equal(groundRules(snapshot).zone.clearance,15);
 }
});
test('unknown zone settings cannot silently reuse a track-to-track gap',()=>{
 for(const alter of [v=>delete v.content[4][0],v=>v.content[5][4]=0,
  v=>v.defaultMatrix.unit='inch',v=>v.defaultMatrix.column.reverse(),
  v=>v.defaultMatrix.tables[2]={},v=>v.defaultMatrix.row.pop(),
  v=>v.snapshot.rules.config.Spacing['Safe Spacing'].other=v.defaultMatrix]){
   const m=matrix();alter(m);assert.throws(()=>groundRules(m.snapshot),/GROUND_RULES_UNPROVEN/);
 }
});

import {returnAccess,confirmSupport} from '../src/reference-support.mjs';
test('support comparison uses actual plated contacts and both ground legs, never a bare drill',()=>{
 const doc={components:[{designator:'X',pins:[{number:'3',x:1,y:0,net:'GND',layer:12,metallization:false},
   {number:'4',x:210,y:0,net:'GND',layer:12,metallization:true}]}]};
 const components=doc.components.map(c=>({ref:c.designator,terminals:c.pins.map(p=>({...p,plated:p.metallization}))}));
 const via=(net,x)=>({kind:'Via',viaType:0,net,primitiveId:'test-'+net,x,y:0});
 const signal=via('SWIO',0),old=via('GND',250),next=via('GND',45);
 const a=returnAccess(components,[signal,old]),b=returnAccess(components,[signal,next]);
 assert.equal(a.signals[0].near.pin,'X.4');assert.equal(a.totalMm,5.334);
 const change={net:'SWIO',signalAt:[0,0],before:[250,0],after:[45,0],control:a,access:b};
 const obs=[next,signal,...[1,2].map(layer=>({kind:'Line',layer,net:'GND',startX:45,startY:0,endX:100,endY:20}))];
 assert.equal(confirmSupport(change,doc,obs).afterMm,1.143);
 for(const bad of [[...obs,old],obs.slice(0,-1),[via('VDD',45),...obs.slice(1)],[...obs,next]])
   assert.throws(()=>confirmSupport(change,doc,bad),/GROUND_SUPPORT_CHANGED/);
});
