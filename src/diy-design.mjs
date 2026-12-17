// Bounded low-voltage signal models. All operating assumptions are in the receipt.
import {wchPart} from './wch-design.mjs';
import {z} from 'zod/v3';
import {boardDigest} from './board-snapshot.mjs';
import {auxiliaryBrief,controllerPlan,controllerSheet} from './controller-design.mjs';
import {busBrief,busPlan,busSheet,controllerMemory} from './bus-design.mjs';
import {circuitSchema} from './drawing.mjs';

export function requireDesign(ok,code,detail){
  if(!ok)throw Object.assign(new Error(code),{code,detail});
}
const between=(a,b)=>z.number().finite().min(a).max(b);
const voltage=between(.1,12);
const common={sourceOhmMax:between(0,1e5).default(100),loadOhmMin:between(1000,1e9).default(1000000)};
const edge=z.enum(['top','bottom','left','right']);
const electrical=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('lowpass'),...common,maxInputV:voltage,targetHz:between(1,1e6),
    minGain:between(.5,1).default(.98),maxErrorPct:between(.1,60).default(25)}).strict(),
  z.object({kind:z.literal('divider'),...common,maxInputV:voltage,maxOutputV:voltage,
    targetRatio:between(.001,.999),maxErrorPct:between(.1,30).default(5),capNF:z.union([z.literal(10),z.literal(100)]).default(10)}).strict(),
  z.object({kind:z.literal('ntc'),referenceV:between(.5,5),r25Ohm:between(1000,1e6),betaK:between(1000,6000),
    rangeC:z.tuple([between(-40,150),between(-40,150)]),maxProbeMW:between(.001,10),
    capNF:z.union([z.literal(10),z.literal(100)]).default(100),loadOhmMin:common.loadOhmMin}).strict()
]);
const passiveBrief=z.object({
  name:z.string().trim().min(1).max(60).regex(/^[\p{L}\p{N} ._()+-]+$/u),
  circuit:electrical,board:z.object({widthMM:between(16,100),heightMM:between(14,80),layers:z.literal(2).default(2),
    input:edge.default('left'),output:edge.default('right'),probe:edge.optional()}).strict(),
  testPoints:z.boolean().default(false)
}).strict().superRefine(({board:b,circuit:q},ctx)=>{
  const add=(path,message)=>ctx.addIssue({code:'custom',path,message});
  if(b.input===b.output)add(['board','output'],'输入和输出须位于不同板边');
  if(q.kind==='ntc'){
    if(b.probe&&[b.input,b.output].includes(b.probe))add(['board','probe'],'探头需要独立板边');
    if(q.rangeC[0]>=q.rangeC[1])add(['circuit','rangeC'],'温度范围需要从低到高');
  }else if(b.probe)add(['board','probe'],'当前电路没有探头接口');
  if(q.kind==='divider'&&q.maxOutputV>=q.maxInputV)add(['circuit','maxOutputV'],'请核对分压后的输入上限');
});
export const briefSchema=z.union([passiveBrief,auxiliaryBrief,busBrief]);
const product=(id,url=id)=>'https://jlcpcb.com/partdetail/'+url;
const two={kind:'header',supplierId:'C492401',manufacturerPart:'PZ254V-11-02P',package:'HDR-TH_2P-P2.54-V-M',
  pins:2,url:product('C492401','PZ254V-11-02P/C492401')};
const test={kind:'test',supplierId:'C306063',manufacturerPart:'1625854-2',package:'TEST-RING',
  pins:1,url:product('C306063','TeConnectivity-16258542/C306063')};
const resistors=[
  [1000,'C21190','0603WAF1001T5E'],[10000,'C25804','0603WAF1002T5E'],[15000,'C22809','0603WAF1502T5E'],
  [22000,'C31850','0603WAF2202T5E'],[100000,'C25803','0603WAF1003T5E'],[120000,'C25808','0603WAF1203T5E']
].map(([ohm,supplierId,manufacturerPart])=>({kind:'resistor',ohm,manufacturerPart,supplierId,package:'R0603',
  label:(ohm/1000)+'kΩ',pins:2,tolerance:.01,ratedMW:100,url:product(supplierId,manufacturerPart+'/'+supplierId)}));
const capacitors=[[10,'C100042','CC0603KRX7R9BB103'],[100,'C14663','CC0603KRX7R9BB104']]
  .map(([nF,supplierId,manufacturerPart])=>({kind:'capacitor',nF,supplierId,manufacturerPart,package:'C0603',ratedV:50,
    tolerance:.1,dielectric:'X7R',pins:2,label:nF+'nF',url:product(supplierId,manufacturerPart+'/'+supplierId)}));
const round=n=>+n.toPrecision(8);
const parallel=(a,b)=>1/(1/a+1/b);
const rc=(ohm,nF)=>1e9/(2*Math.PI*ohm*nF);
const lo=r=>r.ohm*(1-r.tolerance),hi=r=>r.ohm*(1+r.tolerance);
const extremes=values=>[round(Math.min(...values)),round(Math.max(...values))];
const diff=(x,y)=>100*Math.abs(x/y-1);

function passiveCombinations(q){
  const dividing=q.kind==='divider',options=[];
  for(const r of resistors)for(const shunt of (dividing?resistors:[null])){
    for(const c of capacitors){
      if(dividing&&c.nF!==q.capNF)continue;
      // Worst DC gain at min/max load. For AC, kill the source and use
      // the complete Thevenin resistance seen by the capacitor.
      const minBottom=parallel(q.loadOhmMin,shunt?lo(shunt):Infinity);
      const minGain=minBottom/(minBottom+hi(r)+q.sourceOhmMax);
      const maxGain=shunt?hi(shunt)/(hi(shunt)+lo(r)):1;
      const gain=[round(minGain),round(maxGain)];
      const lowHz=rc(parallel(hi(r)+q.sourceOhmMax,shunt?hi(shunt):Infinity),c.nF*(1+c.tolerance));
      const highHz=rc(parallel(lo(r),minBottom),c.nF*(1-c.tolerance));
      const outputMaxV=maxGain*q.maxInputV;
      const err=dividing?Math.max(diff(minGain,q.targetRatio),diff(maxGain,q.targetRatio)):
        Math.max(diff(lowHz,q.targetHz),diff(highHz,q.targetHz));
      const rejected=[];
      if(err>q.maxErrorPct)rejected.push(dividing?'RATIO_TOLERANCE':'CUTOFF_TOLERANCE');
      if(dividing&&outputMaxV>q.maxOutputV)rejected.push('OUTPUT_LIMIT');
      if(!dividing&&minGain<q.minGain)rejected.push('LOAD_LOSS');
      const surge=q.maxInputV**2/lo(r)*1000;
      const bottom=shunt?outputMaxV**2/lo(shunt)*1000:0;
      if(surge>r.ratedMW||bottom>(shunt?.ratedMW??0))rejected.push('RESISTOR_POWER');
      const metrics={gain,outputMaxV:round(outputMaxV),worstErrorPct:round(err),poleHz:[round(lowHz),round(highHz)],
        noLoadHz:round(rc(parallel(r.ohm,shunt?.ohm??Infinity),c.nF)),upperPowerMW:[round(surge),...(shunt?[round(bottom)]:[])]};
      options.push({r,shunt,c,rejected,metrics,score:err});
    }
  }
  return options;
}

function thermistor(q){
  // The user-specified external probe is outside the board BOM. A fault at
  // the probe can present either supply rail to a high-impedance ADC.
  const c=capacitors.find(x=>x.nF===q.capNF),series=resistors[0];
  const [a,b]=q.rangeC,mid=(a+b)/2;
  const probe=t=>q.r25Ohm*Math.exp(q.betaK*(1/(273.15+t)-1/298.15));
  return resistors.map(r=>{
    const output=(t,r1,r2,load)=>{
      const x=parallel(probe(t),load+r2);
      return q.referenceV*x/(x+r1)*(load===Infinity?1:load/(load+r2));
    };
    const samples=[a,mid,b].map(tempC=>({tempC,ohm:round(probe(tempC)),nominalV:round(output(tempC,r.ohm,series.ohm,Infinity)),
      limitsV:extremes([output(tempC,hi(r),hi(series),q.loadOhmMin),output(tempC,lo(r),lo(series),Infinity)])}));
    const power=q.referenceV**2*1000/(4*lo(r));
    const minR=parallel(lo(series)+parallel(lo(r),probe(b)),q.loadOhmMin);
    const maxR=hi(series)+parallel(hi(r),probe(a));
    const rejected=power>q.maxProbeMW?['PROBE_DISSIPATION']:[];
    const surge=q.referenceV**2/lo(r)*1000;
    if(surge>r.ratedMW)rejected.push('RESISTOR_POWER');
    const span=samples[0].limitsV[0]-samples[2].limitsV[1];
    if(span<=0)rejected.push('UNRESOLVED_SPAN');
    return {r,series,c,metrics:{samples,probePowerMaxMW:round(power),upperPowerMW:[round(surge)],
      minSpanV:round(span),faultRangeV:[0,q.referenceV],
      poleHz:[round(rc(maxR,c.nF*1.1)),round(rc(minR,c.nF*.9))]},rejected,score:-span};
  });
}

function connections(q,t,points){
  const ntc=q.kind==='ntc',div=q.kind==='divider';
  const input=ntc?'VREF':'IN',output=ntc||div?'ADC':'OUT';
  const nodes={},parts=[];
  const add=(ref,p,role,labels,x,y,rotation=0)=>{
    requireDesign(labels.length===p.pins&&new Set(labels).size===labels.length,'DESIGN_PIN_ASSIGNMENT');
    parts.push({...p,ref,role,pose:{x,y,rotation,mirror:false}});
    for(const [i,net]of labels.entries())(nodes[net]??=[]).push(ref+'.'+(i+1));
  };
  add('J1',two,input+' / GND',[input,'GND'],200,430);
  add('J2',two,output+' / GND',[output,'GND'],1000,430);
  if(ntc)add('J3',two,'NTC / GND',['SENSE','GND'],545,430);
  add('R1',t.r,ntc?'Probe bias':div?'Divider high':'Filter',[input,ntc?'SENSE':output],ntc?365:435,535);
  if(t.shunt)add('R2',t.shunt,'Divider low',[output,'GND'],610,385,90);
  if(t.series)add('R2',t.series,'ADC series',['SENSE',output],645,535);
  add('C1',t.c,'Filter',[output,'GND'],ntc||div?795:720,385,90);
  if(points){
    add('TP1',test,input,[input],260,635);
    add('TP2',test,output,[output],885,635);
    add('TP3',test,'GND',['GND'],365,340);
  }
  const pins=Object.values(nodes).flat();
  requireDesign(Object.values(nodes).every(x=>x.length>1)&&new Set(pins).size===pins.length,'DESIGN_FLOATING_NET');
  return {parts,nodes,input,output,pinCount:pins.length};
}

export function designPlan(brief){
  const spec=briefSchema.parse(brief),b=spec.board,q=spec.circuit;
  if(q.kind==='busBoard')return busPlan(spec,{resistors,capacitors,need:requireDesign});
  if(q.kind==='coffeeAux')return controllerPlan(spec,{two,resistors,capacitors,need:requireDesign});
  const options=q.kind==='ntc'?thermistor(q):passiveCombinations(q);
  const ranked=options.filter(x=>!x.rejected.length).sort((a,b)=>a.score-b.score||a.r.ohm-b.r.ohm);
  const summarize=x=>({seriesOhm:x.r.ohm,secondOhm:(x.shunt??x.series)?.ohm,capNF:x.c.nF,
    metrics:x.metrics,rejected:x.rejected});
  const rejected={};
  for(const option of options)for(const k of option.rejected)rejected[k]=(rejected[k]??0)+1;
  requireDesign(ranked.length,'DESIGN_NO_FEASIBLE_PARTS',{tried:options.length,rejected});
  const chosen=ranked[0],graph=connections(q,chosen,spec.testPoints);
  const port=(key,edge)=>({key,edge,rotation:['left','right'].includes(edge)?270:0});
  const ports=[port('J1',b.input),port('J2',b.output)];
  if(q.kind==='ntc')ports.push(port('J3',b.probe??['top','bottom','left','right'].find(e=>![b.input,b.output].includes(e))));
  const constraints={board:{x:0,y:0,width:b.widthMM,height:b.heightMM},edgeClearance:1,componentClearance:.5,ports};
  const result={spec,...graph,metrics:chosen.metrics,options:{tested:options.length,feasible:ranked.length,
    rejected,top:ranked.slice(0,4).map(summarize)},constraints,approval:false};
  return {...result,digest:boardDigest(result)};
}

export function checkCatalogue(item,d){
  const p=d?.parameters;
  needCatalogue(p?.['Supplier Part']===item.supplierId&&p['Manufacturer Part']===item.manufacturerPart&&
    p.Symbol===d.symbol?.uuid&&p.Footprint===d.footprint?.uuid&&p['Add into BOM']==='yes'&&p['Convert to PCB']==='yes');
  if(item.kind==='resistor'||item.kind==='capacitor'){
    needCatalogue(p.Value===item.label&&p['Supplier Footprint']==='0603'&&p.Tolerance==='±'+(item.tolerance*100)+'%');
    if(item.kind==='resistor')needCatalogue(p['Power(Watts)']===item.ratedMW+'mW'&&p['Voltage-Supply(Max)']==='75V');
    else needCatalogue(p['Voltage Rating']===item.ratedV+'V'&&p['Temperature Coefficient']===item.dielectric);
  }
  if(item.kind==='header')needCatalogue(p.Pitch==='2.54mm'&&p['Number of Pins']===item.pins+'P');
  if(item.kind==='controller'&&item.supplierId===wchPart.supplierId){
    needCatalogue(item.manufacturerPart===wchPart.manufacturerPart&&item.pins===20&&item.package===wchPart.package&&
      p['Supplier Footprint']==='TSSOP-20-175mil'&&p.Manufacturer==='WCH(沁恒)'&&p['CPU Core']==='RISC-V2A'&&
      p['Number of I/O']==='18'&&p['ADC (Bit)']==='10bit'&&p['Voltage - Supply']==='3.3V；5V'&&
      p['CPU Maximum Speed']==='48MHz'&&p['RAM Size']==='2KB'&&p['Program Storage Size']==='16KB');
  }else if(item.kind==='controller')needCatalogue(p['Supplier Footprint']==='SOIC-'+item.pins&&p['CPU Core']==='AVR'&&
    p['Number of I/O']===String(item.pins-2)&&p['ADC (Bit)']==='10bit'&&p['Voltage - Supply']==='1.8V~5.5V');
  if(item.kind==='controller'&&item.role==='MCU'){
    const info=controllerMemory(item);
    needCatalogue(info&&p['Program Storage Size']===info[0]+'KB');
    if(p['RAM Size']!=null)needCatalogue([info[1]+'Byte',info[1]/1024+'KB'].includes(p['RAM Size']));
  }
  if(item.kind==='regulator')needCatalogue(p['Supplier Footprint']==='SOT-23'&&p['Voltage - Supply']==='6V'&&
    p['Output Voltage']==='3.3V'&&p['Output Current']==='250mA');
  if(item.kind==='nmos')needCatalogue(p['Supplier Footprint']==='SOT-23'&&p.Manufacturer==='AOS'&&
    p['Drain to Source Voltage']==='30V'&&p['RDS(on)']==='48mΩ@2.5V');
  function needCatalogue(ok){requireDesign(ok,'DESIGN_UNPROVEN_RATING',item.supplierId);}
}
export function bindDesign(plan,catalogue){
  const components=plan.parts.map(item=>{
    const d=catalogue.get(item.supplierId);
    requireDesign(d?.supplierId===item.supplierId&&d.manufacturerPart===item.manufacturerPart&&
      d.uuid&&d.libraryUuid&&d.footprint?.uuid&&d.symbol?.uuid,'DESIGN_PART_MISMATCH',item.supplierId);
    return {ref:item.ref,designator:item.ref,deviceUuid:d.uuid,libraryUuid:d.libraryUuid,
      supplierId:d.supplierId,manufacturerPart:d.manufacturerPart,footprintUuid:d.footprint.uuid,pose:item.pose,
      properties:item.label?{Value:item.label}:{Name:item.role}};
  });
  const q=plan.spec.circuit;
  if(q.kind==='busBoard')return circuitSchema.parse(busSheet(plan,components));
  if(q.kind==='coffeeAux')return circuitSchema.parse(controllerSheet(plan,components));
  const note=q.kind==='lowpass'?'RC low pass   target '+q.targetHz+' Hz   input <= '+q.maxInputV+' V':
    q.kind==='divider'?'ADC divider   target ratio '+q.targetRatio+'   input <= '+q.maxInputV+' V':
    'External NTC   '+q.r25Ohm+' ohm at 25 C   beta '+q.betaK+' K   VREF '+q.referenceV+' V';
  const nets=Object.entries(plan.nodes).map(([name,pins])=>({name,busY:name==='GND'?245:535,endpoints:pins.map(x=>{
    const [ref,pin]=x.split('.');return {ref,pin,stubLength:25};
  })}));
  return circuitSchema.parse({components,nets,nc:[],notes:[{x:125,y:730,text:note},{x:125,y:705,text:'Headers     1 = signal or reference     2 = ground'},
    {x:125,y:135,text:'Two layers     '+plan.spec.board.widthMM+' x '+plan.spec.board.heightMM+' mm     Low voltage signal only'}]});
}
