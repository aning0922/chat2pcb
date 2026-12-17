import {escape as e,nav,page,table} from './diy-report.mjs';

const choices={original:'保留原版',candidate:'选择候选',single:'仅有基准'};
const votes={reject:'拒绝候选',review:'建议复核',prefer:'倾向候选',keep:'保留原版',abstain:'证据不足，暂不给建议'};
const reasons={worse:'候选有退步',ports:'固定接口发生变化',tie:'几何差异在数值容差内',
  tradeoff:'局部和全板指标有得有失',dominates:'比较项有改善且无退步',no_candidate:'只有一个版本',
  duplicate:'同一份工程或制造包',incomplete_evidence:'缺失或隔离的测量项',
  repeated_or_unmatched_transition:'存在同孔往返或无法匹配的换层'};
const fields={forward:'去程',return:'回地',shadow:'局部参考地投影',total:'全板线长',vias:'布线过孔',changes:'换层',distinct:'独立孔'};
const guard={debug:'下载接口支路或回地退步','power-chain':'供电去回未改善','via-count':'过孔未减少',
  'board-budget':'整板线长或过孔超预算',overall:'综合代价未降低',target:'目标支路未改善'};
const gateReasons=rs=>rs?.length?rs.map(r=>tr(guard,r)).join('、'):'无';
const gates={isolate:'优先查证',manual:'可人工复审',incomplete:'证据不全',unassessable:'无法评价'};
const tr=(map,k)=>e(map[k]??k??'无记录');
const why=c=>c.why.map(s=>tr(reasons,s)).join('、');
const num=x=>Number.isFinite(x)?String(+x.toFixed(5)):'未知';
const percent=x=>Number.isFinite(x)?num(x*100)+'%':'未知';
const join=xs=>xs.map(e).join('、')||'—';
const coords=xy=>[num(xy[0]),num(-xy[1])].join(',');
const pin=p=>p.ref+'.'+p.pin;
const name=i=>i?'候选':'基准';

function plot(versions){
  const points=versions.flatMap(w=>[...w.anchors.map(p=>p.xy),...w.traces.flatMap(t=>t.path),...w.tracks.flatMap(t=>t[1])]);
  if(!points.length)return '';
  const x=points.map(p=>p[0]),y=points.map(p=>-p[1]);
  const minX=Math.min(...x),minY=Math.min(...y);
  const step=Math.max(Math.max(...x)-minX,Math.max(...y)-minY,3)/16;
  const box=[minX-step,minY-step,Math.max(...x)-minX+2*step,Math.max(...y)-minY+2*step].map(num).join(' ');
  const line=(ps,l,c)=>'<polyline points="'+ps.map(coords).join(' ')+'" fill="none" stroke="'+c+
    '" stroke-width="'+num(step*.32)+'" '+(l===1?'':'stroke-dasharray="'+num(step*.5)+' '+num(step*.25)+'"')+'/>';
  const dot=(p,c,text)=>'<circle cx="'+num(p[0])+'" cy="'+num(-p[1])+'" r="'+num(step*.53)+'" fill="'+c+
    '"><title>'+e(text)+'</title></circle>';
  return '<div style="display:flex;gap:12px">'+versions.map((w,i)=>'<div style="flex:1;min-width:0"><b>'+name(i)+
    '</b><svg role="img" aria-label="'+name(i)+'去回路径" width="100%" height="210" viewBox="'+box+'">'+
    w.traces.map(t=>line(t.path,t.layer,'#b44a17')).join('')+w.tracks.map(([l,ps])=>line(ps,l,'#008478')).join('')+
    w.holes.map(h=>dot(h.center,'#7553b3','过孔 '+h.id)).join('')+
    w.anchors.map(p=>dot(p.xy,p.net==='GND'?'#006254':'#8b3514',pin(p)+' '+p.net)).join('')+
    '</svg></div>').join('')+'</div><p>同坐标同尺度的局部投影。橙色为去程，绿色为地铜可行路径，紫点为回地换层孔。实线顶层，虚线底层。'+
    '路径表示几何可达性，电流分布和阻抗仍需单独验证。</p>';
}

function measurements(w,c){
  const rows=w.map((a,i)=>{
    const s=a.scalars;
    return [name(i),num(s.forward),num(s.return),percent(s.shadow),s.changes+' / '+s.distinct,num(s.total),s.vias];
  });
  const moves=w.length===2?Object.keys(w[0].poses).filter(k=>JSON.stringify(w[0].poses[k])!==JSON.stringify(w[1].poses[k])):[];
  return '<p><b>'+tr(votes,c.decision)+'</b>　'+why(c)+'</p>'+
    table('版本|去程 mm|地铜可行回程 mm|局部投影|回路换层 / 独立孔|全板线长 mm|过孔',rows)+
    (c.improved?'<p>改善　'+(c.improved.map(k=>tr(fields,k)).join('、')||'无')+'　　退步　'+(c.degraded.map(k=>tr(fields,k)).join('、')||'无')+'</p>':'')+
    table('原工具|局部去回 mm|原回地投影 mm|回地换层 / 独立孔|未匹配|全板参考投影|PTH / NPTH',
      w.map((a,i)=>[name(i),num(a.local),num(a.editorReturn),num(a.editorVisits)+' / '+num(a.editorHoles),
        num(a.unmatched),num(a.reference)+'%',a.nc.plated+' / '+a.nc.nonPlated]))+
    '<p>原工具按自身路径和端点计算局部去回。独立评价从制造铜层重新寻路。全板投影和单条去程的局部投影分别计算。</p>'+
    plot(w)+table('端点|网络|版本|板面|角度|坐标 mm',w.flatMap((a,i)=>a.anchors.map(p=>
      [e(pin(p)),e(p.net),name(i),e(p.side),num(p.angle)+'°',p.xy.map(num).join('，')])))+
    (moves.length?'<h3>变动器件</h3>'+table('位号|基准层 / 角度 / X / Y|候选层 / 角度 / X / Y',
      moves.map(k=>[e(k),...w.map(a=>a.poses[k].map(num).join(' / '))])):'');
}

export function coverage(rules,b){
  return rules.map(r=>{
    const rows=b.findings.filter(f=>f.rule===r.id);
    const count=status=>rows.filter(f=>f.status===status).length;
    return {...r,observed:count('observed'),review:count('review'),unknown:count('unknown'),total:rows.length,
      example:rows.find(t=>t.status==='review')??rows[0]};
  });
}

function audit(result,b,i){
  const rows=coverage(result.rules,b),count=rows.filter(t=>t.total>0).length;
  const attempted=b.trials.items??[];
  return '<section><h2>'+name(i)+' · '+tr(gates,b.gate)+'</h2><p>独立指标有记录 '+count+' / '+rows.length+
    ' 项，共 '+b.findings.length+' 条量测。触发 '+(b.summary.review??0)+' 条，未知 '+(b.summary.unknown??0)+
    ' 条。没有测量对象的指标单列，不能计入通过。原生严格 DRC '+b.drc.count+' 项。</p>'+
    '<p>工程 '+e(b.source.slice(0,16))+'　制造包 '+e(b.cam.slice(0,16))+'　未决项 '+join(b.reasons)+'</p>'+
    (attempted.length?'<h3>建议在新副本试验</h3>'+table('回路|引脚与网|触发指标|建议',attempted.map(t=>[
      e(t.anchor),e(t.net)+' · '+join(t.pins),join(t.triggers),t.tests.map(e).join('<br>')])):'<p>本版没有可定位的局部试验建议。</p>')+
    (b.actions.length?'<h3>复核清单</h3>'+table('指标|触发次数|对象示例|下一步',b.actions.map(t=>[
      e(t.rule),t.count,join(t.examples),e(t.action)])):'')+
    '<h3>相似回路</h3><p>查找同类几何，每个项目最多取一条。参考样本保留原始 DRC，偏差项记录层数与板面关系差异。跨层通孔、多义焊盘等可能缺少明确的接触面。尚未还原完整去回的两端网或去耦项　'+join(b.unresolvedWindows)+'</p>'+
    (b.loops.length?table('目标引脚|参考编号|层|去程 / 回程 mm|局部投影|DRC|偏差项',b.loops.flatMap(t=>t.neighbors.map(n=>{
      const p=result.references[n.case];return [join(t.case.pins),e(p.id),p.layers,num(p.length)+' / '+num(p.returnMM),percent(p.shadow),num(p.drc),n.mismatches];
    }))):'<p>缺少可核对的四端回路。</p>')+
    '<details><summary>展开全部 '+rows.length+' 项指标与测量范围</summary>'+
    table('指标|含义|复核条件|未触发 / 复核 / 未知|对象与测量示例',rows.map(r=>{
      const f=r.example;
      return [e(r.id)+' · '+e(r.title),e(r.meaning),e(r.op)+num(r.cutoff)+' '+e(r.unit),
        r.total?[r.observed,r.review,r.unknown].join(' / '):'没有对象',f?e(f.at)+' · '+num(f.value):'—'];
    }))+'</details></section>';
}

export function knowledgeReport(r){
  const bank=r.bank;
  const head=nav(['完整测量与指纹','review.json'])+'<p>研究库含 '+bank.projects+' 个项目、'+bank.size+
    ' 组回路，其中信号 '+bank.kind.signal+' 组、去耦 '+bank.kind.bypass+' 组。仅 '+bank.zeroDrc+
    ' 组来自编辑器报项为零的样板。相似度和复核阈值都不能作为设计合格依据。</p>';
  const body=r.mode==='replay'?
    '<section><h2>封存案例复算</h2><p>研发组 '+r.regression.boards+' 份板图，'+r.regression.rules+' 项指标，复算 '+
      r.regression.measurements+' 条记录。'+r.regression.loops+' 组回路逐一检索，共核对 '+r.regression.neighbors+' 个跨项目参照。</p>'+table('编号|任务|原工具|独立建议|原因|变动接口',r.records.map(t=>[
      e(t.id),e(t.label),tr(choices,t.after.legacyChoice),tr(votes,t.comparison.decision),why(t.comparison),join(t.ports)]))+
    '</section>'+r.records.map(t=>'<section><details><summary>'+e(t.id)+' · '+e(t.label)+'</summary>'+
      measurements([t.before,t.after],t.comparison)+'</details></section>').join(''):
    '<section><h2>原工具 · '+tr(choices,r.native.selected)+'</h2><p>交付件指纹 '+e(r.native.sha256.slice(0,16))+
      (r.native.recalculated?'　'+e(r.native.recordedVersion)+'　拦截项 '+gateReasons(r.native.reasons)+'</p><p><b>按当前规则复算 · '+
        tr(choices,r.native.recalculated.selected)+'</b>　拦截项 '+gateReasons(r.native.recalculated.reasons):'')+
      '</p><h2>独立评价 · '+tr(votes,r.comparison.decision)+'</h2>'+
      measurements(r.boards.map(b=>b.witness),r.comparison)+'</section>'+r.boards.map((b,i)=>audit(r,b,i)).join('');
  return page('设计评价对照',r.mode==='replay'?'归档重放':'只读复核',
    '独立评价只给建议。原工具的选择、工程和验收记录保持不变。',head+body);
}
