// Match a known package on both sides before using any rail, including as
// evidence for a second IC. A name on a rail is only a conditional hint.
const profiles=[
  {part:'STM32F103C8T6',ids:['C8734'],vendor:/^(ST|STMicroelectronics)(?:$|\s|\()/i,
    pins:{8:'VSSA',9:'VDDA',23:'VSS_1',24:'VDD_1',35:'VSS_2',36:'VDD_2',47:'VSS_3',48:'VDD_3'},
    source:{url:'https://www.st.com/resource/en/datasheet/stm32f103r8.pdf',section:'STM32F103x8/xB LQFP48, Fig. 14'},run:mcu},
  {part:'ME6211C33M5G-N',ids:['C82942'],vendor:/^MICRONE(?:$|\s|\()/i,
    pins:{1:'VIN',2:'VSS',3:'CE',4:'NC',5:'VOUT'},optional:[4],
    source:{url:'https://datasheet.lcsc.com/datasheet/pdf/d15331d096a848ac81a26b001a32d4e3.pdf',section:'ME6211C Fig. 2'},run:ldo},
  {part:'TPS5430DDAR',ids:['C9864'],vendor:/^(TI|Texas Instruments)(?:$|\s|\()/i,
    pins:{1:'BOOT',4:'VSENSE',6:'GND',7:'VIN',8:'PH',9:'PowerPAD'},
    source:{url:'https://www.ti.com/lit/ds/symlink/tps5430.pdf',section:'SLVS632K §6.3.5–6, §7.2.1.2'},run:buck},
  {part:'CH340N',ids:['C506813','C2977777'],vendor:/^WCH(?:$|\s|\()/i,
    pins:{1:'UD+',2:'UD-',3:'GND',5:'VCC',8:'V3'},
    source:{url:'https://datasheet.lcsc.com/lcsc/2304140030_WCH-Jiangsu-Qin-Heng-CH340C_C84681.pdf',section:'CH340N SOP8, §5, application circuit'},run:uart}
];
const unique=a=>new Set(a).size===a.length;
const either=(p,x)=>p.part===x['Manufacturer Part']||p.ids.includes(x['Supplier Part']);
function matches(p,d){
  const exact=x=>x['Manufacturer Part']===p.part&&
    (x['Supplier Part']?p.ids.includes(x['Supplier Part']):p.vendor.test(x.Manufacturer??''))&&
    (!x.Manufacturer||p.vendor.test(x.Manufacturer));
  return [d.props,d.board].every(exact)&&Object.entries(p.pins).every(([pin,name])=>{
    const a=d.pins[pin],b=d.boardPins?.[pin];
    return a?.name===name&&b&&a.net===b.net&&
      (a.net?.trim()||p.optional?.includes(Number(pin)));
  });
}
const known=(caps,uf)=>caps.some(c=>Number.isFinite(c.uF)&&Math.abs(c.uF-uf)<1e-8);
const direct=(d,...pins)=>unique(pins.map(i=>d.pins[i].net));

export function screenPowerParts(items,controllers,emit,tools){
  const devices=[];
  for(const d of items){
    const profilesFound=profiles.filter(p=>[d.props,d.board].some(x=>either(p,x)));
    if(!profilesFound.length)continue;
    const p=profilesFound[0],matched=profilesFound.length===1&&matches(p,d);
    controllers.push({ref:d.ref,part:p.part,matched});
    if(!matched)emit(d,'model_mapping','review',{expected:p.part,source:p.source},
      '两侧型号、厂家、料号、引脚定义或网络不一致，暂停套用该器件的手册。');
    else devices.push({p,d});
  }
  for(const {p,d} of devices){
    const n=i=>d.pins[i].net;
    const between=(family,a,b)=>tools.adjacent(items,family,a,b);
    const caps=(a,b)=>between('C',a,b).map(c=>({ref:c.ref,uF:c.value?tools.round(c.value*1e6):null}));
    const connected=a=>a?tools.connects(items,a):[];
    const report=(rule,ok,facts,check)=>emit(d,rule,ok?'screened':'review',
      {controller:d.ref,part:p.part,source:p.source,...facts},check);
    p.run({d,n,report,devices,caps,between,connected,...tools});
  }
}
function mcu({n,caps,report}){
  const supplies=[[24,23],[36,35],[48,47]];
  const digital=caps(n(24),n(23)),analog=caps(n(9),n(8));
  const valid=supplies.every(([a,b])=>n(a)===n(24)&&n(b)===n(23))&&
    ![n(24),n(9)].some(net=>[n(23),n(8)].includes(net));
  const bypass=digital.filter(c=>known([c],.1));
  report('mcu_vdd_inventory',valid&&bypass.length>=supplies.length,
    {supplies,net:n(24),ground:n(23),bypassUF:.1,found:bypass.map(c=>c.ref),sharedAnalog:n(9)===n(24)},
    '按该封装统计三组 VDD/VSS 的 100 nF 候选。同网数量不能证明各引脚附近均已去耦。');
  report('mcu_vdd3_bulk',valid&&known(digital,4.7),
    {pin:48,net:n(48),ground:n(47),exampleUF:4.7,installed:caps(n(48),n(47))},
    '核对 VDD_3 的 4.7 µF 与实铜位置。同网其他容量需要复核。');
  report('mcu_analog',valid&&known(analog,.01)&&known(analog,1),
    {pin:9,net:n(9),ground:n(8),exampleUF:[.01,1],installed:analog},
    '核对 VDDA 到 VSSA 的 10 nF 和 1 µF 支路及相邻布局，确认模拟电源滤波。');
}
function ldo({d,n,caps,connected,report}){
  const input=caps(n(1),n(2)),output=caps(n(5),n(2));
  const nc=connected(n(4)).filter(s=>s!==d.ref+'.4');
  report('ldo_bypass',direct(d,1,2,5)&&known(input,1)&&known(output,1)&&n(3)===n(1),
    {inputPin:1,outputPin:5,ground:n(2),input,output,ceTied:n(3)===n(1),exampleUF:1},
    '对照典型电路核对输入、输出各 1 µF 及使能接法。无单位代码保留未知，另核对有效容量、耐压和 ESR。');
  report('ldo_nc',!nc.length,{pin:4,net:n(4),connected:nc},
    '核对该后缀的 NC 脚。若有外部器件，需与具体封装资料比对。');
}

function buck({d,n,caps,between,connected,one,other,report,round}){
  const boot=caps(n(1),n(8)),ground=n(6);
  const valid=direct(d,1,4,6,7,8)&&n(9)===ground;
  report('buck_boot',valid&&known(boot,.01)&&boot.length===1&&connected(n(1)).length===2,
    {pin:1,phasePin:8,net:n(1),phase:n(8),installed:boot,requiredUF:.01,padGround:n(9)===ground},
    '核对 BOOT 到 PH 的 10 nF 陶瓷电容、低 ESR 和散热焊盘接地。');
  const choke=one(between('L',n(8))),out=choke&&other(choke,n(8));
  const top=out&&one(between('R',n(4),out)),bottom=one(between('R',n(4),ground));
  const simple=valid&&out&&![1,4,6,7,8].map(n).includes(out)&&top?.value&&bottom?.value&&connected(n(4)).length===3;
  const predicted=simple?round(1.221*(1+top.value/bottom.value)):null;
  report('buck_feedback',!!predicted,{pin:4,net:n(4),output:out,referenceV:1.221,
    input:n(7),top:top?.ref,bottom:bottom?.ref,topOhm:top?.value,bottomOhm:bottom?.value,
    inductor:choke?.ref,impliedV:predicted},predicted?
    '仅按唯一分压支路估算标称输出。目标电压、输入瞬态、负载和裕量另核。':
    '无法确认单一电感与反馈分压，暂停输出估算。');
}
function uart({d,n,caps,devices,connected,report}){
  const sources=devices.filter(({p,d:x})=>p.run===ldo&&x.pins[5].net===n(5)&&
    x.pins[2].net===n(3)&&direct(x,1,2,5)&&x.pins[3].net===x.pins[1].net);
  const tied=n(5)===n(8),vcc=caps(n(5),n(3)),v3=caps(n(8),n(3));
  const labelled=/^\+?5(?:\.0)?V$/i.test(n(5))?5:/^\+?(?:3V3|3\.3V)$/i.test(n(5))?3.3:null;
  const implied=sources.length?3.3:labelled;
  const consistent=sources.length<=1&&(!labelled||labelled===implied);
  const ok=direct(d,1,2,3,5)&&![1,2,3].map(n).includes(n(8))&&consistent&&known(vcc,.1)&&
    (implied===3.3?tied:implied===5&&!tied&&known(v3,.1)&&v3.length===1&&connected(n(8)).length===2);
  report('uart_v3',ok,{pin:8,net:n(8),supply:n(5),ground:n(3),tied,impliedV:implied,
    conditional:true,sourceRefs:sources.map(x=>x.d.ref),labelledV:labelled,vcc,v3},
    '对照 5 V 供电时的独立 V3 旁路和 3.3 V 供电时的 V3 与 VCC 同网接法。上游型号或网名仅提供标称条件，仍需核实电压。');
}
