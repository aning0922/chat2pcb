// A bounded, self-powered low-voltage controller. Programming and real
// sensor/LED performance are separate acceptance steps.
import {wchPin,wchPad,wchPart} from './wch-design.mjs';
import {z} from 'zod/v3';
import {boardDigest} from './board-snapshot.mjs';

const edge=z.enum(['left','right','top','bottom']);
const mag=(a,b)=>z.number().finite().min(a).max(b);
export const auxiliaryBrief=z.object({
  name:z.string().trim().min(1).max(60).regex(/^[\p{L}\p{N} ._()+-]+$/u),
  circuit:z.object({
    kind:z.literal('coffeeAux'),supplyV:z.literal(5),tolerancePct:mag(0,5).default(5),
    r25Ohm:mag(1000,100000),betaK:mag(1500,5500),rangeC:z.tuple([mag(-20,110),mag(-20,110)]),
    maxProbeMW:mag(.01,5),settleMs:mag(.01,200).default(12),
    baud:z.union([z.literal(9600),z.literal(19200),z.literal(38400),z.literal(57600),z.literal(115200)]),
    peerV:z.literal(5),ledShortLimitMA:mag(.1,6),load:z.literal('indicator'),key:z.literal('dryContact')
  }).strict(),
  board:z.object({widthMM:mag(38,90),heightMM:mag(30,70),layers:z.literal(2).default(2),
    ports:z.object({power:edge,uart:edge,probe:edge,indicator:edge,key:edge,updi:edge}).strict()
  }).strict()
}).strict().superRefine(({board,circuit:q},ctx)=>{
  if(q.rangeC[0]>=q.rangeC[1])ctx.addIssue({code:'custom',path:['circuit','rangeC'],message:'温度下限须低于上限'});
  for(const e of edge.options)if(Object.values(board.ports).filter(s=>s===e).length>2)
    ctx.addIssue({code:'custom',path:['board','ports'],message:'同一板边至多安排两个排针，请分开接口'});
});
export const mcuFacts={
  manufacturerPart:'ATTINY402-SSN',kind:'controller',supplierId:'C1339884',
  package:'SOIC-8_L5.0-W4.0-P1.27-LS6.0-BL',pins:8,
  url:'https://jlcpcb.com/partdetail/MicrochipTech-ATTINY402SSN/C1339884',
  functions:['VDD','PA6','PA7','PA1','PA2','PA0','PA3','GND'],
  signals:['VDD','TX','RX','CTRL','KEY','UPDI','ADC','GND']
};
export const transistor={kind:'nmos',manufacturerPart:'AO3400A',supplierId:'C20917',
  package:'SOT-23-3_L2.9-W1.3-P1.90-LS2.4-BR',pins:3,functions:['G','S','D'],
  url:'https://jlcpcb.com/partdetail/AO3400A/C20917'};
const three={kind:'header',manufacturerPart:'PZ254V-11-03P',supplierId:'C492402',pins:3,
  package:'HDR-TH_3P-P2.54-V-M',url:'https://jlcpcb.com/partdetail/Xfcn-PZ254V_1103P/C492402'};
const bulk={kind:'capacitor',manufacturerPart:'CL10A105KB8NNNC',supplierId:'C15849',package:'C0603',pins:2,
  label:'1uF',tolerance:.1,nF:1000,ratedV:50,dielectric:'X5R',url:'https://jlcpcb.com/partdetail/C15849'};
export const references=[
  ['Microchip DS40002318A · 8 针 SOIC 引脚、端口复用、UART 和电气规格',
    'https://ww1.microchip.com/downloads/aemDocuments/documents/MCU08/ProductDocuments/DataSheets/ATtiny202-204-402-404-406-DataSheet-DS40002318A.pdf'],
  ['Microchip AVR042 · 电源与去耦','https://ww1.microchip.com/downloads/en/Appnotes/atmel-2521-avr-hardware-design-considerations_applicationnote_avr042.pdf'],
  ['AOS AO3400A · 栅压与导通电阻','https://www.aosmd.com/sites/default/files/res/datasheets/AO3400A.pdf'],
  ['Vishay · NTC 单一 B 值模型','https://www.vishay.com/docs/29053/ntcappnote.pdf']
];
const round=n=>+n.toPrecision(9);
const lo=r=>r.ohm*(1-r.tolerance),hi=r=>r.ohm*(1+r.tolerance);
const parallel=(a,b)=>a*b/(a+b);
export function controllerPlan(spec,{two,resistors,capacitors,need}){
  const q=spec.circuit,b=spec.board,t=q.tolerancePct/100;
  const vLow=q.supplyV*(1-t),vHigh=q.supplyV*(1+t);
  const res=n=>resistors.find(r=>r.ohm===n);
  const cap=n=>capacitors.find(c=>c.nF===n);
  const series=res(1000),gate=res(1000),pull=res(100000),key=res(10000);
  const probe=c=>q.r25Ohm*Math.exp(q.betaK*(1/(c+273.15)-1/298.15));
  const [cold,hot]=q.rangeC;
  const options=[],rejected={};
  for(const bias of resistors)for(const c of capacitors)for(const limit of resistors){
    const bad=[];
    // Maximum for any positive thermistor resistance; the worst case
    // need not occur at either end of the temperature interval.
    const power=vHigh*vHigh*1000/(4*lo(bias));
    const led=vHigh*1000/lo(limit);
    // An open sensor maximizes the Thevenin impedance. Use a full-scale
    // step and half a 10-bit LSB as a passive settling estimate.
    const settle=Math.log(2048)*(hi(series)+hi(bias))*c.nF*(1+c.tolerance)*1e-6;
    const span=1023*(probe(cold)/(probe(cold)+hi(bias))-probe(hot)/(probe(hot)+lo(bias)));
    if(power>q.maxProbeMW)bad.push('PROBE_DISSIPATION');
    if(led>q.ledShortLimitMA)bad.push('INDICATOR_CURRENT');
    if(settle>q.settleMs)bad.push('SETTLING');
    if(span<20)bad.push('UNRESOLVED_SPAN');
    if([bias,series,gate,pull,limit,key].some(r=>vHigh**2*1000/lo(r)>r.ratedMW))bad.push('RESISTOR_POWER');
    for(const code of bad)rejected[code]=(rejected[code]??0)+1;
    options.push({bias,c,limit,power,led,settle,span,bad});
  }
  const ranked=options.filter(x=>!x.bad.length).sort((a,b)=>b.span-a.span||b.c.nF-a.c.nF||a.limit.ohm-b.limit.ohm);
  need(ranked.length,'DESIGN_NO_FEASIBLE_PARTS',{tried:options.length,rejected});
  const {bias,c,limit,power,led,settle,span}=ranked[0];
  const baudReg=Math.round(64*1e7/(16*q.baud)),baud=64*1e7/(16*baudReg);
  need(baudReg>=64&&baudReg<=65535&&Math.abs(baud/q.baud-1)<.005,'CONTROLLER_BAUD');
  const metrics={supplyV:[round(vLow),round(vHigh)],probePowerMaxMW:round(power),spanCodes:round(span),
    samples:[cold,(cold+hot)/2,hot].map(tempC=>{
      const r=probe(tempC),fraction=r/(r+bias.ohm);
      return {tempC,ohm:round(r),nominalV:round(fraction*q.supplyV),code:Math.round(1023*fraction),
        limitsV:[round(vLow*r/(hi(bias)+r)),round(vHigh*r/(lo(bias)+r))]};
    }),
    settleMs:round(settle),adcSourceMaxOhm:round(hi(series)+hi(bias)),adcBits:10,
    poleHz:[round(1e9/(2*Math.PI*c.nF*1.1*(hi(series)+parallel(hi(bias),probe(cold))))),
      round(1e9/(2*Math.PI*c.nF*.9*(lo(series)+parallel(lo(bias),probe(hot)))))],
    ledShortMA:round(led),indicatorResistorMaxMW:round(vHigh**2*1000/lo(limit)),
    keyClosedMA:round(vHigh*1000/lo(key)),gatePeakBudgetMA:round(vHigh*1000/lo(gate)),
    gateAtNominalVohV:round(4*lo(pull)/(lo(pull)+hi(gate))),
    peripheralClockHz:1e7,baudReg,baudActual:round(baud),baudErrorPct:round(100*(baud/q.baud-1))};
  const nodes={},parts=[],ports=[];
  function add(ref,part,role,nets,x,y,rotation=0){
    need(nets.length===part.pins&&new Set(nets).size===nets.length,'DESIGN_PIN_ASSIGNMENT');
    parts.push({...part,ref,role,pose:{x,y,rotation,mirror:false}});
    nets.forEach((net,i)=>(nodes[net]??=[]).push(ref+'.'+(i+1)));
  }
  function port(n,type,role,nets,x,y){
    const edge=b.ports[type],ref='J'+n;
    add(ref,nets.length===2?two:three,role,nets,x,y);
    ports.push({key:ref,edge,rotation:['left','right'].includes(edge)?270:0});
  }
  // Functional groups on the schematic. PCB coordinates are solved later.
  add('U1',mcuFacts,'主控',mcuFacts.signals,564,594);
  port(1,'power','5V IN',['VDD','GND'],194,607);
  port(2,'uart','UART',['TX','RX','GND'],888,625);
  port(3,'probe','NTC',['NTC','GND'],296,283);
  port(4,'indicator','LED',['LEDA','LEDK'],1040,385);
  port(5,'key','KEY',['KEY','GND'],591,263);
  port(6,'updi','UPDI',['VDD','UPDI','GND'],1045,625);
  add('C1',cap(100),'芯片去耦',['VDD','GND'],329,610,90);
  add('C2',bulk,'入口储能',['VDD','GND'],252,610,90);
  add('C3',c,'采集滤波',['ADC','GND'],410,275,90);
  add('R1',bias,'探头偏置',['VDD','NTC'],168,377);
  add('R2',series,'采集串阻',['NTC','ADC'],343,377);
  add('R3',gate,'栅极串阻',['CTRL','GATE'],785,268);
  add('R4',pull,'栅极下拉',['GATE','GND'],870,190,90);
  add('R5',limit,'指示灯限流',['VDD','LEDA'],816,390);
  add('R6',key,'按键上拉',['VDD','KEY'],568,368);
  add('Q1',transistor,'低侧驱动',['GATE','GND','LEDK'],978,268);
  const pinCount=Object.values(nodes).flat().length;
  need(Object.values(nodes).every(p=>p.length>1)&&pinCount-Object.keys(nodes).length<=32,'CONTROLLER_ROUTE_BUDGET');
  const distances=[
    ['U1.1','C1.1',5.6],['U1.8','C1.2',5.6],['J1.1','C2.1',7],
    ['U1.7','C3.1',6],['R3.2','Q1.1',5],['R4.1','Q1.1',6]
  ].map(([from,to,maximum])=>({from,to,maximum}));
  const constraints={board:{x:0,y:0,width:b.widthMM,height:b.heightMM},edgeClearance:1,componentClearance:.5,ports,distances};
  const result={spec,parts,nodes,pinCount,metrics,constraints,references,approval:false,
    options:{tested:options.length,feasible:ranked.length,rejected,top:ranked.slice(0,4).map(x=>
      ({biasOhm:x.bias.ohm,filterNF:x.c.nF,limitOhm:x.limit.ohm,spanCodes:round(x.span)}))}};
  return {...result,digest:boardDigest(result)};
}

export function controllerSheet(plan,components){
  const q=plan.spec.circuit;
  const trunks={NTC:377,LEDA:390,GATE:268};
  const nets=Object.entries(plan.nodes).map(([name,pins])=>{
    const endpoints=pins.map(k=>{
      const [ref,pin]=k.split('.');
      const stubLength=ref==='U1'||ref.startsWith('J')?(Number(pin)%2?32:66):
        ['Q1','R4'].includes(ref)?37:27;
      return {ref,pin,stubLength};
    });
    return {name,...(name in trunks?{busY:trunks[name]}:{}),endpoints};
  });
  const labels=[
    [82,746,'AUX   /   ATtiny402    External regulated 5 V only    '+plan.spec.board.widthMM+' x '+plan.spec.board.heightMM+' mm'],
    [85,693,'01   Supply and bypass'],[438,693,'02   Controller  /  internal oscillator'],
    [757,693,'03   UART and UPDI'],[763,500,'UART '+q.baud+' bps   5 V logic    UPDI VDD = sense only'],
    [85,463,'04   External NTC   '+q.r25Ohm+' ohm   B '+q.betaK+' K'],
    [468,463,'05   Dry contact'],[745,463,'06   Indicator   LEDA +    LEDK -'],
    [85,130,'NTC and key are external. Verify ADC acquisition time and calibrate.'],
    [741,100,'Indicator only. No motor, heater or coil.']
  ];
  return {components,nets,nc:[],notes:labels.map(([x,y,text])=>({x,y,text}))};
}
// The larger devices include the alternate functions in parentheses.
export function libraryPinName(item,number,name){
  const text=String(name).trim().toUpperCase();
  if(item.supplierId===wchPart.supplierId)return wchPin(number,text);
  if(['C614847','C614830'].includes(item.supplierId)){
    if(String(number)==='10'&&text==='PA0(RESET#/UPDI)')return 'PA0';
    if(String(number)==='13'&&text==='PA3(EXTCLK)')return 'PA3';
  }
  return text.split('/')[0];
}
export function verifyLibraryPins(item,symbol,footprint,need){
  const named=item.functions;
  const pins=symbol?.pins,pads=footprint?.pads;
  need(pins?.length===item.pins&&pads?.length===item.pins,'DESIGN_LIBRARY_PINS',item.ref);
  for(let i=1;i<=item.pins;i++){
    const pin=pins.find(p=>p.pinNumber===String(i)),pad=pads.find(p=>p.padNumber===String(i));
    need(pin&&pad&&(item.supplierId!==wchPart.supplierId||wchPad(i,pad))&&(!named||libraryPinName(item,i,pin.pinName)===named[i-1])&&
      [pin.x,pin.y,pin.rotation,pad.x,pad.y].every(Number.isFinite),'DESIGN_LIBRARY_PINS',item.ref+'.'+i);
  }
}

// Independent of the router's chosen tree. Each pair is checked against the
// named nets and later measured on reopened copper, including shared runs.
export function controllerBranches(){
  const forward=[
    ['J1.1','C2.1'],['C2.1','C1.1'],['C1.1','U1.1'],['U1.1','J6.1'],['U1.1','R1.1'],
    ['C2.1','R5.1'],['U1.1','R6.1'],['R1.2','J3.1'],['J3.1','R2.1'],['R2.2','C3.1'],['C3.1','U1.7'],
    ['U1.4','R3.1'],['R3.2','Q1.1'],['R5.2','J4.1'],['J4.2','Q1.3']];
  const back=[
    ['U1.8','C1.2'],['C1.2','C2.2'],['C2.2','J1.2'],['J3.2','U1.8'],['C3.2','U1.8'],
    ['J2.3','U1.8'],['J5.2','U1.8'],['J6.3','U1.8'],['R4.2','Q1.2'],['Q1.2','C2.2']];
  const taps=[
    ['U1.2','J2.1'],['J2.2','U1.3'],['J6.2','U1.6'],['R6.2','U1.5'],['U1.5','J5.1'],['R4.1','Q1.1']];
  return {forward,back,taps};
}

// A module describes local links and preferred neighbours. The placer only
// consumes the resolved pad identities, orientations and real body envelopes.
export function controllerLayout(){
  const {forward,back,taps}=controllerBranches();
  return {
    core:'U1',order:['U1','C1','J2','J6','J3','J1','J4','J5','C2','C3','Q1','R3','R4','R2','R1','R5','R6'],
    portAnchors:{J1:'U1.1',J2:'U1.2',J3:'U1.7',J4:'U1.4',J5:'U1.5',J6:'U1.6'},
    links:[...forward,...back,...taps].map(([a,b])=>[a,b,1]).concat([
      ['C1.1','U1.1',12],['U1.8','C1.2',12],['C2.1','J1.1',6],['C2.2','J1.2',6],
      ['C3.1','U1.7',9],['C3.2','U1.8',2],['R2.2','C3.1',6],['R1.2','J3.1',3],
      ['R3.2','Q1.1',9],['R4.1','Q1.1',8],['R4.2','Q1.2',6],['R5.2','J4.1',5],
      ['Q1.3','J4.2',5],['R6.2','U1.5',4]
    ])
  };
}
export function auxiliaryMeasures(paths){
  // Centreline sums describe named sections. Never count shared stretches
  // twice when reporting total board length.
  const sum=(...pins)=>{
    const group=pins.map(([a,b])=>paths.find(x=>x.from===a&&x.to===b));
    if(group.some(x=>!Number.isFinite(x?.lengthMm)||!Number.isInteger(x.vias)))throw Error('CONTROLLER_MISSING_PATH');
    return {lengthMm:round(group.reduce((s,x)=>s+x.lengthMm,0)),vias:group.reduce((s,x)=>s+x.vias,0)};
  };
  return {
    bypass:sum(['C1.1','U1.1'],['U1.8','C1.2']),entry:sum(['J1.1','C2.1'],['C2.2','J1.2']),
    feed:sum(['C2.1','C1.1'],['C1.2','C2.2']),sensor:sum(['J3.1','R2.1'],['R2.2','C3.1'],['C3.1','U1.7'],['J3.2','U1.8']),
    adc:sum(['C3.1','U1.7']),adcGround:sum(['C3.2','U1.8']),gate:sum(['R3.2','Q1.1']),
    gateOff:sum(['R4.1','Q1.1'],['R4.2','Q1.2']),driver:sum(['J4.2','Q1.3'],['Q1.2','C2.2']),
    serial:sum(['U1.2','J2.1'],['J2.2','U1.3']),program:sum(['J6.2','U1.6'])
  };
}
