import path from 'node:path';
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {need,store,optional,checkFiles,same} from './confirmation-record.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {sensitiveNet} from './reference-support.mjs';
import {busProfile} from './bus-paths.mjs';
import {escape,page,table,nav} from './diy-report.mjs';

// Always screen the selected, reopened board. This also works when a
// previous design was retained without writing a new copper candidate.
export function referenceReview(v,quality){
  const actual=v.reference?.actual?.byNet;
  need(v.status==='verified'&&v.reference?.status==='measured'&&actual&&v.sha256,'QUALITY_REFERENCE');
  const selected=v.trials?.find(t=>t.selected);
  const gaps=(v.retry?.module?.ground??selected?.module?.ground)?.gaps;
  const checked=[],alerts=[];
  for(const [net,r]of Object.entries(actual)){
    if(!sensitiveNet.test(net))continue;
    const {maxSegmentGapMM:gapMm,coveredPercent}=r;
    need(Number.isFinite(gapMm)&&gapMm>=0&&Number.isFinite(coveredPercent)&&coveredPercent>=0&&coveredPercent<=100,'QUALITY_REFERENCE');
    checked.push(net);
    if(gapMm<=3&&coveredPercent>=75)continue;
    alerts.push({net,gapMm,coveredPercent,expectedGapMm:gaps?.[net]??null,
      reason:[...(gapMm>3?['gap']:[]),...(coveredPercent<75?['coverage']:[])]});
  }
  // A search can touch one drill wall twice. The number of transitions
  // in this particular path is not a count of distinct via barrels.
  const ground=quality?.nets.find(n=>n.net==='GND');
  if(quality)need(quality.sha256===v.sha256&&ground,'QUALITY_BINDING');
  const returns=ground?v.reference.returnPaths.map(({start,end,path})=>{
    const visits=path.legs.slice(1).map(leg=>{
      const [x,y]=leg.points[0].map(n=>n*.0254);
      // CAM points are on the bore boundary. Match a single measured
      // ground via, never a nearby header or an ambiguous contact.
      const found=ground.vias.filter(p=>Math.abs(Math.hypot(x-p.at[0],y-p.at[1])-p.drillMm/2)<.002);
      return found.length===1?found[0].id:null;
    });
    const viaIds=visits.filter(Boolean),distinctVias=new Set(viaIds).size;
    return {start,end,transitions:path.transitions,viaIds,distinctVias,
      repeatedVia:distinctVias<viaIds.length,otherTransitions:visits.length-viaIds.length};
  }):null;
  return {sha256:v.sha256,checked,alerts,returns,gapThresholdMm:3,coverageThresholdPercent:75,
    guidance:'按重开后的地铜投影筛查，复核换层、槽区和回地。回地路径可以两次经过同一孔，换层次数与独立地孔分别统计。阈值仅用于提醒，电气性能待实测。'};
}

const approach=x=>+x.toFixed(5);
const mm=x=>approach(x*.0254);
const at=(o,end)=>[o[end+'X'],o[end+'Y']];
const angle=x=>(x%360+360)%360;
const sides=['left','right','top','bottom'];
const edgeName={left:'左',right:'右',top:'上',bottom:'下'};
const point=p=>p.map(mm);
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const length=l=>distance(at(l,'start'),at(l,'end'));
const allFinite=a=>a.every(Number.isFinite);
const pairs=a=>a.flatMap((x,i)=>a.slice(i+1).map(y=>[x,y]));

function placement(plan,v,doc){
  const {widthMM:w,heightMM:h}=plan.spec.board;
  const rows=v.poses.map(p=>{
    const list=doc.components.filter(c=>c.designator===p.ref),c=list[0];
    need(list.length===1&&c.uniqueId===p.ref&&c.layer===p.layer&&
      Math.abs(angle(c.rotation)-p.angle)<.0001&&Math.abs(c.x*.0254-p.x)<.0001&&
      Math.abs(c.y*.0254-p.y)<.0001,'QUALITY_POSE');
    const b=c.primitiveBounds;
    need(b&&allFinite([b.minX,b.maxX,b.minY,b.maxY])&&b.minX<b.maxX&&b.minY<b.maxY,'QUALITY_BOUNDS');
    const bounds=[b.minX,b.maxX,b.minY,b.maxY].map(mm);
    const gaps=[bounds[0],w-bounds[1],-bounds[3],h+bounds[2]];
    const index=gaps.indexOf(Math.min(...gaps));
    return {...p,bounds,nearestEdge:sides[index],edgeMm:approach(gaps[index])};
  });
  need(new Set(rows.map(r=>r.ref)).size===doc.components.length&&rows.length===plan.parts.length,'QUALITY_POSE');
  const spaces=pairs(rows).map(([a,b])=>{
    const [x,X,y,Y]=a.bounds,[u,U,t,T]=b.bounds;
    return {a:a.ref,b:b.ref,mm:approach(Math.hypot(Math.max(0,x-U,u-X),Math.max(0,y-T,t-Y)))};
  }).sort((a,b)=>a.mm-b.mm);
  const ports=plan.ports.map(({key,edge,rotation})=>{
    const p=rows.find(x=>x.ref===key),side=sides.indexOf(edge);
    need(p&&side>=0&&angle(rotation)===p.angle,'QUALITY_PORT');
    const [l,r,d,u]=p.bounds,near=spaces.find(x=>x.a===key||x.b===key);
    return {ref:key,edge,angle:p.angle,layer:p.layer,insetMm:approach([p.x,w-p.x,-p.y,h+p.y][side]),
      gapMm:approach([l,w-r,-u,h+d][side]),nearest:near.a===key?near.b:near.a,clearanceMm:near.mm};
  });
  const rowsByEdge=sides.flatMap(edge=>{
    const group=ports.filter(p=>p.edge===edge),insets=group.map(p=>p.insetMm);
    return group.length<2?[]:[{edge,refs:group.map(p=>p.ref),
      staggerMm:approach(Math.max(...insets)-Math.min(...insets)),alignedAngles:new Set(group.map(p=>p.angle%180)).size===1}];
  });
  return {rows,ports,rowsByEdge,minSpace:spaces[0],minEdge:rows.reduce((a,b)=>a.edgeMm<=b.edgeMm?a:b)};
}

// Measure only coextensive projections of two straight traces on one layer.
// Store coordinates and primitive IDs so a highlighted span can be checked.
export function parallelSpan(a,b){
  if(a.layer!==b.layer||a.net===b.net)return null;
  const [x,y]=at(a,'start'),l=length(a),u=(a.endX-x)/l,v=(a.endY-y)/l;
  const along=([i,j])=>(i-x)*u+(j-y)*v;
  const across=([i,j])=>(i-x)*v-(j-y)*u;
  const p=at(b,'start'),q=at(b,'end'),offset=across(p);
  if(Math.abs(offset-across(q))>.0001)return null;
  const low=Math.max(0,Math.min(along(p),along(q))),high=Math.min(l,Math.max(along(p),along(q)));
  if(high-low<=.0001)return null;
  const project=t=>point([x+u*t,y+v*t]);
  return {nets:[a.net,b.net],layer:a.layer,ids:[a.primitiveId,b.primitiveId],start:project(low),end:project(high),
    spanMm:mm(high-low),edgeGapMm:mm(Math.abs(offset)-(a.lineWidth+b.lineWidth)/2)};
}

export function assessBoard(plan,v,doc,routing){
  const {widthMM:w,heightMM:h}=plan.spec.board,diag=Math.hypot(w,h);
  need(plan.spec.circuit.kind==='busBoard'&&plan.digest===v.plan&&v.status==='verified'&&v.manufacturingReady===false&&
    v.reference?.status==='measured'&&v.reference.net==='GND'&&[v.remaining,v.strictErrors,v.opens,v.shorts,v.unresolved].every(n=>n===0)&&
    v.films?.nc?.viaSubset===v.vias&&Object.values(v.films.differenceMM2).length>=5&&
    Object.values(v.films.differenceMM2).every(x=>x===0),'QUALITY_PROOF');
  const actual=v.reference.actual,mechanical=placement(plan,v,doc);
  const lines=routing.objects.filter(o=>o.kind==='Line'),vias=routing.objects.filter(o=>o.kind==='Via');
  need(lines.length===v.lines&&vias.length===v.vias&&Math.abs(mm(lines.reduce((s,l)=>s+length(l),0))-v.lengthMm)<.001&&
    lines.every(l=>[1,2].includes(l.layer)&&l.lineWidth>0&&length(l)>0&&Object.hasOwn(plan.nodes,l.net))&&
    vias.every(o=>Object.hasOwn(plan.nodes,o.net)&&allFinite([o.x,o.y,o.diameter,o.holeDiameter])),'QUALITY_COPPER');
  const pads=doc.components.flatMap(c=>c.pins.map(p=>({...p,label:c.designator+'.'+p.number})));
  const nets=Object.entries(plan.nodes).map(([net,pins])=>{
    const traces=lines.filter(x=>x.net===net),holes=vias.filter(x=>x.net===net);
    const projection=net==='GND'?null:actual.byNet[net];
    need(traces.length&&(net==='GND'||projection&&allFinite([projection.maxSegmentGapMM,projection.coveredPercent])),'QUALITY_REFERENCE');
    const ends=pins.map(pin=>{
      const p=pads.find(a=>a.label===pin);
      need(p?.net===net,'QUALITY_ENDPOINT');
      const legs=traces.filter(l=>[at(l,'start'),at(l,'end')].some(x=>distance(x,[p.x,p.y])<.001));
      return {pin,at:point([p.x,p.y]),legs:legs.map(l=>({id:l.primitiveId,layer:l.layer,mm:mm(length(l))}))};
    });
    return {net,mm:mm(traces.reduce((s,l)=>s+length(l),0)),widthMinMm:mm(Math.min(...traces.map(x=>x.lineWidth))),
      layers:[...new Set(traces.map(l=>l.layer))].sort(),vias:holes.map(o=>({id:o.primitiveId,at:point([o.x,o.y]),drillMm:mm(o.holeDiameter)})),
      projection,ends};
  });
  const signals=nets.filter(n=>!['VDD','VIN','GND'].includes(n.net));
  const byName=new Map(signals.map(t=>[t.net,t]));
  const groups=[['SCL','SDA'],['SCK','MOSI','MISO','CS_N','DC'],['TX','RX']];
  const parallel=groups.flatMap(group=>pairs(group.filter(n=>byName.has(n))).map(([a,b])=>{
    const found=lines.filter(l=>l.net===a).flatMap(t=>lines.filter(l=>l.net===b).map(k=>parallelSpan(t,k))).filter(Boolean);
    return {signals:[a,b],longest:found.sort((x,y)=>y.spanMm-x.spanMm||x.edgeGapMm-y.edgeGapMm)[0]??null};
  }));
  const returns=v.reference.returnPaths.map(({start,end,path:p})=>{
    need(p?.start===start&&p.end===end&&p.net==='GND'&&allFinite([p.projectedMm,p.transitions]),'QUALITY_RETURN');
    return {start,end,mm:p.projectedMm,transitions:p.transitions};
  });
  const labels=busProfile(plan).labels;
  const loops=Object.entries(v.functional).filter(([k])=>['bypass','feed','entry','ldoIn','ldoOut','gate','gateLocal','gateOff'].includes(k))
    .map(([key,m])=>({key,title:labels[key]??key,...m,relative:approach(m.lengthMm/diag)}));
  const notes=[];
  if(v.functional.feed.lengthMm>1.5*diag)notes.push('储能至去耦的往返超过板框对角线的 1.5 倍，比较稳压组和主控组的距离。');
  for(const p of loops)if(['bypass','ldoIn','ldoOut','gateLocal'].includes(p.key)&&p.vias)
    notes.push(p.title+' 有换层，优先检查相邻引脚的摆位。');
  for(const n of signals){
    if(!groups.flat().includes(n.net))continue;
    if(n.projection.maxSegmentGapMM>3||n.projection.coveredPercent<75)
      notes.push(n.net+' 对面参考地最长缺口 '+n.projection.maxSegmentGapMM+' mm，覆盖 '+n.projection.coveredPercent+'%。检查换层点和跨槽段。');
  }
  for(const row of mechanical.rowsByEdge)if(row.staggerMm>.25||!row.alignedAngles)
    notes.push(row.refs.join('、')+' 的排针位置或角度未对齐，需核线束方向和外壳开口。');
  const selected=v.trials.find(t=>t.selected);
  const budget=v.trials.filter(t=>t.status==='pass'&&Number.isInteger(t.vias)).map(t=>t.vias);
  need(selected&&budget.length&&returns.length,'QUALITY_TRIAL');
  return {sha256:v.sha256,plan:v.plan,seal:v.seal,films:v.films.hashes,nc:v.films.nc,
    lines:v.lines,lengthMm:v.lengthMm,vias:v.vias,trialViaRange:[Math.min(...budget),Math.max(...budget)],actualCoverage:actual.coveredPercent,
    ...(v.support?{support:v.support}:{}),
    selectedTrial:selected.fingerprint,loops,returns,parallel,nets,mechanical,notes,manufacturingReady:false};
}

const f=x=>x.toFixed(3);
const list=xs=>xs.map(escape).join('、');
const pair=p=>p.map(f).join(', ');
function qualityPanel(q,caption){
 const mech=q.mechanical,least=mech.minSpace;
 const rows=q.nets.map(n=>[escape(n.net),f(n.mm),n.vias.length,n.layers.join(' / '),f(n.widthMinMm),
   n.projection?f(n.projection.maxSegmentGapMM):'—',n.projection?n.projection.coveredPercent+'%':'参考面']);
 const endRows=q.nets.flatMap(n=>n.ends.map(p=>[escape(n.net),escape(p.pin),pair(p.at),
   p.legs.map(l=>'L'+l.layer+' · '+f(l.mm)).join(' / ')||'无中心直连段']));
 const holes=q.nets.flatMap(n=>n.vias.map(p=>[escape(n.net),pair(p.at),f(p.drillMm),escape(p.id)]));
 const spans=q.parallel.map(({signals,longest:l})=>[list(signals),l?'L'+l.layer:'—',l?f(l.spanMm):'无',
   l?f(l.edgeGapMm):'—',l?pair(l.start)+' → '+pair(l.end):'—']);
 return '<section><h2>'+escape(caption)+'</h2><p>'+q.lines+' 段 · '+f(q.lengthMm)+' mm · '+q.vias+' 个过孔 · '+
   q.nc.unique+' 个独立孔位 · 参考地覆盖 '+q.actualCoverage+'%</p><p>工程摘要 '+q.sha256.slice(0,16)+
   '…　可行试布过孔范围 '+q.trialViaRange.join(' 至 ')+' 个，落线按实摆坐标再次计算。</p>'+
   (q.notes.length?'<h3>优先复查</h3><ul>'+q.notes.map(n=>'<li>'+escape(n)+'</li>').join('')+'</ul>':'')+
   (q.support?'<h3>局部补地</h3><p>沿 '+escape(q.support.from)+' 至 '+escape(q.support.to)+' 重新布置一个地孔。'+
     escape(q.support.net)+' 换层孔到最近接地孔的中心距离从 '+f(q.support.beforeMm)+' mm 减为 '+f(q.support.afterMm)+
     ' mm。地孔中心为 '+pair(point(q.support.positionMil))+' mm。两面地线、过孔与 NC 已复核。该距离只反映几何邻近程度。</p>':'')+
   '<h3>供电与回地</h3>'+table('功能回路|实铜 mm|过孔|相对板框对角线',q.loops.map(p=>[escape(p.title),f(p.lengthMm),p.vias,f(p.relative)]))+
   table('起点|回地终点|折算路径 mm|换层次数',q.returns.map(p=>[escape(p.start),escape(p.end),f(p.mm),p.transitions]))+
   '<p>功能回路可共用干线。地铜按实际开窗与金属化孔查可达路径，折算值含端点补偿，不计孔桶长度。真实电流分布需实测。</p>'+
   '<h3>逐网走线与对面参考地</h3>'+table('网络|线长 mm|过孔|层|最小线宽 mm|最长缺口 mm|覆盖',rows)+
   '<p>仅统计走线和独立过孔。对面铺铜覆盖为几何投影。最长缺口超过 3 mm 或覆盖低于 75% 时提示复查总线，阈值供排序用，不能替代信号完整性验证。</p>'+
   (spans.length?'<details><summary>同层并行与扇出</summary><p>每对信号列出最长的两段平行直线在走向上的重叠范围。坐标取第一条的投影，间隙为线边到线边。并行并不表示应做等长或耦合布线。</p>'+
    table('信号|层|并行 mm|边距 mm|起点与终点 mm',spans)+'</details>':'')+
   '<details><summary>引脚出线与换层孔</summary>'+table('网络|焊盘|中心 mm|从中心出发的线段及长度 mm',endRows)+
   (holes.length?table('网络|孔心 mm|孔径 mm|原生编号',holes):'<p>无独立过孔。</p>')+'</details>'+
   '<h3>装配空间与规整度</h3><p>封装图元外框最近的一对为 '+list([least.a,least.b])+'，间隔 '+f(least.mm)+
   ' mm。'+escape(mech.minEdge.ref)+' 距板边最近，为 '+f(mech.minEdge.edgeMm)+' mm。</p>'+
   table('接口|板边|方向|中心退距 mm|外框退距 mm|邻件|邻件间隙 mm',mech.ports.map(p=>[escape(p.ref),edgeName[p.edge],p.angle+'°',f(p.insetMm),f(p.gapMm),escape(p.nearest),f(p.clearanceMm)]))+
   (mech.rowsByEdge.length?table('同边排针|中心退距极差 mm|轴向一致',mech.rowsByEdge.map(x=>[list(x.refs),f(x.staggerMm),x.alignedAngles?'是':'否'])):'')+
   '<p>同边中心退距相差超过 0.25 mm 或轴向不同会提示核对。二维包围框不含插头、线束弯曲半径和高度。外壳开口、极性、插拔与焊接空间应按实物核对。</p></section>';
}

export async function saveQuality(root,plan,v,comparison){
 if(plan.spec.circuit.kind!=='busBoard')return {};
 const measure=async(dir,data)=>{
  const {seal,...fields}=data;
  need(seal===boardDigest(fields)&&data.board===path.join(dir,'delivery','trial.eprj2'),'QUALITY_BINDING');
  const input=['delivery/trial.eprj2','reopened/pcb-document.json','reopened/routing.json','reopened/fabrication.zip'].map(k=>{
    const receipt=data.proof.filter(p=>p.file===path.join(dir,k));
    need(receipt.length===1,'QUALITY_BINDING');
    return receipt[0];
  });
  need(input[0].sha256===data.sha256&&input[3].sha256===data.films.hashes.reopened,'QUALITY_BINDING');
  await checkFiles(input);
  const load=async p=>JSON.parse(await readFile(p.file,'utf8'));
  const value=assessBoard(plan,data,await load(input[1]),await load(input[2]));
  await checkFiles(input);
  return value;
 };
 const here=await measure(root,v);
 const original=comparison?await measure(comparison.root,comparison.before):null;
 const chosen=comparison?.decision.selected==='original'?original:here;
 need(!comparison||comparison.decision.sha256===chosen.sha256,'QUALITY_SELECTION');
 const fields={selectedSha256:chosen.sha256,here,original,reasons:comparison?.decision.reasons??[],manufacturingReady:false};
 const payload={...fields,digest:boardDigest(fields)};
 const quality=path.join(root,'quality.json'),qualityReport=path.join(root,'quality.html');
 const before=await optional(quality);
 if(before)need(same(before,payload),'QUALITY_CHANGED');
 else await store(root,'quality',payload);
 const links=nav([comparison?'选用结果与两版对照':'设计结果',comparison?'comparison.html':'result.html'],
   ['原理图与引脚','source.html'],['量测数据','quality.json']);
 const top=comparison?(chosen===here?'选用调位版':'保留原版'):'重开工程';
 const html=page(plan.spec.name+' · 工程评价',top,'双层低压外设板 · 由关盘后的实际走线、铜面与钻孔计算。所有坐标相对板框左上角，向下为负。',links+
  qualityPanel(chosen,top)+(original?qualityPanel(chosen===here?original:here,chosen===here?'原版对照':'调位版对照'):''));
 try{
   need((await lstat(qualityReport)).isFile()&&await readFile(qualityReport,'utf8')===html,'QUALITY_CHANGED');
 }catch(e){
   if(e.code!=='ENOENT')throw e;
   await writeFile(qualityReport,html,{flag:'wx',mode:0o600});
 }
 return {quality,qualityReport,referenceReview:referenceReview(comparison&&chosen===original?comparison.before:v,chosen)};
}
