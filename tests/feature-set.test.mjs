import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {designPlan} from '../src/diy-design.mjs';
import {connectionsFor} from '../src/design-finish.mjs';
import {busProfile} from '../src/bus-paths.mjs';
import {partitionBatches} from '../src/native-transfer.mjs';

const panel=()=>JSON.parse(readFileSync(new URL('../examples/design-board/panel.json',import.meta.url))).brief;
test('a populated panel allocates every physical pin, gate and ground exactly once',()=>{
 const p=designPlan(panel());
 assert.equal(p.mcu,'ATtiny404');
 assert.equal(p.pinCount,58);
 assert.equal(connectionsFor(p).pairs.length,41);
 assert.deepEqual(p.nodes.GATE.slice().sort(),['Q1.1','R5.2','R6.1']);
 assert.ok(p.nodes.GND.includes('Q1.2'));
 assert.deepEqual(p.nodes.DC,['U1.3','J4.6']);
 assert.equal(p.metrics.moduleBudget.localMA,7.35);
 assert.equal(p.metrics.totalMA,70.2);
});
test('module combinations preserve all selected and spare pads',()=>{
 for(let flags=1;flags<32;flags++)for(const display of flags&2?['spi','i2c']:[null]){
  const b=panel(),q=b.circuit,ports=b.board.ports;
  const m=q.modules={key:!!(flags&4),uart:!!(flags&8),indicator:!!(flags&16)};
  if(flags&1)m.sensorAddress=72;
  if(display)m.display=display==='i2c'?{bus:display,address:60}:{bus:display};
  if(display!=='spi')delete q.spi;
  if(!m.sensorAddress&&display!=='i2c')delete q.i2c;
  for(const [i,k]of ['sensor','display','key','uart','indicator'].entries())if(!(flags&1<<i))delete ports[k];
  for(const vin of [5,3.3]){
   q.inputV=vin;
   const p=designPlan(b),profile=busProfile(p);
   assert.equal(new Set(Object.values(p.nodes).flat()).size,p.pinCount);
   assert.equal(connectionsFor(p).pairs.length,p.pinCount-Object.keys(p.nodes).length);
   assert.equal(profile.order.length,p.parts.length);
   assert.ok(p.parts.every(c=>profile.order.includes(c.ref)));
   assert.ok(p.ports.every(port=>p.ports.filter(t=>t.edge===port.edge).length<=2));
   assert.equal(!!p.nodes.VIN,vin===5);
   if(m.indicator)assert.ok(profile.sections.gateLocal.length);
   if(display==='i2c'&&m.sensorAddress)assert.ok(p.nodes.SDA.includes('J3.2')&&p.nodes.SDA.includes('J4.2'));
  }
 }
});
test('modules reject duplicate or reserved addresses, leftover ports, conflicting clocks and overloads',()=>{
 const b=panel(),q=b.circuit;
 q.modules.display={bus:'i2c',address:72};delete q.spi;
 assert.throws(()=>designPlan(b));q.modules.display.address=120;
 assert.throws(()=>designPlan(b));q.modules.display.address=60;
 assert.ok(designPlan(b));
 q.modules.key=false;assert.throws(()=>designPlan(b));
 delete b.board.ports.key;
 q.loadMA=85;assert.throws(()=>designPlan(b),/CURRENT_BUDGET/);
 const c=panel();c.circuit.mcu='ATtiny402';assert.throws(()=>designPlan(c));
 delete c.circuit.spi;assert.throws(()=>designPlan(c));
});
test('multi-batch dispatch separates complete nets and matches all primitive geometry',()=>{
 const native={layers:2,objects:[{layer:11,kind:'Polyline'}]};
 const doc={components:[]},batch={paths:[],fanouts:[],splitSameNet:true,viasFirst:true};
 for(let i=0;i<41;i++){
  const net='N'+i;
  const at=x=>{
   const uniqueId=net+'-'+x;
   doc.components.push({uniqueId,pins:[{x,y:i*100,layer:1,net,number:'1'}]});
   return {uniqueId,pin:'1'};
  };
  batch.paths.push({net,from:at(10),to:at(110),layer:1,width:10,waypoints:[]});
 }
 const [a,b]=partitionBatches(batch,doc,native);
 assert.deepEqual([a.paths.length,b.paths.length],[32,9]);
 assert.ok(!b.splitSameNet&&a.viasFirst);
 assert.equal(new Set([...a.paths,...b.paths]).size,41);
 assert.throws(()=>partitionBatches({...batch,paths:a.paths},doc,native));
 assert.throws(()=>partitionBatches(batch,doc,{...native,objects:[]}));
});

import {libraryPinName} from '../src/controller-design.mjs';
test('controller selection accounts for SRAM as well as Flash on every profile',()=>{
 const b=panel(),q=b.circuit;
 for(const [flashKB,sramBytes,want] of [[4,256,'ATtiny404'],[4,257,'ATtiny804'],[6,512,'ATtiny804'],[8,513,'ATtiny1604'],[16,1024,'ATtiny1604']]){
   Object.assign(q,{flashKB,sramBytes});
   const p=designPlan(b);
   assert.equal(p.mcu,want);
   assert.ok(p.metrics.memory.sramBytes>=sramBytes&&p.metrics.memory.flashKB>=flashKB);
   assert.ok(p.references[0][0].includes(want==='ATtiny404'?'14 针':'DS40002312A'));
 }
 for(const [mcu,flashKB,sramBytes] of [['ATtiny804',9,1],['ATtiny404',4,512],['ATtiny1604',8,1025],['auto',17,1],['auto',1,1025]]){
   Object.assign(q,{mcu,flashKB,sramBytes});
   assert.throws(()=>designPlan(b),e=>e.issues?.some(i=>['flashKB','sramBytes'].includes(i.path.at(-1))));
 }
 const solo=panel();solo.circuit.modules={key:true};solo.circuit.mcu='ATtiny202';
 delete solo.circuit.spi;delete solo.circuit.i2c;solo.board.ports={power:'top',key:'left',updi:'right'};
 assert.throws(()=>designPlan(solo));
 solo.circuit.flashKB=2;
 assert.equal(designPlan(solo).mcu,'ATtiny202');
});
test('only catalogued aliases on the corresponding physical pins normalize',()=>{
 for(const supplierId of ['C614830','C614847']){
   assert.equal(libraryPinName({supplierId},10,'PA0(RESET#/UPDI)'),'PA0');
   assert.equal(libraryPinName({supplierId},13,'PA3(EXTCLK)'),'PA3');
   assert.notEqual(libraryPinName({supplierId},12,'PA3(EXTCLK)'),'PA3');
   assert.notEqual(libraryPinName({supplierId},10,'PA0(OTHER)'),'PA0');
 }
 assert.notEqual(libraryPinName({supplierId:'wrong'},13,'PA3(EXTCLK)'),'PA3');
});
test('shared address example uses two ports, one pull-up pair and one supply',()=>{
 const get=k=>designPlan(JSON.parse(readFileSync(new URL('../examples/design-board/'+k+'.json',import.meta.url))).brief);
 const p=get('shared'),s=get('status');
 assert.equal(p.mcu,'ATtiny1604');assert.equal(s.mcu,'ATtiny804');
 assert.deepEqual(p.nodes.SDA,['U1.8','J3.2','J4.2','R1.2']);
 assert.deepEqual(p.nodes.SCL,['U1.9','J3.3','J4.3','R2.2']);
 assert.equal(p.parts.filter(i=>i.kind==='regulator').length,1);
 assert.equal(s.parts.filter(i=>i.kind==='regulator').length,0);
 assert.equal(s.metrics.spiHz,312500);
 assert(!s.nodes.SDA);
});

import {spaceOpposingPorts} from '../src/schematic-junction.mjs';
test('opposing port graphics avoid each other using transformed library positions',()=>{
 const up=(ref,x,rotation=0)=>({ref,supplierId:ref,pose:{x,y:605,rotation,mirror:false}});
 const components=[up('A',339),up('B',651)];
 const endpoint=(ref,pin,stubLength)=>({ref,pin,stubLength});
 const nets=[{name:'X',endpoints:[endpoint('A','2',63)]},{name:'Y',endpoints:[endpoint('B','2',63)]},
   {name:'Z',endpoints:[endpoint('B','3',29)]}];
 const pin=(pinNumber,x,y,rotation)=>({pinNumber,x,y,rotation});
 const models=new Map([['A',{pins:[pin('2',50,10,0)]}],['B',{pins:[pin('2',-80,11,180),pin('3',-80,1,180)]}]]);
 const c={components,nets},lengths=()=>spaceOpposingPorts(c,models).nets.map(n=>n.endpoints[0].stubLength);
 assert.deepEqual(lengths(),[35,63,29]);assert.deepEqual(lengths(),[35,63,29]);
 components[0].pose.x+=55;
 assert.throws(()=>spaceOpposingPorts(c,models),/PORT_LANE_TOO_NARROW/);
 components[0].pose.rotation=90;
 assert.doesNotThrow(()=>spaceOpposingPorts(c,models));
});

test('vertical BI glyphs clear both pin tips after rotation, and preserve old drawing requests',()=>{
 const models=new Map([['part',{pins:[{pinNumber:'1',x:20,y:0,rotation:0},{pinNumber:'2',x:-20,y:0,rotation:180}]}]]);
 const data=(a,b)=>({components:[a,b].map((y,i)=>({ref:'X'+i,supplierId:'part',pose:{x:150,y,rotation:270}})),
  nets:[{name:'P',endpoints:['X0','X1'].flatMap(ref=>['1','2'].map(pin=>({ref,pin,stubLength:22})))}]});
 const lengths=c=>c.nets[0].endpoints.map(e=>e.stubLength);
 assert.deepEqual(lengths(spaceOpposingPorts(data(190,335),models,{vertical:false})),[22,22,22,22]);
 const c=spaceOpposingPorts(data(190,335),models);
 assert.deepEqual(lengths(c),[46,46,46,46]);
 assert.deepEqual(lengths(spaceOpposingPorts(c,models)),[46,46,46,46]);
 assert.throws(()=>spaceOpposingPorts(data(190,310),models),/PORT_LANE_TOO_NARROW/);
});
