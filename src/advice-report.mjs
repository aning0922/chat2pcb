import path from 'node:path';
import {escape as e,nav,page,table} from './diy-report.mjs';

const why={contact:'信号接触层缺证',budget:'超出整板长度或过孔预算','no-gain':'没有明确的回路收益',assembly:'装配待核项目变化',driver:'驱动回路退步',cost:'总成本未降低',reset:'复位退步',gateOff:'下拉退步',
  gateLocal:'局部驱动退步',ldoIn:'稳压输入退步',ldoOut:'稳压输出退步',margin:'最小间距余量下降',holes:'没有减孔',length:'总线长代价增加',score:'试布评分退步',
  'target-gap':'目标参考地缺口未缩小','return-growth':'回程增大或新增换层',return:'回地证据不足',bypass:'去耦退步',entry:'入口退步',feed:'馈电退步',
  EVIDENCE:'证据不足',FACE:'接触面未确定',REVIEW_ONLY:'需另行确认布局或回路',BRANCH:'分支不唯一'};
const format=n=>Number.isFinite(n)?String(+n.toFixed(4)):'待核';
const reasons=items=>items.map(k=>e(why[k]??(k.startsWith('shadow/')?k.slice(7)+' 参考地退化':k.startsWith('gap/')?k.slice(4)+' 缺口增大':k))).join('、');
function signalPreview(search,rank){
  const targets=rank.rows[0]?.targets??[];
  const t=rank.eligible[0];
  const candidates=rank.rows.map(r=>[r.id||'原版',r.vias,format(r.totalMm),...targets.map(k=>format(r.signals[k].percent)+'%'),
    !r.id?'对照':r.id===t?'首选复验':r.reasons.length?reasons(r.reasons):'备选']);
  return page('参考地联合试布','离线预测',t?'首选第 '+t+' 组。需在隐藏工程重开后核对实际接触层和回地。':'没有达到条件的新组合，保留原版。',
    nav(['独立评价','review.html'],['路径记录','choices.json'],['逐项证据','ranking.json'])+
    '<section><h2>信号投影覆盖率</h2><p>保持全部器件和供电支路。只搜索超过 3 mm 缺口或不足 75% 覆盖率的信号组。百分比之外另查缺口绝对长度，避免仅靠延长线长提高覆盖率。</p>'+
    (targets.length?table(['试算','过孔','全板 mm',...targets.map(e),'处理'].join('|'),candidates):'<p>无可验证的改动。</p>')+
    '<p>搜索 '+search.attempts+' 次。候选间对比实际接入层的组合，全部保留原始焊盘网络。筛查阈值不能代替时序与波形测量。</p></section>');
}
export function adviceReport(task,search,rank){
  if(task.goal==='reference')return signalPreview(search,rank);
  const power=task.goal==='power';
  const hint=task.tasks.find(t=>t.executable&&t.id===task.target);
  const rows=rank.rows.map(t=>{
    const c=search.options[t.id-1]?.summary;
    return [t.id||'原版',power&&c?e(c.net)+' · '+c.replaced.map(e).join('—')+' → '+c.supply.map(e).join('—'):c?.supply?.map(e).join(' → ')??'—',format(t.totalMm),t.vias,
      format(power?t.loops.feed.lengthMm:t.gaps[rank.net]),format(t.marginMil),format(t.loops?.bypass?.lengthMm),
      !t.id?'对照':t.reasons.length?reasons(t.reasons):'可在副本复验'];
  });
  const changed=rank.rows.flatMap(t=>(t.returnCheck?.paths??[]).filter(p=>p.regressed).map(p=>[
    t.id,e(p.start)+' → '+e(p.end),p.layer,format(p.before),format(p.after),format(p.deltaMm),p.extra]));
  return page('局部布线试验','离线预测',rank.eligible.length?
    '有 '+rank.eligible.length+' 组通过预筛选。需要原生重开和制造核对。':'保留原版。没有通过预筛选的替代方案。',
    nav(['独立评价','review.html'],['试验任务','task.json'],['逐项证据','ranking.json'])+
    '<section><h2>定位到焊盘</h2>'+
    table('网络|端点|建议|处理',task.tasks.map(t=>[e(t.hint.net),t.hint.pins.map(e).join(' → '),
      t.hint.tests.map(e).join('<br>'),!t.executable?reasons([t.code]):hint===t?'本次目标':'另选网络试算']))+
    '<p>原板指纹 '+e(task.binding.board.slice(0,16))+'。锁定全部 '+task.poses.length+' 个器件的位置、角度和板面。'+
    (power?'只替换一条未受保护的供电或回地支路，保持原网表，最多实测预筛首选一组。':'只允许调整目标走线和一条不受距离约束保护的供电支路。')+'其它连接与设计规则保持不动。</p></section>'+
    (rows.length?'<section><h2>'+(power?'供电与回地':e(rank.net))+' · 路径试算</h2><p>计算 '+search.attempts+' 次，候选 '+search.options.length+
      ' 组。按建议复验顺序排列的组号为 '+(rank.eligible.join('、')||'无')+'。'+(search.limited?'搜索达到候选上限。':'')+
      '表中缺口按同一双层铺铜模型估计，实际电流分布未测。单条网络缺少返回端时，需从相关器件补查回地才可采用。</p>'+
      table('组号|'+(power?'同网支路变更':'供电支路')+'|全板 mm|过孔|'+(power?'馈电去回':'目标最大缺口')+' mm|余量 mil|去耦去回 mm|处理',rows)+(changed.length?'<h2>回程预警</h2><p>同一模型按端点比较。'+(power?'各回程的长度和计入换层的代价均不得增加超过 0.01，换层每次折算 3 mm。':'回程增量超过 0.01 mm 或增加换层时，跳过原生试验。')+'</p>'+
        table('组号|起止焊盘|起始层|原估计 mm|新估计 mm|增量 mm|换层增量',changed):'')+'</section>':''));
}

export function selectionReport(dir,d,plot=''){
  const rel=f=>path.relative(dir,f).split(path.sep).map(encodeURIComponent).join('/');
  const board=t=>'<a href="'+e(rel(t.board))+'">'+e(t.id?'第 '+t.id+' 组':'原版')+'</a>';
  const group=t=>'trial-'+String(t.id).padStart(2,'0')+'/';
  const intro=d.selected?'按本次实测选择第 '+d.selected+' 组，原版和独立副本均保留。':
    '保留原版。'+(d.reason==='unresolved_return'?'目标回程无法唯一确定。':'没有同时满足保护条件和收益要求的候选。');
  const links=nav(['本次选用的工程',rel(d.board)],['原始工程',rel(d.original.board)],['原生实测依据','decision.json'],
    ['预筛记录','advice.html'],['独立评价','review.html']);
  if(d.original.goal==='reference'&&d.rows.length){
    const a=d.original,b=d.rows[0],side=p=>p.layers.map(l=>'L'+l).join(' + ');
    const rows=a.targets.map(n=>{
      const x=a.signals[n],y=b.signals[n];
      return [e(n),format(x.percent)+'%',format(y.percent)+'%',format(x.gap),format(y.gap),format(x.uncovered),format(y.uncovered),
        format(y.mm-x.mm),y.percent<75||y.gap>3?'待复核':'通过筛查'];
    });
    const pads=a.contacts.map(p=>{
      const q=b.contacts.find(t=>t.pin===p.pin&&t.net===p.net);
      return [e(p.net),e(p.pin),p.kind==='plated'?'镀孔':'贴片',side(p),q?side(q):'待核'];
    });
    const returns=b.returns.map(p=>{
      const o=a.returns.find(t=>t.start===p.start&&t.end===p.end);
      return [e(p.start+' → '+p.end),format(o.mm),format(p.mm),o.transitions,p.transitions];
    });
    return page('参考地与信号接入层','关盘复验',intro,links+
      '<section><h2>实际参考地投影</h2><p>整板 '+format(a.totalMm)+' → '+format(b.totalMm)+' mm，过孔 '+a.vias+' → '+b.vias+
      '。各长度单位均为 mm。'+(b.reasons.length?'保留原因　'+reasons(b.reasons):'全部保护条件通过。')+'</p>'+
      table('信号|原覆盖|新覆盖|原最大缺口|新最大缺口|原未覆盖总长|新未覆盖总长|线长变化|候选',rows)+
      '<p>采用同一板框、位姿与规则。这里统计对面已连地铜的投影，最大缺口按单一直线段测量。3 mm 和 75% 是软件筛查阈值，时序、波形和电磁兼容仍需实物验证。</p></section>'+plot+
      '<section><h2>实际接入铜层</h2><p>通孔同时核对镀孔、两面孔环和各层接入的铜线。孔环未连接走线的一面不计。</p>'+
      table('信号|焊盘|类型|原版|副本',pads)+'</section><section><h2>回程和复验</h2>'+
      table('地铜端点|原版 mm|副本 mm|原换层|新换层',returns)+
      nav(['副本',group(b)+'result.html'],['保护支路',group(b)+'tested.json'],['制造与钻孔',group(b)+'manufacturing-layers.json'])+'</section>');
  }
  const rows=[d.original,...d.rows];
  return page('局部重布与选案',d.rows.length?'关盘实测':'保留原版',intro,links+plot+(d.rows.length?
    '<section><h2>'+e(d.net)+' · 从驱动端到回地</h2><p>'+e([...d.loop.drive,...d.loop.local,...d.loop.returns[0]].join(' → '))+
    '。表中驱动去回为正向铜线和地铜上可行回程的投影总长，不含封装内部。不能用来推断实际电流分布。</p>'+
    table('工程|总线长 mm|全板过孔|目标线 mm|目标换层|驱动去回 mm|最大缺口 mm|全板投影|结果',rows.map(t=>[
      board(t),format(t.totalMm),t.vias,format(t.targetMm),t.targetVias,format(t.driveMm),format(t.gaps[t.net]),
      format(t.coverage)+'%',t.id===d.selected?'选用':!t.id?'对照':t.reasons.length?reasons(t.reasons):'通过，代价较高']))+
    '</section><section><h2>保护回路与实测代价</h2>'+
    table('版本|入口|主控去耦|馈电|供电分配|栅极局部|代价',rows.map(t=>[t.id||'原版',
      ...['entry','bypass','feed','distribution','gateLocal'].map(k=>format(t.loops[k].lengthMm)+' / '+t.loops[k].vias),format(t.cost)]))+
    '<p>每项显示线长 mm 和过孔数。先检查去耦、入口、馈电、局部驱动、回地、间距和各网参考缺口。'+
    (d.original.goal==='power'?'供电方案计入整板线长、每孔 6、全部地铜回程、供电分配、馈电、十倍去耦和入口成本。各回程分别保护，整板允许增加最多 2 个过孔和 5% 线长。':'通过后按整板线长加每孔 6、驱动去回、供电分配、馈电、十倍主控去耦和入口成本排序。')+'回路每次换层加 3，代价仅用于本轮比较。</p>'+
    d.rows.map(t=>'<details><summary>第 '+t.id+' 组 · '+e(t.sha256.slice(0,16))+'</summary>'+
      nav(['原生验收',group(t)+'result.html'],['回路与接口',group(t)+'quality.html'],['孔与铜层',group(t)+'manufacturing-layers.json'],
        ['保护证据',group(t)+'tested.json'])+
      table('返回起点|终点|投影 mm|换层',t.returns.map(p=>[e(p.start),e(p.end),format(p.mm),p.transitions]))+'</details>').join('')+
    '</section>':'' )+'<p>本次选择不会覆盖已有交付或改变默认设计。安装方向、机壳、供电余量与通电性能仍待核对。</p>');
}

export function circuitReport(dir,d,plot){
  const link=path.relative(dir,d.board).split(path.sep).map(encodeURIComponent).join('/');
  const a=d.original,b=d.rows[0];
  const p=items=>items.map(t=>[t.id?'第 '+t.id+' 组':'原版',format(t.loops.feed.lengthMm),t.loops.feed.vias,
    format(t.loops.bypass.lengthMm),format(t.totalMm),t.vias,format(t.cost)]);
  const paths=a.returns.map(x=>{
    const y=b.returns.find(p=>p.start===x.start&&p.end===x.end);
    return [e(x.start+' → '+x.end),format(x.mm),format(y.mm),format(y.mm-x.mm),x.transitions,y.transitions];
  });
  return page('供电与回地比较',d.selected?'选用第 '+b.id+' 组':'保留原版',
    '按相同板框、位姿和规则比较。绿色路径根据最终地铜和钻孔复算，不代表实际电流分布。',
    nav(['选用工程',link],['试算','advice.html'],['选案与复验','comparison.html'],['原始数据','decision.json'])+
    '<section><h2>供电比较</h2>'+table('版本|馈电去回 mm|馈电换层|去耦 mm|整板 mm|过孔|代价',p([a,b]))+
    '<p>馈电去回按供电与回地走线计。下方另查铺铜后的可行回程，两者可能不同。'+
    (d.selected?'保护项全部通过。':'保留原因　'+reasons(b.reasons))+'</p></section>'+plot+
    '<section><h2>逐条复核地铜回程</h2>'+table('起止焊盘|原版 mm|候选 mm|增量 mm|原换层|新换层',paths)+
    '<p>比较时整板每孔计 6，每条回程的换层每次计 3。所有回程分别检查，任何一条的长度或含换层代价增量超过 0.01 即保留原版。装配与实物性能待核。</p></section>');
}
