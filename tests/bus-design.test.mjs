import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {designBoard} from '../src/design-board.mjs';
import {designPlan} from '../src/diy-design.mjs';
import {planSummary} from '../src/diy-report.mjs';
const brief=k=>JSON.parse(readFileSync(new URL('../examples/design-board/'+k+'.json',import.meta.url))).brief;
const plan=(k,p={})=>{const b=brief(k);Object.assign(b.circuit,p);return designPlan(b);};

test('three bus configurations allocate each physical pin exactly once',()=>{
  for(const [k,mcu,pins,count] of [['sensor','ATtiny402',35,26],['hub','ATtiny404',45,31],['spi','ATtiny202',32,23]]){
    const x=plan(k);
    assert.equal(x.mcu,mcu);assert.equal(x.pinCount,pins);
    assert.equal(x.pinCount-Object.keys(x.nodes).length,count);
    const all=Object.values(x.nodes).flat();
    assert.equal(all.length,new Set(all).size);
    assert.deepEqual(all.sort(),x.parts.flatMap(p=>Array.from({length:p.pins},(_,i)=>p.ref+'.'+(i+1))).sort());
    assert.ok(x.nodes.UPDI.includes(k==='hub'?'U1.10':'U1.6'));
    assert.ok(planSummary(x).includes(x.mcu));
    assert.ok(x.references[0][0].includes((k==='hub'?'14':'8')+' 针 SOIC'));
    assert.ok(x.references[0][1].endsWith('DS40002318A.pdf'));
    assert.equal(x.approval,false);
  }
  for(const [net,pin] of Object.entries({SDA:8,SCL:9,MOSI:11,MISO:12,SCK:13,CS_N:2,TX:7,RX:6}))
    assert.ok(plan('hub').nodes[net].includes('U1.'+pin));
  assert.equal(plan('sensor',{flashKB:2}).mcu,'ATtiny202');
  assert.equal(plan('spi',{mcu:'ATtiny402'}).mcu,'ATtiny402');
});
test('rise time, input budgets, clock rounding, remote pull-ups and LDO pins are checked',()=>{
  assert.equal(plan('sensor').metrics.pull.ohm,4700);
  const h=plan('hub');
  assert.equal(h.metrics.pull.ohm,2000);assert.equal(h.metrics.spiHz,625000);
  const x=plan('hub',{inputV:5,i2c:{kHz:100,externalOhm:4700,capPF:150}});
  assert.ok(!x.parts.some(v=>v.ref==='R1'||v.ref==='R2'));
  assert.ok(x.nodes.GND.includes('U2.1')&&x.nodes.VDD.includes('U2.2')&&x.nodes.VIN.includes('U2.3'));
  assert.equal(x.metrics.pull.external,true);
  assert.ok(x.metrics.junctionC<=105&&x.metrics.totalMA<100);
  assert.equal(x.metrics.minEffectiveOutputUF,1);
  assert.equal(plan('spi').metrics.spiHz,156250);
});
test('ambiguous geometry, electrical conflicts or excess paths fail before accessing a workspace',async()=>{
  for(const [k,patch]of [['hub',{mcu:'ATtiny402'}],['hub',{inputV:5}],['sensor',{flashKB:3,mcu:'ATtiny202'}],
    ['sensor',{inputV:12}],['sensor',{peerV:5}],['sensor',{loadMA:86}],['sensor',{loadMA:65,ambientC:70}],
    ['spi',{spi:{maxHz:50000}}],['hub',{i2c:{kHz:400,capPF:400}}],['sensor',{i2c:{kHz:100,capPF:70,externalOhm:500}}],
    ['spi',{spi:undefined}],['sensor',{i2c:{kHz:400,capPF:130,sinkMA:1}}]]){
    const b=brief(k);Object.assign(b.circuit,patch);
    await assert.rejects(designBoard({action:'run',brief:b,blankTemplatePath:'/empty',outputDirectory:'/out'},{}),
      e=>e.name==='ZodError'||e.code?.startsWith('BUS_'));
  }
  const b=brief('sensor');b.board.ports.i2c='bottom';
  assert.throws(()=>designPlan(b));
});

import {hasNoteColumns} from '../src/schematic-junction.mjs';
import {busSheet} from '../src/bus-design.mjs';
test('section headings stay in their columns even when the diagram has only labelled ports',()=>{
 for(const k of ['sensor','hub','spi']){
   const d=busSheet(plan(k),[]);
   assert.ok(d.nets.every(x=>!x.junction&&x.busY==null));
   assert.ok(hasNoteColumns(d.notes));
 }
 assert.equal(hasNoteColumns([{x:1,y:2},{x:1,y:1}]),false);
 assert.equal(hasNoteColumns([]),false);
});

import {busProfile,busMeasures} from '../src/bus-paths.mjs';
import {connectionsFor} from '../src/design-finish.mjs';
import {returnChecks,costReturns,rankReturns} from '../src/ground-feedback.mjs';
test('each pin variant has a complete, named path tree with no grounded IO substitution',()=>{
 for(const p of [plan('sensor'),plan('hub'),plan('spi'),plan('hub',{inputV:5,i2c:{kHz:100,capPF:100,externalOhm:4700}})]){
  const t=busProfile(p),{pairs}=connectionsFor(p);
  assert.equal(t.order.length,p.parts.length);
  assert.deepEqual(Object.values(t.sections).flat().map(x=>x.join()).sort(),pairs.map(x=>x.join()).sort());
  assert.equal(pairs.length,p.pinCount-Object.keys(p.nodes).length);
  const paths=pairs.map(([from,to])=>({from,to,lengthMm:1,vias:0}));
  assert.equal(busMeasures(t,paths).bypass.lengthMm,2);
  assert.throws(()=>busMeasures(t,paths.slice(1)),/UNPROVEN/);
  assert.equal(t.sections.bypass[1][0],p.mcu==='ATtiny404'?'U1.14':'U1.8');
 }
 const x=plan('hub');x.nodes.GND=x.nodes.GND.filter(v=>v!=='J3.4');
 assert.throws(()=>busProfile(x));
});
test('plane selection scores grounded routes and broken coverage and checks input identity',async()=>{
 const p=plan('sensor');
 const parts=p.parts.map(item=>({ref:item.ref,terminals:Array.from({length:item.pins},(_,i)=>{
  const key=item.ref+'.'+(i+1);
  return {number:''+(i+1),name:item.functions?.[i]??'',net:Object.keys(p.nodes).find(n=>p.nodes[n].includes(key)),
    x:1,y:1,rotation:0,shape:['RECT',20,20],hole:null,layer:item.kind==='header'?12:1,plated:true};
 })}));
 const targets=returnChecks(parts);
 assert.equal(targets.length,6);
 const data={id:'a',gapMM:1,uncoveredMM:10,monitoredMM:20,groups:1,missing:[],discardedIslands:0,
  returns:targets.map(([start,end])=>({start,end,path:{start,end,net:'GND',projectedMm:4,transitions:0,startLayer:1}}))};
 const low=costReturns(data,targets);
 const scored=(name,longest)=>costReturns({...data,gapByNet:{SCK:{longest:0},[name]:{longest}}},targets);
 assert(scored('SCK',8).score>scored('MOSI',8).score);
 assert(scored('MISO',8).score>scored('CS_N',8).score);
 assert(scored('SCK',8).score>scored('SCK',1).score);
 assert.throws(()=>scored('SCK',NaN),/GROUND_ESTIMATE_RANGE/);
 data.returns[1].path.transitions=2;
 assert.ok(costReturns(data,targets).score>low.score);
 data.returns[1].path=null;
 assert.equal(costReturns(data,targets).missing,1);
 const c={fingerprint:'a',board:{layers:2},parts,trial:{status:'pass',module:{score:14},copper:{lines:[],holes:[]}}};
 const rules={clearanceMil:6,trackWidthMil:10,copperToEdgeMil:11.8,viaDiameterMil:24};
 await assert.rejects(rankReturns([c],rules,null,async()=>[{...data,id:'b'}]),/SOURCE/);
 await rankReturns([c],rules,null,async()=>[data]);
 assert.equal(c.trial.module.routeScore,14);
 const score=c.trial.module.score;
 await rankReturns([c],rules,null,()=>assert.fail());
 assert.equal(c.trial.module.score,score);
 parts[0].terminals[7].name='GPIO';
 assert.throws(()=>returnChecks(parts),/UNPROVEN/);
});

import {describeCircuit} from '../src/board-roles.mjs';
test('LDO source terminals never compete for MCU bypass ownership or resolve an unknown supply',()=>{
 const list=plan('sensor').parts.filter(p=>p.functions||p.ref==='C1').map(p=>({
  key:p.ref,footprint:{name:p.package},part:p.manufacturerPart,value:p.label,
  terminals:(p.functions??['1','2']).map((name,i)=>({name,number:String(i+1),padId:p.ref+'.'+(i+1),
   net:p.ref==='C1'?['VDD','GND'][i]:p.signals?.[i]??['GND','VDD','VIN'][i]}))}));
 const r=describeCircuit(list);
 assert.deepEqual(r.pending,[]);assert.equal(r.regulators[0].output,'U2.2');
 assert.equal(r.links[0].owner,'U1');assert.equal(r.links[0].intent,'decouplingCandidate');
 for(const change of [c=>c.part='unknown',c=>c.footprint.name='unknown',c=>c.terminals[1].net='VIN',
   c=>c.terminals[1].name='VCC',c=>c.terminals[1].padId='U2.1']){
  const bad=structuredClone(list);change(bad.find(x=>x.key==='U2'));
  assert.ok(describeCircuit(bad).pending.some(x=>x.key==='U2'));
 }
});

import {feedbackLeaders} from '../src/placement-preview.mjs';
test('a competitive SPI orientation survives reranking without admitting extra local supply transitions',()=>{
 const row=(angle,score,penalty=0,status='pass')=>({trial:{module:{angle,penalty,score,ground:{spiGaps:{SCK:1}}},status}});
 const a=row(0,100),b=row(90,106);
 assert.deepEqual(feedbackLeaders([a,row(0,102),row(180,104,1),b,row(270,107)]),[a,b]);
 assert.deepEqual(feedbackLeaders([a,row(90,103,0,'blocked'),row(90,109)]),[a]);
 delete a.trial.module.ground.spiGaps;
 assert.deepEqual(feedbackLeaders([a,b]),[a]);
});

import {clearanceRejection,placedRequest} from '../src/native-transfer.mjs';
import {trialIdentity} from '../src/route-feedback.mjs';
import {canResumeUnsent} from '../src/auto-board.mjs';
test('only an offline clearance rejection bound to the same measured board can be reconsidered before dispatch',()=>{
 const measured={components:[{ref:'J1'}],fingerprint:'example'};
 const pick={trial:{demands:[{id:'net-1'}]}};
 const original=placedRequest(measured,pick),retry=placedRequest(measured,pick,11);
 assert.deepEqual(original.routing.demands,retry.routing.demands);
 assert.notEqual(trialIdentity(measured,retry),trialIdentity(measured,original));
 const failed={status:'incomplete',writable:false,code:'NO_VERIFIED_JOINT_RESULT',coverage:{status:'complete'},
  identity:trialIdentity(measured,original),trace:[{algorithm:'native-rule-preflight',issues:[{code:'REPAIR_OBSTACLE_CLEARANCE',marginMil:-.03}]}]};
 assert(clearanceRejection(failed,measured,pick));
 for(const patch of [{writable:true},{code:'unknown'},{batch:{}},{candidate:{}},{identity:'different'},{trace:[]},{trace:[{algorithm:'other'}]}])
  assert(!clearanceRejection({...failed,...patch},measured,pick));
 const j={requestId:'a',bindingStatus:'verified',renderMode:'headless',pcbActions:{
   'layout/a-layout':{state:'completed'},'rules/a-rules':{state:'completed'}}};
 assert(!canResumeUnsent(j,'a',['joint.json']));
 assert(canResumeUnsent(j,'a',['joint.json'],true));
 for(const file of ['route-request.json','joint-recheck.json','route.json','ground-1.json','check.json','rules-recheck.json'])
   assert(!canResumeUnsent(j,'a',['joint.json',file],true));
});
