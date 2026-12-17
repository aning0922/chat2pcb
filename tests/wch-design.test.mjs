import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {designPlan,checkCatalogue} from '../src/diy-design.mjs';
import {verifyLibraryPins,libraryPinName} from '../src/controller-design.mjs';
import {busProfile} from '../src/bus-paths.mjs';
import {connectionsFor} from '../src/design-finish.mjs';
import {returnChecks} from '../src/ground-feedback.mjs';

const brief=()=>JSON.parse(readFileSync(new URL('../examples/design-board/riscv.json',import.meta.url))).brief;
const parts=()=>designPlan(brief()).parts.find(p=>p.ref==='U1');
test('TSSOP20 shares PC1 only through software NSS and reserves reset and SWIO',()=>{
 const p=designPlan(brief()),profile=busProfile(p);
 assert.deepEqual(parts().signals,['KEY','TX','RX','NRST','PA1','PA2','GND','PD0','VDD','PC0',
   'SDA','SCL','CS_N','DC','SCK','MOSI','MISO','SWIO','PD2','PD3']);
 assert.deepEqual(p.nodes.SWIO,['U1.18','J6.2']);
 assert.deepEqual(p.nodes.NRST,['U1.4','C4.1','J6.4']);
 assert.deepEqual(profile.sections.reset,[['U1.4','C4.1'],['C4.2','U1.7']]);
 assert.deepEqual(profile.sections.bypass,[['C1.1','U1.9'],['U1.7','C1.2']]);
 assert.equal(p.metrics.spiHz,750000);assert.equal(p.metrics.clockHz,24000000);
 assert.equal(p.metrics.totalMA,53.288362);
 assert.deepEqual(p.metrics.memory,{flashKB:16,sramBytes:2048,requiredFlashKB:12,requiredSramBytes:1536});
 assert.ok(!JSON.stringify(p).includes('Microchip DS4'));
});
test('wrong programmer, missing modules, over-budget or unrealizable clock never select a surrogate',()=>{
 for(const patch of [{mcu:'auto'},{mcu:'ATtiny1604'},{spi:{maxHz:93749}},{sramBytes:2049},
   {loadMA:83},{inputV:5,ambientC:70},{modules:undefined}]){
   const b=brief();Object.assign(b.circuit,patch);assert.throws(()=>designPlan(b));
 }
 for(const mods of [{updi:'right'},{swio:undefined},{swio:undefined,updi:'top'}]){
   const b=brief();Object.assign(b.board.ports,mods);assert.throws(()=>designPlan(b));
 }
 const b=brief();b.circuit.spi.maxHz=93750;
 assert.equal(designPlan(b).metrics.spiDivider,256);
 b.circuit.mcu='auto';b.circuit.sramBytes=1536;b.board.ports.updi='top';delete b.board.ports.swio;
 assert.throws(()=>designPlan(b));
});
test('verify the selected TSSOP20 land pattern, library ratings and multiplexed aliases',()=>{
 const c=parts(),v={parameters:{'Supplier Part':c.supplierId,'Manufacturer Part':c.manufacturerPart,
   Symbol:'s',Footprint:'f','Add into BOM':'yes','Convert to PCB':'yes','Supplier Footprint':'TSSOP-20-175mil',
   Manufacturer:'WCH(沁恒)','CPU Core':'RISC-V2A','Number of I/O':'18','ADC (Bit)':'10bit','Voltage - Supply':'3.3V；5V',
   'CPU Maximum Speed':'48MHz','RAM Size':'2KB','Program Storage Size':'16KB'},symbol:{uuid:'s'},footprint:{uuid:'f'}};
 checkCatalogue(c,v);
 for(const k of ['RAM Size','CPU Core','Manufacturer Part','Supplier Footprint','CPU Maximum Speed']){
   assert.throws(()=>checkCatalogue(c,{...v,parameters:{...v.parameters,[k]:'?'}}));
 }
 const labels=['PD4','PD5/UTX','PD6/URX','PD7/NRST','PA1','PA2','VSS','PD0','VDD','PC0','PC1/SDA/NSS',
   'PC2/SCL','PC3','PC4','PC5/SCK','PC6/MOSI','PC7/MISO','PD1/SWIO','PD2','PD3'];
 const pins=labels.map((pinName,i)=>({pinName,pinNumber:String(i+1),x:i,y:0,rotation:0}));
 const pads=pins.map((p,i)=>({padNumber:p.pinNumber,x:((i<10?i:19-i)-4.5)*.65/.0254,y:i<10?-113.03:113.03,
   shape:'OVAL',width:14.331,height:68.583,rotation:0,layerIds:[1]}));
 const verify=()=>verifyLibraryPins(c,{pins},{pads},assert.ok);
 verify();
 assert.equal(libraryPinName(c,'11','PC1/SDA/NSS_'),null);
 for(const i of [1,2,3,10,11,14,15,16,17]){
   pins[i].pinName=labels[i]+'_';assert.throws(verify);pins[i].pinName=labels[i];
 }
 [pads[0].x,pads[1].x]=[pads[1].x,pads[0].x];assert.throws(verify);
});
test('VSS has to be an actual MCU ground terminal',()=>{
 const a=['U1','C1','J1','J6'].map((ref,i)=>({ref,terminals:[{number:[7,2,2,3][i],name:i?'GND':'VSS',net:'GND',layer:i<2?1:12,plated:true}]}));
 assert.deepEqual(returnChecks(a),[['C1.2','U1.7'],['J1.2','U1.7'],['J6.3','U1.7']]);
 a[0].terminals[0].net='CTRL';assert.throws(()=>returnChecks(a));
});

test('every 3.3 V and regulated 5 V combination fits the pin map or explains the ninth header',()=>{
 let valid=0,declined=0;
 for(let mask=1;mask<32;mask++)for(const bus of mask&2?['i2c','spi']:[null])for(const inputV of [3.3,5]){
   const b=brief(),q=b.circuit,ports=b.board.ports;
   q.inputV=inputV;
   const m=q.modules={key:!!(mask&4),uart:!!(mask&8),indicator:!!(mask&16)};
   ports.indicator='left';
   if(mask&1)m.sensorAddress=72;
   if(bus)m.display=bus==='spi'?{bus}:{bus,address:60};
   if(bus!=='spi')delete q.spi;
   if(!m.sensorAddress&&bus!=='i2c')delete q.i2c;
   for(const [i,k]of ['sensor','display','key','uart','indicator'].entries())if(!(mask&1<<i))delete ports[k];
   if(mask===31&&bus==='i2c'){
     assert.throws(()=>designPlan(b),/九组排针/);declined++;continue;
   }
   const plan=designPlan(b),profile=busProfile(plan);
   assert.equal(profile.order.length,plan.parts.length);
   assert.equal(connectionsFor(plan).pairs.length,plan.pinCount-Object.keys(plan.nodes).length);
   assert.equal(new Set(Object.values(plan.nodes).flat()).size,plan.pinCount);
   assert.ok(plan.ports.every(p=>plan.ports.filter(q=>q.edge===p.edge).length<=2));
   assert.ok(plan.parts.filter(p=>p.kind==='header').every(h=>h.pins>=2&&h.pins<=7));
   assert.deepEqual(plan.nodes.SWIO,['U1.18','J6.2']);valid++;
 }
 assert.deepEqual([valid,declined],[92,2]);
});

import {fixedRequest} from '../src/route-feedback.mjs';
import {placedRequest} from '../src/native-transfer.mjs';
test('a signal between fine-pitch supply pins protects both local legs through native readback',()=>{
 const pads=(names,layer=1)=>names.map((net,i)=>({number:String(i+1),net,x:25.59*i,y:0,padId:names.length+'-'+i,layer}));
 const s={components:[{key:'p',ref:'U4',terminals:pads(['GND','GPIO','VCC'])},
  {key:'q',ref:'C9',terminals:pads(['VCC','GND'])}],projectedRules:{trackWidthMil:10},
  roles:{links:[{key:'q',owner:'p',intent:'decouplingCandidate',chipSupply:'3-2',chipReturn:'3-0',supplyPad:'2-0',returnPad:'2-1'}]}};
 const active=()=>fixedRequest(s,{composed:true}).routing;
 const tour=active();
 assert.deepEqual(tour.demands.map(d=>d.maxVias),[0,0]);
 assert.deepEqual(placedRequest(s,{trial:tour}).routing,tour);
 assert.deepEqual(fixedRequest(s).routing.demands.map(d=>d.maxVias),[2,2]);
 s.components[0].terminals[1].y=25;
 assert.deepEqual(active().demands.map(d=>d.maxVias),[2,2]);
 s.components[0].terminals[1].y=0;s.components[1].terminals=pads(['VCC','GND'],2);
 assert.deepEqual(active().demands.map(d=>d.maxVias),[2,2]);
});

import {functionTable} from '../src/diy-report.mjs';
test('a rejected seed with matching coordinates supplies no fabricated path or transfer claim',()=>{
 const p=designPlan(brief()),paths={bypass:{lengthMm:6.14,vias:0}};
 const t={status:'pass',selected:true,adjustment:{origin:'seed',port:'J4'},module:{paths}};
 const report=functionTable(p,{functional:paths,trials:[t,{status:'incomplete',fingerprint:'seed'}]});
 assert.ok(report.includes('调整前一栏留空')&&report.includes('J4')&&report.includes('6.14'));
 const other=functionTable(p,{functional:paths,trials:[t,{status:'pass',fingerprint:'seed',module:{paths}}]});
 assert.ok(!other.includes('调整前一栏留空'));
});
