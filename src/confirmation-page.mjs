// A standalone review can export a decision. Live review uses a one-case
// loopback service. No external dependencies, window calls or default consent.
const html=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json=x=>JSON.stringify(x).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
const pairs=rows=>'<dl>'+rows.map(([k,v])=>'<div><dt>'+html(k)+'</dt><dd>'+html(v)+'</dd></div>').join('')+'</dl>';
const rows=a=>'<ul>'+a.map(s=>'<li>'+html(s)+'</li>').join('')+'</ul>';
const details=(title,a)=>a?.length?'<details><summary>'+html(title)+'</summary>'+rows(a)+'</details>':'';

function client(cfg){
  const el=id=>document.getElementById(id);
  const form=el('form');
  if(!form)return;
  const msg=el('message'),send=el('submit'),decline=el('decline'),pause=el('defer'),badge=el('status');
  const checks=[...form.querySelectorAll('input[type=checkbox]')];
  const value=()=>form.querySelector('input[name=choice]:checked')?.value;
  let locked=false;
  function update(){
    send.disabled=locked||!value()||checks.some(c=>!c.checked);
    for(const b of [pause,decline])b.disabled=locked;
  }
  function show(text,bad=false){
    msg.textContent=text;
    msg.className=bad?'warn':'note';
  }
  form.addEventListener('change',update);
  update();
  function output(r){
    if(r.status==='deferred'){
      badge.textContent='已暂缓';locked=false;update();show('已暂缓。保留原始方案，可以稍后重新选择。');return;
    }
    if(r.status==='declined'){badge.textContent='已保留原板';show('已保留原始工程。本次未采用候选。');return;}
    if(r.status==='design_verified'||r.status==='rehearsal_verified'){
      const title=r.status==='rehearsal_verified'?'回归演练已完成，未计用户确认。':'所选方案已在独立副本中通过工程复验。';
      badge.textContent=r.status==='rehearsal_verified'?'演练完成':'已复验';
      const metrics=r.metrics?'总铜长 '+r.metrics.lengthMM.toFixed(3)+' mm，'+r.metrics.vias+' 个过孔。':'';
      const change=r.movedMM?'移位 '+r.movedMM+' mm，最小投影间隙 '+r.minGapMM.toFixed(3)+' mm。':'';
      const chosen=r.recommendation?'工具已选定 '+r.recommendation.title+'。'+r.recommendation.reason+'\n':'';
      show(title+'\n'+chosen+metrics+change+'\n原生严格错误 '+r.strictErrors+' 项。'+(r.localExceptions?'采用 '+r.localExceptions+' 项局部间距例外。':'')+
        '\n工程副本 '+r.project+'\n复验记录 '+r.report+'\n'+r.remaining.join(' '));
      return;
    }
    badge.textContent='需要核查';
    show((r.code||r.status)+'　请检查本次记录，未自动改用其他方案。',true);
  }
  async function submit(id){
    if(!id||locked||(!['decline','defer'].includes(id)&&send.disabled))return;
    const choice=cfg.options.find(x=>x.id===id);
    const note=el('note').value.trim()||(choice?'确认仅在本次独立副本中采用 '+choice.title:'');
    const q={action:'decide',caseDirectory:cfg.dir,reviewId:cfg.id,choice:id,actor:id==='recommended'&&cfg.actor==='user'?'delegated':cfg.actor,
      acknowledged:choice?checks.map(c=>c.value):[],note};
    if(!cfg.live){
      const url=URL.createObjectURL(new Blob([JSON.stringify(q,null,2)],{type:'application/json'}));
      const a=document.createElement('a');
      a.href=url;a.download='decision-'+cfg.id.slice(0,10)+'.json';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      show('已生成决定文件。请交给当前助手，或使用 ./jlc-eda confirm-board 加该文件路径执行。静态页不会写入工程。');
      return;
    }
    badge.textContent='正在处理';locked=true;update();form.querySelector('fieldset').disabled=true;
    show('正在校验选择与原始工程…');
    try{
      const result=await fetch('decide',{method:'POST',headers:{'Content-Type':'application/json',
        'X-Review-Id':cfg.id},body:JSON.stringify(q)});
      let body=await result.json();
      while(body.status==='running'){
        show(body.stage);
        await new Promise(r=>setTimeout(r,1200));
        body=await (await fetch('state',{cache:'no-store'})).json();
      }
      if(body.status==='deferred')form.querySelector('fieldset').disabled=false;
      output(body);
    }catch{
      badge.textContent='需要查回执';show('与本地进程的连接中断。请先查询状态和回执，不要重复提交。',true);
    }
  }
  form.addEventListener('submit',e=>{e.preventDefault();submit(value());});
  pause.onclick=()=>submit('defer');
  decline.onclick=()=>submit('decline');
}

export function reviewPage(r,live=false,nonce=''){
  const shellArg="'"+String(r.caseDirectory).split("'").join("'\\''")+"'";
  const action=r.status==='needs_confirmation'||r.status==='deferred';
  const rehearsal=r.mode==='rehearsal';
  const options=r.options??[];
  const labels={verified:'常规检查通过',needs_input:'需要补充资料',needs_confirmation:'等待选择',
    deferred:'已暂缓',declined:'保留原板',design_verified:'工程复验通过',rehearsal_verified:'演练通过',
    in_progress_or_interrupted:'请核对执行状态',review_failed:'未通过复验'};
  const offered=r.recommendation?[...options,{id:'recommended',title:'委托工具择优，采用 '+r.recommendation.title}]:options;
  const cfg={dir:r.caseDirectory,id:r.reviewId,actor:r.mode,live,options:offered.map(({id,title})=>({id,title}))};
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${html(r.boardName)} · 设计确认</title><style>
*{box-sizing:border-box}body{margin:0;background:#f1f5f3;color:#183634;font:16px/1.65 system-ui,sans-serif}main{max-width:1010px;margin:auto;padding:28px 4vw 48px}section{border:1px solid #d4e0dc;border-radius:16px;background:white;padding:22px;margin:16px 0}header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px}small,dt{color:#506863}h1{font-size:clamp(24px,4vw,32px);line-height:1.35;margin:20px 0 10px}h2{font-size:19px;margin:0 0 9px}p{margin:8px 0}b,dd{font-weight:670}dl{display:flex;flex-wrap:wrap;margin:8px 0;gap:8px}dl div{flex:1;min-width:92px;background:#f0f7f4;border-radius:9px;padding:9px 11px;box-shadow:inset 0 0 0 1px #d8e7e1}dt{font-size:13px}dd{margin:0;font-variant-numeric:tabular-nums}header b{color:#13654f}header{border-bottom:1px solid #cedcd4;padding-bottom:9px}form:has(input:checked) label.check:has(input:checked){color:#226456}.note,.warn{padding:12px 16px;border-radius:10px;margin-top:12px;background:#e2f2eb;white-space:pre-wrap}.warn{background:#fff0d7;color:#813a19}li{margin:6px 0}ul{padding-left:22px}.note:empty{display:none}summary,button,label{cursor:pointer}details{font-size:14px;color:#325c53;margin:12px 0}fieldset{border:0;padding:0;margin:0;min-width:0}input{accent-color:#106c57;width:18px;height:18px;flex:none;margin:4px 8px 0 0}.choice{display:block;flex:1;min-width:0}.box{border-radius:12px;border:2px solid #d9e4e0;padding:14px;display:block;min-height:100%}.choice:has(input:checked) .box{border-color:#116b56;background:#f1fbf7}.choice:has(input:focus-visible) .box{outline:3px solid #288fc0}label.check{display:flex;align-items:flex-start;padding:9px 0;border-bottom:1px solid #edf1ef}.options{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,215px),1fr));gap:12px}.bar{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}button{color:#18433c;background:#fff;border:1px solid #adc9bf;border-radius:10px;padding:10px 14px;font:inherit}button#submit{background:#136754;color:white;border-color:#136754}button:disabled{cursor:default;opacity:.48}textarea{display:block;width:100%;min-height:62px;border-radius:8px;border:1px solid #9bbab1;font:inherit;padding:9px}main{overflow-wrap:anywhere}.fine{font-size:14px}code{font:13px/1.65 ui-monospace,monospace}p code{display:block;background:#edf2ee;padding:9px;border-radius:7px} @media(max-width:600px){section{padding:14px}.bar button{width:100%}body{font-size:15px}}
</style><main><header><small>DIY 小板助手　/　${html(r.version)}</small><b id="status">${html(labels[r.status]??r.status)}</b></header>
<h1>${html(r.title??r.boardName)}</h1><div>${html(r.boardName)}　<small>本次记录 ${html(r.reviewId.slice(0,12))}</small></div>
${rehearsal?'<div class="warn">回归演练。只记录试验选择，不能作为用户授权或制造许可。</div>':''}
${(r.facts??[]).length?pairs(r.facts):''}
${details('展开检查对象与测量值',r.details)}
${action?`<form id="form"><fieldset>
<section><h2>1　选择本次方案</h2><p class="fine">未预选方案。确定后只会修改独立副本。也可以保留原板或稍后决定。</p>
${r.recommendation?`<label class="check"><input id="recommend" type="radio" name="choice" value="recommended"><span><b>交给工具选 · ${html(r.recommendation.title)}</b><br>${html(r.recommendation.reason)}</span></label><p class="fine">也可以直接指定下列位置。</p>`:''}
<div class="options">${options.map(t=>`<div class="choice"><label class="box"><b><input type="radio" name="choice" value="${html(t.id)}">${html(t.title)}</b><p class="fine">${html(t.description)}</p>${t.measurements?pairs(t.measurements):''}</label></div>`).join('')}</div>
${options.map(t=>details(t.title+' · 试布路径',t.paths)).join('')}</section>
<section><h2>2　逐项核对影响</h2>${r.risks.map(x=>`<label class="check"><input type="checkbox" value="${html(x.id)}"><span>${html(x.text)}</span></label>`).join('')}
<p><label for="note">设计依据或备注（可选）</label><textarea id="note" maxlength="480" placeholder="例如装配图版本或板厂反馈"></textarea></p>
<p class="fine">${html(r.remaining.join(' '))}</p></section></fieldset>
<div class="bar"><button type="submit" id="submit" disabled>${live?(rehearsal?'模拟确认并复验':'确认并自动复验'):'下载所选决定'}</button>
<button type="button" id="defer">${live?'暂缓决定':'下载暂缓决定'}</button>
<button type="button" id="decline">${live?'保留原板，结束本次':'下载保留原板决定'}</button></div>
<div id="message" class="note" role="status" aria-live="polite"></div>
${live?'<p class="fine">请求在本机处理。开始后可关闭此页，保留运行中的命令，稍后可查回执。</p>':
`<p class="fine">这是离线快照。下载决定文件后交给助手执行。若要点击确认后自动继续，可在运行包目录启动本地确认页。<code>./jlc-eda confirm-board --serve ${html(shellArg)}</code>程序只打印地址，不会主动切换窗口。</p>`}
</form>`:`<section>${r.decidedBy==='tool'?'<p>工具选定 '+html(r.recommendation.title)+'。'+html(r.recommendation.reason)+'</p>':''}${rows((r.risks??[]).map(x=>x.text))}${rows(r.remaining??[])}${r.project?'<p>复验工程 <code>'+html(r.project)+'</code></p>':''}${r.code?'<p>'+html(r.code)+'</p>':''}</section>`}
<footer><small>当前决定仅对本次工程和方案生效。改板后需重新检查。</small></footer></main>
<script nonce="${html(nonce)}">(${client.toString()})(${json(cfg)})</script></html>`;
}
