import {mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {placementPreview} from './placement-preview.mjs';

const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const mm=n=>(n*.0254).toFixed(2);
const names={modules:'功能组联动',original:'当前摆位',local:'功能优先',area:'大件优先',spread:'整体重排',satellites:'外围重排'};
const shape=(x,y,w,h,r=0)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'"/>';
const ring=(x,y,d)=>'<circle cx="'+x+'" cy="'+y+'" r="'+(d/2)+'"/>';
export function previewLabels(parts,board){
  const {x,y,width:w,height:h}=board;
  const font=w/(parts.length>12?45:35);
  const labels=[];
  const overlap=(a,b)=>a.l<b.r&&a.r>b.l&&a.t<b.b&&a.b>b.t;
  const boxes=parts.map(({bounds:p})=>({l:p.minX,r:p.maxX,t:-p.maxY,b:-p.minY}));
  for(const [i,p]of parts.entries()){
    const body=boxes[i],cx=(body.l+body.r)/2,cy=(body.t+body.b)/2;
    const dx=(p.ref.length*.36+.18)*font,dy=.61*font;
    const coords=[[cx,body.t-dy],[cx,body.b+dy],[body.r+dx,cy],[body.l-dx,cy]];
    if(p.terminals.length>=8)coords.unshift([cx,cy]);
    for(let step=1;step<=6;step++)for(const sign of [-1,1])for(const yy of [body.t-dy,body.b+dy])
      coords.push([cx+sign*step*font,yy]);
    const options=coords.map(([u,v])=>{
      const a=Math.max(x+dx,Math.min(x+w-dx,u)),b=Math.max(-y+dy,Math.min(h-y-dy,v));
      const q={ref:p.ref,x:a,y:b,cx,cy,font,l:a-dx,r:a+dx,t:b-dy,b:b+dy};
      const penalty=1000*labels.filter(t=>overlap(t,q)).length+10*boxes.filter((t,j)=>j!==i&&overlap(t,q)).length;
      return {...q,score:penalty+Math.hypot(a-cx,b-cy)/font};
    });
    labels.push(options.sort((a,b)=>a.score-b.score)[0]);
  }
  return labels;
}
function drawing(c,blocks){
  const {x,y,width:w,height:h}=c.board;
  const board=['<svg role="img" aria-label="同尺度摆位与试布" viewBox="'+[x,-y,w,h].join(' ')+'"><g transform="scale(1,-1)">',
    '<g fill="#103d39">'+shape(x,y-h,w,h)+'</g>'];
  for(const b of blocks)board.push('<g fill="#a85943" stroke="#ffb488" stroke-width="2" stroke-dasharray="9,5"><title>'+esc(b.id)+'</title>'+
    shape(b.x/.0254,(b.y-b.height)/.0254,b.width/.0254,b.height/.0254)+'</g>');
  for(const p of c.parts){
    const b=p.bounds;
    board.push('<g fill="#132b30" fill-opacity=".48" stroke="'+(p.fixed?'#f9c775':'#71b0a3')+'" stroke-width="'+(w/450)+'">'+
      shape(b.minX,b.minY,b.maxX-b.minX,b.maxY-b.minY,4)+'</g>');
  }
  for(const traces of c.trial.routes??[]){
    for(const r of traces.routes){
      const colour=r.layer===2?'#a6b4ff':traces.demandId.startsWith('return')||r.net==='GND'?'#55d9f0':'#ffab6b';
      board.push('<polyline class="l'+Number(r.layer)+'" fill="none" stroke="'+colour+'" stroke-width="'+Number(r.width)+
        '" stroke-linecap="round" stroke-linejoin="round" points="'+r.points.map(q=>q.map(Number).join(',')).join(' ')+'"><title>'+esc(r.net)+'</title></polyline>');
    }
    for(const v of traces.vias??[])board.push('<g fill="#e9c784">'+ring(...v.at,v.diameter)+'</g><g fill="#061e20">'+ring(...v.at,v.drill)+'</g>');
  }
  for(const p of c.parts)for(const t of p.terminals){
    const [type,width,height]=t.shape;
    const a=Number(width),b=Number(height);
    const colour=t.status==='nc'?'#80a09a':t.name==='A'?'#ff9061':'#f1d996';
    board.push('<g class="l'+Number(t.layer)+'" transform="translate('+Number(t.x)+' '+Number(t.y)+') rotate('+Number(t.rotation)+')" fill="'+colour+'"><title>'+
      esc([p.ref+'.'+t.number,t.name,t.net||'NC'].join(' · '))+'</title>'+shape(-a/2,-b/2,a,b,type==='RECT'?0:Math.min(a,b)/2)+
      (t.hole?'<g fill="#103d39">'+ring(0,0,t.hole[1])+'</g>':'')+'</g>');
  }
  board.push('</g>');
  for(const t of previewLabels(c.parts,c.board)){
    if(Math.hypot(t.cx-t.x,t.cy-t.y)>t.font*2.6)
      board.push('<path stroke="#b6cfc5" stroke-width="'+t.font*.06+'" d="M'+t.cx+' '+t.cy+' L'+t.x+' '+t.y+'"/>');
    board.push('<text text-anchor="middle" x="'+t.x+'" y="'+(t.y+t.font*.34)+'" font-size="'+t.font+
      '" fill="#fff" stroke="#103d39" stroke-width="'+t.font*.14+'" paint-order="stroke" font-weight="650">'+esc(t.ref)+'</text>');
  }
  return board.join('')+'</svg>';
}

const operation={original:'原位',priority:'改布线顺序',rotate:'旋转 180°'};
function comparison(trial){
  if(!trial.history?.length)return '';
  const rows=trial.history.map(t=>{
    const m=t.metrics;
    return '<tr'+(t.operation===trial.selection?' class="picked"':'')+'><td>'+esc(operation[t.operation])+
      '</td>'+(m?'<td>'+mm(m.uniqueLength)+'</td><td>'+m.newVias+'</td><td>'+m.bends+'</td>':
      '<td colspan="3">'+esc(t.code??t.status)+'</td>')+'</tr>';
  }).join('');
  const legs=Object.entries(trial.metrics?.critical??{}).map(([id,k])=>
    (id.startsWith('supply')?'去程':'回地')+' '+mm(k.length)+' mm').join('　');
  const decision=trial.target?'<p>'+esc(trial.target.ref)+' · '+esc(trial.selection==='original'?'保留原位与走法':operation[trial.selection])+'</p>':'';
  return (legs?'<p>'+legs+'</p>':'')+decision+
    (trial.history.length>1?'<table><tr><th>同条件比较</th><th>线长 mm</th><th>过孔</th><th>弯</th></tr>'+rows+'</table>':'');
}

function movement(change){
  if(!change)return '';
  const {anchor,dxMM,dyMM,turn,flip,supports,port,fraction}=change;
  const notes=[];
  if(anchor&&[dxMM,dyMM].every(Number.isFinite)){
    const group=[anchor,...(supports??[])].map(esc).join('、');
    if(dxMM||dyMM)notes.push(group+' 组位移 X '+dxMM.toFixed(3)+' mm，Y '+dyMM.toFixed(3)+' mm');
    if(turn)notes.push(group+' 组旋转 '+esc(turn)+'°');
    if(flip?.length)notes.push(flip.map(esc).join('、')+' 原面旋转 180°');
  }else if(port&&Number.isFinite(fraction)){
    notes.push('依据试布向 '+esc(port)+' 调整 '+Math.round(fraction*100)+'% 后重布');
  }
  return notes.length?'<p>'+notes.join('，')+'</p>':'';
}

export function previewHtml(report){
  const panels=report.candidates.map((c,i)=>{
    const trial=c.trial,m=trial.metrics;
    const metrics=m?mm(m.uniqueLength??m.routeLength)+' mm　'+m.newVias+' 过孔　'+m.bends+' 弯':'未取得已核对的路径';
    const stats=trial.status==='pass'?'联合试布 '+trial.demands.length+' 项通过':esc(trial.code??trial.status);
    const code=trial.copper?trial.copper.connectedNets+' / '+trial.copper.totalNets+' 网连通':'待核实';
    const reference=c.adjustment&&report.candidates.find(p=>p.fingerprint===c.adjustment.origin);
    const before=reference??c.before;
    const prior=before?'<input class="before" type="checkbox" id="old-'+i+'"><label for="old-'+i+'">对照调整前摆位与走线</label>':
      '<p class="retained">'+(trial.status==='pass'?'初始候选':'未选用')+'</p>';
    const pairs=trial.demands.map(d=>'<div><code>'+esc(d.net)+'</code> '+esc(d.from)+' → '+esc(d.to)+'</div>').join('');
    const warnings=(c.upstreamIssues??[]).map(x=>{
      const m=/placed ([\d.]+)mil from (\S+) \(limit ([\d.]+)mil\)/.exec(x.message);
      const note=m?x.designator+' 到 '+m[2]+' 的距离约 '+mm(m[1])+' mm，超过引擎建议的 '+mm(m[3])+' mm。':x.message;
      return '<p class="warn" title="'+esc(x.message)+'">'+esc(note)+'</p>';
    }).join('');
    const rows=c.parts.map(p=>'<tr><td>'+esc(p.ref)+(p.fixed?' · 固定':'')+'</td><td>'+mm(p.x)+'</td><td>'+mm(p.y)+'</td><td>'+
      Number(p.rotation).toFixed(0)+'°</td><td>'+(p.layer===1?'顶':'底')+'</td></tr>').join('');
    return '<article><h2><small>'+String(i+1).padStart(2,'0')+'</small> '+esc(names[c.source])+
      (trial.module?' · U1 '+trial.module.angle+'°':'')+'</h2>'+
      movement(c.adjustment)+prior+
      '<div class="after-view">'+drawing(c,report.keepouts)+'</div>'+
      (before?'<div class="before-view">'+drawing({...c,...before},report.keepouts)+'</div>':'')+
      '<h3>'+metrics+'</h3><p>'+stats+' · '+code+'</p>'+
      (trial.module?.ground?'<p>地铜预估 · 最长参考缺口 '+trial.module.ground.gapMM.toFixed(2)+' mm · 找到 '+
        (trial.module.ground.paths.length-trial.module.ground.missing)+' / '+trial.module.ground.paths.length+
        ' 条回地路径 · 布线评分 '+trial.module.routeScore.toFixed(1)+' + 地铜评分 '+trial.module.ground.score.toFixed(1)+'</p>':'')+
      comparison(trial)+
      c.lengths.map(d=>'<p>目标焊盘中心距 '+mm(d.length)+' / '+mm(d.maximum)+' mm</p>').join('')+warnings+
      '<details><summary>查看位置与连接</summary><table><tr><th>器件</th><th>X</th><th>Y</th><th>角度</th><th>层</th></tr>'+rows+'</table>'+pairs+'</details></article>';
  }).join('');
  const b=report.candidates[0]?.board;
  const summary=b?mm(b.width)+' × '+mm(b.height)+' mm　·　'+report.candidates[0].parts.length+' 件　·　双层':'未找到满足约束的摆位';
  return '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>DIY 小板助手 · 摆位对比</title><style>body{margin:0;overflow-wrap:anywhere;background:#f6f5ee;color:#1a3733;font:15px/1.55 system-ui}main{max-width:1550px;margin:4vh auto;padding:0 3%}h1{font-size:32px;margin:4px 0}h2{font-size:19px}small{color:#527568;font:14px ui-monospace}h3{font-size:18px;margin-bottom:6px}p{margin:4px 0 10px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:15px;margin:22px 0}article{min-width:0;background:white;padding:0 16px 15px;border:1px solid #dce1d7;border-radius:12px}svg{width:100%;display:block;border-radius:7px}summary{cursor:pointer;color:#116656}table{border-collapse:collapse;width:100%;text-align:right;font-size:14px;margin:12px 0}td,th{padding:4px;border-bottom:1px solid #eee;text-align:right}td:first-child,th:first-child{text-align:left}.warn{color:#8d5225;font-size:13px}pre{white-space:pre-wrap}#top:not(:checked)~.grid .l1,#bottom:not(:checked)~.grid .l2{display:none}input{accent-color:#0a6957}</style><main>'+
    '<style>.before-view,.before:checked~.after-view{display:none}.before:checked~.before-view{display:block}.before:checked~h3:after{content:"（下方数据为选定方案）";font-size:13px}.after-view,.before-view{margin-top:12px}.picked{background:#d8f2e7;font-weight:650}.retained{margin:0;color:#58736a}</style>'+
    '<small>DIY PCB　/　JOINT ROUTING</small><h1>摆位与全板联合试布</h1><p>'+summary+'</p>'+
    '<input type="checkbox" checked id="top"><label for="top">顶层</label>　<input type="checkbox" checked id="bottom"><label for="bottom">底层</label>　橙线为顶层，蓝线为回地，紫线为底层。金框固定，红区禁放。'+
    '<section class="grid">'+panels+'</section><p>相同板框与比例，Y 轴向上。线长为同网重合段去重后的候选总长，弯数按各连接计算。绿色行标出选定方案。悬停焊盘查看脚号与网络。离线结果尚未写入工程，需复核装配、实际铜线、严格 DRC 与制造文件。</p>'+
    (report.rejected.length?'<details open><summary>未采用的候选</summary><pre>'+esc(JSON.stringify(report.rejected,null,2))+'</pre></details>':'')+
    '<small>输入摘要　'+esc(report.inputDigest)+'</small></main></html>';
}

export async function previewFile(file,constraints,engine,signal){
  const meta=await stat(file);
  if(!meta.isFile()||meta.size>8*1024*1024)throw Error('INVALID_SNAPSHOT_FILE');
  const snapshot=JSON.parse(await readFile(file,'utf8'));
  const report=await placementPreview(snapshot,constraints,{engine,signal});
  if(!report.candidates)return report;
  const dir=await mkdtemp(path.join(os.tmpdir(),'jlc-placement-'));
  const preview=path.join(dir,'placement.html'),reportPath=path.join(dir,'placement.json');
  await writeFile(reportPath,JSON.stringify(report),{mode:0o600});
  await writeFile(preview,previewHtml(report),{mode:0o600});
  return {...report,preview,reportPath,candidates:report.candidates.map(c=>({
    source:c.source,fingerprint:c.fingerprint,parts:c.parts.length,lengths:c.lengths,
    trial:c.trial.status,scope:c.trial.scope,metrics:c.trial.metrics,issues:c.upstreamIssues??[],
    decision:c.trial.selection,connectionCount:c.trial.demands.length,connectedNets:c.trial.copper?.connectedNets,
    feedback:c.trial.target,check:c.trial.check?.status,code:c.trial.code}))};
}
