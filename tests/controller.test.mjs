import test from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {designPlan} from '../src/diy-design.mjs';
import {designBoard} from '../src/design-board.mjs';
const brief=(key='coffee')=>JSON.parse(readFileSync(new URL('../examples/design-board/'+key+'.json',import.meta.url))).brief;
const plans=()=>['coffee','intake'].map(k=>designPlan(brief(k)));
test('power, UART, UPDI, ADC, dry key and gate use distinct physical ATtiny402 SOIC pins',()=>{
  for(const p of plans()){
    const net=pin=>Object.keys(p.nodes).find(n=>p.nodes[n].includes(pin));
    assert.deepEqual(Array.from({length:8},(_,i)=>net('U1.'+(i+1))),['VDD','TX','RX','CTRL','KEY','UPDI','ADC','GND']);
    assert.deepEqual(['Q1.1','Q1.2','Q1.3'].map(net),['GATE','GND','LEDK']);
    for(const [n,a]of Object.entries({J1:['VDD','GND'],J2:['TX','RX','GND'],J3:['NTC','GND'],
      J4:['LEDA','LEDK'],J5:['KEY','GND'],J6:['VDD','UPDI','GND'],R1:['VDD','NTC'],R2:['NTC','ADC'],
      R3:['CTRL','GATE'],R4:['GATE','GND'],R5:['VDD','LEDA'],R6:['VDD','KEY'],C1:['VDD','GND'],C2:['VDD','GND'],C3:['ADC','GND']}))
      assert.deepEqual(a.map((_,i)=>net(n+'.'+(i+1))),a);
    assert.equal(p.parts.length,17);assert.equal(p.pinCount,43);assert.equal(Object.keys(p.nodes).length,12);
    assert.equal(new Set(Object.values(p.nodes).flat()).size,p.pinCount);
    assert.equal(p.constraints.ports.length,6);
    assert.equal(p.approval,false);
  }
});
test('changing the operating envelope reselects sensor bias, filter capacitance and current limit',()=>{
  assert.deepEqual(plans().map(p=>['R1','C3','R5'].map(ref=>p.parts.find(x=>x.ref===ref).supplierId)),
    [['C25804','C14663','C21190'],['C31850','C100042','C25804']]);
  for(const {spec:{circuit:q},metrics:m,parts} of plans()){
    assert(m.settleMs<=q.settleMs&&m.probePowerMaxMW<=q.maxProbeMW&&m.ledShortMA<=q.ledShortLimitMA);
    assert(m.baudReg>=64&&m.baudReg<=65535&&Math.abs(4e7/m.baudReg/q.baud-1)<.005);
    const R=parts.find(x=>x.ref==='R1').ohm;
    for(let i=0;i<=100;i++){
      const t=q.rangeC[0]+i*(q.rangeC[1]-q.rangeC[0])/100,r=q.r25Ohm*Math.exp(q.betaK*(1/(t+273.15)-1/298.15));
      assert((m.supplyV[1]/(.99*R+r))**2*r*1000<=m.probePowerMaxMW+1e-7);
    }
    assert(m.samples[0].code>m.samples.at(-1).code);
  }
});
test('unsupported electrical assumptions, impossible parts and ambiguous geometry stop before opening an editor',async()=>{
  const invalid=[{peerV:3.3},{supplyV:12},{load:'heater'},{key:'mains'},{tolerancePct:11},{baud:2e6},
    {rangeC:[120,50]},{rangeC:[20,20]},{maxProbeMW:.01},{settleMs:.01},{ledShortLimitMA:.1,maxProbeMW:.01}];
  for(const patch of invalid){
    const q=brief();Object.assign(q.circuit,patch);
    await assert.rejects(designBoard({action:'run',brief:q,outputDirectory:'/out',blankTemplatePath:'/template'},{}),
      e=>e.name==='ZodError'||e.code==='DESIGN_NO_FEASIBLE_PARTS');
  }
  const b=brief();b.board.ports.power='top';assert.throws(()=>designPlan(b));
  b.board=brief().board;b.board.layers=4;assert.throws(()=>designPlan(b));
});

import {requireDesign,checkCatalogue} from '../src/diy-design.mjs';
import {controllerSheet,verifyLibraryPins} from '../src/controller-design.mjs';
import {planJunctions} from '../src/schematic-junction.mjs';
import {electricalReport,sourceReport} from '../src/diy-report.mjs';
test('native active pins and pad numbers must match even for an unchanged supplier code',()=>{
  for(const item of plans()[0].parts.filter(x=>x.functions)){
    const pins=item.functions.map((name,i)=>({pinNumber:String(i+1),pinName:name,x:10,y:5+10*i,rotation:0}));
    const pads=pins.map(p=>({padNumber:p.pinNumber,x:0,y:p.y}));
    const verify=()=>verifyLibraryPins(item,{pins},{pads},requireDesign);
    verify();pads[1].padNumber='1';assert.throws(verify,/DESIGN_LIBRARY_PINS/);
    pads[1].padNumber='2';pins[1].pinName='Unexpected';assert.throws(verify,/DESIGN_LIBRARY_PINS/);
    assert.throws(()=>checkCatalogue(item,{parameters:{'Supplier Part':item.supplierId}}),/UNPROVEN_RATING/);
  }
});
test('both diagrams account for all 43 pins without crossings at sensor, LED or gate taps',()=>{
  for(const plan of plans()){
    const circuit=controllerSheet(plan,plan.parts);
    const doc={truncated:false,components:plan.parts.map(c=>{
      const t=c.pose;
      const pts=c.kind==='controller'?[-1,1].flatMap(side=>[0,1,2,3].map((i)=>[side*80,side*(i*10-15),side<0?180:0])):
        c.kind==='nmos'?[[-20,0,180],[10,-20,270],[10,20,90]]:
        c.kind==='header'?Array.from({length:c.pins},(_,i)=>[-20,(c.pins-1)*5-i*10,180]):
        [[-20,0,180],[20,0,0]];
      return {uniqueId:c.ref,id:c.ref,pins:pts.map(([x,y,a],i)=>({number:String(i+1),x:t.x+(t.rotation?y:x),
        y:t.y+(t.rotation?-x:y),rotation:(a+360-t.rotation)%360}))};
    })};
    const wires=planJunctions(circuit,doc);
    assert.equal(circuit.nets.flatMap(n=>n.endpoints).length,43);
    assert.deepEqual([...wires.keys()].sort(),['GATE','LEDA','NTC']);
    for(const x of wires.values())assert(x.lines.length>0&&x.labelAt);
    assert(circuit.notes.length<=10);
  }
});
test('assembly instructions distinguish the switched LED return from ground and reserve UPDI',()=>{
  const plan=plans()[0];const text=sourceReport(plan,{parts:17,pins:43,nets:12,sha256:'test'},null);
  assert(text.includes('1 LEDA · 2 LEDK')&&text.includes('UPDI')&&!text.includes('双针排针第 1 脚'));
  assert(electricalReport(plan).includes('ADC0')&&text.includes('5 V')&&text.includes('4167')&&!text.includes('undefined'));
});

import {offsetPortLabels} from '../src/schematic-junction.mjs';
test('port labels use only verified vertical wires in mixed drawings',()=>{
  const c={nets:[{name:'GND',endpoints:[{ref:'C1',pin:'1',stubLength:27},{ref:'U1',pin:'8',stubLength:31}]},
    {name:'NTC',busY:20,endpoints:[{ref:'J3',pin:'1'}]}]};
  const log={'x/net/C1/1':{state:'completed',result:{wireId:'a',pin:{x:12,y:20,rotation:270},end:{x:12,y:-7}}},
    'x/net/U1/8':{state:'completed',result:{wireId:'b',pin:{x:20,y:5,rotation:0},end:{x:51,y:5}}}};
  assert.deepEqual(offsetPortLabels(c,log,'x'),[{key:'C1/1',net:'GND',wireId:'a',labelAt:[32,3.5]}]);
  log['x/net/C1/1'].result.end.x++;
  assert.throws(()=>offsetPortLabels(c,log,'x'),/SOURCE_MISMATCH/);
  log['x/net/C1/1'].state='pending';
  assert.throws(()=>offsetPortLabels(c,log,'x'),/COMPLETED_DRAW_REQUIRED/);
});

test('a network label cannot occupy the adjacent port even when that port is processed later',()=>{
 const pin=(id,x,y,rotation)=>({id,uniqueId:id,pins:[{number:'1',x,y,rotation}]});
 const end=ref=>({ref,pin:'1',stubLength:65});
 const doc={truncated:false,components:[pin('A',100,120,0),pin('B',280,120,180),pin('C',280,110,180)]};
 const nets=[{name:'ANODE',busY:120,endpoints:['A','B'].map(end)},{name:'RETURN',endpoints:[end('C')]}];
 for(const order of [nets,nets.slice().reverse()]){
  const plan=planJunctions({nets:order},doc).get('ANODE');
  assert.deepEqual(plan.labelAt,[190,130]);
  assert.deepEqual(plan.lines,[[100,120,280,120]]);
 }
});

import {controllerBranches,auxiliaryMeasures,controllerLayout} from '../src/controller-design.mjs';
import {connectionsFor} from '../src/design-finish.mjs';
import {moduleFeedback} from '../src/placement-preview.mjs';
test('measured functional branches span every pad and cannot be replaced with a nearby unrelated return',()=>{
 const plan=plans()[0],{pairs}=connectionsFor(plan);
 assert.equal(pairs.length,31);
 assert.equal(new Set(pairs.flat()).size,43);
 const names=Object.fromEntries(Object.entries(plan.nodes).flatMap(([net,pins])=>pins.map(pin=>[pin,net])));
 const profile=controllerLayout();
 assert.deepEqual(new Set(profile.order),new Set(plan.parts.map(p=>p.ref)));
 for(const [a,b]of profile.links)assert(names[a]&&names[a]===names[b]);
 const paths=pairs.map(([from,to])=>({from,to,lengthMm:2,vias:Number(from==='U1.8')}));
 assert.deepEqual(auxiliaryMeasures(paths).bypass,{lengthMm:4,vias:1});
 assert.throws(()=>auxiliaryMeasures(paths.filter(p=>p.from!=='U1.8')),/MISSING_PATH/);
 plan.nodes.GND=plan.nodes.GND.filter(p=>p!=='U1.8');plan.nodes.VDD.push('U1.8');
 assert.throws(()=>connectionsFor(plan),/BRANCH_GRAPH/);
});
test('feedback chooses directions from the measured bottlenecks and actual port positions',()=>{
 const {forward,back,taps}=controllerBranches();
 const paths=auxiliaryMeasures([...forward,...back,...taps].map(([from,to])=>({from,to,lengthMm:1,vias:0})));
 const frame={board:{x:0,y:0,width:1000,height:800},parts:['U1','J1','J2','J3','J4','J6'].map((ref,i)=>
  ({ref,x:i?100:500,y:i?-100:-400,rotation:90})),trial:{module:{paths}}};
 paths.feed.vias=5;
 const a=moduleFeedback(frame);
 assert.equal(a[0].port,'J1');assert.equal(a.length,6);assert(a[0].x<0&&a[0].y>0);
 paths.program.lengthMm=100;frame.parts.at(-1).x=900;
 const b=moduleFeedback(frame);
 assert.equal(b[0].port,'J6');assert(b[0].x>0);
});

import {criticalRuns} from '../src/pcb-validation.mjs';
test('a via before or after two collinear runs preserves the explicit same-net junction on both faces',()=>{
 const via={kind:'Via',viaType:0,net:'VIN',x:41,y:-50};
 for(const layer of [1,2]){
  const line=(a,b)=>({kind:'Line',layer,net:'VIN',startX:a,endX:b,startY:-50,endY:-50,lineWidth:10,primitiveLock:true});
  const pieces=[line(10,41),line(41,69)];
  for(const seq of [[via,...pieces],[...pieces,via]])assert.equal(criticalRuns(seq).length,3);
  assert.equal(criticalRuns([{...via,x:41.000001},...pieces]).length,3);
  assert.equal(criticalRuns([{...via,x:42},...pieces]).length,2);
  assert.equal(criticalRuns([{...via,net:'OTHER'},...pieces]).length,2);
  assert.equal(criticalRuns([via,...pieces],.005).length,2);
 }
});

import {canResumeUnsent} from '../src/auto-board.mjs';
test('only a proved unsent trial may resume after a via junction planning error',()=>{
 const j={requestId:'a',bindingStatus:'verified',renderMode:'headless',pcbActions:{
   'layout/a-layout':{state:'completed'},'rules/a-rules':{state:'completed'}}};
 const files=['layout-apply.json','rules.json','derive.json','measured.json'];
 assert(canResumeUnsent(j,'a',files));
 for(const extra of ['route-request.json','route.json','joint.json','ground-1.json','layout-recheck-request.json'])
   assert(!canResumeUnsent(j,'a',[...files,extra]));
 for(const modify of [{finish:{}},{renderMode:'visible'},{bindingStatus:'pending'},{pcbCopperBaseline:{}},
   {pcbActions:{...j.pcbActions,'route/a-route':{state:'unknown'}}}])
   assert(!canResumeUnsent({...j,...modify},'a',files));
 assert(!canResumeUnsent(j,'different',files));
});

import {previewLabels} from '../src/placement-report.mjs';
test('preview labels stay inside the same frame and move off a neighbouring connector',()=>{
 const parts=[{ref:'J1',bounds:{minX:110,minY:-112,maxX:270,maxY:-42},terminals:[{},{}]},
   {ref:'R5',bounds:{minX:136,minY:-180,maxX:205,maxY:-123},terminals:[{},{}]}];
 const [a,b]=previewLabels(parts,{x:0,y:0,width:1800,height:1450});
 assert(a.t>=0&&b.t>=0&&a.l>=0&&b.l>=0);
 assert(a.r<=b.l||a.l>=b.r||a.b<=b.t||a.t>=b.b);
});
