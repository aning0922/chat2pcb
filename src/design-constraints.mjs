// Pin- and topology-based screening, not an electrical approval or BOM editor.
// The built-in profiles contain facts and equation identifiers, never a board,
// net name, designator or editor UUID. Review IDs include the actual inputs.
import {z} from 'zod/v3';
import {need,file} from './confirmation-record.mjs';
import {screenPowerParts} from './extra-constraints.mjs';
import {passiveValue} from './accept-parameters.mjs';

const voltage=z.number().positive().finite().max(1000);
export const designTarget=z.object({
  ref:z.string().min(1).max(96),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/),
  evidence:file,sha256:z.string().regex(/^[a-f0-9]{64}$/),
  inputV:z.tuple([voltage,voltage]).refine(([lo,hi])=>lo<=hi),
  targetOutputV:voltage.optional(),frequencyKHz:z.number().finite().min(100).max(1500).optional(),
  enable:z.enum(['input_window','custom']).default('custom')
}).strict();
const refs={
  buck:{revision:'MP1584 Rev 1.0',pages:[1,2,3,4,8,9,10,13],
    url:'https://www.monolithicpower.com/en/documentview/productdocument/index/version/2/document_type/Datasheet/lang/en/sku/MP1584EN-LF-Z/document_id/204'},
  hub:{revision:'CoreChips V4.0 2022-04-25',pages:[8,20],
    url:'https://datasheet.lcsc.com/datasheet/pdf/df332af74440545569134d5952707942.pdf?productCode=C192893'},
  led:{revision:'KENTO KT-0805G',pages:[3],url:'https://jlcpcb.com/partdetail/C2297'},
  R120:{url:'https://jlcpcb.com/partdetail/26551-0603WAF1203T5E/C25808'},
  R22:{url:'https://jlcpcb.com/partdetail/0603WAF2202T5E/C31850'}
};
const profiles=[
  {part:'MP1584EN',catalog:'C454188',vendor:/^(MPS|Monolithic Power Systems)/i,
    pins:{1:'SW',2:'EN',3:'COMP',4:'FB',5:'GND',6:'FREQ',7:'VIN',8:'BST'},run:buck},
  {part:'SL2.1A',catalog:'C192893',vendor:/^CoreChips/i,
    pins:{11:'VDD5',12:'GND',13:'VDD33',14:'VDD18'},run:hub}
];
const resistors=[
  {id:'C25808',part:'0603WAF1203T5E',ohm:120000,source:refs.R120},
  {id:'C31850',part:'0603WAF2202T5E',ohm:22000,source:refs.R22}
];
const round=n=>Number(n.toPrecision(8));
const one=items=>items.length===1?items[0]:null;
const network=(item,p)=>item?.pins[p]?.net;
const ends=item=>Object.values(item.pins).map(p=>p.net);
const other=(item,net)=>ends(item).find(n=>n!==net);
const isValue=(a,b)=>Number.isFinite(a)&&Math.abs(a-b)<Math.abs(b)*1e-8;
export function nominal(ref,props){
  const read=raw=>{
    const label=String(raw??'').trim().replace(/\s*\/\s*\d+(?:\.\d+)?V$/i,'')
      .replace(/\s+(?:EN|COMP|FREQ|BOOT)$/i,'');
    const x=passiveValue(ref,label);
    if(!x)return null;
    const n=Number(x.slice(2));
    return n>0&&Number.isFinite(n)?n:null;
  };
  const value=read(props.Value),name=read(props.Name);
  return value&&name&&!isValue(value,name)?null:value??name;
}
function graph(logical,electrical){
  return Object.entries(logical.components).map(([uid,item])=>{
    const ref=item.props.Designator,p=electrical.components[uid];
    need(p&&p.props.Designator===ref,'DESIGN_INSTANCE');
    const x=nominal(ref,item.props),y=nominal(ref,p.props);
    return {uid,ref,pins:item.pinInfoMap,boardPins:p.pinInfoMap,props:item.props,board:p.props,
      value:x&&y&&isValue(x,y)?x:null};
  });
}
function family(item,f){
  return new RegExp('^'+f+'[0-9]+[A-Za-z]?$').test(item.ref)&&Object.keys(item.pins).length===2;
}
const adjacent=(g,f,a,b)=>g.filter(x=>family(x,f)&&a&&ends(x).includes(a)&&other(x,a)&&
  (b===undefined||other(x,a)===b));
const connects=(g,a)=>g.flatMap(x=>Object.entries(x.pins).filter(([,p])=>p.net===a).map(([i])=>x.ref+'.'+i));
const precision=x=>resistors.find(r=>x?.value===r.ohm&&[x.board,x.props].every(p=>
  p['Supplier Part']===r.id&&p['Manufacturer Part']===r.part));
export const oscillatorKHz=ohms=>(180000/(ohms/1000))**(1/1.1);
const resistanceOhm=kHz=>1000*180000/kHz**1.1;
export function enableWindow(top,bottom,inputV,tol){
  // Positive internal source assists start-up. Its 1 uA is typical only;
  // never use it as a guaranteed maximum for an absolute rating.
  const ratio=top/bottom,low=top*(1-tol),high=top*(1+tol);
  return {nominalStartV:round(1.5*(1+ratio)-1e-6*top),
    nominalStopV:round(1.2*(1+ratio)-1e-6*top),
    highStartNoPullV:round(1.65*(1+high/(bottom*(1-tol)))),
    maxDividerV:round(inputV[1]/(1+low/(bottom*(1+tol)))),
    maxWithTypicalPullV:round((inputV[1]+1e-6*low)/(1+low/(bottom*(1+tol)))),
    tolerance:tol,inputV,absoluteLimitV:6,typicalPullUA:1};
}
function buck({device:d,items:g,emit,target}){
  const n=p=>network(d,p),ground=n(5);
  const reg={controller:d.ref,source:refs.buck,operatingInputV:[4.5,28],target};
  const enUp=one(adjacent(g,'R',n(2),n(7))),enDown=one(adjacent(g,'R',n(2),ground));
  const divider=[enUp,enDown];
  const rated=divider.map(precision);
  const cleanDivider=enUp&&enDown&&connects(g,n(2)).length===3;
  const supported=target&&target.inputV[0]>=4.5&&target.inputV[1]<=28;
  if(cleanDivider&&divider.every(r=>r.value)){
    const window=target?enableWindow(enUp.value,enDown.value,target.inputV,rated.every(Boolean) ? .01 : 0):null;
    const pass=supported&&target.enable==='input_window'&&rated.every(Boolean)&&
      window.highStartNoPullV<target.inputV[0]&&window.maxWithTypicalPullV<window.absoluteLimitV;
    for(const x of divider)emit(x,'enable_divider',pass?'screened':'review',
      {...reg,pin:'2',topOhm:enUp.value,bottomOhm:enDown.value,window,
        partEvidence:rated.filter(Boolean).map(r=>r.source)},
      pass?'按现值覆盖给定输入范围的静态启动条件。未核实瞬态、精确欠压点及温漂。':
      '需给出输入范围、启动要求和分压电阻容差。若使能另有驱动，须按该驱动复核。');
  }else emit(d,'enable_topology','review',reg,'EN 并非可唯一辨认的输入分压，需核对外部控制。');

  const freq=one(adjacent(g,'R',n(6),ground));
  const freqValid=freq?.value&&connects(g,n(6)).length===2;
  let hz=null;
  if(freqValid){
    const predicted=oscillatorKHz(freq.value);
    const allowed=predicted>=100&&predicted<=1500;
    if(allowed)hz=predicted*1000;
    const evidence={...reg,pin:'6',ohm:freq.value,kHz:round(predicted),outsideModel:!allowed,
      recommendedKHz:[100,1500],ohmBounds:[round(resistanceOhm(1500)),round(resistanceOhm(100))]};
    if(target?.frequencyKHz>=100&&target.frequencyKHz<=1500)
      evidence.idealOhm=round(resistanceOhm(target.frequencyKHz));
    emit(freq,'oscillator',allowed?'review':'conflict',evidence,allowed?
      '标称频率落入可编程范围，仍需核对目标频率。':'频率设定超出手册范围。外推值只用于判越界，不能视作实际工作频率。请按目标频率重选电阻并联动复核补偿。');
  }else emit(d,'frequency_topology','review',reg,'FREQ 到地的电阻不唯一或无法可靠读取。');

  const choke=one(adjacent(g,'L',n(1)));
  const out=choke&&other(choke,n(1));
  const fbTop=out&&one(adjacent(g,'R',n(4),out)),fbBottom=one(adjacent(g,'R',n(4),ground));
  const outputCaps=out?adjacent(g,'C',out,ground):[];
  const vout=fbTop?.value&&fbBottom?.value&&connects(g,n(4)).length===3?
    .8*(1+fbTop.value/fbBottom.value):null;
  const cout=outputCaps.length&&outputCaps.every(c=>c.value)?outputCaps.reduce((a,c)=>a+c.value,0):null;
  const comp=one(adjacent(g,'R',n(3))),middle=comp&&other(comp,n(3));
  const cap=middle&&one(adjacent(g,'C',middle,ground));
  if(!comp?.value||!cap?.value||connects(g,middle).length!==2||!cout||!vout){
    emit(d,'compensation_topology','review',reg,'无法唯一定位补偿支路、输出滤波或反馈网络。');return;
  }
  const fz=1/(2*Math.PI*comp.value*cap.value);
  const fc=comp.value*60e-6*9*(.8/vout)/(2*Math.PI*cout);
  const screen={...reg,pin:'3',feedbackPin:'4',feedback:[fbTop.ref,fbBottom.ref],output:out,
    impliedV:round(vout),outputErrorV:target?.targetOutputV?round(vout-target.targetOutputV):null,outputRefs:outputCaps.map(c=>c.ref),nominalOutputUF:round(cout*1e6),
    compensation:[comp.ref,cap.ref],ohm:comp.value,farad:cap.value,zeroHz:round(fz),
    nominalCrossoverHz:round(fc),maxZeroHeuristicHz:round(fc/4),zeroBelowQuarter:fz<fc/4,
    switchingHz:hz&&round(hz),nominalCrossoverGuideHz:hz&&round(hz/10),
    missing:['effective capacitance at bias','ESR','load range','loop margin']};
  if(target?.frequencyKHz){
    const desired=target.frequencyKHz*100;
    const r=2*Math.PI*cout*desired*vout/(60e-6*9*.8);
    screen.targetGuide={crossoverHz:desired,resistanceOhm:round(r),minCapacitancePF:round(4e12/(2*Math.PI*r*desired)),
      esrPoleCheckOhm:round(1/(Math.PI*target.frequencyKHz*1000*cout)),nominalOnly:true};
  }
  for(const x of [comp,cap])emit(x,'compensation','review',screen,
    '按实际反馈比和标称输出电容估算。先核定频率、目标输出与负载，再用有效电容、ESR 及环路响应核对补偿。');
}

function hub({device:d,items:g,emit}){
  const ground=network(d,12);
  for(const [pin,railV] of [['13',3.3],['14',1.8]]){
    const net=network(d,pin),caps=adjacent(g,'C',net,ground);
    const required=caps.some(c=>isValue(c.value,4.7e-6));
    const bypass=caps.some(c=>isValue(c.value,1e-7));
    const status=required?'screened':caps.some(c=>!c.value)?'review':'conflict';
    emit(one(caps)??d,'regulator_cap_'+pin,status,{source:refs.hub,controller:d.ref,pin,net,ground,railV,
      requiredUF:4.7,parallelExampleUF:.1,required,bypass,installed:caps.map(c=>({ref:c.ref,uF:c.value?round(c.value*1e6):null}))},
      required?'已找到 4.7 µF 支路。仍需核对紧邻程度和偏压下的有效容量。':
      '逐路核对 4.7 µF 到地电容。图 18 另并联 100 nF，不可用单颗 100 nF 替代。需修改时同时更新原理图、PCB 和料单。');
  }
}
function led({items:g,assessed,prior,emit}){
  for(const m of assessed.materials){
    if(m.sourceSupplier!=='C2297'||m.packageCheck!=='same'||m.status!=='unproven')continue;
    const part=one(g.filter(x=>x.ref===m.ref));
    const old=prior?.components[part?.uid];
    if(!part||old?.props['Manufacturer Part']!=='KT-0805G'||old.props.Manufacturer!=='KENTO'||
      old.props.Designator!==part.ref||!/^LED[_-]?0805-G$/i.test(m.comment)||
      part.props.DeviceName!==m.comment||part.pins['1']?.name!=='C'||part.pins['2']?.name!=='A')continue;
    const ground=network(part,1),anode=network(part,2),res=one(adjacent(g,'R',anode));
    if(!res?.value||!/^GND$/i.test(ground)||!anode||connects(g,anode).length!==2||
      old.pinInfoMap?.[1]?.net!==ground||old.pinInfoMap?.[2]?.net!==anode)continue;
    const rail=other(res,anode);
    const match=/^\+?(\d{1,2}(?:\.\d{1,2})?)V$/i.exec(rail);
    if(!match)continue;
    const v=Number(match[1]),shortMA=v/res.value*1000;
    const ok=v>3.1&&shortMA<5;
    emit(part,'indicator',ok?'screened':'review',
      {source:refs.led,part:'KT-0805G',candidate:m.sourceSupplier,colour:'emerald green',testMA:5,
        vfAtTestV:[2.6,3.1],rail,assumedV:v,resistor:res.ref,ohm:res.value,nominalShortUpperMA:round(shortMA),
        atTestVfMA:[round((v-3.1)/res.value*1000),round((v-2.6)/res.value*1000)],anode,ground},
      '核对原器件、封装、极性及串阻。电源取自网名，测试点压降只作参考。历史料号为候选，不保证低电流亮度。');
  }
}

export function inferConstraints(logical,electrical,assessed,prior,targets=[]){
  const items=graph(logical,electrical),findings=[],controllers=[],used=new Set();
  const emit=(item,rule,status,facts,check)=>{
    const original=assessed.materials.find(m=>m.ref===item.ref);
    const finding={ref:item.ref,uid:item.uid,rule,status,facts,check};
    if(original){
      finding.original=original;
      if(rule==='oscillator'){
        const prev=nominal(item.ref,{Name:original.from});
        if(prev)facts.originalKHz=round(oscillatorKHz(prev));
      }
    }
    findings.push(finding);
  };
  for(const device of items){
    const p=device.props;
    const profile=profiles.find(x=>x.part===p['Manufacturer Part']||x.catalog===p['Supplier Part']);
    if(!profile)continue;
    const target=targets.find(x=>x.ref===device.ref);
    if(target)used.add(target.ref);
    const pins=Object.keys(profile.pins),nets=pins.map(i=>network(device,i));
    const matches=[device.props,device.board].every(q=>q['Manufacturer Part']===profile.part&&
      (q['Supplier Part']===profile.catalog||!q['Supplier Part']&&profile.vendor.test(q.Manufacturer??''))&&
      (!q.Manufacturer||profile.vendor.test(q.Manufacturer)))&&
      pins.every(i=>device.pins[i]?.name===profile.pins[i])&&nets.every(Boolean)&&new Set(nets).size===nets.length;
    controllers.push({ref:device.ref,part:profile.part,matched:matches});
    if(!matches){emit(device,'model_mapping','review',{expected:profile.part},
      '核对型号、厂家、原始脚号、供电和地。未套用公式。');continue;}
    if(target)need(profile.run===buck,'DESIGN_TARGET_UNSUPPORTED');
    profile.run({device,items,emit,target});
  }
  need(used.size===targets.length,'DESIGN_TARGET_NOT_UNIQUE');
  screenPowerParts(items,controllers,emit,{adjacent,round,one,connects,other});
  led({items,assessed,prior,emit});

  // A numerical check never resolves an independent package discrepancy.
  for(const finding of findings){
    const {ref,rule,check,facts,status}=finding;
    const line=assessed.design.find(i=>i.refs.length===1&&i.refs[0]===ref&&!i.constraint);
    if(status==='screened'){
      const simple=line&&((rule==='enable_divider'&&line.code==='value_conflict'&&
        line.comparison.packageCheck==='same')||(rule==='indicator'&&line.code==='unproven'));
      if(simple)assessed.design.splice(assessed.design.indexOf(line),1);
      assessed.automatic.push({code:'datasheet_screen',ref,rule,screenedOriginal:!!simple,check});
      continue;
    }
    if(!line&&status!=='conflict'&&['oscillator','compensation','enable_divider'].includes(rule)&&!facts.target)continue;
    const row=line??{code:rule,refs:[ref],check,nets:facts.net?[facts.net]:[]};
    row.constraint=finding;
    if(line)row.check=check+' '+line.check;
    if(status==='conflict')row.requiresChange=true;
    if(!line)assessed.design.push(row);
  }
  return {version:1,controllers,targets,findings,screened:findings.filter(x=>x.status==='screened').length,
    conflicts:findings.filter(x=>x.status==='conflict').length,approval:false};
}
