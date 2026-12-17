// K5 suggests where to look. Only a verified, selected design can supply
// coordinates, pins or a route graph. No suggestion is a write instruction.
import {adviceReport} from './advice-report.mjs';
import {rankAdvice} from './advice-ranking.mjs';
import {buses} from './advice-reference.mjs';
import {powerLoop,powerTargets,effectiveRequest} from './advice-branch.mjs';
import {searchAdvice} from './advice-search.mjs';
import path from 'node:path';
import {writeFile, mkdir} from 'node:fs/promises';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {measureKnowledge,reportDirectory} from './knowledge-review.mjs';
import {knowledgeReport} from './knowledge-report.mjs';
import {read,need,store,checkFiles,shaFile,same} from './confirmation-record.mjs';
import {placedRequest} from './native-transfer.mjs';
import {routeWitness,demandCoverage} from './route-feedback.mjs';
import {inspectJointCopper} from './joint-copper.mjs';
import {checkOfflineCandidate} from './board-solve.mjs';

export const clean=o=>JSON.parse(JSON.stringify(o));
export const sealed=o=>({...clean(o),seal:boardDigest(clean(o))});
export const load=(dir,n)=>read(path.join(dir,n+'.json'));
export const disabled={manufacturingReady:false,approved:false,nativeMutationRequested:false,automaticAdoption:false};
const exact=(a,b)=>a.length===b.length&&new Set(a).size===a.length&&same([...a].sort(),[...b].sort());

export function bindHints(plan,before,observed,pick){
  need(observed.binding.verification===before.seal&&observed.binding.design===plan.digest&&
    observed.source===before.sha256&&observed.cam===before.films.hashes.reopened&&observed.approved===false,
    'ADVICE_BINDING');
  const pins=new Map(pick.parts.flatMap(c=>c.terminals.map(t=>[c.ref+'.'+t.number,
    {pin:c.ref+'.'+t.number,id:c.uniqueId,net:t.net,layer:t.layer,plated:t.plated}])));
  const hints=observed.trials?.items??[];
  const tasks=hints.map(h=>{
    const pads=h.pins.map(pin=>pins.get(pin));
    const unresolved=code=>({hint:h,executable:false,code});
    if(observed.gate!=='manual'||observed.trials.mode!=='isolated_only')return unresolved('EVIDENCE');
    if(!pads.every(p=>p&&p.id&&plan.nodes[p.net]?.includes(p.pin)))return unresolved('PINS');
    if(h.confidence!=='two_terminal'||!h.triggers.includes('T03'))return unresolved('REVIEW_ONLY');
    if(pads.length!==2||!exact(h.pins,plan.nodes[h.net]??[])||!pads.every(p=>p.net===h.net)||
      /^(GND|VDD|VIN)$/i.test(h.net))return unresolved('BRANCH');
    const net=pick.trial.demands.filter(d=>d.net===h.net);
    if(net.length!==1||!exact(h.pins,[net[0].from,net[0].to]))return unresolved('DEMAND');
    const [d]=net,layer=pads[0].layer;
    if(![1,2].includes(layer)||layer!==pads[1].layer||!d.layers.includes(layer))return unresolved('FACE');
    const segments=before.paths.filter(v=>v.net===h.net&&exact(h.pins,[v.from,v.to]));
    const witness=observed.paths.filter(t=>t.net===h.net&&t.ends===h.pins.join(' ↔ '));
    if(segments.length!==1||witness.length!==1||witness[0].hops!==segments[0].vias||segments[0].vias<2||
       witness[0].mm!==h.baseline.forward||h.baseline.changes!==segments[0].vias||
       !observed.findings.some(f=>f.at===h.net&&f.rule==='T03'&&f.status==='review'&&f.value===segments[0].vias))
      return unresolved('PATH');
    return {hint:h,executable:true,id:d.id,layer,pads,branch:segments[0],
      missingReturn:observed.unresolvedWindows.includes(h.net),goal:'same_face_without_vias'};
  });
  need(new Set(tasks.filter(t=>t.executable).map(t=>t.id)).size===tasks.filter(t=>t.executable).length,'ADVICE_AMBIGUOUS');
  return tasks;
}

export async function loadAdvice(q,engine,log){
  const {value,rows,roots}=await measureKnowledge({...q,action:'review'},log);
  const [root,base]=rows.at(-1),{before:v,plan,source}=base,obs=value.boards.at(-1);
  need(value.native.sha256===v.sha256&&(!base.receipt||base.currentVote.selected==='candidate')&&
    value.native.boards.at(-1).binding.board===v.sha256,'FEEDBACK_NOT_SELECTED');
  const dir=path.join(root,'route'),joint=path.join(dir,'joint');
  const routed=await load(root,'routed');
  const fetch=async (f,n)=>{
    const file=path.join(f,n+'.json');
    const record=routed.files.find(r=>r.file===file);
    need(record&&record.sha256===await shaFile(file),'ADVICE_BINDING');
    return read(file);
  };
  const [readback,report,input,s,old]=await Promise.all([fetch(joint,'rules'),fetch(dir,'placement'),fetch(dir,'input'),
    fetch(joint,'measured'),fetch(joint,routed.files.some(x=>x.file===path.join(joint,'joint-recheck.json'))?'joint-recheck':'joint')]);
  const pick=report.candidates.find(t=>t.trial.status==='pass');
  const {fingerprint,...payload}=s;
  need(boardDigest(payload)===fingerprint&&s.sourceSha256===source.sha256&&s.sourceFingerprint===base.snapshot.fingerprint&&
    s.nativeBinding.proposal===pick.fingerprint&&pick.fingerprint===v.trials.find(t=>t.selected).fingerprint&&
    s.nativeBinding.demandsDigest===boardDigest(pick.trial.demands)&&input.sourceSha256===source.sha256&&
    input.profile?.kind==='busBoard'&&old.status==='verified'&&old.check?.status==='pass','ADVICE_BINDING');
  const tasks=bindHints(plan,v,obs,pick);
  let selected=tasks.find(t=>t.executable&&(!q.net||q.net===t.hint.net));
  if(q.goal){
    need(!q.net,'ADVICE_SCOPE');
    const loop=powerLoop(plan,input.profile);
    const reference=q.goal==='reference';
    const targets=reference?buses.filter(net=>{
      const x=v.reference.actual.byNet[net];
      return x&&(x.maxSegmentGapMM>3||x.coveredPercent<75);
    }):[];
    if(reference&&loop){loop.objective=q.goal;loop.targets=targets;}
    const edges=reference?[]:powerTargets(plan,input.profile,loop);
    const hint={net:loop?Object.keys(plan.nodes).find(n=>plan.nodes[n].includes(loop.drive[0])):'VDD',
      pins:loop?.drive??[],tests:['从原理图确定储能、去耦和驱动回路，试算同网供电或回地支路。']};
    if(reference){
      hint.tests=['从关盘铜层识别缺口，比较同组信号的接触层、换层与回地。'];
      hint.pins=targets.flatMap(n=>plan.nodes[n]);
    }
    const item={hint,goal:q.goal,id:q.goal,executable:!!loop&&(!reference||!!targets.length),loop,edges,code:'EVIDENCE'};
    tasks.push(item);selected=item.executable?item:null;
  }
  const req=effectiveRequest(placedRequest(s,pick,old.gridReview?.selected??old.advice?.step),old);
  const {candidate:a}=old;
  if(selected){
    need(routeWitness(s,req,a)&&demandCoverage(s,req.routing.demands).status==='complete','ADVICE_GRAPH');
    const cu=inspectJointCopper(s,a.routes);
    need(cu.status==='matched'&&same(cu,old.copper)&&cu.holes.length===v.vias&&
      Math.abs(cu.lengthMil*.0254-v.lengthMm)<.001,'ADVICE_COPPER');
    need(same(await checkOfflineCandidate(s,req,a,engine),old.check),'ADVICE_GRAPH');
  }
  const recipe=sealed({schema:'diy.advice/v1',version:VERSION,root,review:boardDigest(value),knowledgeKit:value.kit,
    identity:value.native.boards.at(-1).identity,binding:obs.binding,poses:v.poses,fingerprint,source:source.seal,
    graph:boardDigest(a.routes),report:boardDigest(report),tasks,...(q.goal?{goal:q.goal}:{}),target:selected?.id??null,net:q.net??null,...disabled});
  await checkFiles(routed.files);
  return {base,roots,value,recipe,report,input,s,old,pick,req,selected,engine,readback};
}

export async function advise(q,engine,log){
  const env=await loadAdvice(q,engine,log),{base,value,recipe,roots}=env;
  const dir=await reportDirectory(q.outputDirectory,roots);
  await mkdir(dir,{mode:0o700});
  await store(dir,'review',value);
  await writeFile(path.join(dir,'review.html'),knowledgeReport(value),{flag:'wx',mode:0o600});
  const task=await store(dir,'task',recipe);
  const search=await searchAdvice(env,log);
  const proposals=sealed({task:recipe.seal,...search});
  const choices=await store(dir,'choices',proposals);
  const rank=sealed({choices:proposals.seal,...await rankAdvice(env,search,log),...disabled});
  await checkFiles(base.before.proof);
  need(await shaFile(base.before.board)===base.before.sha256,'ADVICE_CHANGED');
  const ranking=await store(dir,'ranking',rank);
  const report=path.join(dir,'advice.html');
  await writeFile(report,adviceReport(recipe,proposals,rank),{flag:'wx',mode:0o600});
  return {version:VERSION,report,status:rank.eligible.length?'planned':'retained',task,choices,ranking,eligible:rank.eligible,
    candidates:search.options.length,requests:recipe.tasks.length,
    target:recipe.target,board:base.before.board,sha256:base.before.sha256,...disabled};
}
