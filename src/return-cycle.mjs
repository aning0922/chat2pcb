import path from 'node:path';
import {mkdir,realpath,readFile,writeFile,lstat} from 'node:fs/promises';
import {boardDigest} from './board-snapshot.mjs';
import {optional,read,store,same,shaFile,checkFiles} from './confirmation-record.mjs';
import {routedDesign,finishedArtwork,verifyNewBoard} from './design-finish.mjs';
import {requireDesign as need,designPlan} from './diy-design.mjs';
import {saveQuality,referenceReview} from './design-quality.mjs';
import {measuredTarget,compareMeasured} from './return-redesign.mjs';
import {designReport,sourceReport,page,nav,table,escape} from './diy-report.mjs';
import {adoptedTrial} from './advice-binding.mjs';
import {bindMotion} from './layout-motion.mjs';
import {VERSION} from './version.mjs';

const get=(d,k)=>read(path.join(d,k+'.json'));
const plain=v=>JSON.parse(JSON.stringify(v));
const inside=(d,f)=>typeof f==='string'&&path.resolve(f).startsWith(d+path.sep);
const rel=(d,f)=>path.relative(d,f).split(path.sep).map(encodeURIComponent).join('/');
async function checkSeal(data,dir){
  const {seal,...payload}=data;
  need(boardDigest(payload)===seal,'FEEDBACK_SEAL');
  const files=payload.files??payload.proof;
  if(files){
    need(files.length&&files.every(f=>inside(dir,f.file)),'FEEDBACK_BINDING');
    await checkFiles(files);
  }
}
async function publish(file,body){
  try{
    need((await lstat(file)).isFile()&&await readFile(file,'utf8')===body,'DESIGN_REPORT_CHANGED');
  }catch(e){
    if(e.code!=='ENOENT')throw e;
    await writeFile(file,body,{flag:'wx',mode:0o600});
  }
}

// Closed originals are strictly read-only. Re-evaluate the measured paths
// and both fabrication captures. Missing evidence may never launch a capture.
export const readBaseline=(root,log)=>readClosed(root,log,false);
// Historical comparison may read a rejected trial. The trial can never
// become the input to inspect, explore or refine through this entry point.
export const readComparison=(root,log)=>readClosed(root,log,true);
async function readClosed(root,log=()=>{},historical=false){
  const [source,plan,before,route]=await Promise.all(['source','plan','verification','routed'].map(k=>get(root,k)));
  const prior=await optional(path.join(root,'feedback-input.json'));
  const input=await optional(path.join(root,'trial-input.json'));
  need(!input||!prior,'ADVICE_CHANGED');
  const paired=input?await adoptedTrial(root,before,source,input,route):null;
  let receipt=paired?.receipt,currentVote=paired&&{selected:'candidate',reasons:[]};
  const origin=prior||paired?path.dirname(path.dirname(source.path)):root;
  const intent=await get(origin,'intent');
  if(prior){
    // A feedback directory owns the new copper, while the blank synced
    // source and the closed journal still belong to the original design.
    const [old,choice]=await Promise.all([get(prior.original,'verification'),get(root,'feedback')]);
    need(prior.root===root&&prior.original!==root&&prior.source===source.seal&&prior.baseline===old.seal&&
      prior.plan===plan.digest&&same(source,await get(origin,'source'))&&same(prior.wet,route.context.wet)&&
      old.board===path.join(prior.original,'delivery','trial.eprj2')&&
      await shaFile(old.board)===old.sha256&&await shaFile(path.join(root,'source/work.eprj2'))===source.sha256,
      'FEEDBACK_BINDING');
    await checkSeal(old,prior.original);
    currentVote=compareMeasured(prior.wet,old,before);
    let decision=currentVote;
    // dev.48 predates the debug-path penalty. This narrow archive adapter
    // requires the old quality seal as well as *both* recomputed costs.
    // Always expose the current vote alongside the recorded decision.
    if(historical&&prior.version==='0.12.0-p4.0-dev.48'){
      const {digest,...q}=await get(root,'quality');
      need(!prior.wet.mechanics&&!prior.wet.power?.viaFocus&&!old.functional.reset&&
        digest===boardDigest(q)&&q.here.sha256===before.sha256&&q.original.sha256===old.sha256&&
        q.selectedSha256===choice.sha256&&same(q.reasons,choice.reasons)&&q.manufacturingReady===false,
        'FEEDBACK_BINDING');
      const reasons=currentVote.reasons.filter(r=>r!=='debug');
      decision={...currentVote,reasons,selected:reasons.length?'original':'candidate'};
    }
    receipt=choice;
    const selected=decision.selected==='candidate'?before:old;
    need((historical||selected===before)&&same(choice,{...decision,target:prior.wet.measured[0].start,plan:plan.digest,
      original:old.seal,candidate:before.seal,board:selected.board,sha256:selected.sha256,manufacturingReady:false}),
      'FEEDBACK_NOT_SELECTED');
  }
  need(origin===intent.root&&plan.spec.circuit.kind==='busBoard'&&same(plan,designPlan(plan.spec))&&
    intent.plan===plan.digest&&plan.digest===source.plan&&source.closed&&source.synchronized&&source.blankVerified&&
    source.path===path.join(origin,'source','work.eprj2')&&source.journal===path.join(origin,'source','work-project.json')&&
    before.board===path.join(root,'delivery','trial.eprj2')&&before.plan===plan.digest&&route.context.source===source.seal&&
    route.context.plan===plan.digest,'FEEDBACK_BINDING');
  for(const rec of [source,before,route])await checkSeal(rec,root);
  const routed=route.result;
  const j=await read(source.journal),dir=path.join(root,'route','joint');
  need(j.finish?.state==='closed'&&j.renderMode==='headless'&&j.path===source.path&&
    j.finish.sourceSha256===source.sha256&&await shaFile(source.path)===source.sha256&&
    await shaFile(source.journal)===source.checkpoint&&routed.dir===dir&&routed.work===path.join(dir,'work','work.eprj2')&&
    routed.win.manufacturing===path.join(dir,'manufacturing')&&await shaFile(routed.work)===routed.sha256&&
    await shaFile(before.board)===before.sha256,'FEEDBACK_SOURCE_CHANGED');
  const marked=await optional(path.join(root,'artwork.json'));
  if(marked)await checkSeal(marked,root);
  const art=marked?.result??{work:routed.work,sha256:routed.sha256,fab:routed.win.manufacturing,
    review:await get(dir,'dfm'),moved:[]};
  need(art.sha256===before.sha256&&art.fab===before.fab&&inside(root,art.work)&&inside(root,art.fab)&&
    await get(root,'reopened/receipt')&&await get(root,'manufacturing-layers')&&await get(root,'reopened/summary'),
    'FEEDBACK_EVIDENCE_REQUIRED');
  const confirmed=await verifyNewBoard({root,routed,art,plan,log,adapter:null});
  need(same(confirmed,before),'FEEDBACK_EVIDENCE_REQUIRED');
  const preview=await get(root,'route/placement');
  const pick=preview.candidates.find(c=>c.trial.status==='pass');
  need(pick?.fingerprint===before.trials.find(t=>t.selected)?.fingerprint,'FEEDBACK_BINDING');
  const snapshot=await get(root,'route/snapshot');
  const {fingerprint,...data}=snapshot;
  need(fingerprint===boardDigest(data)&&snapshot.sourceSha256===source.sha256&&
    pick.layout.components.length===before.poses.length,'FEEDBACK_BINDING');
  return {source,plan,before,poses:pick.layout.components,snapshot,...(historical?{original:prior?.original??paired?.original,receipt,prior,currentVote,paired}:{})};
}

export async function runReturnCycle({base,output,priority,motion,adapter,hash,log,recorder}){
  const original=await realpath(base),root=path.join(await realpath(path.dirname(output)),path.basename(output));
  need(root!==original&&(!inside(original,root)||root===path.join(original,'feedback'))&&
    !inside(root,original),'FEEDBACK_DIRECTORY');
  log('feedback-read');
  const {source,plan,before,poses}=await readBaseline(original,log);
  const targetPlan=measuredTarget(plan,before,priority,poses);
  const wet=motion?bindMotion(plan,before,poses,targetPlan,motion):targetPlan;
  const intent=plain({version:VERSION,root,original,source:source.seal,baseline:before.seal,plan:plan.digest,wet});
  const id='wet-'+boardDigest(intent).slice(0,16);
  try{
    await mkdir(root,{mode:0o700});
    await store(root,'feedback-input',intent);
    await mkdir(path.join(root,'steps'),{mode:0o700});
    await store(root,'plan',plan);
    await store(root,'source',source);
  }catch(e){
    if(e.code!=='EEXIST')throw e;
    need(await realpath(root)===root&&same(intent,await get(root,'feedback-input'))&&
      same(plan,await get(root,'plan'))&&same(source,await get(root,'source')),'DESIGN_DIRECTORY_MISMATCH');
  }
  const sheetRoot=path.dirname(path.dirname(source.path));
  const sheet=await optional(path.join(sheetRoot,'sheet.json'));
  if(sheet){
    need(sheet.source===source.sha256&&sheet.path===path.join(sheetRoot,'schematic.png')&&await shaFile(sheet.path)===sheet.sha256,
      'DESIGN_PREVIEW_CHANGED');
    const img=path.join(root,'schematic.png');
    try{await writeFile(img,await readFile(sheet.path),{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}
    need(await shaFile(img)===sheet.sha256,'DESIGN_PREVIEW_CHANGED');
  }
  // Keep the report's source link usable if the comparison directory is
  // moved. Only copy closed bytes. The original journal stays in place.
  const dir=path.join(root,'source'),copy=path.join(dir,'work.eprj2');
  await mkdir(dir,{mode:0o700,recursive:true});
  need(await realpath(dir)===dir,'FEEDBACK_DIRECTORY');
  try{await writeFile(copy,await readFile(source.path),{flag:'wx',mode:0o600});}
  catch(e){if(e.code!=='EEXIST')throw e;}
  need(await shaFile(copy)===source.sha256,'FEEDBACK_SOURCE_CHANGED');
  await publish(path.join(root,'source.html'),sourceReport(plan,source,sheet));
  log('feedback-design',wet.measured[0].start);
  let routed;
  try{
    routed=await routedDesign({root,source,plan,adapter,hash,log,wet});
  }catch(e){
    // A clean, exhausted preview can retain the verified original. Never
    // turn an incomplete native write or a missing receipt into success.
    if(!(wet.power||wet.mechanics?.strategy==='joint')||!['JOINT_NO_GAIN','POWER_TRIAL_BUDGET','FEEDBACK_NO_PATH','SEARCH_BUDGET_EXHAUSTED','NO_VERIFIED_PLACEMENT'].includes(e.code))throw e;
    const d=path.join(root,'route');
    const [result,preview,capture]=await Promise.all(['result','placement','capture'].map(k=>get(d,k)));
    need(result.status==='blocked'&&result.code===e.code&&result.results?.length===0&&
      preview.sourceSha256===source.sha256&&preview.candidates.length>0&&preview.candidates.every(c=>
        c.trial.status!=='pass'&&['JOINT_NO_GAIN','POWER_TRIAL_BUDGET','FEEDBACK_NO_PATH','SEARCH_BUDGET_EXHAUSTED'].includes(c.trial.code))&&
      capture.sourceSha256===source.sha256&&capture.resourceCleanup?.sessionNoLongerAlive&&
      capture.resourceCleanup?.status==='ok','FEEDBACK_EVIDENCE_REQUIRED');
    try{await lstat(path.join(d,'joint'));throw e;}catch(check){if(check.code!=='ENOENT')throw check;}
    await checkFiles(before.proof);
    need(same(before,await get(original,'verification'))&&await shaFile(before.board)===before.sha256,'FEEDBACK_SOURCE_CHANGED');
    const report=path.join(root,'comparison.html'),summary='没有通过预筛选的新布局，保留已复核的原版。没有写入第二块板。';
    await publish(report,page(plan.spec.name+' · 调位预筛选','保留原版',summary,
      nav(['原工程',rel(root,before.board)],['试布记录','route/placement.html'],['原版报告',rel(root,path.join(original,'result.html'))])));
    return {version:VERSION,status:'retained',referenceReview:referenceReview(before),board:before.board,verification:path.join(original,'verification.json'),
      outputDirectory:root,report,manufacturingReady:false,summary,feedback:{selected:'original',original:before.seal,
        candidate:null,code:e.code,trialCount:preview.candidates.length}};
  }
  const call=recorder(adapter,path.join(root,'steps'),log);
  const art=await finishedArtwork({root,routed,id,call,plan});
  const v=await verifyNewBoard({root,routed,art,plan,adapter,log});
  await checkFiles(before.proof);
  need(await shaFile(source.path)===source.sha256&&await shaFile(source.journal)===source.checkpoint&&
    same(before,await get(original,'verification'))&&same(plan,await get(original,'plan')),'FEEDBACK_SOURCE_CHANGED');
  const decision=compareMeasured(wet,before,v),target=wet.measured[0];
  const selected=decision.selected==='candidate'?v:before;
  const outcome={...decision,target:target.start,plan:plan.digest,original:before.seal,candidate:v.seal,board:selected.board,
    sha256:selected.sha256,manufacturingReady:false};
  const file=path.join(root,'feedback.json');
  if(await optional(file))need(same(outcome,await get(root,'feedback')),'FEEDBACK_DECISION_CHANGED');
  else await store(root,'feedback',outcome);
  await publish(path.join(root,'result.html'),designReport(plan,v));
  const report=path.join(root,'comparison.html');
  const preview=wet.mechanics?.strategy==='joint'?await get(root,'route/placement'):null;
  await publish(report,comparisonReport(root,original,plan,wet,before,v,outcome,preview));
  const quality=await saveQuality(root,plan,v,{root:original,before,decision:outcome});
  return {version:VERSION,...quality,status:'verified',source,report,board:selected.board,outputDirectory:root,feedback:outcome,
    verification:path.join(selected===v?root:original,'verification.json'),manufacturingReady:false,
    summary:selected===v?'重开后目标回路和整体评价均改善，选用调位版。':'调位版未通过全部择优条件，保留原版。'};
}

function motionReport(a,b,preview){
  const turns=c=>c.adjustment.turn+'°';
  const mm=n=>Number.isFinite(n)?n.toFixed(3):'—';
  const candidates=[...preview.candidates,...(preview.sideTrials??[])].map(c=>{
    const move=c.adjustment,t=c.trial;
    return [escape(move.anchor),mm(move.dxMM)+' / '+mm(move.dyMM),turns(c),
      move.otherFace?'背面试算':'原面',t.status==='pass'?'布通':escape(t.code??t.status),
      mm(t.metrics?.uniqueLength*.0254),t.metrics?.newVias??'—',mm(t.module?.paths?.feed?.lengthMm),
      mm(t.module?.wetCost?.score)];
  });
  const p=t=>[t.x,t.y].map(mm).join(' / ')+' · '+t.angle+'° · L'+t.layer;
  const changed=a.poses.flatMap(x=>{
    const y=b.poses.find(v=>v.ref===x.ref);
    return x.x===y.x&&x.y===y.y&&x.angle===y.angle&&x.layer===y.layer?[]:[[escape(x.ref),p(x),p(y)]];
  });
  return '<section><h2>联合试布与关盘位姿</h2>'+
    (changed.length?table('器件|原版 x / y mm · 朝向 · 板面|副本 x / y mm · 朝向 · 板面',changed):'<p>复用原位姿，仅比较布线。</p>')+
    '<p>受限器件随组旋转。外部接口保持原位。背面只对对称的两脚贴片阻容做整板试算，缺背面净空、装配和原生面别核验时不写入。几何筛除 '+preview.rejected.length+' 组。</p>'+
    '<details><summary>查看各组试算结果与背面方案</summary>'+
    table('锚点|位移 x / y mm|转角|板面|试布|全板 mm|过孔|馈电 mm|估计代价',candidates)+
    nav(['完整记录','route/placement.json'])+'</details></section>';
}
function comparisonReport(root,original,plan,wet,a,b,d,preview){
  const name=d.selected==='candidate'?'采用调位版':'保留原版';
  const reasons={'via-count':'过孔数量未减少',gateOff:'下拉去回退步',feed:'馈电代价增加',entry:'入口去回退步',debug:'下载支路或去回代价增加','local-hops':'关键回路换层增加','board-budget':'总长或过孔增长超预算',bypass:'主控去耦变长或换层',
    ldoIn:'稳压器输入退步',ldoOut:'稳压器输出退步',gateLocal:'栅极局部退步','power-chain':'入口与馈电合计未缩短',target:'目标回路收益不足',overall:'整体收益不足'};
  const row=(label,f)=>[label,f(a),f(b)];
  const rows=[row('主控方向',v=>v.poses.find(p=>p.ref==='U1').angle+'°'),row('走线 mm',v=>v.lengthMm),
    row('过孔',v=>v.vias),row('去耦两端 mm',v=>v.functional.bypass.lengthMm),
    row('储能至去耦 mm',v=>v.functional.feed.lengthMm),row('参考地覆盖 %',v=>v.reference.actual.coveredPercent),
    ...wet.measured.map(t=>row(t.start+' 回到主控地 mm / 换层',v=>{
      const p=v.reference.returnPaths.find(r=>r.start===t.start).path;return p.projectedMm+' / '+p.transitions;
    })),...Object.keys(a.reference.actual.byNet).map(n=>row(escape(n)+' 最长缺口 mm',v=>v.reference.actual.byNet[n].maxSegmentGapMM)),
    ['目标代价',d.initial.targetCost,d.next.targetCost],['整板代价',d.initial.score,d.next.score]];
  return page(plan.spec.name+' · 重布比较',name,'同一份已同步无铜工程，两次独立关盘、重开、制造复验。',
    (preview?motionReport(a,b,preview):'')+'<section><h2>'+name+'</h2><p>重点核对 '+escape(d.target)+' 回地及相关信号。'+
    (d.reasons.length?'保留原因包括 '+d.reasons.map(s=>escape(reasons[s]??s+' 参考地缺口增大')).join('、'):'目标和整板代价均下降。')+
    '</p>'+nav(['选中工程',rel(root,d.board)],['原版',rel(root,path.join(original,'result.html'))],
      ['调位版','result.html'],['原理图与料号','source.html'],['择优证据','feedback.json'])+
    table('复验项|原版|调位版',rows)+'<p>代价越小越好，由路径长度、局部换层、信号参考地、过孔和整板线长加权计算。'+
    '敏感网另加保护。实铜测量不含板厚，不能证明回流电流分布或信号完整性。装配、固件与实物另验。</p></section>');
}
