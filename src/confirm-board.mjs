// Start with a fresh hidden inspection or re-audit an existing one, then
// expose only proven interventions. Confirmation never licenses release.
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {z} from 'zod/v3';
import {rerouteBoard,rerouteInput} from './reroute-board.mjs';
import {cam} from './bench-board.mjs';
import {reviewReroute} from './bench-reopen.mjs';
import {compatibilityBoard,verifyProposalDelta,verifyReimport,remapBenchmark} from './compat-board.mjs';
import {edgeBoard,requireEdgeGeometry,localSpacing} from './edge-board.mjs';
import {fitBoard,fitInput} from './fit-board.mjs';
import {risk,physicalLimit,edgeOptions,fitOptions,repairOptions,inferEdits,previewLimits,checkAssemblyHeight} from './confirmation-options.mjs';
import {read,store,file,need,same,checkFiles,evidenceSet,sealCase,readCase,readStatus,overview,
  acceptDecision,decisionInput} from './confirmation-record.mjs';
import {reviewPage} from './confirmation-page.mjs';

const height=z.number().finite().positive().max(10000).multipleOf(.000001);
const label=z.string().trim().min(1).max(256);
const heightSpec=z.object({boardMM:height,limitMM:height,
  parts:z.array(z.object({ref:label,supplierId:label,part:label,heightMM:height}).strict()).min(1).max(128)}).strict();
const start=z.object({
  action:z.literal('start'),mode:z.enum(['user','rehearsal']).default('user'),
  runRequest:file,outputDirectory:file,reuseRun:z.boolean().default(false),
  captureDirectory:file.optional(),previewDirectory:file.optional(),
  assemblyHeight:heightSpec.optional(),
  maxBoreMM:z.number().nonnegative().max(1).optional(),
  motion:fitInput.shape.motion.or(z.literal(false)).optional(),paths:fitInput.shape.paths,limit:fitInput.shape.limit
}).strict();
const status=z.object({action:z.literal('status'),caseDirectory:file}).strict();
const request=z.discriminatedUnion('action',[start,status,decisionInput]);
const names=['pcb-document','routing','connectivity','drc','pcb-net','schematic-net'];
const total=rows=>rows.reduce((s,r)=>s+r.count,0);
const load=(dir,k)=>read(path.join(dir,k+'.json'));
const join=path.join;
const count=review=>({strictErrors:total(review.strictErrors),comparison:review.comparison,
  openNets:review.copper.opens,shorts:review.copper.shorts,unresolved:review.copper.unresolved,
  loops:review.loops,metrics:review.metrics,diskHash:review.diskHash});
const info=async dir=>({doc:await load(dir,'pcb-document'),routing:await load(dir,'routing'),
  connectivity:await load(dir,'connectivity')});

async function captureProof(files,dir,digest,boardName){
  const proof=await load(dir,'result'),summary=await load(dir,'summary');
  need(proof.status==='captured'&&proof.sourceHash===digest&&(!boardName||proof.boardName===boardName)&&
    summary.boardName===proof.boardName&&summary.status==='ok'&&summary.headless&&summary.sourceUnchanged&&
    summary.resourceCleanup?.sessionNoLongerAlive&&summary.sha256===proof.fabrication,'CASE_CAPTURE_MISMATCH');
  for(const k of names)await files.pin(join(dir,k+'.json'),proof.files[k]);
  await files.pin(join(dir,'fabrication.zip'),proof.fabrication);
  await files.pin(join(dir,'result.json'));
  await files.pin(join(dir,'summary.json'));
  return proof;
}

async function inspect(q,files,adapter,hash){
  const dir=q.outputDirectory;
  await files.pin(q.runRequest);
  const run=rerouteInput.parse(await read(q.runRequest));
  need(run.action==='inspect-local'&&!run.alignDesignators,'CASE_LOCAL_INPUT_REQUIRED');
  const root=q.reuseRun?run.outputDirectory:join(dir,'baseline');
  need(!q.reuseRun||(!dir.startsWith(root+path.sep)&&dir!==root),'CASE_SEPARATE_DIRECTORY');
  const sourceHash=await files.pin(run.source);
  await files.pin(run.hostProject);
  await files.pin(run.benchmarkRequest);
  const profile=await read(run.benchmarkRequest);
  need(profile.captureDirectory&&!profile.source&&!profile.groundPlane&&!profile.compareAgent,'CASE_TRACE_INPUT_REQUIRED');
  if(!q.reuseRun){
    need(adapter?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
    try{await rerouteBoard({...run,outputDirectory:root},adapter,hash);}
    catch(e){if(e.code!=='LOCAL_GEOMETRY_CHECK')throw e;}
  }
  const original=await load(root,'selection');
  const saved=await load(root,'benchmark');
  need(same(saved,{...profile,outputDirectory:join(root,'comparison')})&&original.inspectionOnly&&
    original.selected===null&&original.manufacturingReady===false,'CASE_ORIGINAL_SCOPE');
  const comparison=await load(join(root,'comparison'),'result');
  for(const k of ['pcb-document.json','routing.json','fabrication'])
    await files.pin(join(profile.captureDirectory,k==='fabrication'?'fabrication.zip':k),comparison.sourceHashes[k]);
  if(comparison.bindings?.connectivitySha256)
    await files.pin(join(profile.captureDirectory,'connectivity.json'),comparison.bindings.connectivitySha256);
  const geometry=await load(join(root,'comparison'),'trials');
  const raw={bounds:geometry.bounds,source:run.source,sourceHash,hostProject:run.hostProject,benchmarkRequest:run.benchmarkRequest,
    boardName:run.boardName,root,profile};
  let review;
  if(original.status==='blocked'){
    need(original.nativeMutationRequested===false&&original.code==='LOCAL_GEOMETRY_CHECK',
      'CASE_UNVERIFIED_BLOCKER');
    raw.baseline={status:'blocked',code:original.code,mechanical:original.mechanical,blocked:original.blocked};
  }else{
    const receipt=await load(join(root,'prepared'),'receipt');
    need(receipt.sourceSha256===sourceHash&&(!run.boardName||receipt.boardName===run.boardName),'CASE_SOURCE_MISMATCH');
    raw.boardName=receipt.boardName;
    const meta=await load(root,'review');
    need(meta.captureDirectory===join(root,'capture')&&[join(root,'comparison'),join(root,'inspection')].includes(
      meta.comparisonDirectory),'CASE_REVIEW_LOCATION');
    raw.reviewRequest=join(root,'review.json');
    review=await reviewReroute(await store(dir,'check-input',{...meta,outputDirectory:join(dir,'check')}),cam);
    need(review.inspectionOnly&&review.diskHash===original.diskHash&&review.status===original.status&&
      same(review.geometryIssues,original.geometryIssues)&&same(review.strictErrors,original.strictErrors),
      'CASE_REVIEW_MISMATCH');
    raw.baseline={status:review.status,...count(review),geometry:review.geometryIssues};
  }
  await files.pinFolder(root);
  return {raw,review,original};
}

function blocked(text){
  return {kind:'manual',title:'需要补充约束或修复工程',risks:[risk('manual',text)],facts:[],details:[],
    choices:[],remaining:['保留当前文件。更新资料后重新发起检查，无法用确认跳过未通过的工程检查。']};
}

async function planChange(q,raw,review,original,files,adapter,hash){
  const dir=q.outputDirectory,diag=join(dir,'diagnostics');
  const destination=k=>join(diag,k);
  const {source,sourceHash,hostProject,profile,benchmarkRequest}=raw;
  if(review?.status==='inspected')return {kind:'clean',title:'常规工程检查通过',risks:[],
    facts:[['严格错误',String(total(review.strictErrors))],['过孔',String(review.metrics.vias)],['总铜长',review.metrics.lengthMM.toFixed(2)+' mm']],
    choices:[],details:[],remaining:['无特殊工艺或机械变更待确认。制造检查另行进行。']};
  if(review?.geometryIssues.includes('PLATED_EDGE_REVIEW')){
    if(!review.mechanical.attribution?.fullyAttributed||review.geometryIssues.length!==1||
      review.comparison!=='matched')return blocked('板边错误未能全部对应到指定的通孔，或存在其他阻断。请先核对错误对象及网表。');
    const screen=await edgeBoard({action:'screen',reviewRequest:raw.reviewRequest,outputDirectory:destination('edge')},adapter,hash);
    requireEdgeGeometry(screen.screen,screen.scope);
    const base=await load(join(raw.root,'capture'),'routing');
    const rule=localSpacing(base.ruleConfiguration);
    const option=edgeOptions(screen,rule.changes);
    return {...option,context:{reviewRequest:raw.reviewRequest,hash:screen.sourceHash,controlId:option.controlId,
      terminals:screen.scope.map(r=>r.id)},remaining:['成品厚度、孔壁金属化和板边加工仍须确认。',physicalLimit]};
  }
  if(review&&(review.copper.opens.length||review.copper.shorts.length||review.copper.unresolved.length||
    review.geometryIssues.some(k=>k!=='FIXED_THROUGH_BODY_REVIEW')||
    review.strictErrors.some(e=>!/netlist/i.test(e.name))))
    return blocked('仍有未连、短路、未解析通路、几何或间距错误。先修正电气问题，再生成方案。');
  const captureDirectory=q.captureDirectory??destination('origin');
  if(!q.captureDirectory)await compatibilityBoard({action:'capture',source,hostProject,boardName:raw.boardName,
    outputDirectory:captureDirectory},adapter);
  const proof=await captureProof(files,captureDirectory,sourceHash,raw.boardName);
  if(!raw.boardName)raw.boardName=proof.boardName;
  const boardName=raw.boardName;
  const holes=original.mechanical?.holes??review?.mechanical.assembly?.holes??[];
  const hits=original.mechanical?.intrusions??review?.mechanical.assembly?.intrusions??[];
  const limits=previewLimits({holes,hits:hits.length?hits:proof.pinProjection??[],locked:profile.locked,
    bounds:raw.bounds,motion:q.motion,maxBoreMM:q.maxBoreMM});
  const edits=inferEdits(proof.pair,holes,limits.maxBoreMM);
  const needsMotion=original.mechanical?.requiresAssemblyReview||review?.geometryIssues.includes('FIXED_THROUGH_BODY_REVIEW')||
    proof.pinProjection?.length;
  const gap=holes.find(h=>h.shortfallMM>0);
  if(gap&&!edits?.boreTrial)return blocked(gap.ref+' 到板边仅 '+gap.gapMM+' mm，要求 '+gap.requiredMM+
    ' mm。请核实孔位和允许移动上限 maxBoreMM，再生成候选。');
  if(needsMotion&&!limits.motion)return blocked('穿板焊盘与对面器件存在装配风险。请指定可试移接口、方向及最大距离 motion。');
  const context={source,captureDirectory,boardName,hostProject,benchmarkRequest,edits};
  let proposal;
  if(edits){
    proposal=await compatibilityBoard({action:'prepare',source,captureDirectory,boardName,
      edits,outputDirectory:destination('proposal')});
    context.proposalHash=proposal.sha256;
  }
  if(!needsMotion){
    if(!proposal)return blocked('当前错误没有可证明等价的自动修复。核对引脚、封装和规则后重新检查。');
    const option=repairOptions(proposal);
    const bore=proposal.changes.some(c=>c.kind==='mounting-hole-hypothesis');
    option.details.push(...limits.notes);
    return {...option,context:{...context,bore},remaining:[bore?'安装孔和机壳配合待核。':'实物料号和装配用途待核。',physicalLimit]};
  }
  const preview=q.previewDirectory??(proposal?destination('preview'):captureDirectory);
  if(proposal&&!q.previewDirectory)await compatibilityBoard({action:'capture',source:proposal.copy,
    hostProject,boardName,outputDirectory:preview},adapter);
  const captured=await captureProof(files,preview,proposal?.sha256??sourceHash,boardName);
  if(proposal){
    verifyReimport(proof,captured,proposal);
    const delta=verifyProposalDelta(await info(captureDirectory),await info(preview),proposal.changes);
    await store(diag,'delta',delta);
  }
  need(captured.errors.length===0&&captured.bindings.comparison==='matched','CASE_PREVIEW_UNRESOLVED');
  const changes=proposal?.changes??[];
  const template=await store(diag,'profile',{...remapBenchmark(profile,changes),captureDirectory:preview,congestion:'always'});
  const args={source:proposal?.copy??source,captureDirectory:preview,benchmarkRequest:template,hostProject,
    motion:limits.motion,paths:q.paths,limit:q.limit};
  const plan=await fitBoard({...args,action:'plan',outputDirectory:destination('fit')},adapter,hash);
  if(!plan.shortlist.length)return blocked('在允许位移范围内没有完整的可布通方案。请调整结构范围或重新核对封装外形。');
  const anchor=(await load(preview,'pcb-document')).components.find(c=>c.designator===limits.motion.ref);
  const option=fitOptions(plan,changes,(await load(destination('fit'),'intent')).initial,anchor);
  option.details.push(...limits.notes);
  return {...option,context:{args,proposalHash:proposal?.sha256??sourceHash,
      finalists:plan.shortlist.map(i=>plan.candidates.find(p=>p.index===i))},
    remaining:['安装孔定位、接口配合、焊点高度、实际负载与温升仍须复核。',physicalLimit]};
}

const remedial=new Set(['EDGE_PROCESS_GEOMETRY_REVIEW','EDGE_INDEPENDENT_BLOCKER','EDGE_NOT_ISOLATED',
 'EDGE_TERMINAL_BINDING','EDGE_PROFILE_UNSUPPORTED','EDGE_PROFILE_AMBIGUOUS','EDGE_RULE_VALUE',
 'FIT_NATIVE_LOCK','FIT_CONFLICT_NOT_CONFIRMED','FIT_ANCHOR_LOCKED_OR_UNPROVEN','FIT_FIXED_BOUNDS_MISSING',
 'FIT_CLEAN_ORIGIN_REQUIRED','CASE_PREVIEW_UNRESOLVED','COMPAT_ACTIVE_NET_DIFFERENCE','BENCH_CAM_INVALID']);

async function prepare(q,adapter,hash){
  const dir=q.outputDirectory;
  await mkdir(dir,{mode:0o700});
  await store(dir,'request',q);
  const files=evidenceSet();
  const {raw,review,original}=await inspect(q,files,adapter,hash);
  await mkdir(join(dir,'diagnostics'),{mode:0o700});
  let info,assembly;
  if(q.assemblyHeight){
    const folder=review?join(raw.root,'capture'):raw.profile.captureDirectory;
    assembly=checkAssemblyHeight(q.assemblyHeight,await load(folder,'pcb-document'));
    if(assembly.error||assembly.spareMM<0){
      info=blocked(assembly.error??assembly.summary);
      info.title=assembly.error?'需要核对高度输入':'当前装配方案超出高度上限';
    }
  }
  try{info??=await planChange(q,raw,review,original,files,adapter,hash);}
  catch(e){
    if(!remedial.has(e.code))throw e;
    info=blocked('已停止自动修改。请核对板框、封装、锁定范围和网络证据。检查项 '+(e.detail??e.code));
  }
  if(assembly&&!assembly.error){
    info.facts.push(...assembly.facts);
    info.details.push(...assembly.details);
    if(assembly.spareMM>=0){
      info.remaining.push(assembly.summary);
      if(info.choices.length)info.risks.push(risk('height',assembly.summary));
    }
  }
  await files.pinFolder(join(dir,'diagnostics'));
  await files.pin(join(dir,'request.json'));
  const {kind,title,facts,details,risks,choices,remaining,context}=info;
  const status=kind==='clean'?'verified':choices.length?'needs_confirmation':'needs_input';
  const c=await sealCase(dir,{mode:q.mode,status,kind,assembly,title,risks,facts,details,options:choices,remaining,context,
    ...(kind==='clean'?{project:join(raw.root,'capture','trial.eprj2'),report:join(dir,'check','review.json')}:{}),
    boardName:[path.basename(raw.source),raw.boardName].filter(Boolean).join(' · '),input:raw.source,sourceHash:raw.sourceHash,
    baseline:raw.baseline},files);
  await writeFile(join(dir,'review.html'),reviewPage(overview(c)),{flag:'wx',mode:0o600});
  return overview(c);
}

async function continueDesign(c,q,dir,adapter,hash){
  need(adapter?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const data=c.context;
  const stage=(name,value)=>store(dir,name,value);
  if(c.kind==='edge'){
    const intent={sha256:data.hash,terminals:data.terminals,reason:q.note};
    const req={action:'trial',reviewRequest:data.reviewRequest,intent};
    let control;
    if(data.terminals.length>1){
      await stage('01-control',{controlId:data.controlId,expectedErrors:2*(data.terminals.length-1)});
      control=await edgeBoard({...req,controlId:data.controlId,outputDirectory:join(dir,'control')},adapter,hash);
      need(control.status==='control_verified'&&control.assigned.length===1&&control.assigned[0]===data.controlId&&
        control.strictErrors===2*(data.terminals.length-1),'CASE_CONTROL_FAILED');
      await checkFiles(c.files);
    }
    await stage('02-edge',{assigned:data.terminals});
    const r=await edgeBoard({...req,outputDirectory:join(dir,'scoped')},adapter,hash);
    need(r.status==='scoped_verified'&&!r.strictErrors&&r.sourceHash===data.hash&&
      same(r.assigned,data.terminals)&&r.unchangedNetlist&&r.unchangedHoles&&
      r.localExceptions===data.terminals.length*2&&await hash(r.work)===r.diskHash,'CASE_EDGE_FAILED');
    return {resultType:'local_spacing',diskHash:r.diskHash,project:r.work,
      controlErrors:control?.strictErrors,strictErrors:r.strictErrors,localExceptions:r.localExceptions,
      metrics:r.metrics,loops:r.loops,films:r.films,report:join(dir,'scoped','result.json')};
  }
  if(c.kind==='fit'){
    const option=c.options.find(v=>v.id===q.choice);
    const expected=data.finalists.find(p=>p.index===option.index);
    need(expected&&await hash(data.args.source)===data.proposalHash,'CASE_FIT_SOURCE_CHANGED');
    await stage('01-fit',{id:option.id,index:expected.index,motion:expected.motion,planDigest:expected.planDigest});
    const fit=await fitBoard({...data.args,action:'test',outputDirectory:join(dir,'fit')},adapter,hash,expected);
    const v=fit.trials[0];
    need(fit.status==='projection_verified'&&fit.trials.length===1&&fit.sourceHash===data.proposalHash&&
      v.index===expected.index&&v.projectionVerified&&v.branchAgreement&&!v.strictErrors.length&&
      v.metrics.vias===expected.vias&&Math.abs(v.metrics.lengthMM-expected.lengthMM)<.01&&
      Math.abs(v.minGapMM-expected.minGapMM)<.01,'CASE_FIT_REVIEW_FAILED');
    const trial=join(dir,'fit','trial-'+v.index);
    const project=join(trial,'capture','trial.eprj2');
    const r=await load(join(trial,'review'),'review');
    need(await hash(project)===v.diskHash&&r.diskHash===v.diskHash&&r.comparison==='matched'&&
      !r.remaining.length&&r.persisted.matched,'CASE_FIT_REOPEN_FAILED');
    return {resultType:'bounded_position',diskHash:v.diskHash,project,strictErrors:0,index:v.index,
      movedMM:v.moveMM,minGapMM:v.minGapMM,metrics:v.metrics,paths:expected.branches.paths,
      connected:expected.contacts,demands:expected.demands,report:v.evidence};
  }
  need(c.kind==='repair','CASE_NOT_ACTIONABLE');
  const {proposalHash,bore,...request}=data;
  await stage('01-repair',{proposalHash,edits:request.edits});
  const outputDirectory=join(dir,'repair');
  const r=await compatibilityBoard({...request,action:'test',outputDirectory},adapter);
  need((bore?same(r.geometryIssues,['MECHANICAL_APPROVAL_REQUIRED']):r.status==='trial_verified')&&
    !r.opens.length&&!r.shorts.length&&!r.unresolved.length&&!r.strictErrors.length&&
    r.comparison==='matched'&&await hash(r.proposal)===proposalHash,'CASE_REPAIR_REVIEW_FAILED');
  const project=join(outputDirectory,'trial','capture','trial.eprj2');
  need(await hash(project)===r.diskHash,'CASE_REPAIR_DISK_CHANGED');
  return {resultType:bore?'bore':'compatible',diskHash:r.diskHash,project,strictErrors:0,
    metrics:r.metrics,loops:r.loops,report:join(outputDirectory,'result.json')};
}

export async function confirmBoard(input,adapter,hash){
  const q=request.parse(input);
  if(q.action==='start')return prepare(q,adapter,hash);
  if(q.action==='status')return readStatus(await readCase(q.caseDirectory));
  if(!['defer','decline'].includes(q.choice))need(adapter?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  return acceptDecision(q,async(c,decision,work)=>{
    const result=await continueDesign(c,decision,work,adapter,hash);
    if(c.assembly){
      const spec=(await load(c.caseDirectory,'request')).assemblyHeight;
      const verified=checkAssemblyHeight(spec,await load(path.dirname(result.project),'pcb-document'));
      need(same(c.assembly,verified),'CASE_HEIGHT_BINDING_CHANGED');
      result.assembly=verified;
    }
    return result;
  });
}
