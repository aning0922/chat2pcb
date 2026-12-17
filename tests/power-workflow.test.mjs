import test from 'node:test';
import assert from 'node:assert/strict';
import {pourBoard,pourInput,outlinePlan,verifyFill} from '../src/pour-board.mjs';

const req={action:'run',acceptanceRequest:'/evidence.json',outputDirectory:'/empty'};
test('native pour starts with an approved capture only in a headless adapter',async()=>{
  await assert.rejects(pourBoard(req,{headlessOnly:false}),/HEADLESS_ONLY/);
  for(const patch of [{layers:[1,1]},{layers:[3]},{acceptanceRequest:'relative'},{ignoreDRC:true}]){
    assert(!pourInput.safeParse({...req,...patch}).success);
  }
});
test('unsupported contours, prior zones, flex and unbound grounds are rejected before a write',()=>{
  const board={identity:{},connectivity:{reference:{status:'measured',net:'GND'}}};
  const routing={layers:2,objects:[]};
  for(const field of ['contourMil','edgeContacts','viaRegionsMil','regions']){
    assert.throws(()=>outlinePlan({...board,identity:{[field]:[1]}},{},routing,'GND',[1]),/POUR_UNSUPPORTED/);
  }
  assert.throws(()=>outlinePlan(board,{},routing,'other',[2]),/POUR_UNPROVEN/);
  assert.throws(()=>outlinePlan(board,{},{...routing,objects:[{kind:'Pour'}]},'GND',[2]),/POUR_UNSUPPORTED/);
});
test('a changed protected segment, a stale fill and an ungrounded boundary cannot pass',()=>{
  const line={primitiveId:'l',kind:'Line',primitiveLock:true,lineWidth:7,layer:1,net:'N'};
  const prior={layers:2,ruleConfiguration:{},ruleProfiles:[],objects:[line]};
  const source=[0,0,'L',100,0,100,100,0,100,0,0];
  const border={kind:'Pour',primitiveId:'p',layer:1,net:'G',pourName:'ground',primitiveLock:true,
    pourFillMethod:'solid',preserveSilos:false,lineWidth:1,complexPolygon:source};
  const fill={kind:'Poured',primitiveId:'f',layer:1,pourPrimitiveId:'p',pourFills:[{id:'z'}]};
  const check=(a,b,c)=>verifyFill(prior,{...prior,objects:[a,b,c]},[{net:'G',name:'ground',layer:1,width:2,source}]);
  assert.equal(check(line,border,fill)[0].id,'p');
  assert.throws(()=>check({...line,lineWidth:5},border,fill),/PROTECTED_COPPER/);
  assert.throws(()=>check(line,border,{...fill,pourPrimitiveId:'other'}),/NO_FILL/);
  assert.throws(()=>check(line,{...border,net:'R'},fill),/POUR_SCOPE/);
});

import {gain,samePaths} from '../src/reference-feedback.mjs';
import {improveInput,improveReference} from '../src/improve-reference.mjs';
test('gap selection rejects relative-only gains, missing targets and regressions on the chosen nets',()=>{
  const a={mm:120,uncoveredMM:20,coveredPercent:83,byNet:{A:{mm:40,uncoveredMM:7}}};
  const b={...a,uncoveredMM:17,coveredPercent:85,byNet:{A:{mm:30,uncoveredMM:5}}};
  assert(gain(b,a,['A']));assert(!gain({...b,byNet:a.byNet},a,['A']));
  assert(!gain({...b,uncoveredMM:21},a,['A']));
  assert(!gain({...b,coveredPercent:81},a,['A']));
  assert(!gain(b,a,['B']));
});
test('reference feedback preserves the two measured legs and rejects crossings through extra vias',()=>{
  const leg={net:'p',from:'IC3.1',to:'C3.2',lengthMm:2,vias:0,throughPads:0};
  const base={status:'measured',loops:[{supply:leg,return:{...leg,net:'G'},transitions:0}]};
  const next=structuredClone(base);
  assert(samePaths(next,base));next.loops[0].return.from='C7.2';assert(!samePaths(next,base));
  next.loops[0].return.from=leg.from;next.loops[0].supply.vias=1;assert(!samePaths(next,base));
  assert(!samePaths({status:'unresolved'},base));
});
test('feedback has no visible, direct replacement or arbitrary layer mode',async()=>{
  const q={action:'run',hostProject:'/host.eprj2',priorDirectory:'/prior',outputDirectory:'/next'};
  await assert.rejects(improveReference(q,{headlessOnly:false}),/HEADLESS_ONLY/);
  for(const v of [{layers:[1]},{routeDirectory:'/second'},{override:true},{action:'replace'}])
    assert(!improveInput.safeParse({...q,...v}).success);
});

import {suggestRevision,revisionInput,reviseBoard} from '../src/revise-board.mjs';
test('oscillator candidate is an existing peer, never an assumed supplier number',()=>{
  const item=(ref,Name,supplier,packageID='f')=>({props:{Designator:ref,Name,Device:'d'+ref,
    'Manufacturer Part':ref,'Supplier Part':supplier,Footprint:packageID}});
  const model={components:{r:item('R31','22k FREQ','C100'),candidate:item('R72','120k EN','C102'),
      wrong:item('R73','200k','C111','larger')}};
  const f={ref:'R31',uid:'r',status:'conflict',rule:'oscillator',facts:{originalKHz:485}};
  const result=suggestRevision(f,model,model);
  assert.equal(result.donor,'candidate');assert.equal(result.ohm,120000);
  assert(result.requiresTargetReview&&result.frequencyKHz>770&&result.frequencyKHz<773);
  const broken=structuredClone(model);broken.components.candidate.props['Supplier Part']='';
  assert.throws(()=>suggestRevision(f,model,broken),/NO_MATCHED_RESISTOR/);
  assert.throws(()=>suggestRevision({...f,facts:{}},model,model),/FREQUENCY_NEEDED/);
});
test('regulator model cannot relabel a purchased capacitor, or approve the wrong branch',()=>{
  const g={components:{m:{props:{Designator:'C33'}}}};
  const f={ref:'C33',uid:'m',status:'conflict',rule:'regulator_cap_13',
    facts:{pin:'13',controller:'IC2',requiredUF:4.7,bypass:true,installed:[{ref:'C33',uF:.1}]}};
  assert.equal(suggestRevision(f,g,g).nominalUF,4.7);
  g.components.m.props['Manufacturer Part']='xyz';
  assert.throws(()=>suggestRevision(f,g,g),/CAP_SCOPE/);
});
test('revision trial and independent review reject non-hidden adapters',async()=>{
  const request={action:'test',acceptanceRequest:'/q',outputDirectory:'/o',hostProject:'/h'};
  assert(!revisionInput.safeParse({...request,route:true,overlay:true}).success);
  await assert.rejects(reviseBoard(request,{}),/HEADLESS_ONLY/);
  await assert.rejects(reviseBoard({action:'review',candidateDirectory:'/candidate',outputDirectory:'/o'},{}),/HEADLESS_ONLY/);
});

import {inferConstraints} from '../src/design-constraints.mjs';
const chip=(ref,part,vendor,table)=>({
  props:{Designator:ref,'Manufacturer Part':part,Manufacturer:vendor},
  pinInfoMap:Object.fromEntries(table.map(([k,name,net])=>[k,{name,net}]))});
const passive=(ref,v,x,y)=>({props:{Designator:ref,Value:v},pinInfoMap:{1:{net:x},2:{net:y}}});
function screen(components,board=structuredClone(components)){
  const a={materials:[],design:[],automatic:[]};
  const z=inferConstraints({components},{components:board},a);
  assert.equal(z.approval,false);
  return Object.fromEntries(z.findings.map(f=>[f.rule,f]));
}
function bridge(rail,v3){
  return chip('IC8','CH340N','WCH',[[1,'UD+','p'],[2,'UD-','m'],[3,'GND','z'],[5,'VCC',rail],[8,'V3',v3]]);
}
test('a 5V UART needs a separate V3 bypass, a named 3.3V rail uses the joined pins',()=>{
  const g={a:bridge('5V','local'),b:passive('C55','0.1uF','5V','z')};
  assert.equal(screen(g).uart_v3.status,'review');
  g.c=passive('C56','100nF','local','z');
  assert.equal(screen(g).uart_v3.status,'screened');
  g.a=bridge('5V','5V');
  assert.equal(screen(g).uart_v3.status,'review');
  g.a=bridge('3.3V','3.3V');g.b=passive('C55','100nF','3.3V','z');
  assert.equal(screen(g).uart_v3.status,'screened');
});
test('a matched upstream regulator supplies a conditional nominal value, not a decoded cap',()=>{
  const g={a:bridge('Q','Q'),b:passive('C55','100nF','Q','z')};
  assert.equal(screen(g).uart_v3.status,'review');
  g.l=chip('REG4','ME6211C33M5G-N','MICRONE',[[1,'VIN','A'],[2,'VSS','z'],[3,'CE','A'],[4,'NC','B'],[5,'VOUT','Q']]);
  g.input=passive('C52','105','A','z');g.output=passive('C88','1uF','Q','z');
  g.nc=passive('C54','1uF','B','z');
  const r=screen(g);
  assert.equal(r.ldo_bypass.facts.input[0].uF,null);
  assert.equal(r.ldo_bypass.status,'review');assert.equal(r.ldo_nc.status,'review');
  assert.equal(r.uart_v3.status,'screened');assert.deepEqual(r.uart_v3.facts.sourceRefs,['REG4']);
  const pcb=structuredClone(g);pcb.l.pinInfoMap[5].net='V9';
  assert.equal(screen(g,pcb).uart_v3.status,'review');
  g.l.props.Manufacturer='different';
  assert.equal(screen(g).model_mapping.status,'review');
});
test('TPS5430 divider follows the inductor and rejects a tapped feedback network',()=>{
  const g={i:chip('PS1','TPS5430DDAR','TI',[[1,'BOOT','b'],[4,'VSENSE','f'],[6,'GND','c'],
    [7,'VIN','raw'],[8,'PH','x'],[9,'PowerPAD','c']]),
    l:passive('L4','18uH','x','regulated'),r:passive('R37','2k','f','regulated'),
    s:passive('R1','1k','c','f'),b:passive('C7','10nF','x','b')};
  assert.equal(screen(g).buck_feedback.facts.impliedV,3.663);
  assert.equal(screen(g).buck_boot.status,'screened');
  g.t=passive('R99','2k','f','extra');g.b.pinInfoMap[1].net='c';
  assert.equal(screen(g).buck_feedback.facts.impliedV,null);assert.equal(screen(g).buck_boot.status,'review');
});
test('the STM32 VDD inventory cannot certify analog bypass or collapse split supplies',()=>{
  const g={a:chip('IC9','STM32F103C8T6','ST',[[8,'VSSA','z'],[9,'VDDA','q'],[23,'VSS_1','z'],
    [24,'VDD_1','q'],[35,'VSS_2','z'],[36,'VDD_2','q'],[47,'VSS_3','z'],[48,'VDD_3','q']])};
  for(let i=1;i<=3;i++)g[i]=passive('C'+i,'100nF','z','q');
  const r=screen(g);
  assert.equal(r.mcu_vdd_inventory.status,'screened');assert.equal(r.mcu_analog.status,'review');
  assert.equal(r.mcu_vdd3_bulk.status,'review');
  g.a.pinInfoMap[48].net='different';assert.equal(screen(g).mcu_vdd_inventory.status,'review');
  g.a.props['Supplier Part']='C12345';assert.equal(screen(g).model_mapping.status,'review');
});

import {referenceSafe} from '../src/reference-feedback.mjs';
test('a smaller gap never excuses an extra island, another cut, a shifted or worse neck',()=>{
  const risk=(layer,fragments)=>({layer,fragments});
  const a={neckWidthMM:.25,unboundIslands:1,neckRisks:[risk(1,3),risk(1,2)]};
  const b={...a,unboundIslands:0,neckRisks:[risk(1,2)]};
  assert(referenceSafe(b,a));assert(referenceSafe(a,a));
  for(const patch of [{unboundIslands:2},{neckWidthMM:.2},{neckRisks:[risk(2,2)]},
    {neckRisks:[risk(1,4)]},{neckRisks:null},{neckRisks:[risk(1,1)]},{unboundIslands:null}])
    assert(!referenceSafe({...b,...patch},a));
});

test('inset ground follows large rounded corners at negative origins without relaxing the rule',()=>{
  const mm={unit:'mm',isSetDefault:true};
  const config={Physics:{Track:{copperThickness1oz:{...mm,form:{data:{1:{minValue:.1,defaultValue:.2,maxValue:.8}}}}}},
    Spacing:{'Safe Spacing':{copperThickness1oz:{...mm,row:['Copper/Plane Zone'],column:['Board Outline'],tables:{1:{content:[[.3]]}}}}}};
  const routing={layers:2,objects:[],ruleConfiguration:{config}};
  const doc={components:[{pins:[{net:'earth'}]}]};
  for(const radius of [0,20,39.3701,100,196.85,250]){
    const board={identity:{},bounds:[-800,-500,0,0],radius,connectivity:{reference:{status:'measured',net:'earth'}}};
    const [p]=outlinePlan(board,doc,routing,'earth',[1]);
    if(radius>=39)assert(p.source.length>30);
    const xs=p.source.filter(x=>x!=='L');
    for(let i=0;i<xs.length;i+=2){
      const dx=Math.max(0,Math.abs(xs[i]+400)-400+radius),dy=Math.max(0,Math.abs(xs[i+1]+250)-250+radius);
      if(dx||dy)assert((radius-Math.hypot(dx,dy))*.0254>=.4);
    }
  }
});

import {terminalVia,parallelLinks,updateTerminalMetrics} from '../src/parallel-power.mjs';

test('a return via can be extracted only when the far pad keeps an independent exit',()=>{
  const a={ref:'C89',pads:[{x:20,y:10,net:'vss',number:'b',layer:1}]};
  const b={ref:'C91',pads:[{x:15,y:12,net:'vss',number:'n',layer:2}]};
  const spur=['vss',1,20,10,10,10,8], exit=['vss',2,10,10,15,12,8], keep=['vss',2,15,12,22,11,8];
  const source={components:[a,b],vias:[['vss',10,10,10,20]],lines:[spur,exit,keep]};
  const inspect=g=>terminalVia(g,a,a.pads[0]);
  assert.equal(inspect(source).remote,'C91.n');
  for(const patch of [{lines:[spur,exit]},{lines:[...source.lines,['vss',2,10,10,7,8,8]]},
    {lines:[...source.lines,['vss',1,15,10,13,12,8]]},{vias:[]},{components:[a]}])
    assert.equal(inspect({...source,...patch}),null);
});

test('parallel links follow actual rails with reversed capacitor numbering and keep the declared port',()=>{
  const link={owner:'IC7',key:'C60',intent:'decouplingCandidate',chipSupply:'IC7.7',supplyPad:'C60.1',
    returnPad:'C60.2',chipReturn:'IC7.5'};
  const pins=(ref,points)=>({ref,pads:points.map(([n,x,y,net])=>({number:String(n),x,y,net,layer:1}))});
  const parts=[pins('IC7',[[7,0,20,'raw'],[5,0,0,'AG'],[8,30,20,'v']]),
    pins('C60',[[1,10,20,'raw'],[2,10,0,'AG']]),pins('C99',[[2,40,20,'v'],[1,40,0,'AG']]),
    pins('C51',[[2,50,20,'v'],[1,50,0,'AG']])];
  const g={components:parts,connectivity:{},lines:[['AG',1,0,0,50,0,6],['v',1,30,20,50,20,6],['raw',1,0,20,10,20,6]],vias:[]};
  const logical={components:Object.fromEntries(parts.map(c=>[c.ref,{props:{Designator:c.ref},
    pinInfoMap:Object.fromEntries(c.pads.map(p=>[p.number,{net:p.net,name:p.net==='AG'?'AGND':'VDD'}]))}]))};
  const listed=parallelLinks(g,logical,[link],['AG']);
  assert.equal(listed[0],link);assert.deepEqual(listed.slice(1).map(l=>l.returnPad),['C99.1','C51.1']);
  logical.components.C51.pinInfoMap['2'].net='different';
  assert.throws(()=>parallelLinks(g,logical,[link],['AG']),/BRANCH_SCOPE/);
  const unique={...g,connections:[{from:'IC7.5',to:'C99.1'}],quality:{change:{ref:'C99'}}};
  assert.equal(updateTerminalMetrics(unique).connections[0].traceMM,1.016);
  assert.equal(updateTerminalMetrics({...unique,lines:[]}),null);
});

test('an optional refined review cannot accept a visible adapter or a supplied result',async()=>{
  const request={action:'review',candidateDirectory:'/candidate',refinedDirectory:'/refined',outputDirectory:'/audit'};
  assert(revisionInput.safeParse(request).success);
  assert(!revisionInput.safeParse({...request,metrics:{vias:0}}).success);
  await assert.rejects(reviseBoard(request,{headlessOnly:false}),/HEADLESS_ONLY/);
});

import {partEvidence,codeEstimate,parameterEvidence} from '../src/parameter-evidence.mjs';
test('three digit capacitor markings remain conditional regardless of their magnitude',()=>{
  for(const [value,pf] of [['104',100000],['105',1000000],['223',22000]]){
    const result=codeEstimate('C87',value);
    assert.equal(result.ifPF,pf);assert.equal(result.verified,false);
  }
  for(const [ref,value] of [['C7','100nF'],['C7','1000'],['C5','109'],['R9','104'],['IC2','105']])
    assert.equal(codeEstimate(ref,value),null);
});
test('catalogue agreement requires part, order number, package and value',()=>{
  const q={ref:'R33',footprint:'R0603',supplier:'C25808',part:'0603WAF1203T5E',comment:'120k FREQ'};
  assert.equal(partEvidence(q).nominalMatches,true);
  assert.equal(partEvidence({...q,comment:'22k FREQ'}).nominalMatches,false);
  for(const patch of [{supplier:'other'},{footprint:'R0805'},{part:'unrelated'}])
    assert.equal(partEvidence({...q,...patch}).catalogue,null);
});
test('hub catalogue suggestions are conditional and never replace a purchased part',()=>{
  const f={ref:'C41',rule:'regulator_cap_13',status:'conflict',facts:{source:{url:'https://example.org'},
    installed:[{ref:'C41',uF:.1}],pin:'13',controller:'U63',net:'v',required:false,bypass:true}};
  const q={ref:'C41',footprint:'C0805',value:'100nF'};
  const run=props=>parameterEvidence({components:{}},new Map([['C41',{...q,...props}]]),null,{findings:[f]}).rows[0];
  const a=run({});
  assert(!a.approved&&a.analysis.suggestions.length===1&&!a.analysis.suggestions[0].applied);
  for(const patch of [{supplier:'C1'},{part:'xyz'},{footprint:'C0603'}])
    assert.deepEqual(run(patch).analysis.suggestions,[]);
});
test('an unsupported frequency never produces compensation guide values',()=>{
  const f={ref:'R88',rule:'compensation',status:'review',facts:{source:{url:'https://example.org'},
    feedback:[],compensation:[],outputRefs:[],impliedV:5,nominalOutputUF:22,nominalCrossoverHz:5000,controller:'U3'}};
  const run=()=>parameterEvidence({components:{}},new Map(),null,{findings:[f]}).rows[0].analysis;
  assert(!run().compensationGuide.available);
  f.facts.switchingHz=500000;
  assert(run().compensationGuide.nominalOnly&&run().compensationGuide.notForSubstitution);
  assert.equal(run().targetV,null);assert.equal(run().compensationGuide.currentToGuideRatio,.1);
});
