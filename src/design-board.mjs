import {spaceOpposingPorts} from './schematic-junction.mjs';
import {saveQuality} from './design-quality.mjs';
import {exploreDesign} from './design-explore.mjs';
import {motionSchema} from './layout-motion.mjs';
import {finishAdvice,selectAdvice} from './advice-selection.mjs';
import {testAdvice} from './advice-trial.mjs';
import {advise} from './advice.mjs';
import {reviewDesign} from './knowledge-review.mjs';
import {reviewAccepted} from './board-review.mjs';
import {runReturnCycle,readBaseline} from './return-cycle.mjs';
import {z} from 'zod/v3';
import path from 'node:path';
import {mkdir,realpath,lstat,writeFile,readFile} from 'node:fs/promises';
import {verifyLibraryPins,libraryPinName} from './controller-design.mjs';
import {cam} from './bench-board.mjs';
import {requirePlacementEngine} from './board-solve.mjs';
import {routedDesign,finishedArtwork,verifyNewBoard} from './design-finish.mjs';
import {withFreshRead} from './resources.mjs';
import {readSelectedSchematicPng} from './drawing.mjs';
import {sourceReport,planSummary,noSelection,designReport} from './diy-report.mjs';
import {VERSION} from './version.mjs';
import {briefSchema,designPlan,bindDesign,checkCatalogue,requireDesign as need} from './diy-design.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {read,store,same,file} from './confirmation-record.mjs';

const fresh={brief:briefSchema,blankTemplatePath:file,outputDirectory:file};
const priority=z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,31}$/)).max(8).default([]);
export const designInput=z.union([
  z.object({action:z.literal('select-advice'),knowledgeKit:file,adviceDirectory:file}).strict(),
  z.object({action:z.literal('test-advice'),knowledgeKit:file,adviceDirectory:file,candidate:z.number().int().min(1).max(48).optional()}).strict(),
  z.object({action:z.literal('advise'),goal:z.enum(['power','reference']).optional(),knowledgeKit:file,designDirectory:file,outputDirectory:file,net:z.string().min(1).max(64).optional()}).strict(),
  z.object({action:z.literal('review'),knowledgeKit:file,designDirectory:file,outputDirectory:file}).strict(),
  z.object({action:z.literal('replay'),knowledgeKit:file,outputDirectory:file}).strict(),
  z.object({action:z.literal('inspect'),designDirectory:file}).strict(),
  z.object({action:z.literal('explore'),designDirectory:file,priority,motion:motionSchema.optional(),route:z.boolean().default(false)}).strict(),
  z.object({action:z.literal('refine'),designDirectory:file,outputDirectory:file,priority,motion:motionSchema.optional()}).strict(),
  z.object({action:z.literal('optimize'),schematicImage:z.boolean().default(true),...fresh,priority}).strict(),
  z.object({action:z.literal('plan').default('plan'),brief:briefSchema}).strict(),
  z.object({action:z.enum(['source','run']),schematicImage:z.boolean().default(true),...fresh}).strict()
]);
const plain=o=>JSON.parse(JSON.stringify(o));
const load=async(d,k)=>read(path.join(d,k+'.json'));
export async function exists(p){
  try{const s=await lstat(p);need(!s.isSymbolicLink(),'DESIGN_LINK');return true;}
  catch(e){if(e.code==='ENOENT')return false;throw e;}
}
const closeEnough=(a,b)=>Math.abs(a-b)<.001;

export function checkSymbols(plan,doc){
  need(doc?.components?.length===plan.parts.length,'DESIGN_DEVICE_COUNT');
  for(const v of plan.parts){
    const c=doc.components.find(t=>t.designator===v.ref);
    need(c&&c.supplierId===v.supplierId&&c.manufacturerPart===v.manufacturerPart&&c.footprint?.name===v.package&&
      (!v.label||c.properties?.Value===v.label)&&closeEnough(c.x,v.pose.x)&&closeEnough(c.y,v.pose.y)&&
      c.rotation===(360-v.pose.rotation)%360&&c.mirror===v.pose.mirror,'DESIGN_SYMBOL_CHANGED',v.ref);
    if(v.functions)need(c.pins.every(p=>libraryPinName(v,p.number,p.name)===v.functions[Number(p.number)-1]),
      'DESIGN_LIBRARY_PINS',v.ref);
    need(c.pins.length===v.pins&&Array.from({length:v.pins},(_,i)=>String(i+1)).every(n=>
      c.pins.some(p=>p.number===n)),'DESIGN_PIN_MAP',v.ref);
  }
}
export function checkPins(plan,comparison){
  const expected=Object.entries(plan.nodes).flatMap(([net,pins])=>pins.map(p=>p+'='+net)).sort();
  const actual=comparison?.matched?.map(p=>p.designator+'.'+p.number+'='+p.net).sort();
  need(comparison?.status==='matched'&&comparison.matchedPinAssignments===plan.pinCount&&
    actual&&same(actual,expected),'DESIGN_NETLIST');
}
export function workTargets(opened,workDirectory){
  const {sessionId,projectUuid:expectedProjectUuid,schematicPageUuid}=opened;
  const find=kind=>{
    const docs=opened.documents.filter(d=>d.itemType===kind);
    need(docs.length===1,'DESIGN_SINGLE_BOARD');return docs[0].uuid;
  };
  const sch={sessionId,expectedProjectUuid,schematicPageUuid};
  const pcb={...sch,schematicUuid:find('Schematic'),pcbDocumentUuid:find('PCB')};
  return {sch,pcb,full:{...pcb,workDirectory}};
}

// Each successful step is a receipt for precisely one input. A missing
// response to a write is a stop, never an instruction to repeat the write.
export function recorder(adapter,dir,log=()=>{}){
  return async function call(label,cmd,input){
    need(adapter.headlessOnly&&input.renderMode!=='visible','HEADLESS_ONLY_REQUIRED');
    const tool='jlc_eda_'+cmd,request=label+'-request';
    const file=path.join(dir,request+'.json');
    const key=boardDigest({tool,input});
    let r;
    if(await exists(file)){
      const intent=await load(dir,request);
      need(intent.key===key&&intent.tool===tool&&same(intent.input,input),'DESIGN_STEP_MISMATCH',label);
      need(await exists(path.join(dir,label+'.json')),'DESIGN_UNKNOWN_RESULT',label);
      const cached=await load(dir,label);
      need(cached.key===key&&cached.sha256===boardDigest(cached.result),'DESIGN_RECEIPT_CHANGED',label);
      r=cached.result;
      if(label==='silk-derive'&&cmd==='incremental_pcb'&&input.phase==='derive'&&input.renderMode==='headless'&&
         r?.status==='unknown'&&r.code==='TASK_OPEN_PATH_UNCONFIRMED'){
        const s=await load(input.outputDirectory,'work-project'),attempt=s.taskOpenAttempt;
        need(s.kind==='incremental_pcb_work_project'&&s.sessionId===r.sessionId&&s.path===r.path&&
          s.requestId===input.requestId&&s.source.path===input.sourcePath&&s.renderMode==='headless'&&
          attempt?.state==='returned'&&attempt.response?.sessionId===s.sessionId&&attempt.response.headless===true&&
          attempt.response.path===s.path&&!attempt.beforeSessionIds.includes(s.sessionId),'DESIGN_UNKNOWN_RESULT');
        const recovered=await call('silk-check-open',cmd,{...input,phase:'recover'});
        need(recovered.recoveredOpen&&recovered.nativeOpenRequested===false&&recovered.nativeMutationRequested===false&&
          recovered.target?.sessionId===s.sessionId&&recovered.source?.sha256===s.source.sha256,'DESIGN_UNKNOWN_RESULT');
        return recovered;
      }
    }else{
      await store(dir,request,{key,tool,input});
      log(label);
      r=plain(await adapter.dispatch(tool,input));
      await store(dir,label,{key,sha256:boardDigest(r),result:r});
    }
    need(r?.status==='ok',r?.code??'DESIGN_STEP_FAILED',{step:label,status:r?.status,message:r?.message});
    return r;
  };
}

async function makeSource(plan,root,template,id,adapter,hash,log,portLayout){
  const dir=path.join(root,'steps'),workDirectory=path.join(root,'source');
  const call=recorder(adapter,dir,log);
  const created=await call('create','create_work_project',{renderMode:'headless',outputDirectory:workDirectory,
    requestId:id,blankTemplatePath:template.file});
  need(created.blankVerified&&created.templateSha256===template.sha256&&created.renderMode==='headless'&&
    created.path===path.join(workDirectory,'work.eprj2'),'DESIGN_BLANK');
  const {sch,pcb,full}=workTargets(created,workDirectory);
  const auth={sessionId:sch.sessionId,expectedProjectUuid:sch.expectedProjectUuid};
  const catalogue=new Map(),symbols=new Map();
  for(const {supplierId} of plan.parts){
    if(catalogue.has(supplierId))continue;
    const r=await call('find-'+supplierId,'search_devices',{...auth,properties:{supplierId},page:1,limit:25});
    const wanted=plan.parts.find(p=>p.supplierId===supplierId);
    const items=r.devices.filter(d=>d.supplierId===supplierId&&(plan.spec.circuit.kind!=='busBoard'||
      (d.manufacturerPart===wanted.manufacturerPart&&d.footprint?.name===wanted.package)));
    need(items.length===1,'DESIGN_LIBRARY_AMBIGUOUS',supplierId);
    const part=await call('part-'+supplierId,'read_device',{...auth,libraryUuid:items[0].libraryUuid,deviceUuid:items[0].uuid});
    need(part.device?.uuid===items[0].uuid&&part.device.libraryUuid===items[0].libraryUuid,'DESIGN_LIBRARY_CHANGED',supplierId);
    if(['coffeeAux','busBoard'].includes(plan.spec.circuit.kind)){
      const item=plan.parts.find(p=>p.supplierId===supplierId),model=part.device;
      need(items[0].footprint?.name===item.package&&items[0].footprint.uuid===model.footprint?.uuid&&
        items[0].symbol?.uuid===model.symbol?.uuid,'DESIGN_LIBRARY_CHANGED',item.ref);
      const geometry=async kind=>{
        const {uuid:modelUuid,libraryUuid}=model[kind];
        const data=await call(kind+'-'+supplierId,'read_library_model',{...auth,libraryUuid,modelUuid,kind,view:'geometry'});
        need(data.geometry?.uuid===modelUuid&&data.kind===kind,'DESIGN_LIBRARY_CHANGED',item.ref);
        return data.geometry;
      };
      const symbol=await geometry('symbol');
      verifyLibraryPins(item,symbol,await geometry('footprint'),need);
      symbols.set(supplierId,symbol);
    }
    catalogue.set(supplierId,part.device);
  }
  for(const part of plan.parts)checkCatalogue(part,catalogue.get(part.supplierId));
  const circuit=bindDesign(plan,catalogue);
  if(plan.spec.circuit.modules||portLayout)spaceOpposingPorts(circuit,symbols,{
    vertical:portLayout==='vertical-clearance',horizontal:!!plan.spec.circuit.modules});
  if(await exists(path.join(root,'circuit.json')))need(same(circuit,await load(root,'circuit')),'DESIGN_CIRCUIT_CHANGED');
  else await store(root,'circuit',circuit);
  const draw={...sch,workDirectory,circuit,requestId:id+'-draw'};
  const place=await call('place','draw_schematic',{...draw,phase:'place'});
  checkSymbols(plan,place.document);
  const wired=await call('connect','draw_schematic',{...draw,phase:'complete'});
  need(wired.comparison?.status==='matched','DESIGN_WIRING');
  if(['coffeeAux','busBoard'].includes(plan.spec.circuit.kind)){
    const tidy=await call('labels','draw_schematic',{...draw,phase:'tidy'});
    need(tidy.comparison?.status==='matched'&&tidy.comparison.matched?.length===plan.pinCount,'DESIGN_WIRING');
  }
  const verify=await call('schematic','verify_schematic',{...sch,circuit});
  need(verify.comparison?.status==='matched'&&verify.comparison.matched?.length===plan.pinCount,'DESIGN_SCHEMATIC');
  checkSymbols(plan,verify.document);
  const sync={...full,circuit,requestId:id+'-sync',importMode:'force_initial_empty'};
  const imported=await call('sync','sync_pcb',{...sync,phase:'apply'});
  need(!imported.nativeImportReplayed,'DESIGN_SYNC_REPLAY');
  checkPins(plan,imported.comparison);
  const proof=await call('sync-proof','sync_pcb',{...sync,phase:'verify'});
  checkPins(plan,proof.comparison);
  const checked=await call('pcb','verify_pcb',{...pcb,circuit});
  checkPins(plan,checked.comparison);
  const counts=checked.pcbDocument.counts;
  need(counts.components===plan.parts.length&&!counts.lines&&!counts.viaObjects&&!counts.polylines,'DESIGN_UNROUTED');
  const done=await call('finish','finish_work_project',{...full,circuit,requestId:id+'-close'});
  checkPins(plan,done.disk?.comparison);
  const sha256=await hash(created.path);
  const journal=path.join(workDirectory,'work-project.json'),j=await read(journal);
  need(done.persistenceVerified&&done.editorWindowDestroyed&&done.sessionNoLongerAlive&&done.disk.persistenceVerified&&
    done.disk.resourceCleanup?.sessionNoLongerAlive&&done.disk.reopened.requestedRenderMode==='headless'&&
    done.disk.reopened.sourceSha256===sha256&&done.disk.reopened.sessionId!==created.sessionId&&
    j.finish?.state==='closed'&&j.finish.sourceSha256===sha256&&same(j.circuit,circuit),'DESIGN_SOURCE_REOPEN');
  const data={path:created.path,sha256,journal,checkpoint:await hash(journal),pins:plan.pinCount,parts:plan.parts.length,
    nets:Object.keys(plan.nodes).length,schematic:true,synchronized:true,blankVerified:true,closed:true,plan:plan.digest};
  const sealed={...data,seal:boardDigest(data)};
  if(await exists(path.join(root,'source.json')))need(same(sealed,await load(root,'source')),'DESIGN_SOURCE_CHANGED');
  else await store(root,'source',sealed);
  return sealed;
}

export async function designBoard(request,adapter,hash,{log=()=>{}}={}){
  const q=designInput.parse(request);
  if(q.action==='select-advice')return selectAdvice(q,adapter.env.JLCEDA_PLACEMENT_ENGINE,log);
  if(q.action==='test-advice')return testAdvice(q,adapter,hash,log,recorder,finishAdvice);
  if(q.action==='advise')return advise(q,adapter.env.JLCEDA_PLACEMENT_ENGINE,log);
  if(q.action==='review'||q.action==='replay')return reviewDesign(q,log);
  if(q.action==='inspect'){
    const root=await realpath(q.designDirectory);
    const review=await reviewAccepted(root,await readBaseline(root,log));
    return {version:VERSION,status:'measured',review,manufacturingReady:false,nativeMutationRequested:false};
  }
  if(q.action==='explore'){
    const root=await realpath(q.designDirectory),engine=adapter?.env?.JLCEDA_PLACEMENT_ENGINE;
    if(q.route)await requirePlacementEngine(engine);
    return exploreDesign(await readBaseline(root,log),q,engine);
  }
  const plan=q.action==='refine'?null:designPlan(q.brief);
  if(q.action==='optimize'){
    need(plan.spec.circuit.kind==='busBoard','FEEDBACK_BASE_REQUIRED');
    const valid=Object.keys(plan.nodes).filter(n=>!['VIN','VDD','GND'].includes(n));
    need(q.priority.every(n=>valid.includes(n))&&new Set(q.priority).size===q.priority.length,'FEEDBACK_NET');
  }
  if(q.action==='plan')return {version:VERSION,status:'planned',summary:planSummary(plan),plan,manufacturingReady:false,nativeMutationRequested:false,
    next:'使用已关闭的空白工程生成设计副本。目录选料需在编辑器中核准型号、符号、封装和焊盘。'};
  need(adapter?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  if(['run','refine','optimize'].includes(q.action)){
    try{await requirePlacementEngine(adapter.env?.JLCEDA_PLACEMENT_ENGINE);}
    catch(e){if(['ENOENT','EISDIR','EACCES'].includes(e.code))need(false,'EXPLICIT_ENGINE_PATH_REQUIRED');throw e;}
    const probe=await cam({checkRuntime:true});
    need(probe.runtime==='ready'&&probe.designOpened===false,'BENCH_CAM_RUNTIME');
  }
  if(q.action==='refine')return runReturnCycle({base:q.designDirectory,output:q.outputDirectory,priority:q.priority,motion:q.motion,adapter,hash,log,recorder});
  const root=path.join(await realpath(path.dirname(q.outputDirectory)),path.basename(q.outputDirectory));
  const file=await realpath(q.blankTemplatePath),template={file,sha256:await hash(file)};
  const intent={version:VERSION,plan:plan.digest,root,template};
  const present=await exists(root);
  // A closed or interrupted source keeps the exact original draw request.
  if(plan.spec.circuit.kind==='busBoard'&&(!present||await exists(path.join(root,'intent.json'))&&
    (await load(root,'intent')).portLayout==='vertical-clearance'))intent.portLayout='vertical-clearance';
  const id='diy-'+boardDigest(intent).slice(0,16);
  if(present){
    need(await exists(path.join(root,'intent.json'))&&same(intent,await load(root,'intent'))&&
      same(plan,await load(root,'plan')),'DESIGN_DIRECTORY_MISMATCH');
  }else{
    await mkdir(root,{mode:0o700});
    await store(root,'intent',intent);await store(root,'plan',plan);
    await mkdir(path.join(root,'steps'),{mode:0o700});
  }
  const source=await makeSource(plan,root,template,id,adapter,hash,log,intent.portLayout);
  need(await hash(file)===template.sha256,'DESIGN_TEMPLATE_CHANGED');
  const schematic=q.schematicImage?await previewSheet(adapter,root,source,plan,hash,log):null;
  const page=path.join(root,'source.html'),body=sourceReport(plan,source,schematic);
  if(!await exists(page))await writeFile(page,body,{flag:'wx',mode:0o600});
  else need(await readFile(page,'utf8')===body,'DESIGN_REPORT_CHANGED');
  const synced={version:VERSION,status:'synchronized',source,schematic,report:page,manufacturingReady:false,outputDirectory:root};
  if(q.action==='source')return synced;
  const routed=await routedDesign({root,source,plan,adapter,hash,log});
  const call=recorder(adapter,path.join(root,'steps'),log);
  const art=await finishedArtwork({root,routed,id,call,plan,log});
  const result=await verifyNewBoard({root,routed,art,plan,adapter,log});
  need(await hash(file)===template.sha256&&await hash(source.path)===source.sha256&&
    await hash(source.journal)===source.checkpoint,'DESIGN_TEMPLATE_CHANGED');
  const report=path.join(root,'result.html'),html=designReport(plan,result);
  if(!await exists(report))await writeFile(report,html,{flag:'wx',mode:0o600});
  else need(await readFile(report,'utf8')===html,'DESIGN_REPORT_CHANGED');
  if(q.action==='optimize')return runReturnCycle({base:root,output:path.join(root,'feedback'),priority:q.priority,adapter,hash,log,recorder});
  const quality=await saveQuality(root,plan,result);
  return {...synced,...quality,status:'verified',report,board:result.board,verification:path.join(root,'verification.json'),
    summary:'设计副本已通过软件复验。打开 result.html 查看原理图、板图、制造文件与实物待确认事项。'+
      (quality.qualityReport?'打开 quality.html 核对供电、过孔、参考地和装配空间。':'')};
}

async function previewSheet(adapter,root,source,plan,hash,log){
  const output=path.join(root,'schematic.png');
  if(await exists(path.join(root,'sheet.json'))){
    const sheet=await load(root,'sheet');
    need(sheet.status==='ok'&&sheet.source===source.sha256&&sheet.path===output&&sheet.sha256===await hash(output),
      'DESIGN_PREVIEW_CHANGED');
    return sheet;
  }
  log('sheet');
  const circuit=await load(root,'circuit');
  let content;
  const result=await withFreshRead(adapter,source.path,async fresh=>{
    need(fresh.status==='ok'&&fresh.freshDiskContext&&fresh.inspectionCopy&&!fresh.reusedOwnedSession&&
      fresh.sourceSha256===source.sha256&&fresh.requestedRenderMode==='headless','DESIGN_PREVIEW_SESSION');
    const {sch}=workTargets({...fresh,projectUuid:fresh.project.uuid,
      schematicPageUuid:fresh.documents.find(d=>d.itemType==='Schematic Page')?.uuid},root);
    const v=await adapter.jlc_eda_verify_schematic({...sch,circuit});
    need(v.status==='ok'&&v.comparison.status==='matched'&&v.comparison.matched.length===plan.pinCount,'DESIGN_PREVIEW_PINS');
    checkSymbols(plan,v.document);
    content=await readSelectedSchematicPng(adapter,sch);
    return {status:'ok',sessionId:fresh.sessionId,source:fresh.sourceSha256,pins:plan.pinCount};
  });
  need(await hash(source.path)===source.sha256,'DESIGN_SOURCE_CHANGED');
  need(result.resourceCleanup?.sessionNoLongerAlive&&result.resourceCleanup.editorWindowDestroyed,'DESIGN_PREVIEW_CLEANUP');
  if(result.status!=='ok')return {status:'unavailable',code:result.code,resourceCleanup:result.resourceCleanup};
  need(content.length>0,'DESIGN_PREVIEW_EMPTY');
  await writeFile(output,content,{flag:'wx',mode:0o600});
  const sheet={...result,path:output,sha256:await hash(output)};
  await store(root,'sheet',sheet);
  return sheet;
}

const fixes={
  DESIGN_LIBRARY_PINS:'符号引脚与已核实的功能或封装焊盘不一致，不能按原有脚号继续连接。',
  BENCH_CAM_RUNTIME:'先在本机配置 uv、Python 3.12 和制造复核所需的离线依赖。见 QUICKSTART.md 的完整设计步骤。',
  EXPLICIT_ENGINE_PATH_REQUIRED:'请将 JLCEDA_PLACEMENT_ENGINE 指向已核对的 easyeda-agent 1.26.1 可执行文件绝对路径。离线试算不需要求解器。',
  UNVERIFIED_PLACEMENT_ENGINE:'求解器文件或系统不符合已验证组合。当前完整布板使用 Apple 芯片 Mac 和 easyeda-agent 1.26.1。',
  DESIGN_RESIDUAL_SILK:'仍有标签、开窗或板边问题，请检查最终丝印和制造检查报告。不会自动删除标注。',
  DESIGN_INCOMPLETE_GEOMETRY:'部分真实铜层、阻焊或钢网图元尚未被解析，请核对制造复核中的图元和行号。',
  DESIGN_MANUFACTURING_CHECK:'制造清单与板图未完全匹配，请核对 checks.json 内的物料、贴装、焊盘、外形与钻孔。',
  DESIGN_FINAL_BOM:'原生物料表、PCB 属性与选料不一致。请先核对实际料号与封装。',
  DESIGN_FILM_DELTA:'两个独立导出的制造文件存在差异，请先查看图层及钻孔对比。',
  DESIGN_FINAL_NETLIST:'重开工程的原理图与 PCB 原始网表存在差异，请查看两个网表的对应引脚和型号。',
  DESIGN_BRANCH_UNRESOLVED:'有指定焊盘之间的显式走线路径无法复核，请检查分支、过孔与回地连接。',
  DESIGN_CAM_CONNECTIVITY:'制造文件不能证明每条指定连接，请检查铜层与孔位。此板暂不能验收。',
  DESIGN_CHECKPOINT_CHANGED:'已完成步骤与本次需求或证据不一致，请保留现场并改用新目录。',
  CASE_EVIDENCE_CHANGED:'已验收的文件被改动，请重新核对工程来源及制造文件。',
  DESIGN_NO_FEASIBLE_PARTS:'现有料件无法同时满足全部条件。核对输入范围、源阻抗、负载与容差。不会自动放宽电压或探头功耗上限。',
  DESIGN_UNPROVEN_RATING:'现场器件库规格与计算条件不一致。核对提示的订货号、阻容额定值和封装后再设计。',
  DESIGN_PART_MISMATCH:'实际料号、型号或封装未匹配。保留现场记录，先核对器件库。',
  DESIGN_LIBRARY_AMBIGUOUS:'器件库没有返回唯一的订货号。检查登录状态和网络连接，查看 steps 内对应查询的结果。',
  DESIGN_DIRECTORY_MISMATCH:'输出目录已使用，或需求、空白模板、程序版本发生变化。请为新设计使用新的目录。',
  DESIGN_STEP_MISMATCH:'当前步骤与原回执不同。保留原目录，检查输入与原工程的对应关系。',
  BUS_PULLUP_RANGE:'没有满足上升时间和低电平灌电流的上拉。请按线束及外设实际电容核算、降低速率或检查外置上拉。',
  BUS_CURRENT_BUDGET:'模块负载、上拉与主控余量合计超过此板 100 mA 的设计预算。请降低负载。',
  BUS_THERMAL_BUDGET:'稳压器估算结温高于本方案的 105 °C 设计目标。请降低负载或使用外部稳压 3.3 V。',
  BUS_ROUTE_BUDGET:'该组合超过 32 条支路。14 脚带本地上拉可改用外部稳压 3.3 V。若远端确有上拉，按实填写其等效值。',
  DESIGN_UNKNOWN_RESULT:'发现已发送但缺少完成回执的步骤。保留该副本和工作日志，核对当前会话及磁盘状态，不重发写入。',
  DESIGN_RECEIPT_CHANGED:'步骤回执已改变。请保留现场，不再使用该回执写入。',
  DESIGN_SOURCE_CHANGED:'原理图或同步副本的摘要发生变化，已停止后续写入。',
  DESIGN_PREVIEW_CHANGED:'原理图预览与当前设计不匹配，已停止。',
  PORT_LANE_TOO_NARROW:'两个相向的端口没有足够空间，请保留当前副本并检查符号、端口方向和原理图分栏。',
  QUALITY_CHANGED:'已有工程评价页或量测数据已更改，停止覆盖。请核对原始回执。',
  MOTION_TARGET:'检查锁定件和活动范围，不要重复或填写不存在的位号。',
  MOTION_KEEPOUT:'禁放区应位于板内。左上角为原点，向下为负，所有尺寸均为 mm。',
  ADVICE_BINDING:'核对原选案、关盘证据、焊盘和空铜工程。不能直接采用孤立的试布文件。',
  ADVICE_GRAPH:'已验证的连接图与布线路径不同，保留当前工程并检查同网端点。',
  ADVICE_PREFLIGHT:'原生批次检查未通过，请保留试验目录，不要重复提交。',
  ADVICE_DISK:'副本重开或制造证据不足，请保留原版与回执。',
  ADVICE_SCOPE:'只允许同面目标和不受保护的一条供电分支。',
  ADVICE_CHANGED:'试验输入或结果已变化，请保留原件和现场并核对请求。不得重放未知写入。',
  ADVICE_INCOMPLETE:'已有试验未完成。核对各组结果后再读取实测选案。',
  ADVICE_EXCLUDED:'这组没有通过原生复验前的筛选，原版不变。',
  ADVICE_RETURN:'无法可靠证明去回。请保留原版，核对驱动端、回地与制造铜层。',
  ADVICE_NATIVE_CHANGED:'重开实铜或保护项不符。试版单独保留，未替换原件。',
  ADVICE_NATIVE_POSE:'复核的器件位姿、封装或板框发生变化。保留原件和现场。',
  ADVICE_COPPER:'实际铜线与已验证的候选不一致，不作选案。',
  K5_KIT_REQUIRED:'请指定独立交付的 K5.1 本地 ZIP。评价不会自动下载或启用。',
  K5_KIT_CHANGED:'本地包与已核对的 K5.1 文件不符，已停止评价。',
  K6_OUTPUT:'报告须使用原工程和基准工程之外的全新目录，请先建好父目录。',
  K6_RUNTIME:'需要本机 uv、Python 3.12 及离线几何依赖，请查阅 QUICKSTART.md。',
  K6_UNVERIFIED:'评价中止。请检查重开、制造包、原件和回路证据。原选案保持不变。',
  MOTION_ANCHOR:'指定功能组的锚点。排针位置固定，组内去耦与复位元件随主控一起移动。',
  FEEDBACK_NOT_SELECTED:'该副本没有被选用。请使用 comparison.html 标出的原版或已采用的候选目录。',
  FEEDBACK_BASE_REQUIRED:'真实反馈需要已完整验收、保留全部回执的双层主控外设板。',
  FEEDBACK_NET:'重点信号须在板上，不能重复或选择供电与地。',
  FEEDBACK_BINDING:'工程、原理图、物料与验收回执必须来自同一个目录。',
  FEEDBACK_SEAL:'上次验收记录的摘要已变更，停止重布。',
  HEADLESS_ONLY_REQUIRED:'仅支持隐藏工程副本，不能转为可见窗口。',
  ENOENT:'找不到请求文件、空白模板或输出路径的父目录，请核对文件路径。',
  WORK_TEMPLATE_INVALID:'使用嘉立创专业版另存并关闭的一页双层空白工程。',
  STALE_CLIENT_PROFILE:'当前客户端配置已变化。请在仍绑定正确环境的本地版本下核对状态。'
};
export function designError(e){
  if(/^K[56]_/.test(e.code))return {hint:fixes[e.code]??fixes.K6_UNVERIFIED,independentDecision:'abstain',
    nativeMutationRequested:false,automaticAdoption:false,manufacturingReady:false};
  if(e.code==='DESIGN_NO_FEASIBLE_PARTS'&&e.detail?.rejected)return {hint:noSelection(e.detail),nativeMutationRequested:false};
  if(e.issues){
    const errors=e.issues.flatMap(q=>q.unionErrors?.flatMap(t=>t.issues)??[q]);
    const fields=[...new Set(errors.map(q=>q.path.join('.')).filter(Boolean))];
    const guidance=errors.find(q=>q.code==='custom'&&/^(请只指定 |共用 I²C 的五种功能|CH32V003 需要|24 MHz 下 SPI|容量需求超出)/.test(q.message));
    if(guidance)return {hint:guidance.message,fields};
    return {hint:'请核对需求文件。支持 lowpass、divider、ntc、coffeeAux 和 busBoard。外设板限 3.3 V 逻辑。双总线可用自动选型或 14 脚 AVR，自由组合另可指定 CH32V003F4P6。请核对容量、复用和接口板边。',fields};
  }
  return {hint:fixes[e.code]??'查看对应步骤的回执和代码。已产生的副本会保留，未完成的写入不得直接重放。'};
}
