import {wchPart,wchModel,wchMapping,wchSupply,wchReferences} from './wch-design.mjs';
import {z} from 'zod/v3';
import {boardDigest} from './board-snapshot.mjs';
import {modulesSchema,assembleModules,allocatePins,needsWide,validateModules,moduleLoad} from './feature-set.mjs';
import {mcuFacts,references} from './controller-design.mjs';

const range=(min,max)=>z.number().finite().min(min).max(max);
const edge=z.enum(['left','right','top','bottom']);
const i2c=z.object({
  kHz:z.union([z.literal(100),z.literal(400)]),capPF:range(10,400),
  // Per line, equivalent to a single remote resistor with the stated tolerance.
  externalOhm:range(500,50000).optional(),sinkMA:range(.5,3).default(3)
}).strict();
export const busBrief=z.object({
  name:z.string().trim().min(1).max(60).regex(/^[\p{L}\p{N} ._()+-]+$/u),
  circuit:z.object({
    kind:z.literal('busBoard'),mcu:z.enum(['auto','ATtiny202','ATtiny402','ATtiny404','ATtiny804','ATtiny1604',wchModel]).default('auto'),
    flashKB:range(1,16).int().default(4),sramBytes:range(1,2048).int().optional(),inputV:z.union([z.literal(5),z.literal(3.3)]),
    peerV:z.literal(3.3),loadMA:range(0,100),ambientC:range(0,70).default(40),
    modules:modulesSchema.optional(),i2c:i2c.optional(),spi:z.object({maxHz:range(78125,1250000).int()}).strict().optional()
  }).strict(),
  board:z.object({widthMM:range(40,90),heightMM:range(32,70),layers:z.literal(2).default(2),
    ports:z.object({power:edge,updi:edge.optional(),swio:edge.optional(),uart:edge.optional(),i2c:edge.optional(),spi:edge.optional(),io:edge.optional(),
      sensor:edge.optional(),display:edge.optional(),key:edge.optional(),indicator:edge.optional()}).strict()
  }).strict()
}).strict().superRefine(({board,circuit:q},ctx)=>{
  const issue=(path,message)=>ctx.addIssue({code:'custom',path,message});
  const type=chosen(q);
  // Zod can refine numbers that already failed a capacity range. Keep its
  // field-level errors even when no automatic choice could satisfy them.
  if(!type)return issue(['circuit',q.sramBytes>1024?'sramBytes':'flashKB'],'容量需求超出自动选型范围');
  const wide=controllers[type].pins>=14,wch=type===wchModel;
  if(wch&&!q.modules)issue(['circuit','modules'],'CH32V003 需要按功能选择外设');
  const required=wch?'swio':'updi',other=wch?'updi':'swio';
  if(!board.ports[required]||other in board.ports)issue(['board','ports',required],'请只指定 '+required.toUpperCase()+' 下载口板边');
  if(wch&&q.spi?.maxHz<93750)issue(['circuit','spi','maxHz'],'24 MHz 下 SPI 最低标称频率为 93750 Hz');
  const [flash,ram]=capacity[type];
  if(q.flashKB>flash)issue(['circuit','flashKB'],type+' 程序空间不足');
  if(q.sramBytes>ram)issue(['circuit','sramBytes'],type+' SRAM 不足');
  if(q.modules){
    validateModules(q,board.ports,wide,issue);
    if(wch&&Object.values(board.ports).filter(Boolean).length===7&&wchMapping(q).spares.length>6)
      issue(['board','ports'],'共用 I²C 的五种功能需要九组排针，超过八组。请减少一个功能或改选 AVR。');
  }else{
    if(!q.i2c&&!q.spi)issue(['circuit'],'至少选择一个外设接口');
    if(q.i2c&&q.spi&&!wide)issue(['circuit','mcu'],'八脚型号的两条总线引脚冲突');
    const keys=wide?['uart','i2c','spi']:q.i2c?['uart','i2c','io']:['spi','io'];
    for(const k of ['uart','i2c','spi','io','sensor','display','key','indicator'])if(!!board.ports[k]!==keys.includes(k))
      issue(['board','ports',k],keys.includes(k)?'请选择接口板边':'此组合不使用该接口');
  }
  for(const e of edge.options)if(Object.values(board.ports).filter(v=>v===e).length>2)
    issue(['board','ports'],'同一板边至多两个排针');
});
const capacity={ATtiny202:[2,128],ATtiny402:[4,256],ATtiny404:[4,256],ATtiny804:[8,512],ATtiny1604:[16,1024],[wchModel]:[16,2048]};
function chosen(q){
  if(q.mcu!=='auto')return q.mcu;
  return Object.keys(capacity).find(id=>id!==wchModel&&capacity[id][0]>=q.flashKB&&capacity[id][1]>=(q.sramBytes??0)&&
    (!needsWide(q)||controllers[id].pins===14));
}
const part=id=>'https://jlcpcb.com/partdetail/'+id;
const controllers={
 [wchModel]:wchPart,
 ATtiny402:mcuFacts,
 ATtiny202:{...mcuFacts,manufacturerPart:'ATTINY202-SSNR',supplierId:'C2052951',url:part('MicrochipTech-ATTINY202SSNR/C2052951')},
 ATtiny404:{kind:'controller',manufacturerPart:'ATTINY404-SSN',supplierId:'C614840',
   package:'SOIC-14_L8.7-W3.9-P1.27-LS6.0-BL',pins:14,url:part('MicrochipTech-ATTINY404SSN/C614840'),
   functions:['VDD','PA4','PA5','PA6','PA7','PB3','PB2','PB1','PB0','PA0','PA1','PA2','PA3','GND']}
};
for(const [type,id]of [['ATtiny804','C614847'],['ATtiny1604','C614830']]){
  controllers[type]={...controllers.ATtiny404,manufacturerPart:type.toUpperCase()+'-SSN',supplierId:id,
    url:part('MicrochipTech-'+type.toUpperCase()+'SSN/'+id)};
}
export function controllerMemory(item){
  const model=Object.keys(controllers).find(k=>controllers[k].supplierId===item.supplierId&&
    controllers[k].manufacturerPart===item.manufacturerPart);
  return capacity[model];
}
const regulator={kind:'regulator',supplierId:'C39051',manufacturerPart:'MCP1700T-3302E/TT',
  package:'SOT-23-3_L2.9-W1.6-P1.90-LS2.8-BR',pins:3,functions:['GND','VOUT','VIN'],url:part('MicrochipTech-MCP1700T_3302ETT/C39051')};
const reservoir={kind:'capacitor',manufacturerPart:'CL10A475KO8NNNC',supplierId:'C19666',
  package:'C0603',label:'4.7uF',tolerance:.1,nF:4700,ratedV:16,dielectric:'X5R',pins:2,url:part('C19666')};
function header(pins){
  const supplierId='C'+(492399+pins);
  return {kind:'header',manufacturerPart:'PZ254V-11-0'+pins+'P',supplierId,pins,
    package:'HDR-TH_'+pins+'P-P2.54-V-M',url:part(supplierId)};
}
const round=x=>+x.toFixed(6);
const links=wide=>[wide?
  ['Microchip DS40002318A · 14 针 SOIC 引脚、端口复用、I²C 和 SPI',references[0][1]]:
  references[0],references[1],
  ['Microchip MCP1700 · 引脚、压差与稳定条件','https://ww1.microchip.com/downloads/aemDocuments/documents/APID/ProductDocuments/DataSheets/MCP1700-Data-Sheet-20001826F.pdf'],
  ['TI SLVA689A · 总线上拉电阻计算','https://www.ti.com/lit/an/slva689a/slva689a.pdf']];
function electrical(q,need){
  const ldo=q.inputV===5;
  const rail=[3.135,3.465],input=ldo?[4.75,5.25]:rail;
  const bus=q.i2c,options=[];
  let pull;
  if(bus){
    const riseLimitNS=bus.kHz===400?300:1000;
    for(const ohm of bus.externalOhm?[bus.externalOhm]:[4700,2000,10000]){
      // Onboard parts are 1%. External pull-ups must be the combined value per line within 5%.
      const t=bus.externalOhm ? .05 : .01;
      const riseNS=.8473*ohm*(1+t)*bus.capPF*.001;
      const sinkMA=(rail[1]-.4)*1000/(ohm*(1-t));
      options.push({ohm,riseNS:round(riseNS),sinkMA:round(sinkMA),riseLimitNS,external:!!bus.externalOhm,
        maxLineMA:round(rail[1]*1000/(ohm*(1-t))),ok:riseNS<=riseLimitNS&&sinkMA<=bus.sinkMA});
    }
    pull=options.find(p=>p.ok);
    need(pull,'BUS_PULLUP_RANGE',options);
  }
  const wch=q.mcu===wchModel,clockHz=wch?24000000:10000000;
  const div=q.spi&&(wch?[2,4,8,16,32,64,128,256]:[8,16,32,64,128]).find(d=>clockHz/d<=q.spi.maxHz);
  const resetMA=wch?rail[1]/35:0; // NRST held low, 35 kΩ minimum internal pull-up
  // Reserve 15 mA for controller and local I/O. This is an engineering
  // budget, not a measured load. Derate the board below the IC rating.
  const extra=moduleLoad(q.modules);
  const totalMA=15+q.loadMA+(extra.moduleBudget?.localMA??0)+2*(pull?.maxLineMA??0)+(q.spi?rail[1]/9.9:0)+resetMA;
  const dissipationMW=ldo?(input[1]-rail[0])*totalMA+input[1]*.01:0;
  const junctionC=q.ambientC+.4*dissipationMW;
  need(totalMA<=100,'BUS_CURRENT_BUDGET',{totalMA,limitMA:100});
  need(!ldo||junctionC<=105,'BUS_THERMAL_BUDGET',{junctionC,limitC:105});
  const metrics={input,rail,ldo,...extra,totalMA:round(totalMA),dissipationMW:round(dissipationMW),
    ...(ldo?{thermalAssumptionCPerW:400,junctionC:round(junctionC),headroomV:round(input[0]-rail[1]),
      minEffectiveOutputUF:1,nominalOutputUF:4.7}:{}),clockHz,...(wch?{resetMA:round(resetMA),debugPort:'SWIO'}:{}),
    ...(bus?{pull}:{}),...(q.spi?{spiDivider:div,spiHz:clockHz/div}:{})};
  return {metrics,options};
}

export function busPlan(spec,{resistors,capacitors,need}){
  const {board:b,circuit:q}=spec,mcu=chosen(q),wide=controllers[mcu].pins>=14,wch=mcu===wchModel;
  const {metrics,options}=electrical(q,need),{ldo,pull}=metrics;
  const [flashKB,sramBytes]=capacity[mcu];
  if(flashKB>4||q.sramBytes!=null){
    metrics.memory={flashKB,sramBytes,requiredFlashKB:q.flashKB,requiredSramBytes:q.sramBytes??null};
    need(metrics.clockHz===(wch?24000000:10000000)&&metrics.rail[0]>=2.7&&metrics.rail[1]<=5.5,'BUS_CLOCK_RAIL');
  }
  const i=!!q.i2c,s=!!q.spi;
  const mapping=wch?wchMapping(q):q.modules?allocatePins(q,controllers[mcu].functions):null;
  const signals=mapping?mapping.signals:wide?['VDD',s?'CS_N':'PA4','PA5','PA6','PA7','RX','TX',i?'SDA':'PB1',i?'SCL':'PB0','UPDI',
    s?'MOSI':'PA1',s?'MISO':'PA2',s?'SCK':'PA3','GND']:
    i?['VDD','TX','RX','SDA','SCL','UPDI','AIN3','GND']:['VDD','CS_N','READY','MOSI','MISO','UPDI','SCK','GND'];
  const nodes={},parts=[],ports=[];
  function add(ref,model,role,nets,x,y,rotation=0){
    need(model.pins===nets.length&&new Set(nets).size===nets.length,'DESIGN_PIN_ASSIGNMENT');
    parts.push({...model,ref,role,pose:{x,y,rotation,mirror:false}});
    nets.forEach((name,k)=>(nodes[name]??=[]).push(ref+'.'+(k+1)));
  }
  function port(ref,key,role,nets,x,y,side=b.ports[key]){
    add(ref,header(nets.length),role,nets,x,y);
    ports.push({key:ref,edge:side,rotation:['left','right'].includes(side)?270:0});
  }
  add('U1',{...controllers[mcu],signals},'MCU',signals,wch?588:651,wch?618:597);
  port('J1','power',ldo?'5V IN':'3V3 IN',[ldo?'VIN':'VDD','GND'],160,606);
  if(wch)wchSupply({ldo,port,add,capacitors,regulator,reservoir});
  else{
    if(ldo)add('U2',regulator,'3V3 LDO',['GND','VDD','VIN'],339,606);
    add('C1',capacitors.find(c=>c.nF===100),'MCU bypass',['VDD','GND'],455,486,90);
    add('C2',reservoir,'Input',[ldo?'VIN':'VDD','GND'],162,486,90);
    if(ldo)add('C3',reservoir,'Output',['VDD','GND'],339,486,90);
  }
  if(q.modules){
    if(!wch)port('J6','updi','UPDI',['VDD','UPDI','GND'],1124,604);
    assembleModules(q,mapping.spares,{add,port,ports,resistors});
  }else{
    if(wide||i)port('J2','uart',wide?'UART + IO':'UART',wide?['TX','RX','PA7','PA6','PA5','GND']:['TX','RX','GND'],956,586);
    if(wide||i)port('J3','i2c',i?'I2C':'PB IO',['VDD',i?'SDA':'PB1',i?'SCL':'PB0','GND'],256,329);
    if(wide||s)port('J4','spi',s?'SPI':'PA IO',s?['VDD','SCK','MISO','MOSI','CS_N','GND']:['VDD','PA3','PA2','PA1','PA4','GND'],706,329);
    if(!wide)port('J5','io',i?'ANALOG':'EVENT',[i?'AIN3':'READY','GND'],1010,329);
    port('J6','updi','UPDI',['VDD','UPDI','GND'],1124,604);
  }
  if(pull&&!pull.external){
    const chosen=resistors.find(r=>r.ohm===pull.ohm)??{kind:'resistor',ohm:pull.ohm,pins:2,package:'R0603',
      supplierId:pull.ohm===4700?'C23162':'C22975',manufacturerPart:pull.ohm===4700?'0603WAF4701T5E':'0603WAF2001T5E',
      label:pull.ohm===4700?'4.7kΩ':'2kΩ',ratedMW:100,tolerance:.01,url:part(pull.ohm===4700?'C23162':'C22975')};
    add('R1',chosen,'SDA pull',['VDD','SDA'],348,328,90);
    add('R2',chosen,'SCL pull',['VDD','SCL'],449,328,90);
  }
  if(s)add('R3',resistors.find(r=>r.ohm===10000),'CS idle',['VDD','CS_N'],805,328,90);
  const pinCount=Object.values(nodes).flat().length;
  need(Object.values(nodes).every(a=>a.length>1),'DESIGN_FLOATING_NET');
  need(pinCount-Object.keys(nodes).length<=(q.modules?56:32),'BUS_ROUTE_BUDGET');
  const distances=[['U1.'+(signals.indexOf('VDD')+1),'C1.1',5.6],['U1.'+(signals.indexOf('GND')+1),'C1.2',5.6],
    ...(wch?[['U1.4','C4.1',5.6],['U1.7','C4.2',8]]:[]),
    ...(ldo?[['U2.3','C2.1',5.5],['U2.2','C3.1',5.5],['U2.1','C2.2',6],['U2.1','C3.2',6]]:[['J1.1','C2.1',7]])]
    .map(([from,to,maximum])=>({from,to,maximum}));
  if(q.modules?.indicator)distances.push({from:'R5.2',to:'Q1.1',maximum:5.5},{from:'R6.1',to:'Q1.1',maximum:6.5});
  const constraints={board:{x:0,y:0,width:b.widthMM,height:b.heightMM},edgeClearance:1,componentClearance:.5,ports,distances};
  const result={spec,mcu,parts,ports,nodes,pinCount,metrics,options,constraints,references:links(wide),approval:false};
  if(wch)result.references.splice(0,2,...wchReferences);
  else if(flashKB>4)result.references[0]=['Microchip DS40002312A · ATtiny804 和 ATtiny1604 的引脚、存储器、复用和工作频率',
    'https://ww1.microchip.com/downloads/en/DeviceDoc/ATtiny804-06-07-1604-06-07-DataSheet-DS40002312A.pdf'];
  if(q.modules?.indicator)result.references=[...result.references,references[2]];
  return {...result,digest:boardDigest(result)};
}

export function busSheet(plan,components){
  const {metrics:m,spec:{circuit:q},mcu}=plan;
  const nets=Object.entries(plan.nodes).map(([name,pins])=>({name,endpoints:pins.map(k=>{
    const [ref,pin]=k.split('.');
    return {ref,pin,stubLength:ref.startsWith('U')||ref.startsWith('J')?(Number(pin)%2?29:63):22};
  })}));
  const lines=[
    [78,754,'BUS    /    '+mcu+'    3.3 V logic only    /    '+(m.ldo?'Regulated 5 V input':'Regulated 3.3 V input')],
    [84,691,'01    Power and bypass'],[515,691,'02    Controller'],[815,691,'03    Serial and programming'],
    [84,415,q.i2c?'04    I2C   '+q.i2c.kHz+' kHz   '+(m.pull.external?'External pull-ups':'Board pull-ups'):'04    Expansion'],
    [546,415,q.spi?'05    SPI   '+m.spiHz+' Hz    CS active low':'05    Expansion'],
    [84,180,'UPDI VDD = sense only. Do not back-feed power from external modules.'],
    [84,149,'Use short leads and a shared ground. Verify firmware, pin 1 and timing.']
  ];
  if(q.modules){
    lines[3][2]='03    Ports and programming';
    lines[4][2]=q.i2c?'04    I2C   '+q.i2c.kHz+' kHz':'04    External IO';
    lines[5][2]=q.spi?'05    SPI  '+m.spiHz+' Hz   D/C   CS active low':
      q.modules.display?'05    I2C display   addr '+q.modules.display.address:'05    External IO';
    lines[6]=[84,77,'3.3 V only. UPDI VDD is a reference. Do not back-feed.'];
    lines[7]=[84,48,'Use short leads and a shared ground. Check firmware and pin 1.'];
    if(mcu===wchModel){
      for(const line of lines.slice(1,4))line[1]=717;
      for(const line of lines.slice(4,6))line[1]=399;
      lines[6][2]='3.3 V only. SWIO VDD is a reference. Reserve PD1 and NRST.';
      if(q.spi)lines[7][2]='Use software NSS and PC3 as CS. PC1 shared with SDA.';
    }
    if(q.modules.indicator)lines.push([545,259,'06    Low current indicator only']);
  }
  return {components,nets,nc:[],notes:lines.map(([x,y,text])=>({x,y,text}))};
}
