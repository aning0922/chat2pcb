import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {designPlan} from '../src/diy-design.mjs';
import {functionalGroups,rotateGroup} from '../src/functional-groups.mjs';

const board=key=>designPlan(JSON.parse(readFileSync(new URL('../examples/design-board/'+key+'.json',import.meta.url))).brief);
test('local functions follow the named terminal constraints, not a shared VDD or GND',()=>{
 for(const [example,groups]of [
  ['riscv',[['U1','C1','C4']]],['status',[['U1','C1'],['Q1','R5','R6']]],['shared',[['U1','C1'],['U2','C2','C3']]]]){
   const p=board(example),found=functionalGroups(p);
   for(const g of groups)assert.deepEqual(found.find(t=>t.anchor===g[0]).members,g);
   const refs=found.flatMap(g=>g.members);
   assert.equal(refs.length,new Set(refs).size);
   assert.equal(new Set([...refs,...p.ports.map(t=>t.key)]).size,p.parts.length);
   assert.ok(refs.every(r=>!r.startsWith('J')));
 }
 const p=board('shared');
 p.constraints.distances[0].to='C1.2';assert.throws(()=>functionalGroups(p),/GROUP_PIN_BINDING/);
 p.constraints.distances[0].to='C3.1';assert.throws(()=>functionalGroups(p),/GROUP_MULTIPLE_OWNERS/);
});
const poses=[{uniqueId:'U9',x:10,y:-5,rotation:90,layer:1,fixed:false},
 {uniqueId:'C11',x:13,y:-1,rotation:270,layer:1,fixed:false},
 {uniqueId:'J8',x:0,y:0,rotation:180,layer:1,fixed:false}];
const group={anchor:'U9',members:['U9','C11']};
const move={anchor:'U9',dxMM:2.54,dyMM:-2.54,turn:90};
test('rigid motion rotates around the actual package anchor and carries the original angle',()=>{
 const original=structuredClone(poses),t=rotateGroup(poses,group,move);
 assert.deepEqual(t.map(p=>[p.x,p.y,p.rotation]),[[110,-105,180],[106,-102,0],[0,0,180]]);
 assert.deepEqual(poses,original);
 assert.deepEqual(rotateGroup(t,group,{anchor:'U9',dxMM:-2.54,dyMM:2.54,turn:270}),original);
 assert.throws(()=>rotateGroup(poses,group,move,['C11']),/GROUP_LOCKED/);
 const q=structuredClone(poses);q[1].layer=2;assert.throws(()=>rotateGroup(q,group,move),/GROUP_SIDE/);
 assert.throws(()=>rotateGroup(poses.slice(0,1),group,move),/GROUP_POSE/);
});

import {bindMotion,motionIssues,confirmedMotion} from '../src/layout-motion.mjs';
import {designInput} from '../src/design-board.mjs';

function caseStudy(){
 const p=board('riscv');
 const coords=p.parts.map(({ref},i)=>({uniqueId:ref,layer:1,x:100*(i+1),y:-300,rotation:0}));
 const before={sha256:'board',poses:coords.map(c=>({ref:c.uniqueId,x:c.x*.0254,y:c.y*.0254,layer:1,angle:0}))};
 const wet={base:before.sha256,plan:p.digest,measured:[{port:'J4'}],directions:[{rotation:0,x:0,y:0,port:'J4'}]};
 const bind=req=>bindMotion(p,before,coords,wet,req);
 return {coords,before,bind};
}
test('the same board edge is insufficient: preserve full connector poses, locks and per-member travel',()=>{
 const {coords,before,bind}=caseStudy();
 const m=bind({locks:['C1'],limits:[{ref:'U1',dxMM:1,dyMM:2}]}).mechanics;
 assert.equal(m.ports.length,8);assert.deepEqual(motionIssues(m,coords),[]);
 const drift=structuredClone(before);
 drift.poses.find(t=>t.ref==='J1').x+=.01;
 assert.ok(confirmedMotion(m,before,drift).includes('MOTION_PORT J1'));
 const mod=ref=>coords.find(t=>t.uniqueId===ref);
 mod('J2').rotation=90;mod('C1').x+=1;mod('U1').x+=40;mod('J6').layer=2;
 const codes=motionIssues(m,coords).map(t=>t.code);
 for(const c of ['MOTION_PORT','MOTION_LOCKED','MOTION_RANGE','MOTION_IDENTITY'])assert(codes.includes(c));
});
test('invalid or split motion requests never become trial poses',()=>{
 const {bind}=caseStudy();
 for(const bad of [{moves:[{anchor:'C1'}]},{moves:[{anchor:'J1'}]},{locks:['R98']},{locks:['R1','R1']},
  {keepouts:[{id:'slot',x:2,y:-42,width:4,height:4}]},{moves:[{anchor:'U1',turn:45}]}])
  assert.throws(()=>bind(bad));
 const request={action:'explore',designDirectory:'/closed',motion:{moves:[{anchor:'U1',turn:90}]}};
 assert.equal(designInput.parse(request).route,false);
 assert.throws(()=>designInput.parse({...request,outputDirectory:'/output'}));
});

import {jointDirections,projectedPassive} from '../src/joint-motion.mjs';
import {checkMotionTransfer} from '../src/layout-motion.mjs';

test('joint proposals consider routed groups and free passives, exclude locked references',()=>{
 const p={poses:[{ref:'U7',x:3,y:-4,angle:90},{ref:'R8',x:7,y:-2,angle:0},{ref:'J1',x:9,y:-1,angle:0}],
   paths:[{from:'U7.3',to:'R8.2',net:'Q',lengthMm:19,vias:2}]};
 const m={groups:[{anchor:'U7',members:['U7'],kind:'controller'},{anchor:'R8',members:['R8'],kind:'resistor'}],locked:['J1']};
 const q={priority:['Q'],measured:[{port:'J1'}]};
 const choices=jointDirections(p,q,m);
 assert(choices.some(r=>r.anchor==='R8'&&r.otherFace));
 assert.equal(new Set(choices.filter(r=>r.anchor==='U7').map(r=>r.turn)).size,4);
 assert(!jointDirections(p,q,{...m,locked:['R8']}).some(t=>t.anchor==='R8'));
 assert.throws(()=>checkMotionTransfer({},{directions:choices,mechanics:m},
   {adjustment:choices.find(t=>t.otherFace)}),/MOTION_SIDE_REVIEW/);
});

test('back-face feasibility only accepts symmetric lands, preserves electrical identities',()=>{
 const r={layer:1,rotation:0,origin:[0,0],obstacles:[],x:2,y:3,bbox:{minX:0,minY:2,maxX:4,maxY:4},
  terminals:[-1,1].map((c,i)=>({layer:1,net:'n'+i,number:String(i+1),padId:String(i),
    shape:['RECT',2,2,0],model:{pad:{padType:'RECT',width:2,height:2},center:[c,0],offset:[0,0],angle:0,special:[]}}))};
 const q=projectedPassive(r);
 assert.equal(q.layer,2);assert(q.terminals.every(t=>t.layer===2));assert.equal(r.terminals[0].layer,1);
 for(const t of [{layer:2},{locked:true},{obstacles:['via']},{origin:[1,0]}])assert.equal(projectedPassive({...r,...t}),null);
 for(const change of [{center:[0,0]},{angle:45},{hole:{}},{special:[1]},{offset:[.4,0]}]){
  const v=structuredClone(r);Object.assign(v.terminals[1].model,change);assert.equal(projectedPassive(v),null);
 }
});
