import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindHints} from '../src/advice.mjs';
import {designInput} from '../src/design-board.mjs';

function fixture(){
  const net='EN',pins=['U7.4','R8.2'];
  const parts=pins.map(p=>{const [ref,number]=p.split('.');return {ref,uniqueId:ref+'-a',terminals:[{net,number,layer:1}]};});
  const h={confidence:'two_terminal',net,pins,triggers:['T03'],baseline:{changes:2,forward:8.45}};
  const v={sha256:'pcb',films:{hashes:{reopened:'new'}},seal:'verified',paths:[{net,from:pins[1],to:pins[0],vias:2}]};
  const obs={gate:'manual',approved:false,binding:{verification:'verified',design:'abc'},source:'pcb',cam:'new',
    trials:{mode:'isolated_only',items:[h]},paths:[{net,ends:pins.join(' ↔ '),hops:2,mm:8.45}],
    findings:[{status:'review',rule:'T03',at:net,value:2}],unresolvedWindows:[net]};
  const pick={parts,trial:{demands:[{id:'a',net,from:pins[0],to:pins[1],layers:[1,2]}]}};
  return [{digest:'abc',nodes:{EN:[...pins]}},v,obs,pick];
}
test('a two-pin trial is tied to the real pin graph, not a particular board or pin order',()=>{
 const t=bindHints(...fixture())[0];
 assert(t.executable&&t.missingReturn&&t.layer===1&&t.id==='a');
 assert.deepEqual(t.pads.map(p=>p.id),['U7-a','R8-a']);
});
test('a stale kit witness or ambiguous control instruction is blocked',()=>{
 for(const change of [{approved:true},{cam:'other'},{source:'x'},{binding:{verification:'x'}}]){
  const a=fixture();Object.assign(a[2],change);
  assert.throws(()=>bindHints(...a),{code:'ADVICE_BINDING'});
 }
 const a=fixture();a[2].trials.items.push(a[2].trials.items[0]);
 assert.throws(()=>bindHints(...a),{code:'ADVICE_AMBIGUOUS'});
});
test('a missing, branched, opposite-face or unproven trace cannot be executed',()=>{
 for(const mutate of [a=>a[0].nodes.EN.push('J1.1'),a=>a[2].paths=[],a=>a[1].paths[0].vias=1,
   a=>a[2].gate='isolate',a=>a[2].findings=[],a=>a[3].parts[1].terminals[0].layer=12,
   a=>a[3].trial.demands[0].to='U7.4',a=>a[3].parts.pop(),a=>a[2].trials.items[0].triggers=['P03']]){
   const a=fixture();mutate(a);assert(!bindHints(...a)[0].executable);
 }
});
test('advice never accepts caller-supplied marks, paths or thresholds',()=>{
 const q={action:'advise',knowledgeKit:'/kit',designDirectory:'/base',outputDirectory:'/out'};
 assert.deepEqual(designInput.parse(q),q);
 for(const param of [{hints:[]},{paths:[]},{apply:true},{approved:true},{tolerance:1}])assert(!designInput.safeParse({...q,...param}).success);
});

import {movableSupply,constructAlternative,searchAdvice} from '../src/advice-search.mjs';

test('distance-constrained pairs, ground, data and dedicated returns cannot be displaced as neighbors',()=>{
 const d={from:'U2.1',to:'C8.2',id:'net-22',net:'VIN'};
 const pick={layout:{distanceConstraints:[]}};
 assert(movableSupply(d,pick));
 for(const net of ['SCL','GND','GATE','RX'])assert(!movableSupply({...d,net},pick));
 assert(!movableSupply({...d,id:'supply-0'},pick));
 pick.layout.distanceConstraints.push({from:{uniqueId:'C8',pin:'2'},to:{uniqueId:'U2',pin:'1'}});
 assert(!movableSupply(d,pick));
});
test('candidate instructions cannot replace extra branches or silently add another transition',()=>{
 const env={old:{candidate:{}},pick:{layout:{distanceConstraints:[]}},req:{routing:{demands:[{id:'d',net:'CTRL'}]}},selected:{id:'d',layer:1}};
 const target={demandId:'d',routes:[{net:'CTRL',layer:1}]};
 for(const change of [{target,neighbor:{demandId:'fake'}},{target:{...target,vias:[{}]}},{target:{...target,demandId:'x'}}])
   assert.throws(()=>constructAlternative(env,change),{code:'ADVICE_SCOPE'});
});
test('no executable suggestion stops before search',async()=>{
 const s=await searchAdvice({});
 assert.equal(s.attempts,0);assert.deepEqual(s.options,[]);
});

import {screenAdvice,compareReturns} from '../src/advice-ranking.mjs';
test('reducing hole count cannot mask a worsening return, margin, bypass or neighboring signal',()=>{
 const a={critical:0,score:350,vias:7,totalMm:280,marginMil:.15,missing:0,groups:1,gaps:{EN:5,SCK:2},
   loops:{bypass:{lengthMm:6,vias:0}},returns:[{proven:true,start:'C4.1',end:'U3.6',startLayer:1,projectedMm:4.1,transitions:0}]};
 const b={...a,score:342,vias:5,totalMm:284,gaps:{EN:1,SCK:2}};
 assert.deepEqual(screenAdvice(a,b,'EN'),[]);
 for(const change of [{missing:1},{groups:2},{returns:[]},{critical:1},{score:null,missing:1},{score:351},
    {totalMm:293},{vias:7},{marginMil:.14},{gaps:{EN:.4}},{gaps:{EN:1,SCK:2.1}},{gaps:{EN:5,SCK:2}},
    {loops:{}},{loops:{bypass:{lengthMm:6.1,vias:0}}},{blocked:'TOUCH'}])
   assert(screenAdvice(a,{...b,...change},'EN').length);
});

import {controlLoop} from '../src/advice-return.mjs';
test('follow the far resistor pad to the actual driver source, decline ambiguous returns',()=>{
 const parts=[{ref:'U5',kind:'controller',functions:['OUT','VSS']},{ref:'R7',kind:'resistor',pins:2},
   {ref:'Q2',kind:'nmos',functions:['D','S','G']},{ref:'J2',kind:'header'}];
 const nodes={EN:['R7.2','U5.1'],ON:['Q2.3','R7.1'],GND:['U5.2','Q2.2','J2.2']};
 const loop=controlLoop({nodes,parts},nodes.EN);
 assert.deepEqual(loop.local,['R7.1','Q2.3']);
 assert.deepEqual(loop.returns,[['Q2.2','U5.2']]);
 nodes.GND.splice(1,1);
 assert.equal(controlLoop({nodes,parts},nodes.EN),null);
});

test('return prediction pairs by terminals and layer, never by list position or total gain',()=>{
 const a={start:'J9.2',end:'U4.6',startLayer:2,projectedMm:3.1,transitions:1,proven:true};
 const b={...a,start:'C2.2',projectedMm:7};
 const check=x=>compareReturns([a,b],[{...b,projectedMm:1},{...a,...x}]);
 assert.equal(check({projectedMm:3.11}).reason,null);
 assert.equal(check({projectedMm:3.11001}).reason,'return-growth');
 assert.equal(check({transitions:2}).paths[0].regressed,true);
 for(const t of [{start:b.start},{end:'U8.7'},{transitions:-1},{projectedMm:0},{projectedMm:NaN},
   {startLayer:1},{startLayer:0},{proven:false}])assert.equal(check(t).reason,'return');
 assert.equal(compareReturns([a,a],[a,b]).reason,'return');
 assert.equal(compareReturns([],[]).reason,'return');
});

test('same-face advice has an existing goal string but must not use power tree edits',async()=>{
 const selected={goal:'same_face_without_vias',layer:1,id:'net-7',hint:{net:'EN'}};
 const d={id:selected.id,from:'U1.4',to:'R2.1',net:'EN'};
 const s=await searchAdvice({selected,old:{candidate:{board:{components:[]},routes:[]}},
   pick:{},req:{routing:{demands:[d]}}}).catch(e=>e.code);
 assert.equal(s,'ADVICE_SCOPE');
});
