// Ground each advisory in the current, reopened pin graph and native BOM.
// Package matches, catalogue suggestions and code interpretations never sign off a design.
import {measureBranches} from './loop-length.mjs';
import {passiveValue} from './accept-parameters.mjs';

const chargeCode='https://m.samsungsem.com/resources/file/global/support/product_catalog/MLCC_2512.pdf#page=6';
const stGuide='https://www.st.com/resource/en/application_note/an2586-getting-started-with-stm32f10xxx-hardware-development-stmicroelectronics.pdf#page=8';
const stSpecific='https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=36';
const parts=[
  ['C14663','CC0603KRX7R9BB104','C0603','100nF','https://jlcpcb.com/partdetail/C14663'],
  ['C25808','0603WAF1203T5E','R0603','120k','https://jlcpcb.com/partdetail/26551-0603WAF1203T5E/C25808'],
  ['C31850','0603WAF2202T5E','R0603','22k','https://jlcpcb.com/partdetail/0603WAF2202T5E/C31850'],
  ['C15850','CL21A106KAYNNNE','C0805','10uF','https://jlcpcb.com/partdetail/C15850'],
  ['C98195','CL21B475KAFNNNE','C0805','4.7uF','https://jlcpcb.com/partdetail/99404-CL21B475KAFNNNE/C98195']
].map(([supplier,part,footprint,value,url])=>({supplier,part,footprint,value,url}));

export function codeEstimate(ref,value){
  // An unqualified three digit marking is not a value with known units.
  if(!/^C\d+[a-z]?$/i.test(ref)||!(/^[1-9]\d[0-6]$/).test(String(value??'')))return null;
  const inferredPF=Number(String(value).slice(0,2))*10**Number(String(value).slice(-1));
  return {code:String(value),ifPF:inferredPF,example:chargeCode,verified:false};
}

const exact=(part,item)=>!!item&&part.supplier===item.supplier&&part.part===item.part&&part.footprint===item.footprint;
export function partEvidence(item,source){
  if(!item)return null;
  const match=parts.find(p=>exact(p,item));
  const label=String(item.value||item.comment||'').trim().replace(/\s+(?:COMP|FREQ|BOOT|EN)$/i,'');
  const prev=parts.find(p=>source?.sourceSupplier===p.supplier);
  const code=codeEstimate(item.ref,label);
  return {ref:item.ref,footprint:item.footprint,part:item.part||null,supplier:item.supplier||null,
    label,code,catalogue:match??null,
    nominalMatches:match?passiveValue(item.ref,label)===passiveValue(item.ref,match.value):null,
    previous:source?{label:source.from||source.beforeName||null,property:source.beforeValue||null,
      supplier:source.sourceSupplier||null,packageCheck:source.packageCheck,lookup:prev??null}:null};
}

function capacitorLegs(board,logical,ic,feed,ground,cap){
  if(!ic||!cap||!board)return null;
  const rail=ic.pinInfoMap[feed]?.net,ret=ic.pinInfoMap[ground]?.net;
  if(!rail||!ret||ret===rail)return null;
  const pins=Object.entries(logical.get(cap)?.pinInfoMap??{});
  if(pins.length!==2)return null;
  const supply=pins.find(([,p])=>p.net===rail),back=pins.find(([,p])=>p.net===ret);
  if(!supply||!back)return null;
  const ref=ic.props.Designator;
  const result=measureBranches(board,[[ref+'.'+feed,cap+'.'+supply[0]],[cap+'.'+back[0],ref+'.'+ground]]);
  if(result.status!=='measured')return {ref:cap,status:'unresolved'};
  const [a,b]=result.paths;
  return {ref:cap,status:'measured',supply:a,return:b,totalMm:+(a.lengthMm+b.lengthMm).toFixed(5),
    transitions:a.vias+a.throughPads+b.vias+b.throughPads};
}
const short=n=>+n.toPrecision(7);
function compensation(f){
  const hz=f.switchingHz;
  const capacitance=f.nominalOutputUF*1e-6;
  if(!hz||!capacitance||!f.impliedV)return {available:false,reason:'frequency_or_feedback_unresolved'};
  const guide=hz/10;
  const ohm=2*Math.PI*capacitance*guide*f.impliedV/(60e-6*9*.8);
  return {available:true,nominalOnly:true,guideHz:short(guide),guideOhm:short(ohm),
    capLowerBoundPF:short(4e12/(2*Math.PI*ohm*guide)),checkEsrAboveOhm:short(1/(Math.PI*hz*capacitance)),
    currentToGuideRatio:short(f.nominalCrossoverHz/guide),notForSubstitution:true};
}
function action(f){
  if(f.rule==='oscillator')return {
    risk:'超出频率设定范围时，外推结果无法用作实际工作频率。换值会影响电感与补偿。',
    choices:['用同工程同封装候选重布并复验','提供目标频率后重选频率电阻并复算补偿'],
    evidence:['目标开关频率','输入范围、负载与电感允许纹波']};
  if(f.rule==='compensation')return {
    risk:'错误的补偿零点或交越频率可能导致负载阶跃过冲或调节不稳。标称估算不能证明稳定裕量。',
    choices:['保留现值并补充环路实测','按确定的工况重算补偿并复验阶跃响应'],
    evidence:['目标输出与开关频率','负载范围、电感与输出电容的偏压有效值和 ESR','环路响应或阶跃波形']};
  if(f.rule.startsWith('regulator_cap_'))return {
    risk:'稳压输出电容缺失或回地绕行可能影响供电稳定。单颗改值还会失去原旁路。',
    choices:['保留已有旁路并增加规定电容','对照单颗改值方案并核对旁路需求'],
    evidence:['封装与具体料号','直流偏压下有效容量和引脚附近的去回路径']};
  if(f.rule==='mcu_vdd3_bulk')return {
    risk:'全网总容量无法说明指定供电脚就近获得的储能。共网大电容还可能属于稳压器输出。',
    choices:['给指定供电脚增加本地 4.7 µF 后重布','提供现有储能电容位置、有效容量和瞬态验证'],
    evidence:['VDD_3 与对应 VSS_3 的局部去回路径','实际电容型号和偏压曲线']};
  if(f.rule==='mcu_analog')return {
    risk:'数字电源与模拟电源共网时，远端电容难以证明模拟供电已充分滤波。',
    choices:['按具体芯片供电图补本地 10 nF 和 1 µF','若采用系列应用说明的 100 nF 组合，补核 1 µF 及模拟噪声'],
    evidence:['具体芯片版本与供电图','VDDA/VSSA 邻近电容和噪声实测']};
  if(f.rule==='ldo_bypass')return {
    risk:'三位数标注没有单位，直接认定容量可能掩盖稳压输入或输出去耦不足。',
    choices:['按明确料号和单位核查输入输出电容','按典型输入输出各 1 µF 生成新选料方案'],
    evidence:['输入输出电容对应料号及容量单位','偏压有效容量与 ESR']};
  if(f.rule==='ldo_nc')return {
    risk:'NC 引脚外接支路与参考接法不同，不能按其他版本的旁路脚使用。',
    choices:['核对所用后缀的引脚表与样件','确认 NC 后去除外接支路并同步更新两侧网表'],
    evidence:['后缀和实装封装一致性','厂商对该脚外接的说明或去除支路后的复验']};
  return null;
}

export function parameterEvidence(logical,bom,board,constraints){
  const byRef=new Map(Object.values(logical.components).map(c=>[c.props.Designator,c]));
  const rows=[];
  for(const f of constraints.findings){
    const review=action(f);
    if(!review)continue;
    const a=f.facts,ic=byRef.get(a.controller),paths=[],sources=[a.source.url];
    const selected=new Set([a.controller,f.ref]);
    const add=(caps,p,g)=>{
      for(const c of caps){
        selected.add(c.ref);
        const leg=capacitorLegs(board,byRef,ic,p,g,c.ref);
        if(leg)paths.push(leg);
      }
    };
    const analysis={};
    if(f.rule.startsWith('regulator_cap_')){
      add(a.installed,a.pin,12);
      analysis.requiredFound=a.required;
      analysis.bypassFound=a.bypass;
      analysis.suggestions=a.installed.flatMap(({ref,uF})=>{
        const item=bom.get(ref);
        if(!item||item.supplier||item.part||item.footprint!=='C0805'||
           !(uF===4.7||!a.required&&uF===.1))return [];
        return [{ref,purpose:uF===4.7?'existing_position':'parallel_new_position',candidate:parts.find(p=>p.supplier==='C98195'),
          requiresBiasAndFitCheck:true,applied:false}];
      });
    }else if(f.rule==='oscillator'){
      analysis.inRange=!a.outsideModel;
      analysis.predictedKHz=a.outsideModel?null:a.kHz;
      analysis.targetKHz=a.target?.frequencyKHz??null;
      analysis.provenTarget=false;
    }else if(f.rule==='compensation'){
      for(const ref of [...a.feedback,...a.compensation,...a.outputRefs])selected.add(ref);
      analysis.compensationGuide=compensation(a);
      analysis.nominalV=a.impliedV;
      analysis.targetV=a.target?.targetOutputV??null;
      analysis.targetKHz=a.target?.frequencyKHz??null;
    }else if(f.rule==='ldo_bypass'){
      add(a.input,1,2);add(a.output,5,2);
      analysis.unresolvedCodes=[...a.input,...a.output].filter(x=>x.uF===null).map(c=>c.ref);
      sources.push(chargeCode);
    }else if(f.rule==='ldo_nc'){
      for(const name of a.connected)selected.add(name.slice(0,name.lastIndexOf('.')));
      analysis.externalConnections=a.connected;
    }else if(f.rule==='mcu_analog'||f.rule==='mcu_vdd3_bulk'){
      add(a.installed,a.pin,f.rule==='mcu_analog'?8:47);
      analysis.dataSheetUF=a.exampleUF;
      analysis.alternative=f.rule==='mcu_analog'?{applicationNoteUF:[.1,1]}:{applicationNoteMinimumUF:4.7};
      analysis.missingDataSheetValuesUF=[a.exampleUF].flat().filter(u=>!a.installed.some(c=>c.uF===u));
      sources.push(stSpecific,stGuide);
    }
    const items=[...selected].map(ref=>partEvidence(bom.get(ref),ref===f.ref?f.original:undefined)).filter(Boolean);
    const unknown=items.filter(i=>i.code).map(i=>i.ref);
    if(unknown.length&&!sources.includes(chargeCode))sources.push(chargeCode);
    rows.push({ref:f.ref,rule:f.rule,status:f.status,controller:a.controller,net:a.net??null,
      ...review,analysis,paths,items,sources:[...new Set(sources)],approved:false});
  }
  return {version:1,scope:'current pin graph and native BOM',rows,approval:false};
}
