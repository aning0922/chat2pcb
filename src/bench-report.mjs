// Static local document. All board labels remain text nodes.
export function benchHtml(summary,trials,films,agent){
  const selected=trials.groups.find(g=>g.tag===summary.D?.tag);
  const choices=Object.fromEntries(Object.entries(summary.byPriority).map(([k,v])=>
    [k,trials.groups.find(g=>g.tag===v?.tag)]));
  const variants=[summary.groupBest,summary.repairBest,summary.E,summary.edgeReview,summary.congestion?.diagnostic,summary.congestion?.inspection].map(r=>trials.groups.find(g=>g.tag===r?.tag));
  const chosen=summary.congestion?.inspection??summary.congestion?.diagnostic;
  const trim=trials.groups.find(g=>g.tag===chosen?.tag&&g.viaTrim);
  if(trim)variants.push(trials.groups.find(g=>g.tag===trim.viaTrim.parent),trim);
  const controls=agent&&[...agent.runs.map(r=>({...r.group,agentKind:'route'})),
    ...agent.hybrids.map(g=>({...g,agentKind:'hybrid'})),
    ...agent.placements.map(p=>({tag:p.tag,components:p.components,agentKind:'pose',issues:p.issues,lines:[],vias:[]}))];
  const strategies=(summary.strategies??[]).map(v=>[v.initial,v.best].map(r=>trials.groups.find(g=>g.tag===r?.tag)));
  const payload={strategies,summary,choices,variants,controls,groupBlocked:trials.rejected.filter(g=>g.tag.startsWith('group/')).length,orderOnly:trials.groups.find(g=>g.tag==='priority'),groups:[...trials.groups.slice(0,2),...(summary.C?[trials.groups.find(g=>g.tag===summary.C.tag),selected??null]:[])],
    bounds:trials.bounds,radius:trials.radius,films};
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>双层布局布线对照</title>'+
    '<style>'+css+'</style></head><body><main>'+
    '<header>DIY 小板助手　/　双层离线评测</header><h1>布局与布线对照</h1><p id="intro"></p>'+
    '<div id="matrix"></div><div id="controls"><label>左侧 <select id="left"></select></label>'+
    '<label>对照 <select id="right"></select></label>'+
    (agent?'<label>参考与混合 <select id="agent"></select></label>':'')+
    '<label>显示 <select id="layer">'+
    '<option value="0">两层</option><option value="1">顶层</option><option value="2">底层</option></select></label>'+
    '<label><input type="checkbox" id="labels" checked>位号</label>'+
    '<label><input type="checkbox" id="film" checked>铜面</label><label><input type="checkbox" id="paths" checked>回地与缺口</label></div>'+
    '<div class="pair"><figure id="a"></figure><figure id="b"></figure>'+(agent?'<figure id="ref"></figure>':'')+'</div>'+
    '<p class="key">红色为顶层，蓝色为底层，金色为焊盘和孔。两图保持同一板框、比例和视角。<span id="legend"></span></p>'+
    (agent?'<h2>参考工具复核</h2><div id="agentNotes"></div>':'')+
    '<h2>反馈与取舍</h2><div id="why"></div><h2>复核范围</h2><ul id="limits"></ul>'+
    '<footer><a href="result.json">结果与条件</a>　<a href="trials.json">本地试算与失败记录</a>'+(agent?'　<a href="agent.json">参考输入、原始报告与复核</a>':'')+'</footer>'+
    '</main><script>('+render.toString()+')('+JSON.stringify(payload).replaceAll('<','\\u003c')+')</script></body></html>';
}
const css=[
  '*{box-sizing:border-box}body{margin:0;background:#f7f9f8;color:#19383d;font:15px/1.7 system-ui,sans-serif}',
  'main{margin:auto;overflow-wrap:anywhere;max-width:1240px;padding:26px 4%}header,a{color:#006b60}header{font-weight:600}',
  'h1{font-size:28px;margin:12px 0 4px}h2{margin:24px 0 6px;font-size:19px}p{margin:5px 0 12px}',
  '.row{display:grid;grid-template-columns:1.3fr 1.6fr 1.2fr 1fr 1fr 1.1fr;gap:5px;padding:10px;background:white;border-bottom:1px solid #dde6e4;font-variant-numeric:tabular-nums}',
  '.row:first-child{background:#e8efee;font-weight:600}.row:last-child{background:#e6f5f0}.row.bad{background:#fff2da}',
  '#controls,.pair{display:flex;gap:14px}#controls{margin:23px 0 12px;align-items:center;flex-wrap:wrap}',
  '#controls label{max-width:100%}select{max-width:100%;font:inherit;border:1px solid #bccbc7;padding:6px;background:white;border-radius:6px;color:inherit}',
  'figure{flex:1;margin:0;min-width:0}figcaption{font-weight:600;margin-bottom:5px}svg{display:block;width:100%;border-radius:9px}',
  'footer,.key{color:#506875;font-size:14px;margin-top:12px}ul{padding-left:20px}footer{border-top:1px solid #d7e2e2;padding:15px 0}',
  '@media(max-width:760px){.pair{display:block}figure{margin-bottom:14px}.row{grid-template-columns:1fr 1fr}.row:first-child{display:none}.row span:before{content:attr(data-label)" ";font-size:12px;color:#52696d}.row span:first-child{font-weight:650}}'
].join('');

function render({strategies,summary:s,groups,orderOnly,choices,variants,controls,groupBlocked,bounds,radius,films}){
  const el=id=>document.getElementById(id);
  function add(root,tag,text){
    const node=document.createElement(tag);
    if(text!==undefined)node.textContent=text;
    root.append(node);return node;
  }
  const names=['A 原版','B 原位重布','C 重新摆布','D 反馈后'];
  const [x,y,X,Y]=bounds;
  const mm=v=>(v*.0254).toFixed(2);
  el('intro').textContent=mm(X-x)+' × '+mm(Y-y)+' mm　·　'+s.counts.components+' 件　·　'+s.counts.nets+
    ' 网　·　'+s.counts.pours+' 处原版铺铜　·　'+s.version;
  const heads=['方案','试布与连通','线长 mm','非地网孔','地网孔','去耦回路 mm'];
  function row(values,bad){
    const line=add(el('matrix'),'div');line.className=bad?'row bad':'row';
    values.forEach((v,i)=>{add(line,'span',v).dataset.label=i?heads[i]:'';});
  }
  row(heads);
  for(let i=0;i<4;i++){
    const r=s['ABCD'[i]];
    if(!r){row([names[i],'无合格候选','—','—','—','—'],true);continue;}
    const bad=i? !r.geometryPass : s.sourceKind!=='eagle'&&s.authorCopper.opens.length+s.authorCopper.shorts.length+s.authorCopper.unresolved.length>0;
    const state=i?r.connected+'/'+r.demands+(bad?' · 待查':' · 已核'):(s.sourceKind==='eagle'?'原理图已配对':bad?'制造铜待查':'制造铜已读');
    row([names[i],state,i&&bad?'—':r.lengthMM.toFixed(2),i&&bad?'—':r.otherVias,
      i&&bad?'—':r.groundVias,r.loopMm?.toFixed(2)??'—'],bad);
    for(const id of ['left','right'])add(el(id),'option',names[i]).value=i;
  }
  if(orderOnly){
    names[4]='只调线序';
    groups[4]=orderOnly;
    for(const id of ['left','right'])add(el(id),'option',names[4]).value=4;
  }
  variants.forEach((g,j)=>{
    if(!g||groups.some(x=>x?.tag===g.tag))return;
    const i=groups.length;
    names[i]=['成组平移','地网反馈','E 同网改接','板边端子优先 · 仅诊断','局部拆线重布 · 试算','局部重布 · 建议复核','减孔前 · 同一摆位','减孔后 · 同一摆位'][j];
    groups.push(g);
    for(const id of ['left','right'])add(el(id),'option',names[i]).value=i;
  });
  const method=r=>r?.tag?.startsWith('congestion/')?'局部拆线重布':r?.tag==='B'?'原位重布':r?.strategy==='compact'?'紧凑摆放':r?.strategy==='area'?'大件优先':r?.strategy==='feedback'?'局部反馈':'功能优先';
  for(const [j,spec] of (s.strategies??[]).entries()){
    const title=spec.strategy==='compact'?'紧凑摆放':spec.strategy==='area'?'大件优先':'功能优先';
    const r=spec.best??spec.initial;
    if(!r)row([title,'摆位受阻','—','—','—','—'],true);
    else row([title,r.connected+'/'+r.demands+(spec.best?' · 已核':' · 待查'),
      spec.best?r.lengthMM.toFixed(2):'—',spec.best?r.otherVias:'—',spec.best?r.groundVias:'—',
      r.loopMm?.toFixed(2)??'—'],!spec.best);
    for(const [n,g] of strategies[j].entries()){
      if(!g||groups.some(q=>q?.tag===g.tag))continue;
      const index=groups.length;
      names[index]=title+(n?' · 复核后':' · 初排');
      groups.push(g);
      for(const id of ['left','right'])add(el(id),'option',names[index]).value=index;
    }
  }
  const priorities={decoupling:'回路优先',vias:'少孔优先',length:'短线优先'};
  const labels=[];
  for(const [key,g] of Object.entries(choices)){
    if(!g)continue;
    if(!groups.some(x=>x?.tag===g.tag)){
      const i=groups.length;
      groups.push(g);
      names[i]=g.tag.split('/')[0]+' 变体 '+i;
      for(const id of ['left','right'])add(el(id),'option',names[i]).value=i;
    }
    const choice=names[groups.findIndex(x=>x?.tag===g.tag)];
    labels.push(priorities[key]+'选「'+choice+'」，'+g.metrics.lengthMM.toFixed(2)+' mm、'+g.metrics.vias+' 孔');
  }
  if(controls){
    const describe=tag=>({'fixed-original':'固定原位','fixed-initial':'固定本地初排','neutral/normal':'机械初排 · 常规',
      'neutral/spread':'机械初排 · 分散','original/normal':'原位 · 常规','original/spread':'原位 · 分散'}[tag]??tag.replace('joint/','联合平移 '));
    const ref=s.agent;
    const log=t=>add(el('agentNotes'),'p',t);
    log('easyeda-agent '+ref.version+' · '+(ref.ruleCapture.source==='paired-capture'?'本板原生规则快照':'另板原生规则快照，双方共用')+
      '。固定原位对 B，固定本地初排对 C。参考求解器失败时不调用其他布线器补线。对照限双层纯走线，原版含有的铺铜不参与重排。');
    const count=r=>r.eligible?r.returned+'/'+r.requested+' · 已核':r.solverStatus==='pass'?'复核未过':r.solverStatus==='timeout'?'超时':r.states?'未完成':'输入待查';
    for(const r of ref.routes){
      const ok=r.eligible;
      row(['参考 · '+describe(r.tag),count(r),ok?r.lengthMM.toFixed(2):'—',ok?r.otherVias:'—',
        ok?r.groundVias:'—',ok?r.loopMm?.toFixed(2)??'—':'—'],!ok);
      const reason=r.reason?.startsWith('bounded layout/routing')?'达到搜索上限':r.reason==='SOLVER_TIMEOUT'?'到达单次时限':r.reason;
      if(!ok)log(describe(r.tag)+' · '+(reason??'复核失败')+'。报告留存 '+r.partialCount+
        ' 条局部路径，未计为完整布线。');
    }
    for(const g of ref.hybrids){
      const ok=g.eligible;
      row(['混合 · '+describe(g.tag.slice(6)),g.returned+'/'+g.requested+(ok?' · 已核':' · 待查'),ok?g.lengthMM.toFixed(2):'—',
        ok?g.otherVias:'—',ok?g.groundVias:'—',g.loopMm?.toFixed(2)??'—'],!ok);
    }
    if(ref.hybrids.length)log('混合组沿用参考工具的已通过摆位，交给本地试布器。对照的参考路线使用相同端点和首轮线序，混合结果不计入任一方的独立成绩。');
    if(ref.fixedInitialBlocked)log('本地初排未通过参考工具的摆位复核，固定初排组未试布。');
    if(ref.seedBlocked)log('无网摆放未找到合格起始位置，参考工具仅测原版位置。');
    for(const p of ref.placements)log(describe(p.tag)+' · 移动 '+p.moved+' 件，未安置 '+p.metrics.unplaced+
      ' 件，位置约束问题 '+p.issues+' 项。'+(p.ready?'已提交参考求解器。':'仅展示未采用的摆位。'));
    for(const g of controls){
      const i=groups.length;
      groups.push(g);
      names[i]=g.agentKind==='hybrid'?'混合 · '+describe(g.tag.slice(6)):'参考 · '+describe(g.tag)+(g.agentKind==='pose'?' · 仅摆件':'');
      add(el('agent'),'option',names[i]).value=i;
    }
    log('两工具的状态计数方式不同。机械初排只使用尺寸、固定件、优先器件及已声明的距离约束。参考调位与本地反馈分项列出，原版和新候选不作制造等价比较。');
    if(ref.radius)log('参考工具以圆角内接多边形试布。两种工具的完整结果都按原圆角独立复算。');
  }
  el('left').value=controls?'0':s.C?'2':'0';
  el('right').value=controls?'1':s.D?'3':'1';
  el('film').parentElement.hidden=!films&&!s.profile.groundPlane;
  el('paths').parentElement.hidden=!s.profile.groundPlane;
  if(s.profile.groundPlane)el('legend').textContent=' 绿色为试算地铜，亮绿虚线示出验证过的地铜回路，黄线标出走线对面缺少参考地的区段。';
  const shape=(parent,type,attrs)=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg',type);
    for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));
    parent.append(node);return node;
  };
  function draw(id,which){
    const root=el(id),g=groups[which],layer=Number(el('layer').value);
    root.replaceChildren();
    add(root,'figcaption',names[which]+(which===3?' · '+(g.tag==='C'?'保留初排':g.tag==='priority'?'调整次序':g.repair?'地网重试':'调整器件'):'')+
      (which>3&&g.check?.eligible?'　'+g.metrics.lengthMM.toFixed(2)+' mm · '+g.metrics.vias+' 孔':''));
    if(controls&&!g.agentKind)add(root,'small',which===0?'原版 · 制造铜与钻孔':g.check.eligible?'本地 · 完整路径已复核':'本地 · 待复核');
    if(g.agentKind){
      const result=g.agentKind==='pose'?s.agent.placements.find(r=>r.tag===g.tag):g.agentKind==='hybrid'?s.agent.hybrids.find(r=>r.tag===g.tag):s.agent.routes.find(r=>r.tag===g.tag);
      const caption=g.agentKind==='pose'?(result.ready?'位置通过，未显示走线':'摆位未通过，仅供定位'):
        g.agentKind==='hybrid'?(result.eligible?'参考摆件 + 本地布线，已复核':'混合未通过'):result.eligible?'完整路径已复核':result.checked?'路径复核未过':'未得到可复核的完整路径，仅示输入位置';
      add(root,'small',caption);
    }
    const plane=g.check?.plane;
    if(plane)add(root,'small','地网连通组 '+plane.returnGroups+'　补孔 '+plane.stitches.length+
      '　参考地缺口 '+plane.unsupportedMM.toFixed(2)+' / '+plane.monitoredMM.toFixed(2)+' mm');
    else if(s.profile.groundPlane)add(root,'small','原版实铜保留原有铺铜规则');
    const svg=shape(root,'svg',{viewBox:[x-24,-Y-24,X-x+48,Y-y+48].join(' '),role:'img','aria-label':names[which]+' 布局和布线'});
    const boardStyle={fill:'#162d36',stroke:'#73929a','stroke-width':3};
    if(s.identity?.contourMil)shape(svg,'polygon',{points:s.identity.contourMil.map(([u,v])=>u+','+(-v)).join(' '),...boardStyle});
    else shape(svg,'rect',{x,y:-Y,width:X-x,height:Y-y,rx:radius,...boardStyle});
    for(const l of [2,1]){
      if(layer&&layer!==l)continue;
      const color=l===1?'#ff7971':'#5dafef';
      const film=which===0?films:plane?.artwork;
      if(film&&el('film').checked){
        const d=film[l-1].map(points=>'M'+points.map(([u,v])=>u+','+(-v)).join('L')+'Z').join('');
        shape(svg,'path',{d,fill:plane?'#40bc94':color,opacity:.32,'fill-rule':'evenodd'});
      }
      for(const [net,side,a,b,c,d,w] of g.lines)if(side===l){
        const wire=shape(svg,'line',{x1:a,y1:-b,x2:c,y2:-d,stroke:color,'stroke-width':w,'stroke-linecap':'round'});
        shape(wire,'title',{}).textContent=net;
      }
    }
    for(const c of g.components){
      for(const t of c.pads){
        if(layer&&t.layer!==12&&t.layer!==layer)continue;
        if(t.slot?.contourMM){
          const cut=shape(svg,'polygon',{points:t.slot.contourMM.map(([x,y])=>x/.0254+','+(-y/.0254)).join(' '),
            fill:'#081920',stroke:'#c4dadf','stroke-width':1});
          shape(cut,'title',{}).textContent=c.ref+' · 内部铣槽';
          continue;
        }
        const pad=t.polygon?shape(svg,'polygon',{points:t.polygon.map(([u,v])=>(t.x+u)+','+(-t.y-v)).join(' '),
          fill:'#e5c276',transform:'rotate('+(-t.rotation)+' '+t.x+' '+(-t.y)+')'}):shape(svg,'rect',{x:t.x-t.width/2,y:-t.y-t.height/2,width:t.width,height:t.height,
          fill:'#e5c276',rx:t.shape==='R'?0:Math.min(t.width,t.height)/2,transform:'rotate('+(-t.rotation)+' '+t.x+' '+(-t.y)+')'});
        shape(pad,'title',{}).textContent=c.ref+'.'+t.number+' · '+(t.net||'NC');
        if(t.drill){
          const [w,dx,dy]=t.drill;
          shape(svg,'line',{x1:t.x-dx,y1:-t.y+dy,x2:t.x+dx,y2:-t.y-dy,stroke:'#081920',
            'stroke-linecap':'round','stroke-width':w,transform:'rotate('+(-t.rotation)+' '+t.x+' '+(-t.y)+')'});
        }
      }
    }
    for(const [net,a,b,drill,dia] of g.vias){
      const v=shape(svg,'circle',{cx:a,cy:-b,r:(dia+drill)/4,stroke:'#f8d89a',fill:'#0a1c23','stroke-width':(dia-drill)/2});
      shape(v,'title',{}).textContent=net;
    }
    if(plane&&el('paths').checked){
      for(const [legs,returning] of [[plane.gaps,false],[Object.values(plane.returnPaths).flatMap(p=>p?.legs??[]),true]]){
        for(const leg of legs)if(!layer||leg.layer===layer){
          const line=shape(svg,'polyline',{points:leg.points.map(([u,v])=>u+','+(-v)).join(' '),fill:'none',
            stroke:returning?'#8dffaf':'#fff13d','stroke-width':returning?5:4,'stroke-dasharray':returning?'9 4':'none'});
          shape(line,'title',{}).textContent=returning?'地铜回流路径':leg.net+' · 投影缺口 '+leg.mm.toFixed(3)+' mm';
        }
      }
    }
    const blocked=g.connections?.filter(t=>t.id===g.failed)??[];
    if(plane)for(const d of g.deferred){
      const m=plane.contactGroups;
      if(!m[d.from]?.some(a=>m[d.to]?.some(b=>String(a)===String(b))))blocked.push(d);
    }
    const ends=new Set(blocked.flatMap(d=>[d.from,d.to]));
    if(ends.size)for(const c of g.components)for(const t of c.pads){
      if(ends.has(c.ref+'.'+t.number))
        shape(svg,'circle',{cx:t.x,cy:-t.y,r:Math.max(t.width,t.height)/2+10,stroke:'#ffff91',
          fill:'none','stroke-width':4,'stroke-dasharray':'9 4'});
    }
    if(g.agentKind==='pose'){
      const bad=new Set(g.issues.flatMap(v=>v.ids??[v.uniqueId??v.key]));
      for(const c of g.components)if(bad.has(c.ref))
        shape(svg,'circle',{cx:c.x,cy:-c.y,r:40,fill:'none',stroke:'#ffed85','stroke-width':4,'stroke-dasharray':'8 4'});
    }
    if(el('labels').checked)for(const c of g.components){
      const t=shape(svg,'text',{x:c.x,y:-c.y,'text-anchor':'middle',fill:'white',stroke:'#10242c','stroke-width':5,
        'paint-order':'stroke','dominant-baseline':'central','font-size':Math.min(31,(X-x)/40)});
      t.textContent=c.ref;
    }
  }
  const refresh=()=>{
    draw('a',Number(el('left').value));draw('b',Number(el('right').value));
    if(controls)draw('ref',Number(el('agent').value));
  };
  if(controls)el('agent').onchange=refresh;
  for(const id of ['left','right','layer','labels','film','paths'])el(id).onchange=refresh;
  refresh();
  const note=t=>add(el('why'),'p',t);
  note('网格 '+s.profile.step+' mil，每个候选上限 '+s.profile.states+' 个搜索状态。'+(s.profile.nativeSpacing?
    '采用原生间距矩阵。焊盘间 '+s.profile.spacingMil.smd.smd+' mil（贴片）、'+s.profile.spacingMil.through.through+
    ' mil（通孔），走线间 '+s.profile.spacingMil.track.track+' mil，走线与过孔 '+s.profile.spacingMil.track.via+' mil。':
    '统一间距 '+s.profile.rules.clearance+' mil。'));
  if(s.edgeReview){
    const e=s.edgeReview;
    note('板边端子优先方案按板内铜环接入 '+e.landed+'/'+e.total+' 个接点，全板完成 '+e.connected+'/'+e.demands+
      ' 条连接。保留原始孔位与严格错误，此组不参与默认重布择优。');
  }
  if(s.dense){
    const r=s.dense.refinement;
    note('密集板追加 '+s.dense.tested+' 组调位或次序对照，拦截 '+s.dense.rejected+' 组不合格摆位。'+
      (r?'对最有希望的布局再试 '+r.history.length+' 组网格和出线顺序。':''));
  }
  if(s.quality){
    const q=s.quality,pick=s.congestion?.inspection;
    note('全通后另试 '+q.attempts.length+' 组减孔、网格和调位方案。排除 '+q.rejected+' 组姿态冲突。');
    const change=q.attempts.find(a=>a.candidates?.some(c=>c.tag===pick?.tag));
    if(change)note('复验候选的过孔由 '+q.viaCount+' 减到 '+pick.vias+'。'+
      (change.move.length?change.move.map(t=>t.ref+' 沿 '+t.axis.toUpperCase()+' 轴移动 '+(t.delta*.0254).toFixed(3)+' mm').join('，')+'。':'器件保持原位。')+
      '每条指定回路的供电、回流和换层次数都要单独复核。');
  }
  const tuned=variants.find(g=>g?.tuning&&g.tag===s.congestion?.inspection?.tag);
  if(tuned){
    for(const p of tuned.tuning.after){
      const before=tuned.tuning.before.find(v=>v.name===p.name);
      note(p.name+' 长度差由 '+(before.deltaMil*.0254).toFixed(4)+' mm 变为 '+(p.deltaMil*.0254).toFixed(4)+
        ' mm，原生上限 '+(p.toleranceMil*.0254).toFixed(4)+' mm。');
    }
  }
  if(s.feedback)note('本轮根据原生'+({slot:'槽距',loop:'实测回路',drc:'规则检查'}[s.feedback.reason.type]??'复核')+
    '调整位置，排除了 '+s.feedback.excludedPoses.length+' 个已试摆位。额外局部试布 '+s.feedback.targetedTrials+' 组。');
  if(s.congestion){
    const r=s.congestion.diagnostic;
    const reduced=variants[7],parent=variants[6];
    if(reduced&&parent){
      const shared=reduced.viaTrim.changes.filter(c=>c.reusedFrom).length;
      note('同一摆位减孔前后，过孔从 '+parent.vias.length+' 降到 '+reduced.vias.length+
        '，其中 '+shared+' 条支路复用了已有过孔。实铜估算从 '+parent.metrics.lengthMM.toFixed(2)+
        ' mm 变为 '+reduced.metrics.lengthMM.toFixed(2)+' mm。'+(shared?'共用过孔的电流和回流能力仍需核对。':''));
    }
    if(s.congestion.inspection&&s.congestion.inspection.tag!==s.congestion.best?.tag)
      note('同网平行走线有吸附风险。逐线写入建议改用 '+s.congestion.inspection.tag+'，保留原试算供比较。');
    note('局部拆线重布共试算 '+s.congestion.attempts.length+' 组，搜索 '+s.congestion.states+' 个状态。'+
      r.base+' 布局在 '+r.step+' mil 网格下从 '+r.initial+' 条开始，最终完成 '+r.connected+'/'+r.demands+
      '，其中 '+r.displaced+' 次移走并恢复邻线，尚有 '+r.geometricIssues+' 项几何复核。'+
      (r.geometryPass?'仍需原生核对。':'仅供排查，禁止直接采用。'));
  }
  if(s.preferred)note('原位与重排合并比较后，按'+priorities[s.profile.priority]+'建议复验「'+method(s.preferred)+
    '」 '+s.preferred.tag+'。实铜回路与原生 DRC 仍需复查。');
  else note('没有同时通过连通与几何检查的方案。');
  for(const spec of s.strategies??[]){
    const title=spec.strategy==='compact'?'紧凑摆放':spec.strategy==='area'?'大件优先':'功能优先';
    if(spec.blocked)note(title+'在 '+(spec.blocked.ref??'约束复核')+' 受阻。'+(spec.blocked.blockers??[]).join('、'));
    else if(spec.retainedShells?.length)note(title+'沿用原位外壳投影 '+spec.retainedShells.join('、')+'。焊盘保留板边检查，外壳仍需装配复核。');
  }
  if(labels.length)note('D 按'+priorities[s.profile.priority]+'选出。'+labels.join('。')+'。');
  if(s.focus)note('关注 '+s.focus.net+'　'+s.focus.from+' → '+s.focus.to+'。初排后另试 '+s.adjustmentAttempts+
    ' 组，用了 '+s.adjustmentStates+' 个搜索状态。每组预算相同，D 含额外搜索。');
  if(s.C?.remaining>0)note('初排有 '+(s.C.demands-s.C.connected)+' 条需求未确认。合并断开的铜区还需至少 '+s.C.remaining+' 处连接。黄色虚线圈标出受阻端点。');
  if(s.C?.geometricIssues)note('初排有 '+s.C.geometricIssues+' 个几何问题，已排除。');
  if(orderOnly){
    const m=orderOnly.metrics;
    note('单独调整线序可完成 '+orderOnly.connectedEdges+'/'+orderOnly.coverage.demands+
      (orderOnly.check.eligible?'，线长 '+m.lengthMM.toFixed(2)+' mm，过孔 '+m.vias+' 个。':'，未通过整板几何复核。'));
  }
  if(groupBlocked)note('成组平移有 '+groupBlocked+' 个方向触发位置约束，在布线前排除。');
  if(s.groupAttempts)note('成组平移试算 '+s.groupAttempts+' 次，'+(s.groupBest?'最佳合格结果 '+s.groupBest.lengthMM.toFixed(2)+' mm、'+s.groupBest.vias+' 孔。':'没有完整合格结果。'));
  if(s.repairAttempts)note('依据实心地铜的断开位置重新试布 '+s.repairAttempts+' 次，'+(s.repairBest?'最佳候选 '+s.repairBest.tag+'。':'未能补全连接。'));
  if(s.reconnectAttempts.length){
    const e=s.reconnectAttempts.find(r=>r.tag===s.E?.tag)?.change;
    note('E 固定初排位置，独立试验同网改接 '+s.reconnectAttempts.length+' 次，不参与 D 排名。'+
      (e?'按当前偏好选出的改接为 '+e.net+' 上的 '+e.old+' → '+e.key+'，'+s.E.lengthMM.toFixed(2)+' mm、'+s.E.vias+' 孔。':'没有合格改接。'));
  }
  if(s.D){
    const c=groups[2],d=groups[3];
    const changes=d.components.flatMap(p=>{
      const before=c.components.find(q=>q.ref===p.ref);
      if(['x','y','rotation'].every(k=>before[k]===p[k]))return [];
      const show=q=>'('+mm(q.x)+', '+mm(q.y)+') mm / '+q.rotation+'°';
      return [p.ref+' '+show(before)+' → '+show(p)];
    });
    if(d.repair){
      const early=d.connections.filter(t=>d.repair.reserved.includes(t.id)).map(t=>t.from+' → '+t.to);
      note('根据地网分区提前连接 '+early.join('，')+'，重新走线并复核。');
    }
    note(changes.length?changes.join('，'):d===c||s.D.tag==='C'?'保留初排，未找到评分更好的有效调整。':d.repair?'提前处理地网，器件保持原位。':'仅调整走线次序，器件保持原位。');
  }
  for(const line of [...s.review,'试算只覆盖当前约束。未覆盖原生严格 DRC、制造重验、实际装配与电气性能。','默认先比较已指定的去耦回路换层及长度，再比较已测的参考地缺口、非地网孔、总过孔和线长。未指定的回路不参与排名。']){
    add(el('limits'),'li',line);
  }
}

// Project identifiers are escaped before rendering.
export function referenceHtml(d,artwork){
  const [x,y,X,Y]=d.boundsMM;
  const text=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const rows=Object.entries(d.byNet).sort((a,b)=>b[1].lengthMM-a[1].lengthMM).map(([net,o])=>
    '<tr><td>'+text(net)+'</td><td>'+o.lengthMM.toFixed(3)+'</td><td>'+o.vias+'</td><td>'+
    (o.adjacentGaps.map(g=>'L'+(1+d.stack.indexOf(g.layer))+' → L'+(1+d.stack.indexOf(g.reference))+' '+text(g.net)+' · '+g.mm.toFixed(3)).join('<br>')||'—')+
    '</td><td>'+o.pins.map(p=>text(p.label)).join(' · ')+'</td></tr>').join('');
  const figures=d.layers.map((layer,i)=>{
    const path=artwork[i].map(r=>'M'+r.map(p=>p[0]+','+(-p[1])).join('L')+'Z').join('');
    const measures=Object.entries(layer.adjacent).filter(([,m])=>m.projectedMM).map(([l,m])=>
      '<small>相邻层 '+Number(l)+' · 投影 '+m.projectedMM.toFixed(2)+' mm · 缺口 '+m.gapMM.toFixed(2)+' mm</small>').join('');
    return '<figure><figcaption><b>L'+(i+1)+' · 工程层 '+layer.layer+'</b>　'+layer.lengthMM.toFixed(2)+
      ' mm · '+layer.lines+' 直线 / '+layer.arcs+' 圆弧</figcaption><svg viewBox="'+[x,-Y,X-x,Y-y].join(' ')+
      '" role="img" aria-label="L'+(i+1)+' 制造铜"><path fill="#dcb878" fill-rule="evenodd" d="'+path+'"/></svg>'+
      '<small>扣孔后铜面积 '+layer.copperAreaMM2.toFixed(2)+' mm²</small>'+measures+'</figure>';
  });
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>专业版原始制造铜复核</title><style>'+css+'table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:7px 9px;text-align:left;border-bottom:1px solid #d7e2e2;min-width:72px}td:last-child{min-width:180px}.scroll{overflow:auto}section{display:grid;gap:24px;grid-template-columns:repeat(2,1fr)}'+
    'small{display:block}svg{background:#133340;margin:7px 0}figure{min-width:0}@media(max-width:700px){section{grid-template-columns:1fr}}</style>'+
    '<main><header>DIY 小板助手 · 专业版工程只读复核</header><h1>'+d.stack.length+' 层原始制造铜</h1>'+
    '<p>'+d.sheets+' 页原理图 · '+d.components+' 个器件 · '+d.nets+' 网 · '+d.nativeVias+' 个布线过孔 · '+d.footprintVias+' 个封装过孔 · '+d.platedHoles+' 个镀孔 · '+d.nonPlatedHoles+' 个非镀孔</p>'+
    '<p>几何复算　开路 '+d.opens.length+' · 异网短路 '+d.shorts.length+' · 未确认端点 '+d.unresolved.length+
    ' · 未绑定铜岛 '+d.unboundIslands+'。各层按同板框、同视角与同尺度显示。</p><section>'+figures.join('')+
    '</section><p>缺口表示非参考网走线的中心线投影没有落在相邻层的已连参考铜上，包含孔和避让区。仅用于定位待查位置。未执行自动重布、原生严格 DRC 或电气仿真。</p>'+
    '<h2>逐网走线与参考铜</h2><p>按工程线段与圆弧累加，含支路，不含过孔桶长和铺铜。每个投影值只对应所列相邻层。引脚坐标见结果文件。</p>'+
    '<div class="scroll"><table><thead><tr><th>网络</th><th>线长 mm</th><th>布线过孔</th><th>投影缺口 mm</th><th>焊盘</th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
    '<footer><a href="result.json">查看逐层数据和原始文件摘要</a></footer></main></html>';
}
