import {busProfile} from './bus-paths.mjs';
import {VERSION} from './version.mjs';

export const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const table=(names,rows)=>'<div class="scroll"><table><thead><tr>'+names.split('|').map(n=>'<th>'+n+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
export const nav=(...links)=>'<nav>'+links.map(([title,file])=>'<a href="'+escape(file)+'">'+escape(title)+'</a>').join('')+'</nav>';
const edge={left:'左侧',right:'右侧',top:'上侧',bottom:'下侧'};
const types={divider:'模拟量分压',ntc:'外接 NTC 采集',lowpass:'低通滤波'};
const fixed=n=>Number(n.toFixed(4));
const hz=value=>Number(value.toPrecision(5));
export const page=(name,status,intro,body)=>`<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)} · DIY 小板</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f3f6f5;font:16px/1.64 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#15363c}header{background:#0d353e;color:white}main,.wrap{max-width:1050px;margin:auto;padding:22px}header .wrap{padding-block:34px}h1,h2,h3,p{margin:0 0 .6em}h1{font-size:clamp(24px,4vw,39px)}h2{font-size:21px}small,header p{color:#b9dfd7}section{background:white;padding:22px;border:1px solid #d3e3e0;border-radius:12px;margin-bottom:18px;overflow-wrap:anywhere}a{color:#006756}nav{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}nav a,button{font:inherit;font-size:14px;font-weight:600;padding:6px 11px;border-radius:7px;text-decoration:none;background:#e6f3ef;border:1px solid #c8ded7;color:#0e5b50}nav a:hover{background:#bfe9e0}.scroll{overflow:auto;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:14px;text-align:left;font-variant-numeric:tabular-nums}th,td{padding:8px;border-bottom:1px solid #e4ebea;white-space:nowrap}th{background:#eff6f4;color:#456561}img{display:block;width:100%;max-height:70vh;object-fit:contain;margin:10px 0}summary{cursor:pointer}footer,.muted{font-size:14px;color:#546569}.note{background:#fff6e8;padding:12px;color:#85430e;border-radius:7px}.stat{font-weight:600;color:#09745d}.dual{display:grid;grid-template-columns:1fr 1fr;gap:12px}code{overflow-wrap:anywhere}@media(max-width:640px){main,.wrap{padding:12px}body{font-size:15px}section{padding:13px}.dual{grid-template-columns:1fr}}</style></head>
<body><header><div class="wrap"><small>DIY 小板助手　/　${VERSION}　/　${escape(status)}</small><h1>${escape(name)}</h1><p>${escape(intro)}</p></div></header>
<main>${body}<footer>本地设计副本 · 量产、采购与实物性能均未批准</footer></main></body></html>`;

export function planSummary(plan){
  const {spec:{name,circuit:q,board:b},metrics:m,parts,options}=plan;
  if(q.kind==='busBoard')return name+' · '+plan.mcu+' · '+(m.ldo?'5 V 经 MCP1700 降到 3.3 V':'外部稳压 3.3 V')+
    ' · 负载预算 '+m.totalMA+' mA。'+(m.pull?'I²C '+(m.pull.external?'外部':'板上')+'上拉 '+m.pull.ohm+' Ω。':'')+
    (m.spiHz?'SPI '+m.spiHz+' Hz。':'')+'仅限 3.3 V 逻辑。';
  if(q.kind==='coffeeAux')return name+' · ATtiny402 · 外部稳压 5 V · '+b.widthMM+' × '+b.heightMM+' mm。'+
    '探头功耗上界 '+fixed(m.probePowerMaxMW)+' mW，滤波稳定估计 '+fixed(m.settleMs)+' ms，指示灯口短接限流 '+fixed(m.ledShortMA)+
    ' mA。UART '+q.baud+' bps，仅限同电平设备。'+parts.filter(p=>p.label).map(p=>p.ref+' '+p.label).join('，')+'。固件、采样条件和实物另验。';
  const result=q.kind==='ntc'?'标称输出随温度从 '+fixed(m.samples[0].nominalV)+' 降至 '+fixed(m.samples.at(-1).nominalV)+' V，探头功耗上界 '+fixed(m.probePowerMaxMW)+' mW':
    q.kind==='divider'?'分压比 '+m.gain.map(fixed).join(' ～ ')+'，最高输出 '+fixed(m.outputMaxV)+' V':
    '极点范围 '+m.poleHz.map(hz).join(' ～ ')+' Hz，最低直流增益 '+fixed(m.gain[0]);
  return [name+' · '+b.widthMM+' × '+b.heightMM+' mm 双层板',result,parts.filter(p=>p.label)
    .map(p=>p.ref+' '+p.label).join('，'),options.tested+' 组中有 '+options.feasible+' 组满足模型条件',
    '仅供低压信号试算，未计入偏压降容、温漂、瞬态与 ADC 采样效应'].join('。')+'。';
}
const reasons={SETTLING:'滤波稳定过慢',INDICATOR_CURRENT:'灯口限流不满足',RATIO_TOLERANCE:'分压偏差过大',OUTPUT_LIMIT:'超过输出上限',LOAD_LOSS:'负载造成增益不足',
  CUTOFF_TOLERANCE:'截止频率偏差过大',PROBE_DISSIPATION:'探头功耗过高',RESISTOR_POWER:'电阻功耗过高',
  UNRESOLVED_SPAN:'温度两端的输出范围重叠'};
export function noSelection({tried,rejected}){
  return '已比较 '+tried+' 组，'+Object.entries(rejected).map(([k,n])=>n+' 组'+(reasons[k]??k)).join('，')+
    '。一组可能有多项原因。请核对工况或扩充料件，未放宽限值。';
}

function auxiliaryReport(plan){
  const q=plan.spec.circuit,m=plan.metrics;
  const pins=ref=>{const p=plan.parts.find(x=>x.ref===ref);
    return Array.from({length:p.pins},(_,i)=>String(i+1)+' '+Object.keys(plan.nodes).find(n=>plan.nodes[n].includes(ref+'.'+(i+1)))).join(' · ');};
  const jobs={J1:'外部稳压供电',J2:'同电平串口，TX 接对端 RX',J3:'无源 NTC 探头',J4:'外部状态灯，1 正 2 负',J5:'常开干接点，闭合为低',J6:'UPDI，1 只作电压参考'};
  const u=plan.parts.find(x=>x.ref==='U1');
  return '<section><h2>主控和接线</h2><p>U1 为 ATtiny402。J1 提供 '+m.supplyV.join(' ～ ')+' V。未配置稳压、反接保护或隔离。C1 为芯片近端 100 nF 去耦，C2 为入口 1 µF。整板只允许一路供电。</p>'+
    table('端口|板边|按脚号接线|用途',plan.constraints.ports.map(p=>[p.key,edge[p.edge],pins(p.key),jobs[p.key]]))+
    table('U1 脚号|端口|网络|功能',u.functions.map((pin,i)=>[i+1,pin,u.signals[i],
      ['电源','USART0 发送','USART0 接收','驱动控制','按键输入','UPDI 编程','ADC0 通道 3','回地'][i]]))+
    '<p>串口按内部时钟配置到 10 MHz、正常异步 16 倍采样估算。目标 '+q.baud+' bps，BAUD 寄存器 '+m.baudReg+
    '，分频误差 '+fixed(m.baudErrorPct)+'%。仅接 5 V 逻辑串口。需单独编写、下载和调试固件，保留 UPDI，核对振荡器实测频率。</p></section>'+
    '<section><h2>探头与采集</h2><p>按 25 °C 时 '+q.r25Ohm+' Ω、B 值 '+q.betaK+' K 估算。ADC 参考选 VDD，外接探头不计入 BOM。</p>'+
    table('温度 °C|阻值 Ω|标称 V|模型范围 V|理想 10 位码',m.samples.map(x=>[x.tempC,fixed(x.ohm),fixed(x.nominalV),x.limitsV.map(fixed).join(' ～ '),x.code]))+
    '<p>探头功耗上界 '+fixed(m.probePowerMaxMW)+' mW，限值 '+q.maxProbeMW+' mW。开路时源电阻上界 '+fixed(m.adcSourceMaxOhm)+
    ' Ω，外部 RC 满幅阶跃稳定到半个最低有效位估计 '+fixed(m.settleMs)+' ms，目标上限 '+q.settleMs+' ms。比较 '+plan.options.tested+
    ' 种组合，满足模型的有 '+plan.options.feasible+' 种。需核对探头曲线、开短路、输入漏电、采样保持时间、偏压降容和校准。</p></section>'+
    '<section><h2>低侧驱动</h2><p>Q1 栅极由 R3 串联、R4 下拉。R5 限流，灯口短接电流上界 '+fixed(m.ledShortMA)+' mA，目标 '+q.ledShortLimitMA+
    ' mA。R5 最大估算功耗 '+fixed(m.indicatorResistorMaxMW)+' mW。按手册 5 V 工况高电平 4 V 估算栅压 '+fixed(m.gateAtNominalVohV)+
    ' V，栅极瞬时电流预算 '+fixed(m.gatePeakBudgetMA)+' mA。需实测供电偏差、栅压、指示灯压降与亮度。</p>'+
    '<p class="note">只适用于低速状态指示灯。禁止接风扇、电机、线圈、加热器或市电。未验证整机保护、固件和温控性能。</p>'+
    nav(...plan.references)+'</section>';
}
export function electricalReport(plan){
  const q=plan.spec.circuit,m=plan.metrics;
  if(q.kind==='busBoard')return busReport(plan);
  if(q.kind==='coffeeAux')return auxiliaryReport(plan);
  let body='';
  if(q.kind==='ntc'){
    body='<p>外接探头接 J3，J1 提供 '+q.referenceV+' V 参考电压，J2 接高阻 ADC。探头按 25 °C 时 '+q.r25Ohm+' Ω、B 值 '+q.betaK+' K 计算，未计入板上物料。</p>'+
      table('温度 °C|探头 Ω|标称输出 V|负载与电阻容差范围 V',m.samples.map(v=>[v.tempC,fixed(v.ohm),fixed(v.nominalV),v.limitsV.map(fixed).join(' ～ ')]))+
      '<p>理想恒压下探头功耗上界 '+fixed(m.probePowerMaxMW)+' mW，给定限值 '+q.maxProbeMW+' mW。ADC 输入电阻下限 '+q.loadOhmMin+' Ω。探头开短路时按 0 至 '+q.referenceV+' V 校核 ADC 量程。另核探头阻温表、B 值误差、激励误差、引线、自热与标定。</p>';
  }else{
    body='<p>输入 0 ～ '+q.maxInputV+' V，源电阻上限 '+q.sourceOhmMax+' Ω，负载电阻下限 '+q.loadOhmMin+
      ' Ω。直流增益范围 '+m.gain.map(fixed).join(' ～ ')+'，预测最高输出 '+fixed(m.outputMaxV)+' V。</p>'+
      (q.kind==='divider'?'<p>目标分压比 '+q.targetRatio+'，要求输出不超过 '+q.maxOutputV+' V。':'<p>目标截止频率 '+q.targetHz+' Hz，标称空载 '+hz(m.noLoadHz)+' Hz。')+
      '最坏相对偏差 '+fixed(m.worstErrorPct)+'%，允许 '+q.maxErrorPct+'%。</p>';
  }
  return '<section><h2>'+types[q.kind]+' · 参数依据</h2>'+body+
    '<p class="stat">一阶极点估计 '+m.poleHz.map(hz).join(' ～ ')+' Hz</p><p>比较 '+plan.options.tested+' 组阻容，'+plan.options.feasible+' 组满足给定条件。'+
    '使用 1% 电阻与 10% 电容的标称容差，信号源和负载按纯电阻处理。</p>'+
    '<p class="note">未包含电容偏压降容、温漂、瞬态、ADC 采样保持或保护电路。只用于低压信号验证，需按实际器件复核。</p></section>';
}
export function sourceReport(plan,source,schematic){
  const board=plan.spec.board;
  const overview=board.widthMM+' × '+board.heightMM+' mm · 双层 · '+source.parts+' 个器件 · '+source.pins+' 项引脚 · '+source.nets+' 个网络';
  const parts=plan.parts.map(x=>[x.ref,escape(x.label??x.role),x.package,x.manufacturerPart,
    '<a href="'+escape(x.url)+'">'+x.supplierId+'</a>']);
  const ports=plan.constraints.ports.map(p=>p.key+' 在'+edge[p.edge]).join('，');
  return page(plan.spec.name,'原理图与同步复验通过',overview,'<section><h2>原理图及接口</h2><p>'+ports+
    (plan.spec.circuit.kind==='busBoard'?'。请按下方端子脚号接线。板面实际插接另核。</p>':plan.spec.circuit.kind==='coffeeAux'?'。见下方各端口接法，J4 的 2 脚接开关漏极。</p>':
      '。双针排针第 1 脚接信号或电源，第 2 脚接地。排针朝向与实际插接另核。</p>')+
    (schematic?.status==='ok'?'<a href="schematic.png"><img alt="嘉立创导出的原理图" src="schematic.png"></a>':'<p>原理图可在工程副本内查看。</p>')+
    table('网络|已核对的引脚',Object.entries(plan.nodes).map(([k,pins])=>[k,pins.join(' · ')]))+
    '<p class="muted">此阶段的 PCB 已同步，尚未布线。工程摘要 '+source.sha256+'</p>'+
    nav(['同步工程','source/work.eprj2'],['复验回执','source.json'],['计算与选料','plan.json'])+'</section>'+
    electricalReport(plan)+'<section><h2>实际器件库核对</h2>'+table('位号|数值或接口|封装|型号|订货号',parts)+
    '<p class="muted">目录链接供核对规格。库存与价格会变化，不自动下单。</p></section>');
}

export function functionTable(plan,v){
  if(!v.functional)return '';
  const names=plan.mcu?busProfile(plan).labels:{bypass:'芯片去耦去回',entry:'入口电容去回',feed:'入口到去耦去回',sensor:'测温支路与回地',
    adc:'滤波电容到 ADC',adcGround:'滤波电容回参考地',gate:'栅极电阻到栅极',gateOff:'栅极下拉与源极',
    driver:'灯口负端及驱动回地',serial:'串口收发两线',program:'UPDI 数据'};
  const winner=v.trials.find(t=>t.selected),a=winner.adjustment;
  const origin=a&&v.trials.find(t=>t.fingerprint===a.origin);
  const comparable=origin?.status==='pass'&&origin.module?.paths;
  const cell=r=>r?fixed(r.lengthMm)+' / '+r.vias:'—';
  const rows=Object.entries(names).map(([k,label])=>[label,cell(comparable?.[k]),
    cell(v.retry?.module.paths[k]??winner.module?.paths[k]),cell(v.functional[k])]);
  return '<section><h2>主控周边的实际回路</h2><p>'+
    (comparable?'根据试布向 '+escape(a.port)+' 移动主控与周边，重算接口位置，再做全网试布。':
      origin?'初始布局未通过受约束试布。沿测量所得的 '+escape(a.port)+' 方向调整后复验。调整前一栏留空。':
      '保留优选试布的主控位置与朝向。')+
    '每格为显式线长 mm / 过孔换层次数。按功能累加，可能重复经过同一段铜线。地铜覆盖另列。</p>'+
    table('检查项|调整前|选用试布|重开实铜',rows)+
    '<p class="muted">先比较去耦及局部敏感支路换层，再综合全板实线、过孔和预估地铜通路。排序权重是布局偏好，接口时序与噪声仍待实测。</p></section>';
}

export function designReport(plan,v){
  const dir=v.moved.length?'fabrication/':'route/joint/manufacturing/';
  const img=(caption,name)=>'<a href="'+dir+name+'"><img src="'+dir+name+'" alt="'+escape(caption)+'"></a>';
  const nc=v.films.nc,board=plan.spec.board,ground=v.reference?.actual;
  const lengths=v.trials.map((t,i)=>[i+1,escape(({modules:'功能组联动',area:'按面积分区',local:'局部联合摆放',original:'原始位置',
    satellites:'围绕核心放置',spread:'分散摆放'})[t.source]??t.source)+(t.module?' '+t.module.angle+'°':'')+(t.adjustment?' → '+escape(t.adjustment.port):''),t.lengthMm??'—',t.vias??'—',
    t.selected?'已采用':t.status==='pass'?'试布通过':escape(t.code??'未通过')]);
  const causes=[...new Set(v.issues.map(x=>x.reason??x.code))];
  const mm=n=>Number(n.toFixed(3));
  const moves=v.moved.length?'为避开开窗、相邻标注或板边，移动了 '+v.moved.join('、')+' 的位号。':'原有位号通过复核。';
  const faces=['Gerber_TopLayer.GTL','Gerber_BottomLayer.GBL','Gerber_TopSilkscreenLayer.GTO'];
  return page(plan.spec.name,'软件复验通过',board.widthMM+' × '+board.heightMM+' mm · 双层 · '+v.poses.length+' 件 · '+v.pins+' 脚',
    '<section><h2>从这里查看设计</h2><p class="stat">未连 '+v.remaining+'　严格 DRC 错误 '+v.strictErrors+
    '　实线 '+mm(v.lengthMm)+' mm　换层孔 '+v.vias+'</p>'+
    nav(['最终工程','delivery/trial.eprj2'],['原理图与料号','source.html'],['物料表',dir+'bom.csv'],
      ['贴装坐标',dir+'placements.csv'],['Gerber 与 NC',dir+'fabrication.zip'])+
    img('嘉立创重开后的实际板图','pcb-native.png')+
    '<p>'+moves+'复查两面丝印，开窗重叠与板外面积均为 0。工程已保存关闭，单独打开交付文件复验，图层及 NC 均与最终导出匹配。</p>'+
    '<p class="note">试制前请核对器件极性与实际贴装方向、探头或信号源条件、采样精度和插接空间。尚未授权生产。</p></section>'+
    electricalReport(plan)+
    '<section><h2>为什么选择这个布局</h2><p>按板框、接口方向和实际焊盘试布。完整连通和关键回路优先，其次减少过孔和走线长度。试布列为预计值，页首是写入后重开的实测值。</p>'+
    table('方案|布局方式|试布长度 mm|换层孔|结果',lengths)+nav(['同板框候选对照','route/placement.html'])+
    '<details><summary>核对位号、角度和板面</summary><p>坐标以板框左上角为原点，向下为负，板边间距按元件包围盒估算。</p>'+
    table('位号|X mm|Y mm|角度|板面|板边|间距 mm',v.poses.map(c=>[c.ref,mm(c.x),mm(c.y),c.angle+'°',c.layer===1?'顶面':'底面',edge[c.edge]??'—',c.edge?mm(c.gap):'—']))+'</details></section>'+
    functionTable(plan,v)+groundTable(v)+'<section><h2>信号与回地</h2><p>逐支路核对重开后的显式走线，长度只计算铜线中心线。共享段可能出现在多行，铺铜中的电流分布未计入。</p>'+
    table('用途|网络|起点|终点|长度 mm|过孔|通孔焊盘换层',v.paths.map(x=>[x.role,x.net,x.from,x.to,mm(x.lengthMm),x.vias,x.throughPads]))+
    '<p>上下两面均为 GND 铺铜。'+(ground?'信号在相邻层可对到地铜的长度占 '+ground.coveredPercent+
      '%，未覆盖 '+mm(ground.uncoveredMM)+' mm，最长单段缺口 '+mm(ground.maxSegmentGapMM)+' mm。':'')+
    '覆盖率只描述几何关系，不能证明阻抗或抗干扰性能。</p></section>'+
    '<section><h2>制造文件复核</h2><p>独立解析实际铜层、焊盘及钻孔，发现 '+v.opens+' 处开路、'+v.shorts+' 处短路、'+v.unresolved+
    ' 处未判定。共 '+nc.unique+' 个孔，含 '+nc.plated+' 个金属化孔和 '+nc.nonPlated+' 个非金属化孔。过孔分表属于金属化孔的子集。</p>'+
    table('重开前后图层|几何差异 mm²',Object.entries(v.films.differenceMM2).map(([k,n])=>[escape(k),n]))+
    '<details><summary>查看两面铜层与顶面丝印</summary>'+faces.map(k=>'<h3>'+k+'</h3>'+img(k,'previews/'+k+'.svg')).join('')+'</details>'+
    nav(['贴装方向',dir+'assembly-orientation.svg'],['制造复核',dir+'checks.json'],['全部复验证据','verification.json'])+
    '<h3>还需核实</h3><ul>'+causes.map(t=>'<li>'+escape(t)+'</li>').join('')+'</ul>'+
    '<p class="muted">交付工程 SHA-256　'+v.sha256+'</p></section>');
}

function moduleReport(q,m){
  if(!q.modules)return '';
  const {sensorAddress,display,key,uart,indicator}=q.modules;
  const hex=n=>'0x'+n.toString(16).toUpperCase().padStart(2,'0');
  const a=m.moduleBudget;
  return '<h3>已选功能与接线</h3><ul>'+
    (sensorAddress?'<li>J3 传感器，7 位 I²C 地址 '+hex(sensorAddress)+'。</li>':'')+
    (display?'<li>J4 显示模块，'+(display.bus==='i2c'?'7 位 I²C 地址 '+hex(display.address)+'。若共用总线，总电容与上拉按整段计算。':
      'SPI，D/C 独立控制，低有效片选。屏幕自带复位电路，无读回时 MISO 不接外设。')+'</li>':'')+
    (uart?'<li>J2 逻辑电平串口，TX 接对端 RX，RX 接对端 TX。</li>':'')+
    (key?'<li>J5 接常开干接点，闭合接地。R4 上拉，按下电流上界 '+fixed(a.keyMA)+' mA，固件负责消抖。</li>':'')+
    (indicator?'<li>J7 接外部状态灯，1 脚正极、2 脚接低侧漏极。R7 限流，短接上界 '+fixed(a.indicatorMA)+
      ' mA。Q1 用 R5 串联驱动、R6 下拉。核实栅压、亮度和温升，仅用于低速指示。</li>':'')+
    '</ul><p>负载估算另计按键、指示灯和栅极瞬态共 '+fixed(a.localMA)+' mA。外设和线束另备。空闲引脚以端口原名引出，须在固件中设为合适电平。按实际模块确认地址、极性与插接方向。</p>';
}

function busReport(plan){
  const {mcu,metrics:m,spec:{circuit:q},parts}=plan;
  const net=pin=>Object.keys(plan.nodes).find(n=>plan.nodes[n].includes(pin));
  const core=parts.find(p=>p.ref==='U1');
  return '<section><h2>主控和外设接口</h2><p>'+escape(planSummary(plan))+'</p>'+
    table('排针|用途|按脚号顺序',parts.filter(p=>p.kind==='header').map(p=>[p.ref,p.role,
      Array.from({length:p.pins},(_,i)=>(i+1)+' '+net(p.ref+'.'+(i+1))).join(' · ')]))+
    (m.memory?'<p>本型号 Flash '+m.memory.flashKB+' KB，SRAM '+m.memory.sramBytes+' 字节。程序空间需求 '+m.memory.requiredFlashKB+
      ' KB。'+(m.memory.requiredSramBytes?'SRAM 需求 '+m.memory.requiredSramBytes+' 字节。':'未指定 SRAM 需求。')+
      '请用编译结果、缓冲区、栈与中断峰值复核。目标时钟 '+m.clockHz/1e6+' MHz，固件须正确设置分频。</p>':'')+
    (m.debugPort==='SWIO'?'<p>保留 PD1 单线下载和 PD7 外部复位，保持 HSI 开启。J6 的 1 脚只作 3.3 V 电平参考，2 脚 SWIO，3 脚地，4 脚 NRST。禁止用下载器反向供电。C4 为 100 nF，采用内部弱上拉，按复位拉低预留 '+fixed(m.resetMA)+' mA。核对复位选项、线缆与下载器引脚后实测。</p>':'')+
    moduleReport(q,m)+
    '<details><summary>'+mcu+' 实际引脚分配</summary>'+
    table('脚号|端口|网络',core.functions.map((x,i)=>[i+1,x,core.signals[i]]))+'</details>'+
    '<p>VDD 为 3.3 V。J6 只向下载器提供电平参考。串口收发交叉，外设须共地，不可向板上反灌电源。普通 IO 不带输入保护。</p>'+
    (m.pull?'<p>I²C 目标 '+q.i2c.kHz+' kHz，每线 '+q.i2c.capPF+' pF。按 '+(m.pull.external?'外设等效上拉 ±5%':'本板上拉 ±1%，外设无额外上拉')+
      ' 计算。上升时间 '+fixed(m.pull.riseNS)+' ns，限值 '+m.pull.riseLimitNS+' ns。低电平灌电流需求 '+fixed(m.pull.sinkMA)+' mA。请核对每个对端的能力和线束实测。</p>':'')+
    (q.spi&&m.debugPort==='SWIO'?'<p>SPI 按 24 MHz 外设时钟、'+m.spiDivider+' 分频。使用默认 SCK、MOSI、MISO。PC1 复用 SDA 和 NSS，必须开启软件 NSS 管理并保持内部 NSS 高。用 PC3 作低有效 GPIO 片选，R3 上拉，PC4 控制 D/C。复核实测时钟和外设上限。</p>':
      q.spi?'<p>SPI 主机按 10 MHz 外设时钟、'+m.spiDivider+' 分频，使用默认引脚。R3 上拉低有效片选，固件须配置 GPIO 片选和主机 SS 检测，保留 UPDI。核对外设模式和时序。</p>':'')+
    '</section><section><h2>供电预算</h2><p>输入 '+m.input.join(' ～ ')+' V。外设合计 '+q.loadMA+' mA，另预留 15 mA 给主控及本地 IO，并计入上拉。整板设计上限 100 mA。</p>'+
    (m.ldo?'<p>MCP1700 估算功耗 '+fixed(m.dissipationMW)+' mW，环境 '+q.ambientC+' °C，按假设的 400 °C/W 估算结温 '+fixed(m.junctionC)+' °C。设计目标低于或等于 105 °C。需按实板散热重新测量。</p>'+
      '<p class="note">C2、C3 标称 4.7 µF，核对直流偏压与温度下有效容量、等效串联电阻和瞬态响应。C3 有效容量须至少 1 µF。仅提供单路低压输入，无反接或隔离保护。</p>':
      '<p>使用外部稳压 3.3 V ±5%，无板上变换。复核输入纹波及去耦。</p>')+
    '<p>本次只核查板上电路。未生成固件，未验证通信、外置模块与实物。</p>'+nav(...plan.references)+'</section>';
}

function groundTable(v){
  const selected=v.trials.find(x=>x.selected),estimate=v.retry?.module.ground??selected?.module?.ground;
  if(!estimate||!v.reference?.returnPaths?.length)return '';
  const control=v.trials.filter(x=>x.status==='pass'&&x.module?.routeScore!=null)
    .sort((a,b)=>a.module.penalty-b.module.penalty||a.module.routeScore-b.module.routeScore)[0];
  const rows=v.reference.returnPaths.map(({start,end,path})=>{
    const trial=estimate.paths.find(p=>p.start===start&&p.end===end);
    return [escape(start+' → '+end),trial?.proven?fixed(trial.projectedMm):'未找到',
      fixed(path.projectedMm),trial?.proven?fixed(path.projectedMm-trial.projectedMm):'—',
      path.startLayer===1?'顶面':'底面',path.transitions];
  });
  return '<section><h2>地铜通路的预测和复验</h2><p>'+
    (control===selected?'在同一批候选中，加入地铜评分后仍保留原首选。':'加入地铜评分后，同一批候选的首选发生了变化。')+
    '逐行对比接地端到主控地脚的路径。预估按板框和规则生成填充，复验取自关窗后重开的 Gerber 和钻孔。</p>'+
    (v.retry?'<p>原生坐标重读后，按同一套间距规则更换布线搜索步长，采用 '+v.retry.stepMil+' mil。下表预测值来自重试。</p>'+
      table('步长 mil|预检|过孔|综合评分',v.retry.attempts.map(t=>[t.step,t.excluded?'排除 · '+escape(t.excluded):
        t.step===v.retry.stepMil?'采用':t.module?'可行':'未通过',t.vias??'—',t.module?.score??'—'])):'')+
    table('端点|预测 mm|重开 mm|差值 mm|起始面|换层',rows)+
    (estimate.i2cGaps?table('I²C|预测最长缺口 mm|重开 mm|地铜覆盖 %',Object.entries(estimate.i2cGaps).map(([net,maximum])=>{
      const actual=v.reference.actual.byNet[net];
      return [escape(net),fixed(maximum),actual?fixed(actual.maxSegmentGapMM):'待核',actual?.coveredPercent??'待核'];
    })):'' )+
    (estimate.spiGaps?'<h3>SPI 参考地最长缺口</h3><p>按投影到另一层时连续缺少接地铜的最长单段比较。时钟和数据线分别计入排序。</p>'+
      table('网络|预测 mm|制造图 mm|地铜覆盖 %',Object.entries(estimate.spiGaps).map(([net,maximum])=>{
        const measured=v.reference.actual.byNet[net];
        return [escape(net),fixed(maximum),measured?fixed(measured.maxSegmentGapMM):'待核',measured?.coveredPercent??'待核'];
      })):'' )+
    (v.reference.actual.byNet?.SWIO?'<h3>下载和复位参考地</h3>'+
      table('网络|预测 mm|制造图 mm|地铜覆盖 %|建议',['SWIO','NRST'].map(net=>{
        const r=v.reference.actual.byNet[net],gap=estimate.gaps?.[net];
        return [net,Number.isFinite(gap)?fixed(gap):'待核',r?fixed(r.maxSegmentGapMM):'待核',r?.coveredPercent??'待核',
          !r||r.maxSegmentGapMM>3||r.coveredPercent<75?'复查换层和跨槽':'实接验证'];
      })):'' )+
    '<p>预估相邻层地铜最长缺口 '+fixed(estimate.gapMM)+' mm，制造图复核 '+fixed(v.reference.actual.maxSegmentGapMM)+
    ' mm。间距、热焊盘、填充方式和网格寻路都会影响差值。</p>'+
    '<p class="muted">表中给出一条几何可行的路径。通孔从焊盘铜环出发，为比较端点加上至孔中心的距离。换层要求孔壁两侧实际接铜，长度不含板厚。详见验证文件中 reference.returnPaths 的分层坐标，单位 mil。实际阻抗和电流分布尚未测量。</p></section>';
}
