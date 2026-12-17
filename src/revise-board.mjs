// Offline value candidate, then independent re-import and optional rerouting.
// Never create an unverified catalog number or overwrite the board under test.
import path from 'node:path';
import {mkdir,readFile} from 'node:fs/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {need,file,read,store,shaFile,checkFiles,same} from './confirmation-record.mjs';
import {assessmentInput,verifyEngineering} from './accept-board.mjs';
import {parameterProposal,compatibilityBoard,compareNativePair} from './compat-board.mjs';
import {parameterEvidence} from './parameter-evidence.mjs';
import {inferConstraints,nominal,oscillatorKHz} from './design-constraints.mjs';
import {captureAcceptance} from './accept-capture.mjs';
import {parseNativeBom,bomSummary} from './accept-parameters.mjs';
import {reviewReroute} from './bench-reopen.mjs';
import {rerouteBoard} from './reroute-board.mjs';

const load=(d,n)=>read(path.join(d,n+'.json'));
const opts={acceptanceRequest:file,outputDirectory:file,parallel:z.boolean().default(false)};
export const revisionInput=z.discriminatedUnion('action',[
  z.object({...opts,action:z.literal('prepare')}).strict(),
  z.object({action:z.literal('review'),candidateDirectory:file,refinedDirectory:file.optional(),outputDirectory:file}).strict(),
  z.object({...opts,action:z.literal('test'),hostProject:file,route:z.boolean().default(false)}).strict()
]);
export function suggestRevision(f,logical,pcb){
  const {rule,ref,uid,facts}=f;
  need(f.status==='conflict'&&logical.components[uid]?.props.Designator===ref&&
    pcb.components[uid]?.props.Designator===ref,'REVISION_TARGET');
  const props=logical.components[uid].props;
  if(rule==='oscillator'){
    const goal=facts.target?.frequencyKHz??facts.originalKHz;
    need(goal>=100&&goal<=1500,'REVISION_FREQUENCY_NEEDED');
    const options=Object.entries(logical.components).flatMap(([id,c])=>{
      const p=c.props,b=pcb.components[id]?.props;
      if(!b||!/^R\d+$/.test(p.Designator)||p.Footprint!==props.Footprint||
         !/^C\d+$/.test(p['Supplier Part'])||!p['Manufacturer Part']||
         !['Device','Footprint','Manufacturer Part','Supplier Part','Designator'].every(k=>b[k]===p[k]))return [];
      const value=nominal(p.Designator,p);
      if(!value||value!==nominal(p.Designator,b))return [];
      const f=oscillatorKHz(value);
      if(f<100||f>1500)return [];
      return [{donor:id,ohm:value,supplier:p['Supplier Part'],frequencyKHz:f}];
    }).sort((a,b)=>Math.abs(a.frequencyKHz-goal)-Math.abs(b.frequencyKHz-goal)||a.donor.localeCompare(b.donor));
    need(options.length,'REVISION_NO_MATCHED_RESISTOR');
    const choice=options[0];
    return {ref,uid,rule,...choice,label:(choice.ohm/1000)+'k FREQ',goal,
      basis:facts.target?.frequencyKHz?'requested':'historical_reference',requiresTargetReview:true};
  }
  need(['regulator_cap_13','regulator_cap_14'].includes(rule)&&facts.installed?.length===1&&
    facts.installed[0].ref===ref&&facts.requiredUF===4.7&&facts.bypass&&
    !props['Supplier Part']&&!props['Manufacturer Part']&&/^C\d+$/.test(ref),'REVISION_CAP_SCOPE');
  return {ref,uid,rule,label:'4.7uF',nominalUF:4.7,controller:facts.controller,pin:facts.pin,
    variant:'value-only',parallelExampleUF:facts.parallelExampleUF,requiresBomReview:true};
}
export function parallelPlan(plans,doc,model,bounds){
  need(plans.length===2&&plans.every(p=>p.variant==='value-only'),'REVISION_PARALLEL_SCOPE');
  const [l,b,r,t]=bounds;
  const all=doc.components;
  const max=field=>Math.max(0,...all.map(x=>Number(/^[^0-9]*([0-9]+)$/.exec(x[field])?.[1]??0)));
  const next=Math.max(0,...all.map(x=>Number(/^C(\d+)$/.exec(x.designator)?.[1]??0)))+1;
  const boxes=all.map(x=>x.primitiveBounds);
  need(boxes.every(Boolean),'REVISION_BOUNDS');
  return plans.map((plan,i)=>{
    const item=all.find(c=>c.uniqueId===plan.uid);
    const chip=all.find(c=>c.designator===plan.controller);
    need(item&&chip&&!item.primitiveLock&&item.pins.length===2,'REVISION_PADELIGIBILITY');
    const a=item.primitiveBounds,w=a.maxX-a.minX,h=a.maxY-a.minY;
    const trials=[];
    for(let u=-5;u<=5;u++)for(let v=-5;v<=5;v++){
      const x=u*(w+14),y=v*(h+14);
      const box={minX:a.minX+x,maxX:a.maxX+x,minY:a.minY+y,maxY:a.maxY+y};
      if(box.minX<l+22||box.minY<b+22||box.maxX>r-22||box.maxY>t-22||
         boxes.some(o=>!(o.maxX+10<box.minX||o.minX>box.maxX+10||o.maxY+10<box.minY||o.minY>box.maxY+10)))continue;
      const center=[item.x+x,item.y+y].map(n=>Number(n.toFixed(4)));
      trials.push({box,center,cost:Math.hypot(center[0]-chip.x,center[1]-chip.y)+Math.hypot(x,y)/4});
    }
    const pick=trials.sort((a,b)=>a.cost-b.cost)[0];
    need(pick,'REVISION_NO_TRIAL_SITE');boxes.push(pick.box);
    const pins=model.components[plan.uid].pinInfoMap;
    return {...plan,variant:'parallel',newRef:'C'+(next+i),newUid:'gge'+(max('uniqueId')+1+i),
      positionMil:pick.center,net:pins[1].net,ground:pins[2].net};
  });
}
function checked(q,before,after,proposals){
  const ids=Object.keys(before.components).sort();
  const extra=proposals.filter(c=>c.variant==='parallel');
  need(same([...ids,...extra.map(x=>x.newUid)].sort(),Object.keys(after.components).sort()),'REVISION_INVENTORY');
  for(const x of extra){
    const m=after.components[x.newUid],b=before.components[x.uid];
    need(m.props.Designator===x.newRef&&m.props.Device===b.props.Device&&m.props.Footprint===b.props.Footprint&&
       nominal(x.newRef,m.props)===4.7e-6&&same(m.pinInfoMap,b.pinInfoMap),'REVISION_PARALLEL_NET');
  }
  for(const uid of ids){
    const a=before.components[uid],b=after.components[uid],p=b.props;
    const change=proposals.find(x=>x.uid===uid);
    need(same(a.pinInfoMap,b.pinInfoMap)&&a.props.Designator===p.Designator&&
      a.props.Footprint===p.Footprint,'REVISION_PINS_OR_FOOTPRINT');
    if(!change||change.variant==='parallel'){
      need(same(a,b),'REVISION_UNRELATED_COMPONENT');
      continue;
    }
    const x=nominal(change.ref,p);
    if(change.rule==='oscillator'){
      const donor=before.components[change.donor].props;
      need(x===change.ohm&&p.Device===donor.Device&&p['Supplier Part']===change.supplier&&
        p['Manufacturer Part']===donor['Manufacturer Part'],'REVISION_RESISTOR_NOT_APPLIED');
    }else need(x===4.7e-6&&p.Device===a.props.Device&&!p['Supplier Part']&&!p['Manufacturer Part'],'REVISION_CAP_NOT_APPLIED');
  }
}
export async function reviseBoard(input,a,cam){
  const q=revisionInput.parse(input),dir=q.outputDirectory;
  need(q.action==='prepare'||a?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  if(q.action==='review')return reviewRevision(q,a,cam);
  const origin=assessmentInput.parse(await read(q.acceptanceRequest));
  need(origin.action==='check'&&!origin.records&&!origin.caseDirectory,'REVISION_BASELINE');
  await mkdir(dir,{mode:0o700});
  const base=await verifyEngineering(origin,dir,cam);
  const root=path.dirname(origin.captureDirectory),src=await load(root,'prepare'),bench=await load(root,'benchmark');
  const source=src.source,sourceHash=src.sourceSha256;
  need(sourceHash===base.software.source&&source===bench.ruleSource?.source&&
    await shaFile(source)===sourceHash,'REVISION_SOURCE_BINDING');
  const props=async folder=>Promise.all(['schematic-net','pcb-net'].map(x=>load(folder,x)));
  const [logical,pcb]=await props(origin.freshDirectory);
  let changes=base.constraints.findings.filter(f=>f.status==='conflict').map(f=>suggestRevision(f,logical,pcb));
  need(changes.length>0&&new Set(changes.map(x=>x.uid)).size===changes.length,'REVISION_UNRESOLVED');
  if(q.parallel){
    const c=await cam({captureDirectory:bench.captureDirectory});
    changes=parallelPlan(changes,await load(bench.captureDirectory,'pcb-document'),pcb,c.bounds);
  }
  const initial={version:VERSION,sourceHash,accepted:base.software.digest,changes,selected:null,
    manufacturingReady:false,requiresReview:true};
  await store(dir,'intent',{...q,...initial});
  const plan=await parameterProposal(source,bench.captureDirectory,path.join(dir,'changes'),bench.ruleSource.boardName,changes,sourceHash);
  const draft={...initial,copy:plan.copy,sha256:plan.sha256,entries:plan.entries,status:'proposed'};
  await store(dir,'candidate',draft);
  if(q.action==='prepare')return draft;
  const captureDirectory=path.join(dir,'reimport');
  const fresh=await compatibilityBoard({action:'capture',source:plan.copy,boardName:plan.boardName,
    hostProject:q.hostProject,outputDirectory:captureDirectory},a);
  need(fresh.status==='captured'&&fresh.sourceHash===plan.sha256,'REVISION_REIMPORT');
  const [l,e]=await props(captureDirectory);
  const pair=compareNativePair(l,e);
  need(pair.matched===base.software.pinAssignments+2*changes.filter(x=>x.variant==='parallel').length&&['missing','extra','onlyPcb','onlySchematic','different','refs','overrides','models']
    .every(k=>!pair[k].length),'REVISION_NETLIST');
  const [beforeL,beforeE]=await props(bench.captureDirectory);
  checked(q,beforeL,l,changes);checked(q,beforeE,e,changes);
  const assessed={materials:[],design:[],automatic:[]};
  const screen=inferConstraints(l,e,assessed,null,origin.targets);
  need(!screen.conflicts&&changes.every(c=>screen.findings.some(f=>f.rule===c.rule&&(c.variant==='parallel'?f.facts.controller===c.controller&&f.facts.bypass&&f.facts.required:f.uid===c.uid))),'REVISION_CONSTRAINT');
  const inspected={...draft,status:'candidate_checked',matched:pair.matched,screen,originalRoutingErrors:fresh.errors};
  await store(dir,'reimport-review',inspected);
  let route=null;
  if(q.route){
    const outputDirectory=path.join(dir,'trial');
    const benchmarkRequest=await store(dir,'reroute-input',{...bench,compareAgent:false,captureDirectory,
      ruleSource:{source:plan.copy,boardName:plan.boardName},outputDirectory:path.join(dir,'offline')});
    route=await rerouteBoard({action:'inspect-local',source:plan.copy,hostProject:q.hostProject,
      boardName:plan.boardName,benchmarkRequest,outputDirectory},a,shaFile);
    need(route.status==='inspected'&&!route.strictErrors.length&&!route.remaining.length&&
      !route.geometryIssues.length&&!route.copper.shorts.length&&!route.copper.opens.length,'REVISION_NEEDS_ROUTE_REVIEW');
  }
  await checkFiles(base.proof);
  need(await shaFile(source)===sourceHash&&await shaFile(plan.copy)===plan.sha256,'REVISION_CHANGED');
  const fields={...inspected,route,status:route?'candidate_routed':inspected.status};
  await store(dir,'result',{...fields,seal:boardDigest(fields)});
  return fields;
}

async function reviewRevision(q,a,cam){
  const dir=q.candidateDirectory,dest=q.outputDirectory;
  const {seal,...r}=await load(dir,'result');
  need(boardDigest(r)===seal&&r.status==='candidate_routed'&&
    r.copy===path.join(dir,'changes','candidate.epro')&&await shaFile(r.copy)===r.sha256,
    'REVISION_STALE_EVIDENCE');
  const intent=await load(dir,'intent'),source=await read(intent.acceptanceRequest);
  need(await shaFile(path.join(source.captureDirectory,'trial.eprj2'))===r.accepted,'REVISION_BASELINE');
  const original=path.dirname(path.dirname(r.route.work)),trial=path.join(dir,'trial');
  need([trial,path.join(trial,'reprojected')].includes(original)&&
    (await load(original,'prepare')).sourceSha256===r.sha256,'REVISION_WRONG_TRIAL');
  const parent=q.refinedDirectory??original;
  const geometry=await load(parent,'review');
  need(geometry.captureDirectory===path.join(parent,'capture')&&
    (await load(parent,'prepare')).sourceSha256===r.sha256,'REVISION_WRONG_TRIAL');
  if(q.refinedDirectory){
    const profile=(await load(geometry.comparisonDirectory,'result')).profile;
    const ref=profile.powerRefine,src=path.join(original,'capture');
    need(ref?.parallel===true&&ref.captureDirectory===src&&ref.sha256===r.route.diskHash&&
      await shaFile(path.join(src,'trial.eprj2'))===ref.sha256&&profile.ruleSource.source===r.copy&&
      geometry.comparisonDirectory===path.join(parent,'comparison'),'REVISION_REFINEMENT_BINDING');
  }
  await mkdir(dest,{mode:0o700});
  const check=await reviewReroute(await store(dest,'review-request',{...geometry,outputDirectory:path.join(dest,'recheck')}),cam);
  need(check.status==='inspected'&&check.persisted.matched&&(!q.refinedDirectory?check.diskHash===r.route.diskHash:
    check.diskHash!==r.route.diskHash&&check.geometryIssues.length===0)&&
    check.local?.matched&&!check.strictErrors.length&&!check.remaining.length,'REVISION_STALE_ROUTE');
  const fresh=path.join(dest,'fresh');
  const snapshot=await captureAcceptance({action:'capture',captureDirectory:geometry.captureDirectory,outputDirectory:fresh},a);
  const summary=await load(fresh,'summary');
  need(snapshot.sourceSha256===check.diskHash&&summary.comparison==='matched'&&!summary.strictErrors.length,
    'REVISION_CHANGED_AFTER_WRITE');
  const actual=await cam({captureDirectory:fresh});
  const baseline=await cam({captureDirectory:geometry.captureDirectory});
  need(same(actual.components,baseline.components)&&same(actual.lines,baseline.lines)&&same(actual.vias,baseline.vias)&&
    !actual.connectivity.opens.length&&!actual.connectivity.shorts.length&&!actual.connectivity.unresolved.length,
    'REVISION_PHYSICAL_DELTA');
  const films=await cam({compareFabrication:true,original:path.join(geometry.captureDirectory,'fabrication.zip'),
    reopened:path.join(fresh,'fabrication.zip')});
  const l=await load(fresh,'schematic-net'),p=await load(fresh,'pcb-net');
  const pair=compareNativePair(l,p);
  need(pair.matched===r.matched&&same(l.components,(await load(path.join(dir,'reimport'),'schematic-net')).components)&&
    same(p.components,(await load(path.join(dir,'reimport'),'pcb-net')).components),'REVISION_LOGIC_DELTA');
  const bom=parseNativeBom(await readFile(path.join(fresh,'bom-native.csv')));
  const document=await load(fresh,'pcb-document');
  const material=bomSummary(document,p,bom);
  need(!material.differences.length,'REVISION_BOM');
  const items=[];
  for(const x of r.changes){
    const value=bom.get(x.newRef??x.ref);
    if(x.rule==='oscillator')need(value?.supplier===x.supplier&&nominal(x.ref,{Name:value.comment})===x.ohm,'REVISION_FREQ_BOM');
    else{
      need(value&&nominal(value.ref,{Value:value.value})===4.7e-6,'REVISION_REGULATOR_BOM');
      if(x.newRef)need(nominal(x.ref,{Value:bom.get(x.ref)?.value})===1e-7,'REVISION_BYPASS_LOST');
    }
    items.push(value);
  }
  const fixed=inferConstraints(l,p,{materials:[],design:[],automatic:[]},null);
  need(!fixed.conflicts&&r.changes.every(c=>fixed.findings.some(f=>f.rule===c.rule&&
    (c.rule==='oscillator'?f.uid===c.uid&&!f.facts.outsideModel:
      f.facts.required&&(c.variant!=='parallel'||f.facts.bypass&&c.controller===f.facts.controller)))),
    'REVISION_FRESH_CONSTRAINT');
  const guidance=parameterEvidence(l,bom,actual,fixed);
  const result={version:VERSION,status:'reviewed',diskHash:check.diskHash,matched:r.matched,material,items,films,
    guidance,
    ...(q.refinedDirectory?{prior:r.route.diskHash,loops:check.loops,metrics:check.metrics,pairLengths:check.pairLengths??[]}:{}),
    remaining:0,strictErrors:0,opens:0,shorts:0,manufacturingReady:false,requiresReview:true};
  await store(dest,'result',result);
  return result;
}
