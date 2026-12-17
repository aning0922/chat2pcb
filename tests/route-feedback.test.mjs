import assert from 'node:assert/strict';
import test from 'node:test';
import {completeDemands,demandCoverage,feedbackTrial,fixedRequest} from '../src/route-feedback.mjs';
const board=()=>{
  const components=['U1','J1','M1','C1'].map((ref,i)=>({ref,locked:i<2,terminals:
    (i<2?['A','B']:['X',i===2?'NC1':'NC2']).map((net,p)=>({
      padId:ref+'-'+p,number:String(p+1),net,x:100*i,y:30*p
    }))}));
  return {components,nets:['A','B','X','NC1','NC2'],roles:{links:[],supplies:[]},
    projectedRules:{trackWidthMil:4,trackWidthMinMil:4}};
};
test('full joint coverage includes internal group demands and cross-group nets',async()=>{
  const b=board(),q=fixedRequest(b);
  const d=q.routing.demands;
  assert.equal(d.length,3);
  assert.equal(demandCoverage(b,d).status,'complete');
  for(const net of ['X','A']){
    const missing={...q,routing:{...q.routing,demands:d.filter(x=>x.net!==net)}};
    const result=await feedbackTrial(b,missing);
    assert.equal(result.status,'incomplete');
    assert.equal(result.coverage.errors[0].net,net);
    assert.deepEqual(result.stages,[]);
  }
});

test('reverse duplicates, incorrect pin labels and rule relaxation are rejected',()=>{
  const b=board(), d=completeDemands(b);
  for(const patch of [{id:'again',from:d[0].to,to:d[0].from},{to:'U1.99'},{width:3},{layers:[16]},{maxVias:3}]){
    const next={...d[0],...patch};
    const result=demandCoverage(b,patch.id?[...d,next]:[next,...d.slice(1)]);
    assert.equal(result.status,'incomplete');
  }
});

test('a locked part prevents movement before the solver runs',async()=>{
  const b=board(), q=fixedRequest(b);
  q.layout.groups=[{id:'blocker',refs:['U1','M1'],anchorRef:'M1',translationSearch:{step:10,maxDistance:60}}];
  const result=await feedbackTrial(b,q);
  assert.equal(result.code,'GROUP_CONTAINS_LOCKED_PART');
  assert.equal(result.writable,false);
  assert.equal(result.stages.length,0);
});

test('a supply pair remains mandatory even if a spanning tree already reaches the same ground',()=>{
  const b=board();
  b.components[2].terminals[1].net='B';
  b.roles.links=[{intent:'decouplingCandidate',key:'J1',owner:'U1',chipSupply:'U1-0',supplyPad:'J1-0',
    returnPad:'J1-1',chipReturn:'U1-1'}];
  b.roles.supplies=[{key:'U1'}];
  const d=completeDemands(b);
  assert.equal(demandCoverage(b,d).status,'complete');
  const bypass=d.filter(x=>x.net!=='B');
  for(const [i,from] of ['J1.2','U1.2'].entries())bypass.push({id:'indirect'+i,net:'B',from,to:'M1.2',width:4,layers:[1],maxVias:0});
  assert.equal(demandCoverage(b,bypass).errors[0].code,'SUPPLY_PAIR_MISSING');
});
