// Rendering and decisions share these exact measurements. No catalogue of board names.
const fixed=(v,n=3)=>Number(v).toFixed(n);
const unique=items=>[...new Set(items)];
export const risk=(id,text)=>({id,text});
export const physicalLimit='仅在新副本继续工程验证。未确认板厂可加工、实物能装入机壳或电路已通电验证。';

export function inferEdits(pair,holes,maxBoreMM){
  if(pair.different.length||pair.onlySchematic.length||pair.extra.length)return;
  const edits={};
  const groups=Number(Boolean(pair.onlyPcb.length))+Number(Boolean(pair.missing.length))+
    Number(Boolean(pair.refs.length||pair.overrides.length));
  if(groups>1)return;
  if(pair.onlyPcb.length){
    if(pair.onlyPcb.length!==1)return;
    edits.linkHeader=pair.onlyPcb[0].ref;
  }
  if(pair.missing.length){
    const items=unique(pair.missing.map(p=>p.ref));
    if(items.length!==1||pair.missing.some(p=>p.net!==''))return;
    edits.restoreLands=items;
  }
  if(pair.refs.length)edits.alignDesignators=true;
  if(pair.overrides.length)edits.clearOrphanOverrides=unique(pair.overrides.map(p=>p.ref));
  const short=holes.filter(h=>h.shortfallMM>0);
  if(short.length){
    if(short.length!==1||!maxBoreMM)return;
    edits.boreTrial={ref:short[0].ref,maxMM:maxBoreMM};
  }
  return Object.keys(edits).length?edits:undefined;
}

function vector(before,after){
  const [dx,dy]=after.map((n,i)=>Number(((n-before[i])*.0254).toFixed(6)));
  return [dx&&(dx>0?'右移 ':'左移 ')+Number(fixed(Math.abs(dx),4))+' mm',
    dy&&(dy>0?'上移 ':'下移 ')+Number(fixed(Math.abs(dy),4))+' mm'].filter(Boolean).join('、');
}

export function repairRisks(changes){
  const out=[];
  for(const [i,c]of changes.entries()){
    let text;
    switch(c.kind){
      case 'align-designator':
        text='PCB 位号 '+c.from+' 对齐为 '+c.to+'，需核对旧丝印、接线文档和装配清单。';break;
      case 'pcb-only-disabled-property':
        text='仅移除 '+c.ref+' 在 PCB 上单独存在的 '+c.field+'='+c.previous+' 属性，保留原生 DRC 规则。';break;
      case 'schematic-counterpart':
        text='给 '+c.ref+' 补原理图身份，按现有 PCB 接脚映射 '+Object.entries(c.pins).map(([k,v])=>k+'→'+v).join('、')+
          '。请确认这些端点符合接线意图。';break;
      case 'mounting-hole-hypothesis':
        text=c.ref+' 直径 '+fixed(c.diameterMM)+' mm，原孔边距 '+fixed(c.priorGapMM,5)+' mm，要求至少 '+
          fixed(c.requiredMM,5)+' mm。试验将孔'+vector(c.beforeMil,c.afterMil)+'，安装孔可能与固定柱错位。';break;
      case 'unassigned-land':
        if(out.some(x=>x.id==='lands'))continue;
        text='从同源封装恢复 '+c.ref+' 的 '+changes.filter(x=>x.kind===c.kind).map(x=>x.pin+
          (x.name?'（'+x.name+'）':'')).join('、')+'。保留空网，需核对实物脚位和用途，原走线可能需要绕开焊盘。';break;
      default:throw Object.assign(Error('UNKNOWN_REPAIR'),{code:'UNKNOWN_REPAIR'});
    }
    out.push(risk(c.kind==='unassigned-land'?'lands':'edit-'+i,text));
  }
  return out;
}

export function edgeOptions(screen,changes){
  const count=screen.scope.length,summary=screen.screen;
  const corners=summary.contacts.filter(h=>h.arc);
  const probe=corners.length?screen.scope.find(t=>t.land===corners[0].land):screen.scope[0];
  const limits=changes.map(d=>(d.column==='TH Pad'?'板框对通孔焊盘':'板框对孔')+' '+fixed(d.previous,5)+' '+d.unit);
  const risks=[
    risk('purpose','确认 '+count+' 个有网镀通接点有意与板框相交。普通安装孔或非金属化孔不能使用这项规则。'),
    risk('spacing','只在指定圆形区域内把'+limits.join('、')+' 的最小值设为 0。默认表不变。后续改板应重查区域周围的过孔及焊盘。')
  ];
  if(corners.length)risks.push(risk('arc',corners.map(c=>c.net+'（'+c.land+'）开口弧长 '+fixed(c.arc.crossingMM)+
    ' mm，至切点 '+fixed(c.arc.toTangentMM)+' mm').join('。')+'。切点弧长不能套用直边余量，仍需核对圆角加工。'));
  risks.push(risk('fabrication','还要核对成品板厚、实际孔壁镀层及板厂工艺。确认仅授权设计副本采用局部规则。'));
  return {kind:'edge',title:'板边接点是否按半孔处理',risks,controlId:probe.id,
    facts:[['原始严格错误',String(count*2)],['独立接点',String(count)],['圆角接点',String(corners.length)]],
    details:summary.contacts.map(c=>c.land+' · '+c.net+' · 孔径 '+fixed(c.diameterMM)+' mm · '+
      (c.arc?'位于圆角':'端部余量 '+fixed(c.endMarginMM)+' mm')),
    choices:[{id:'scoped',title:'采用 '+count+' 处局部规则',description:count>1?
      '先单独验证 '+probe.net+'。只有其余 '+(count-1)+' 孔的 '+(count*2-2)+' 项错误全部保留，才继续验证全部指定接点。':
      '保留原始工程，在单独副本应用此接点的局部规则后重开复验。'}]};
}

export function fitOptions(plan,changes,initial,anchor){
  const hits=initial.blocked.filter(p=>p.land.startsWith(anchor.designator+'.'));
  const conflict=unique(hits.map(p=>p.body)).join('、');
  const risks=repairRisks(changes);
  risks.push(risk('connector',anchor.designator+' 的 '+unique(hits.map(p=>p.land)).length+' 个穿板焊盘与对面的 '+conflict+
    ' 存在投影或间距冲突。移动后可能影响配套接口。只在选中的试验位置继续。'));
  risks.push(risk('assembly','二维间隙不能证明实际装配净空。仍需核对插头、机壳、焊点、载流和散热。其他固定接口不得移动。'));
  const rows=plan.shortlist.map(index=>plan.candidates.find(row=>row.index===index&&row.eligible)).filter(Boolean);
  const best=key=>Math.min(...rows.map(r=>r[key]));
  return {kind:'fit',title:'选择 '+anchor.designator+' 的安装位置',risks,
    facts:[['试布可行',String(plan.candidates.filter(c=>c.eligible).length)],['朝向',fixed(anchor.rotation,1)+'°'],
      ['所在面',anchor.layer===2?'底面':'顶面']],
    details:hits.map(p=>p.land+' · '+p.net+' → '+p.body+' · '+(p.centerInside?
      '孔中心进入外形 '+fixed(p.centerDistanceMM)+' mm':'投影间隙 '+fixed(p.gapMM)+' mm')),
    choices:rows.map(row=>({id:'position-'+row.index,title:anchor.designator+' '+vector(row.motion.before,row.motion.after),
      description:[row.vias===best('vias')&&'过孔最少',row.lengthMM===best('lengthMM')&&'总铜长最短',
        row.moveMM===best('moveMM')&&'位移最小'].filter(Boolean).join('、')||'备选位置',
      measurements:[['最小投影间隙',fixed(row.minGapMM)+' mm'],['总铜长',fixed(row.lengthMM,2)+' mm'],
        ['过孔',String(row.vias)],['试布连接',row.contacts+'/'+row.demands]],
      paths:(row.branches.paths??[]).map(v=>v.from+' → '+v.to+' · '+fixed(v.lengthMm)+' mm · '+v.vias+' 孔'),
      index:row.index}))};
}

export function repairOptions(proposal){
  return {kind:'repair',title:'核对工程兼容性改动',risks:repairRisks(proposal.changes),
    facts:[['拟改记录',String(proposal.changes.length)]],details:[],
    choices:[{id:'repair',title:'仅应用列出的修改',description:'重新导入、核对旧焊盘和网表，重新试布并关闭重开。'}]};
}

// Generate diagnostic bounds only. These are not mechanical tolerances.
export function previewLimits({holes,hits,locked,bounds,motion,maxBoreMM}){
  const short=holes.filter(h=>h.shortfallMM>0),notes=[];
  if(maxBoreMM===undefined&&short.length===1){
    const step=Math.ceil(short[0].shortfallMM/.0254-1e-7);
    const min=Number((step*.0254).toFixed(6));
    if(min>0&&min<=1){
      maxBoreMM=min;
      notes.push('按原生间距缺口向上取整到 mil，只试算所需的最小移孔量 '+min+' mm。');
    }
  }
  if(motion===undefined&&hits.length){
    const refs=unique(hits.map(p=>p.land.slice(0,p.land.lastIndexOf('.'))));
    if(refs.length===1&&locked.includes(refs[0])){
      const [x,y,u,v]=bounds;
      const maxMM=Math.floor(Math.min(8,.0254*Math.min(u-x,v-y)/4)*1000)/1000;
      if(maxMM>=.127){
        motion={ref:refs[0],axis:'both',maxMM,stepMM:.127,samples:8};
        notes.push('仅供试排，沿两轴分别搜索至 '+maxMM+' mm，步距 0.127 mm。实际允许位移应以结构为准。');
      }
    }
  }
  return {maxBoreMM,motion,notes};
}

// Rank only the measured, fully routed positions already included in this review.
// The result is advisory until the caller explicitly delegates this choice.
export function recommendFit(c){
  if(c.kind!=='fit'||!c.context?.finalists?.length)return;
  const usable=c.context.finalists.filter(p=>p.eligible&&p.demands>0&&p.contacts===p.demands&&
    p.issues?.length===0&&p.missingContours?.length===0&&Number.isSafeInteger(p.index)&&p.index>=0&&
    [p.vias,p.lengthMM,p.minGapMM,p.moveMM].every(v=>Number.isFinite(v)&&v>=0)&&
    p.moveMM<=p.motion?.maxMM&&p.minGapMM>=p.motion?.requiredMM&&
    c.options.some(o=>o.index===p.index&&o.id==='position-'+p.index));
  if(usable.length!==c.context.finalists.length||usable.length!==c.options.length||new Set(usable.map(x=>x.index)).size!==usable.length)return;
  const [first]=usable.sort((a,b)=>a.vias-b.vias||b.minGapMM-a.minGapMM||
    a.lengthMM-b.lengthMM||a.moveMM-b.moveMM||a.index-b.index);
  const delta=first.lengthMM-Math.min(...usable.map(x=>x.lengthMM));
  return {id:'position-'+first.index,title:c.options.find(o=>o.index===first.index).title,
    reason:'在列出的可行位置中优先减少过孔，依次按间隙大、铜线短、位移小择优。'+
      '本方案 '+first.vias+' 个过孔，最小投影间隙 '+fixed(first.minGapMM)+' mm，'+
      (delta>.0005?'比最短方案多 '+fixed(delta)+' mm 铜线。':'总铜长已达最短。')};
}

// Parallel plates with a single total-height limit. A partial list provides
// only a lower bound. It cannot certify fit or a shaped enclosure.
export function checkAssemblyHeight(spec,doc){
  const seen=new Set(),tallest=[0,0,0],parts=[];
  for(const p of spec.parts){
    const hits=doc.components.filter(v=>v.designator===p.ref);
    const comp=hits[0];
    if(seen.has(p.ref)||hits.length!==1||![1,2].includes(comp.layer)||
      comp.supplierId!==p.supplierId||comp.manufacturerPart!==p.part)
      return {error:'请核实 '+p.ref+' 的位号、供应商编号、型号和板面。高度数据必须与当前工程唯一对应。'};
    seen.add(p.ref);
    tallest[comp.layer]=Math.max(tallest[comp.layer],p.heightMM);
    parts.push({...p,layer:comp.layer});
  }
  const [,topMM,bottomMM]=tallest;
  const requiredMM=Number((topMM+spec.boardMM+bottomMM).toFixed(9));
  const spareMM=Number((spec.limitMM-requiredMM).toFixed(9));
  const facts=[['顶面已知最大',fixed(topMM)+' mm'],['板厚输入',fixed(spec.boardMM)+' mm'],
    ['底面已知最大',fixed(bottomMM)+' mm'],['已知总高',fixed(requiredMM)+' mm'],['总高上限',fixed(spec.limitMM)+' mm']];
  const details=parts.map(p=>p.ref+' · '+p.part+' · '+p.supplierId+' · '+(p.layer===1?'顶面':'底面')+' '+fixed(p.heightMM)+' mm');
  const summary=spareMM<0?'关键器件合计超高 '+fixed(-spareMM)+' mm。平移接口不会改变总高度。请核对机壳内高，或改用低矮接口并复查引脚和封装。':
    '列出的关键器件总高距上限 '+fixed(spareMM)+' mm。未列器件、配套插头、支柱、焊点和装配公差仍须逐项核对。';
  return {requiredMM,spareMM,parts,facts,details,summary};
}
