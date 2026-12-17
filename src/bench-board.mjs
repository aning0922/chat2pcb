import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {stat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {chooseTrial,offlineScore,poseKey,placementSeeds} from './reroute-feedback.mjs';
import {boardDigest,projectRules} from './board-snapshot.mjs';
import {compareLayouts,criticalLoops,measureCopper,groundRepairs,denseRescue,polishDense} from './bench-trials.mjs';
import {compareAgent,agentSummary} from './bench-agent.mjs';
import {captureBindings,mechanicalReview} from './board-diagnostics.mjs';
import {parallelRisks} from './inspect-local.mjs';
import {refineParallel} from './parallel-power.mjs';
import {gapTrials} from './reference-feedback.mjs';
import {benchHtml,referenceHtml} from './bench-report.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
const label=z.string().min(1).max(100);
const mm=z.number().finite().min(0).max(300);
const dimension=z.number().finite().min(1).max(300);
const axis=z.number().finite().min(-300).max(300);
const input=z.object({
  eagleBoard:file.optional(),eagleSchematic:file.optional(),
  ruleSource:z.object({source:file,boardName:label.optional()}).strict().optional(),
  outputDirectory:file,boardName:label.optional(),source:file.optional(),fabrication:file.optional(),captureDirectory:file.optional(),
  priority:z.enum(['decoupling','vias','length']).default('decoupling'),
  compareAgent:z.boolean().optional(),agentRuleCapture:file.optional(),
  strategies:z.array(z.enum(['local','area','compact'])).min(1).max(3)
    .refine(items=>new Set(items).size===items.length).default(['local','area']),
  bidirectional:z.boolean().default(false),
  denseFeedback:z.boolean().optional(),polishDense:z.boolean().optional(),compactVariant:z.number().int().min(0).max(7).optional(),
  trimVias:z.boolean().default(true),
  gapControl:file.optional(),
  powerRefine:z.object({captureDirectory:file,parallel:z.literal(true).optional(),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
  congestion:z.enum(['off','auto','always']).default('auto'),
  groups:z.array(z.array(label).min(2).max(10)).max(4).default([]),
  groupRounds:z.number().int().min(0).max(8).default(4),
  reconnectNets:z.array(label).max(6).default([]),
  locked:z.array(label).max(30),primary:z.array(label).max(30).default([]),
  loops:z.array(z.tuple([label,label,label,label])).max(8).default([]),
  groundNets:z.array(label).max(20),
  groundPlane:z.object({net:label,gap:dimension,neck:dimension,stitchLimit:z.number().int().min(0).max(20).default(8),
    repairRounds:z.number().int().min(0).max(6).default(0),
    routeReturn:z.boolean().default(false),monitor:z.array(label).max(64).default([])}).strict().optional(),
  distances:z.array(z.object({from:label,to:label,maximum:mm.positive()}).strict()).max(64).default([]),
  keepouts:z.array(z.object({id:label,x:axis,y:axis,width:mm.positive(),height:mm.positive()}).strict()).max(32).default([]),
  rules:z.object({width:dimension,clearance:dimension.or(z.literal('native')).default('native'),edge:dimension,viaDiameter:dimension,
    viaDrill:dimension,widths:z.record(dimension).default({})}).strict(),
  partGapMM:mm,edgeGapMM:mm,step:dimension.min(2).max(30).default(8),
  detour:dimension.min(20).default(225),moveMM:mm.min(.1).max(10).default(1.25),
  states:z.number().int().min(1000).max(300000).default(160000),
  rounds:z.number().int().min(1).max(15).default(8)
}).strict().refine(o=>
  Number(!!o.captureDirectory)+Number(!!o.source)+Number(!!o.eagleBoard)===1&&
  (!o.boardName||!!o.source)&&!!o.source===!!o.fabrication&&!!o.eagleBoard===!!o.eagleSchematic&&
  (!o.agentRuleCapture||o.compareAgent===true)&&(!o.compareAgent||(!o.groundPlane&&!o.eagleBoard)));
const fail=(code,detail)=>Object.assign(Error(code),{code,detail});
const camScript=fileURLToPath(new URL('../scripts/bench-cam.py',import.meta.url));

export function projectPairGaps(pairs,config,rules){
  const defaults=Object.values(config?.config?.Physics?.['Differential Pair']??{}).filter(t=>t?.isSetDefault===true);
  const [rule]=defaults;
  if(defaults.length!==1||!['mm','mil'].includes(rule.unit))throw fail('DIFFERENTIAL_RULE_REQUIRED');
  const value=(k,field)=>{
    const t=rule.form?.[k],n=t?.data?.[1]?.[field];
    if(t?.status!==1||Object.keys(t.data??{}).join()!=='1'||!Number.isFinite(n)||n<=0)
      throw fail('DIFFERENTIAL_RULE_REQUIRED');
    return Number((n/(rule.unit==='mm'?.0254:1)).toFixed(6));
  };
  const minGapMil=value('diffPairSpacingTables','minValue');
  const lo=value('strokeWidthTables','minValue'),hi=value('strokeWidthTables','maxValue');
  const tolerance=rule.form.differentailPairLenTolerMax??rule.form.differentialPairLenTolerMax;
  const unit=rule.form.toleranceUnit;
  if(tolerance!=null&&(!Number.isFinite(tolerance)||tolerance<0||!['mm','mil'].includes(unit)))
    throw fail('DIFFERENTIAL_RULE_REQUIRED');
  const nets=new Set();
  return pairs.map(p=>{
    for(const net of [p.positive,p.negative]){
      const w=Object.hasOwn(rules.widths,net)?rules.widths[net]:rules.width;
      if(!net||nets.has(net)||w<lo||w>hi)throw fail('DIFFERENTIAL_WIDTH_OR_NET_CONFLICT',net);
      nets.add(net);
    }
    return {...p,minGapMil,...(tolerance==null?{}:{toleranceMil:Number((tolerance/(unit==='mm'?.0254:1)).toFixed(6))})};
  });
}

export function cam(payload){
  return new Promise((resolve,reject)=>{
    const child=execFile('uv',['run','--offline','--python','3.12','--script',camScript],
      {timeout:90000,maxBuffer:48*1024*1024,windowsHide:true},(err,out,stderr)=>{
        let result;
        try{result=JSON.parse(out);}catch{}
        if(err||result?.error||!result){
          const runtime=err?.code==='ENOENT'||/offline mode|No interpreter|No solution/i.test(stderr);
          reject(fail(runtime?'BENCH_CAM_RUNTIME':'BENCH_CAM_INVALID',result?.error??err?.code));
        }else resolve(result);
      });
    child.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e);});
    child.stdin.end(JSON.stringify(payload));
  });
}

export async function prepareReroute(requestFile,alignment,proof){
  const st=await stat(requestFile);
  if(!st.isFile()||st.size>262144)throw fail('BENCH_REQUEST_SIZE');
  const request=z.object({source:file,outputDirectory:file,boardName:label.optional(),
    sourceSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict().parse(JSON.parse(await readFile(requestFile,'utf8')));
  const {payload,...info}=await cam({...request,prepareReroute:true,alignment,...proof});
  if(request.sourceSha256&&request.sourceSha256!==info.sourceSha256)throw fail('SOURCE_CHANGED');
  const dest=request.outputDirectory;
  const copy=path.join(dest,'unrouted.epro');
  await mkdir(dest,{mode:0o700});
  await writeFile(copy,Buffer.from(payload,'base64'),{flag:'wx',mode:0o600});
  const hash=async name=>createHash('sha256').update(await readFile(name)).digest('hex');
  if(await hash(copy)!==info.copySha256||await hash(request.source)!==info.sourceSha256)throw fail('COPY_CHANGED');
  const result={status:'prepared',version:VERSION,copy,...info,nativeMutationRequested:false,
    manufacturingReady:false,requiresReimport:true};
  await writeFile(path.join(dest,'receipt.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  return result;
}

// Keep the real reopened baseline distinct from this search's earliest
// connected candidate. Disallow cross-board, rule, or endpoint substitutions.
async function powerBaseline(options,trials){
  const {captureDirectory:dir,sha256}=options.powerRefine;
  const root=path.dirname(dir);
  const load=async f=>JSON.parse(await readFile(f,'utf8'));
  const plan=await load(path.join(root,'review.json'));
  if(plan.captureDirectory!==dir||!['comparison','inspection'].some(k=>plan.comparisonDirectory===path.join(root,k)))
    throw fail('POWER_PRIOR_SCOPE');
  const previous=await load(path.join(plan.comparisonDirectory,'trials.json'));
  const profile=(await load(path.join(plan.comparisonDirectory,'result.json'))).profile;
  const review=await load(path.join(root,'review','review.json'));
  const summary=await load(path.join(dir,'summary.json'));
  const hash=createHash('sha256').update(await readFile(path.join(dir,'trial.eprj2'))).digest('hex');
  if(hash!==sha256||summary.sourceSha256!==hash||!summary.headless||!summary.resourceCleanup?.sessionNoLongerAlive||
    review.diskHash!==hash||!['verified','inspected'].includes(review.status)||review.strictErrors.length||
    review.remaining.length||review.geometryIssues.length||!review.persisted.matched||
    previous.blindGeometryDigest!==trials.blindGeometryDigest||
    ['sourceHashes','bounds','radius','links'].some(k=>boardDigest(previous[k])!==boardDigest(trials[k]))||
    ['locked','primary','rules','groundNets','spacingMil','distances','keepouts','edgeGapMM','partGapMM'].some(k=>
      boardDigest(profile[k])!==boardDigest(options[k])))throw fail('POWER_PRIOR_MISMATCH');
  const board=await cam({captureDirectory:dir});
  const loops=criticalLoops(board,trials.links),metrics=measureCopper(board,options.groundNets);
  if(board.hashes.fabrication!==summary.sha256||loops.status!=='measured'||
    boardDigest(loops)!==boardDigest(review.loops)||boardDigest(metrics)!==boardDigest(review.metrics))
    throw fail('POWER_PRIOR_NOT_MEASURED');
  const base={sha256,viaCount:metrics.vias,originalMM:metrics.lengthMM,loops};
  if(!options.powerRefine.parallel)return base;
  const old=previous.groups.find(x=>x.tag===review.tag);
  if(!old?.check?.eligible||!review.local?.matched||!profile.ruleSource||
     boardDigest(profile.ruleSource)!==boardDigest(options.ruleSource))throw fail('BRANCH_INPUT_MISMATCH');
  return {old,base,board,tag:review.tag};
}

const score=(g,priority)=>{
  const {lengthMM,otherVias,vias}=g.metrics;
  if(priority==='length')return [lengthMM,otherVias,vias];
  if(priority==='vias')return [vias,otherVias,lengthMM];
  return [g.loops.transitions??0,g.loops.worstMm??0,g.check.plane?.unsupportedMM??0,otherVias,vias,lengthMM];
};
export function rankTrials(candidates,priority){
  const valid=candidates.filter(g=>g.status==='found'&&g.check.eligible&&g.loops.status!=='unresolved');
  return valid.sort((a,b)=>{
    const x=score(a,priority),y=score(b,priority);
    for(let k=0;k<x.length;k++)if(Math.abs(x[k]-y[k])>.00001)return x[k]-y[k];
    return 0;
  })[0]??null;
}

export function summarize(data,options,trials,checks){
  if(checks.length!==trials.groups.length-1)throw fail('BENCH_CHECK_COUNT');
  for(const [i,g] of trials.groups.entries()){
    if(i){
      g.check=checks[i-1];
      if(g.check.plane){
        const p=g.check.plane;
        g.vias.push(...p.stitches);
        g.lines.push(...p.spokes);
        const ids=p.contactGroups;
        g.planeEdges=g.deferred.filter(d=>ids[d.from]?.some(k=>ids[d.to]?.some(v=>String(v)===String(k)))).length;
        g.connectedEdges+=g.planeEdges;
        if(g.connectedEdges!==g.coverage.demands)g.check.eligible=false;
      }
    }
    g.metrics=measureCopper(g,options.groundNets);
    g.loops=criticalLoops(g,trials.links);
    if(i&&g.loops.status==='unresolved')g.check.eligible=false;
  }
  const [a,b,c,...adjusted]=trials.groups.filter(g=>!g.reconnect&&!g.edgeOnlyReview&&!g.congestion);
  const congestion=trials.groups.filter(g=>g.congestion);
  const original=congestion.filter(g=>g.congestion.base==='B');
  for(const g of congestion)if(data.identity.edgeContacts?.length)g.check.eligible=false;
  const edges=trials.groups.filter(g=>g.edgeOnlyReview).map(g=>{
    g.check.eligible=false;
    const contacts=g.check.edgeApproaches;
    return {tag:g.tag,...g.edgeOnlyReview,landed:contacts.filter(t=>t.landed).length,
      total:data.identity.edgeContacts.length,contacts,connected:g.connectedEdges,demands:g.coverage.demands,
      missing:g.check.disconnected,remaining:g.check.remaining,issues:g.check.issueCount};
  }).sort((a,b)=>b.landed-a.landed||b.connected-a.connected||a.issues-b.issues);
  const reconnected=trials.groups.filter(g=>g.reconnect);
  const grouped=adjusted.filter(g=>/^(area\/|local\/)?group\//.test(g.tag));
  const repairs=adjusted.filter(g=>g.tag.startsWith('repair/'));
  const passing=c?[c,...adjusted,...congestion.filter(g=>g.congestion.base!=='B')]:[];
  const winner=rankTrials(passing,options.priority);
  const alternatives=Object.fromEntries(['decoupling','vias','length'].map(key=>[key,rankTrials(passing,key)]));
  const review=[];
  if(options.nativeSpacing)review.push('试布和复算使用原生默认间距矩阵，区分焊盘、走线、过孔与孔边。特殊规则仍需原生严格 DRC。');
  if(data.lines.some(([net,,,,,,width])=>Math.abs(width-(Object.hasOwn(options.rules.widths,net)?options.rules.widths[net]:options.rules.width))>.001))
    review.push('原版有不同线宽。各试算统一使用评测规则，未核定实际载流需求。');
  if(options.groundPlane)review.push('试算按当前板框重建双面实心地铜，未复制原版电源区、热焊盘和铺铜优先级。参考缺口按信号中心线在另一层的投影测量。');
  else if(data.pours)review.push('原版有铺铜，试算只走线。原版线长、地网孔数不能与试算直接排名。');
  if(data.identity.conservative?.length)review.push('异形焊盘使用保守包络，需复核实际铜边与间距。');
  if(data.identity.regions||data.identity.copperText||Object.keys(data.identity.extras??{}).length)
    review.push('原版的区域、铜字或附属图形按制造铜复核。离线候选不重建这些内容，需另查保留区和图形。');
  if(options.rules.differentialPairs?.length)review.push('按工程声明的 '+options.rules.differentialPairs.length+' 对网络检查最小线距。有原生长度差上限时，按每网各层实际走线总长度复算。阻抗、耦合和传播时延仍需另验。');
  if(data.identity.protectedVias?.length)review.push('保留 '+data.identity.protectedVias.length+' 个锁定无网过孔。位置、孔径、铜环和钻孔须在每次重开时匹配。');
  if(data.identity.outlineSlots)review.push('板框内有 '+data.identity.outlineSlots+' 处开孔。异形切口用外包矩形避让，按实际轮廓复算。');
  if(data.identity.npth)review.push('非金属化孔槽按 NC 端点和刀径避让。'+
    (data.identity.slotRulesMM?'已读取原生槽区间距矩阵。':'缺少原生槽区间距矩阵，离线比较只按评测间距，不能用于原生放行。'));
  if(congestion.some(g=>g.congestion.access?.length))
    review.push('检测到有网孔的焊盘直径与钻径相同。局部试布在孔外汇合并单线接孔，按钻后剩余铜重新核对。孔壁电镀和实际焊盘工艺仍需确认。');
  if(data.identity.castellations){
    const r=data.identity.castellations;
    review.push('半孔预检中 '+r.measuredWithoutFlags+'/'+r.contacts.length+' 个直边接点未触发几何提示。'+
      '圆角、板厚、孔壁镀层、板厂要求和原生错误仍须独立确认。');
  }
  if(data.identity.edgeContacts?.length){
    const contacts=data.identity.edgeContacts;
    review.push('检测到 '+contacts.length+' 个与板边相交的孔，其中 '+contacts.filter(v=>v.portMil).length+
      ' 个有双面铜环和板内接入点。按板内端点试布，保留严格板边错误，未授予半孔制造豁免。');
  }
  for(const model of data.identity.footprintOverrides??[]){
    const padNote=model.libraryPresent?'对照项目内封装，缺少的脚号为 '+(model.missingNumbers.join('、')||'无')+
      '，另有 '+Object.keys(model.multiplicity).length+' 个脚号的焊盘数量不同。':'工程未附该库封装。';
    review.push(model.ref+' 使用局部封装。'+padNote+'保留 PCB 当前模型。');
  }
  if(data.identity.standalonePads||data.identity.pcbOnly?.length||data.identity.schematicOnly?.length)
    review.push('原理图与 PCB 有待核对端点，按 PCB 端点单独试算。');
  if(data.connectivity.floatingIslands)review.push('制造铜中有 '+data.connectivity.floatingIslands+' 个未绑定焊盘的铜岛。');
  if(data.identity.source==='eagle-xml')review.push('EAGLE 设计源文件已逐脚对照原理图。没有制造包，未核实原版实铜、板厂规则及封装图形。');
  if(data.connectivity.holesWithoutAnnulus.length)review.push('有无铜环的空孔，需单独核对机械用途。');
  if(data.components.some(c=>!c.bounds))review.push('部分器件只有焊盘外接框，装配包络未验证。');
  if(data.connectivity.unresolved?.length||data.connectivity.opens?.length||data.connectivity.shorts?.length)
    review.push('原版连通性有未解决项，禁止以此结果认定基准合格。');
  if(b.check.internalGaps?.length)review.push('原封装内部有小于试验间距的焊盘对，已计入几何问题，未放宽规则。');
  if(!winner)review.push('未找到通过几何核对的完整重排方案。');
  const row=g=>g?{tag:g.tag,strategy:g.strategy,...g.metrics,loopMm:g.loops.worstMm??null,connected:g.connectedEdges,
    demands:g.coverage?.demands,remaining:g.check?.remaining,geometricIssues:g.check?.issueCount,
    geometryPass:g.check?.eligible,states:g.states,planeEdges:g.planeEdges,
    plane:g.check?.plane?{stitches:g.check.plane.stitches.length,returnGroups:g.check.plane.returnGroups,
      discardedIslands:g.check.plane.discardedIslands,areaMM2:g.check.plane.areaMM2,
      unsupportedMM:g.check.plane.unsupportedMM,monitoredMM:g.check.plane.monitoredMM,
      longestGapMM:g.check.plane.longestGapMM}:undefined}:null;
  const risks=new Map(congestion.map(g=>[g,g.status==='found'?parallelRisks(g):[]]));
  const attempts=congestion.map(g=>({...row(g),base:g.congestion.base,step:g.congestion.step,
    viaTrim:g.viaTrim,parallelPairs:risks.get(g),initial:g.congestion.initial,missing:g.congestion.missing,
    landed:g.check.edgeApproaches?.filter(t=>t.landed).length??0,
    extraIssues:g.check.issueCount-g.check.issues.filter(i=>i[0]==='PLATED_EDGE_REVIEW').length,
    transactions:g.congestion.repairs.length,committed:g.congestion.repairs.filter(r=>r.ok).length,
    displaced:g.congestion.repairs.filter(r=>r.ok&&r.removed.length).length}));
  const diagnostic=attempts.slice().sort((a,b)=>a.extraIssues-b.extraIssues||a.remaining-b.remaining||
    b.connected-a.connected||b.landed-a.landed||(a.loopMm??Infinity)-(b.loopMm??Infinity)||a.vias-b.vias)[0];
  // A/B are the immutable controls. A motion trial must actually use its new anchor.
  const eligible=options.mechanicalTrial?congestion.filter(g=>g.congestion.base!=='B'):congestion;
  const best=rankTrials(eligible,options.priority);
  const riskLimit=options.nativeSpacing&&(data.identity.contourMil||options.denseFeedback)?
    Math.min(...eligible.filter(g=>g.check.eligible&&g.status==='found'&&g.loops.status!=='unresolved')
      .map(g=>risks.get(g).length)):0;
  // A quality trial has a strict per-leg gate. Give priority to shorter
  // approved loops and fewer vias. The native persistence gate stays mandatory.
  const improved=eligible.filter(g=>g.quality&&g.check.eligible&&g.status==='found'&&g.loops.status!=='unresolved');
  const inspection=trials.reference?eligible.find(g=>g.tag===trials.reference.selected&&g.check.eligible):improved.length?improved.sort((a,b)=>{
    const rank=g=>options.priority==='length'?[g.metrics.lengthMM,g.metrics.vias]:
      options.priority==='vias'?[g.metrics.vias,g.loops.worstMm??0]:
      [g.loops.transitions??0,g.loops.worstMm??0,g.metrics.vias];
    const x=rank(a),y=rank(b);
    for(let i=0;i<x.length;i++)if(Math.abs(x[i]-y[i])>.00001)return x[i]-y[i];
    return risks.get(a).length-risks.get(b).length||a.metrics.lengthMM-b.metrics.lengthMM;
  })[0]:rankTrials(eligible.filter(g=>risks.get(g).length===riskLimit),options.priority)??best;
  const local=inspection??congestion.find(g=>g.tag===diagnostic?.tag);
  const {eagleBoard,eagleSchematic,agentRuleCapture,captureDirectory,source,fabrication,outputDirectory,...profile}=options;
  const baselineKnown=!eagleBoard&&!data.connectivity.unresolved.length&&!data.connectivity.opens.length&&!data.connectivity.shorts.length;
  const status=winner&&b.check.eligible?(baselineKnown?'evaluated':eagleBoard?'source_comparison':'incomplete'):'incomplete';
  return {version:VERSION,status,scope:options.groundPlane?'offline-two-layer-solid-ground':'offline-two-layer-trace-only',writable:false,nativeMutationRequested:false,
    strictDrc:null,manufacturingReady:false,profile,profileSha256:boardDigest(profile),
    sourceHashes:data.hashes,blindGeometryDigest:trials.blindGeometryDigest,
    counts:{components:data.components.length-(data.identity.standalonePads??0),
      endpoints:data.components.reduce((n,c)=>n+c.pads.length,0),nets:b.coverage.nets,pours:data.pours},
    forced:data.forced,identity:data.identity,authorCopper:data.connectivity,review,
    sourceKind:eagleBoard?'eagle':source?'exchange':'capture',A:row(a),B:row(b),C:row(c),D:row(winner),
    orderOnly:row(adjusted.find(g=>g.tag==='priority')),
    groupAttempts:grouped.length,groupBest:row(rankTrials(grouped,options.priority)),
    repairAttempts:repairs.length,repairBest:row(rankTrials(repairs,options.priority)),
    E:row(rankTrials(reconnected,options.priority)),reconnectAttempts:reconnected.map(g=>({...row(g),change:g.reconnect})),byPriority:Object.fromEntries(Object.entries(alternatives).map(([k,v])=>[k,row(v)])),
    adjustmentAttempts:adjusted.length,adjustmentStates:adjusted.reduce((sum,g)=>sum+g.states,0),
    strategies:(trials.strategies??[]).map(info=>{
      const pool=passing.filter(g=>g.strategy===info.strategy);
      return {...info,attempts:pool.length,initial:row(pool[0]),best:row(rankTrials(pool,options.priority))};
    }),
    edgeReview:edges[0],edgeTrialCount:edges.length||undefined,
    congestion:attempts.length?{attempts,trimStates:trials.trimStates??0,
      states:attempts.filter(r=>!r.viaTrim).reduce((n,r)=>n+r.states,0)+(trials.trimStates??0),
      diagnostic,best:row(best),inspection:row(inspection),planDigest:boardDigest(local)}:undefined,
    preferred:row(rankTrials([b,...original,...passing],options.priority)),
    focus:trials.focus,blocked:trials.blocked};
}

export async function benchmarkBoard(requestFile,feedback,mechanicalTrial,exchange){
  const info=await stat(requestFile);
  if(!info.isFile()||info.size>262144)throw fail('BENCH_REQUEST_SIZE');
  const raw=JSON.parse(await readFile(requestFile,'utf8'));
  if(raw?.cutoutReview===true){
    const coordinate=z.number().finite().min(-10000).max(10000);
    const member=z.string().min(1).max(512);
    const request=z.object({cutoutReview:z.literal(true),fabrication:file,outputDirectory:file,
      minimumMM:z.number().min(.001).max(20),films:z.object({outline:member,top:member,bottom:member,
        drills:z.array(member).min(1).max(8)}).strict(),
      targets:z.array(z.object({ref:label,contourMM:z.array(z.tuple([coordinate,coordinate])).min(4).max(2048)})
        .strict()).min(1).max(256).refine(a=>new Set(a.map(x=>x.ref)).size===a.length)}).strict().parse(raw);
    const data=await cam(request);
    const result={...data,scope:'named-polygon-cutouts',status:data.passed===request.targets.length?'inspected':'incomplete',
      writable:false,nativeMutationRequested:false,manufacturingReady:false,version:VERSION,
      targetDigest:boardDigest(request.targets),films:request.films};
    await mkdir(request.outputDirectory,{mode:0o700});
    await writeFile(path.join(request.outputDirectory,'result.json'),JSON.stringify(result,null,2)+'\n',
      {flag:'wx',mode:0o600});
    return {...result,outputDirectory:request.outputDirectory};
  }
  if(raw?.referenceOnly===true){
    const request=z.object({referenceOnly:z.literal(true),source:file,fabrication:file,outputDirectory:file}).strict().parse(raw);
    const {artwork,...info}=await cam(request);
    const status=info.opens.length||info.shorts.length||info.unresolved.length||info.unboundIslands?'incomplete':'inspected';
    const summary={...info,status,version:VERSION,nativeMutationRequested:false};
    const dest=request.outputDirectory;
    await mkdir(dest,{mode:0o700});
    for(const [name,body]of [['comparison.html',referenceHtml(summary,artwork)],['result.json',JSON.stringify(summary,null,2)+'\n']])
      await writeFile(path.join(dest,name),body,{flag:'wx',mode:0o600});
    return {...summary,outputDirectory:dest};
  }
  const options=input.parse(raw);
  if(mechanicalTrial){
    if(!options.captureDirectory||feedback||options.compareAgent||options.groundPlane||options.congestion!=='always')
      throw fail('MECHANICAL_TRIAL_SCOPE');
    options.mechanicalTrial=mechanicalTrial;
  }
  const dest=options.outputDirectory;
  if(options.rules.clearance==='native'){
    if(!options.captureDirectory||options.groundPlane||options.agentRuleCapture)throw fail('NATIVE_SPACING_CAPTURE_REQUIRED');
    options.nativeSpacing=true;
  }
  if(options.ruleSource){
    if(!options.nativeSpacing||exchange&&(options.ruleSource.source!==exchange.source||
      options.ruleSource.boardName!==exchange.boardName))throw fail('RULE_SOURCE_MISMATCH');
    exchange=options.ruleSource;
  }
  const data=await cam(options);
  if(options.nativeSpacing){
    const raw=await readFile(path.join(options.captureDirectory,'routing.json'));
    const config=JSON.parse(raw).ruleConfiguration;
    const projected=projectRules(config,{allowMil:true});
    if(!projected||!data.identity.spacingMil||createHash('sha256').update(raw).digest('hex')!==data.hashes['routing.json'])
      throw fail('NATIVE_SPACING_UNAVAILABLE');
    options.spacingMil=data.identity.spacingMil;
    options.rules.clearance=projected.clearanceMil;
    if(exchange){
      const src=await cam({trackBindings:true,source:exchange.source,boardName:exchange.boardName});
      if(options.ruleSource){
        const receipt=JSON.parse(await readFile(path.join(options.captureDirectory,'imported.json'),'utf8'));
        if(receipt.sourceSha256!==src.sha256)throw fail('RULE_SOURCE_MISMATCH');
      }
      const widths=options.rules.widths;
      for(const [net,rule] of Object.entries(src.bindings)){
        const name=config.config.Physics.Track[rule.profile];
        const form=name?.form?.data;
        const units=v=>Number((v/(name.unit==='mm'?.0254:1)).toFixed(6));
        if(!['mm','mil'].includes(name?.unit)||name.form?.status!==1||Object.keys(form??{}).join()!=='1'||
           ['min','default','max'].some(k=>units(form[1][k+'Value'])!==rule[k]))
          throw fail('NET_CLASS_RULE_CHANGED',net);
        if(!Object.hasOwn(widths,net))Object.defineProperty(widths,net,{value:rule.default,enumerable:true});
        const w=widths[net];
        if(!(w>=rule.min&&w<=rule.max&&w>=1&&w<=300))throw fail('NET_CLASS_WIDTH_CONFLICT',net);
      }
      if(src.pairs.length)options.rules.differentialPairs=projectPairGaps(src.pairs,config,options.rules);
      options.sourceRules=src;
    }
  }
  if(data.identity.lockedCopper?.length)throw fail('BENCH_PROTECTED_COPPER',data.identity.lockedCopper);
  if(options.nativeSpacing&&options.denseFeedback===undefined&&!mechanicalTrial&&
    data.components.reduce((n,c)=>n+c.pads.length,0)>=96)options.denseFeedback=true;
  const trials=compareLayouts(data,options,feedback);
  const checks=await cam({...options,trials});
  const dense=denseRescue(data,options,trials,checks);
  if(dense.length){
    const verified=await cam({...options,trials:{...trials,groups:[trials.groups[0],...dense]}});
    checks.push(...verified);
    trials.groups.push(...dense);
  }
  const parallel=options.powerRefine?.parallel;
  if(parallel&&(!options.ruleSource||!options.nativeSpacing||options.gapControl||!options.loops.length||
    options.compareAgent||options.groundPlane||options.congestion!=='always'||feedback||mechanicalTrial))
    throw fail('BRANCH_PROFILE_SCOPE');
  if(options.powerRefine&&!parallel){
    if(feedback||mechanicalTrial||!options.nativeSpacing||!options.denseFeedback||!options.trimVias||
      !options.loops.length||options.rules.differentialPairs?.length)throw fail('POWER_PROFILE_SCOPE');
    trials.powerBaseline=await powerBaseline(options,trials);
  }
  const polished=feedback||parallel?[]:polishDense(data,options,trials,checks);
  if(polished.length){
    const verified=await cam({...options,trials:{...trials,groups:[trials.groups[0],...polished]}});
    checks.push(...verified);
    trials.groups.push(...polished);
  }
  const repairs=groundRepairs(data,options,trials,checks);
  if(repairs.length){
    const verified=await cam({...options,trials:{...trials,groups:[trials.groups[0],...repairs]}});
    checks.push(...verified);
    trials.groups.push(...repairs);
  }
  if(options.rules.differentialPairs?.some(p=>p.toleranceMil!=null)){
    const pool=trials.groups.slice(1).flatMap((g,i)=>{
      const check=checks[i];
      if(g.status!=='found'||check.remaining||!check.issueCount||check.issueCount!==check.issues.length||
        !check.issues.every(x=>x[0]==='DIFFERENTIAL_LENGTH'))return [];
      const item={...g,check:{...check,eligible:true},metrics:measureCopper(g,options.groundNets),loops:criticalLoops(g,trials.links)};
      return item.loops.status==='unresolved'?[]:[item];
    });
    const pending=[];
    for(const avoid of [true,false]){
      const choices=pool.filter(g=>!avoid||!parallelRisks(g).length);
      for(let i=0;i<4&&choices.length;i++){
        const best=rankTrials(choices,options.priority);
        if(!best)break;
        choices.splice(choices.indexOf(best),1);
        if(!pending.includes(best))pending.push(best);
      }
    }
    const verify=(groups,tunePairs)=>cam({...options,tunePairs,trials:{...trials,groups:[trials.groups[0],...groups]}});
    if(pending.length){
      const adjusted=await verify(pending,true);
      const extra=adjusted.flatMap(({lines,edits,...info},i)=>{
        if(!edits.length||info.after.some(p=>!p.passed))return [];
        const {check,metrics,loops,...base}=pending[i];
        const congestion=base.congestion??{base:base.tag,step:options.step,initial:base.connectedEdges,
          repairs:[],missing:[],access:[]};
        return [{...base,tag:base.tag+'/length',lines,congestion,
          tuning:{parent:base.tag,edits,...info}}];
      });
      if(extra.length){
        checks.push(...await verify(extra,false));
        trials.groups.push(...extra);
      }
    }
  }
  if(parallel){
    const prior=await powerBaseline(options,trials);
    const readInput=async name=>readFile(path.join(options.captureDirectory,name+'.json'));
    const record=JSON.parse(await readInput('result'));
    if(record.status!=='captured'||record.sourceHash!==options.sourceRules.sha256||!record.pair?.matched||
       ['onlySchematic','onlyPcb','refs','missing','extra','different','overrides'].some(k=>record.pair[k]?.length!==0))
      throw fail('BRANCH_UNPAIRED_INPUT');
    const paired=async name=>{
      const bytes=await readInput(name),hash=createHash('sha256').update(bytes).digest('hex');
      if(hash!==record.files[name]||name==='routing'&&hash!==trials.sourceHashes['routing.json'])
        throw fail('BRANCH_INPUT_CHANGED');
      return JSON.parse(bytes);
    };
    const logical=await paired('schematic-net');
    await paired('pcb-net');
    const regions=(await paired('routing')).objects.filter(o=>o.kind==='Region');
    await refineParallel({data,options,trials,checks,prior,logical,regions,cam});
  }
  if(options.gapControl){
    if(options.powerRefine||options.groundPlane||feedback||mechanicalTrial||options.compareAgent)throw fail('GAP_MODE');
    const next=await gapTrials(data,options,trials,cam);
    checks.push(next.check);trials.groups.push(next.group);
  }
  const summary=summarize(data,options,trials,checks);
  if(trials.reference)summary.reference=trials.reference;
  if(trials.dense)summary.dense=trials.dense;
  if(trials.quality)summary.quality=trials.quality;
  summary.mechanical=mechanicalReview(data,options,trials.blocked);
  for(const p of summary.mechanical.holes)if(p.shortfallMM>0)
    summary.review.push(p.ref+' 机械孔距板边 '+p.gapMM+' mm，原生规则要求 '+p.requiredMM+' mm，差 '+p.shortfallMM+' mm。不能按半孔处理。');
  for(const t of summary.mechanical.intrusions)
    summary.review.push(t.land+' 的焊盘投影进入 '+t.opposingBody+' 的对面外形或装配间距，需要核对安装尺寸。');
  if(options.captureDirectory){
    const binding=await captureBindings(options.captureDirectory,data.hashes);
    if(binding){
      summary.bindings=binding;
      for(const a of binding.aliases)summary.review.push('原理图位号 '+a.to+' 与 PCB 位号 '+a.from+' 不一致，需核对同一器件的身份和封装。');
      for(const p of binding.absent)summary.review.push(p.ref+' 缺少焊盘 '+p.number+'（'+p.name+'），'+(p.net?'原理图网络 '+p.net:'原理图网表未列网络')+'。');
      for(const e of binding.issues)summary.review.push(e.ref+' 的原理图与 PCB 身份未能唯一核对。');
    }
  }
  if(feedback){
    const {reason,previous,seen}=feedback;
    const pick=chooseTrial(trials.groups.slice(1),reason,previous,seen);
    summary.offlinePreferred=summary.preferred;
    summary.preferred=pick?{tag:pick.tag,strategy:pick.strategy,...pick.metrics,loopMm:pick.loops.worstMm??null,
      connected:pick.connectedEdges,demands:pick.coverage.demands,geometryPass:true,remaining:0}:null;
    summary.feedback={reason,excludedPoses:[...seen],previous:poseKey(previous),
      score:pick?offlineScore(pick,reason,previous):null,
      targetedTrials:trials.groups.filter(g=>g.strategy==='feedback').length};
  }
  let agent;
  if(options.compareAgent){
    agent=await compareAgent(data,options,trials,groups=>cam({...options,trials:{sourceHashes:trials.sourceHashes,
      bounds:trials.bounds,radius:trials.radius,groups:[trials.groups[0],...groups]}}));
    summary.agent=agentSummary(agent);
  }
  if(options.denseFeedback&&!feedback&&!mechanicalTrial){
    summary.placementSeeds=placementSeeds(summary,trials);
    if(summary.placementSeeds.length)summary.review.push('本地路径未布通，仅保留布局供原生引擎重新尝试。不会写入部分走线。');
  }
  const html=benchHtml(summary,trials,data.films,agent);
  // No implicit reuse of previous experiment directories, including symlinks.
  await mkdir(dest,{mode:0o700});
  for(const [name,body] of [...(agent?[['agent.json',agent]]:[]),['trials.json',trials],['comparison.html',html],['result.json',summary]]){
    await writeFile(path.join(dest,name),typeof body==='string'?body:JSON.stringify(body,null,2)+'\n',
      {flag:'wx',mode:0o600});
  }
  return {...summary,outputDirectory:dest};
}
