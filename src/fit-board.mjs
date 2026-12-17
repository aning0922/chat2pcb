// Bounded mechanical what-if trials. Never change a native primitive lock,
// accept the original assembly or silently turn an experiment into a winner.
import path from 'node:path';
import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {boardDigest,projectRules} from './board-snapshot.mjs';
import {benchmarkBoard,cam} from './bench-board.mjs';
import {rerouteBoard,recheckClosedFit} from './reroute-board.mjs';
import {measureBranches} from './loop-length.mjs';
import {inspectTrackRules} from './inspect-local.mjs';

const file=z.string().max(4096).refine(path.isAbsolute);
const name=z.string().trim().min(1).max(120);
const mm=.0254;
const round=v=>Number(v.toFixed(6));
const need=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const same=(a,b)=>boardDigest(a)===boardDigest(b);
const store=async(dir,tag,value)=>{
  const f=path.join(dir,tag+'.json');
  await writeFile(f,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
  return f;
};
const load=async f=>JSON.parse(await readFile(f,'utf8'));
export const fitInput=z.object({
  action:z.enum(['plan','test']),source:file,captureDirectory:file,benchmarkRequest:file,
  outputDirectory:file,hostProject:file.optional(),resumeDirectory:file.optional(),
  motion:z.object({ref:name,axis:z.enum(['x','y','both']),maxMM:z.number().positive().max(8),
    stepMM:z.number().min(.0254).max(2),samples:z.number().int().min(2).max(16).default(8)}).strict(),
  paths:z.array(z.tuple([name,name])).max(32).default([]),
  limit:z.number().int().min(1).max(4).default(2)
}).strict();

function landBox(p){
  const a=p.rotation*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
  const w=(p.width*c+p.height*s)/2,h=(p.height*c+p.width*s)/2;
  return {minX:p.x-w,maxX:p.x+w,minY:p.y-h,maxY:p.y+h};
}
const gap=(a,b)=>Math.hypot(Math.max(0,a.minX-b.maxX,b.minX-a.maxX),Math.max(0,a.minY-b.maxY,b.minY-a.maxY))*mm;
const shifted=(b,x,y)=>({minX:b.minX+x,maxX:b.maxX+x,minY:b.minY+y,maxY:b.maxY+y});

// Only project native component bounds and plated terminals against other
// fixed objects here. Free neighbours are re-placed and checked afterwards.
export function motionGrid(data,profile,motion){
  const locked=new Set([...profile.locked,...data.forced]);
  const c=data.components.find(v=>v.ref===motion.ref);
  const stand=new Set(data.identity.standalone);
  need(c?.bounds&&profile.locked.includes(c.ref)&&!data.forced.includes(c.ref)&&!stand.has(c.ref)&&
    c.pads.some(p=>p.layer===12&&p.hole>0&&p.net),'FIT_ANCHOR_LOCKED_OR_UNPROVEN');
  const others=data.components.filter(v=>locked.has(v.ref)&&v!==c);
  const [l,b,r,t]=data.bounds;
  const required=Math.max(profile.partGapMM,mm*profile.rules.clearance);
  const edge=Math.max(profile.edgeGapMM/mm,profile.rules.edge);
  const axes=[[1,0],[-1,0],[0,1],[0,-1]].filter(([x,y])=>motion.axis==='both'||(motion.axis==='x'?x:y));
  const options=[];
  for(let i=1;i*motion.stepMM<=motion.maxMM+1e-8;i++)for(const [a,d] of axes){
    const dx=Number((a*i*motion.stepMM/mm).toFixed(4)),dy=Number((d*i*motion.stepMM/mm).toFixed(4));
    const body=shifted(c.bounds,dx,dy);
    if(body.minX<l+edge||body.minY<b+edge||body.maxX>r-edge||body.maxY>t-edge||
      Math.hypot(dx,dy)*mm>motion.maxMM+1e-8)continue;
    const distances=[];
    for(const o of others){
      if(stand.has(o.ref)){
        for(const pad of o.pads)distances.push(gap(body,landBox(pad)));
        continue;
      }
      need(o.bounds,'FIT_FIXED_BOUNDS_MISSING');
      if(o.layer===c.layer)distances.push(gap(body,o.bounds));
      else{
        for(const p of c.pads)if(p.layer!==c.layer)distances.push(gap(shifted(landBox(p),dx,dy),o.bounds));
        for(const p of o.pads)if(p.layer!==o.layer)distances.push(gap(landBox(p),body));
      }
    }
    const free=Math.min(...distances);
    if(!Number.isFinite(free)||free<required||free<=0)continue;
    options.push({ref:c.ref,before:[c.x,c.y],after:[round(c.x+dx),round(c.y+dy)],maxMM:motion.maxMM,
      moveMM:round(Math.hypot(dx,dy)*mm),fixedGapMM:round(free),requiredMM:required});
  }
  if(options.length<=motion.samples)return options;
  return Array.from({length:motion.samples},(_,i)=>options[Math.round(i*(options.length-1)/(motion.samples-1))]);
}

export function pickAlternatives(rows,limit){
  const pool=rows.filter(x=>x.eligible);
  const order=(...keys)=>(a,b)=>{
    for(const k of keys)if(a[k]!==b[k])return a[k]-b[k];
    return a.index-b.index;
  };
  const out=[];
  for(const by of [['vias','lengthMM','moveMM'],['moveMM','vias','lengthMM'],['lengthMM','vias','moveMM'],['vias','moveMM']]){
    const row=pool.slice().sort(order(...by)).find(p=>!out.includes(p));
    if(row)out.push(row);
    if(out.length===limit)break;
  }
  return out;
}

// The orchestrator may narrow a re-computed shortlist to the single reviewed pose.
// This is not a public request field and cannot be used to supply new geometry.
export function selectedFit(rows,choice){
  if(!choice)return rows;
  const hit=rows.filter(r=>r.eligible&&r.index===choice.index&&r.planDigest===choice.planDigest&&
    same(r.motion,choice.motion)&&same(r.branches,choice.branches)&&r.minGapMM===choice.minGapMM&&
    r.tag===choice.tag&&r.vias===choice.vias&&r.lengthMM===choice.lengthMM);
  need(hit.length===1,'FIT_SELECTION_CHANGED');
  return hit;
}

export async function fitBoard(input,a,hash,choice){
  const q=fitInput.parse(input),dir=q.outputDirectory,folder=q.captureDirectory;
  if(q.action==='test')need(q.hostProject&&a?.headlessOnly,'FIT_HIDDEN_ONLY');
  if(q.resumeDirectory)need(q.action==='test','FIT_RESUME_TEST_REQUIRED');
  const sourceHash=await hash(q.source);
  const read=key=>load(path.join(folder,key+'.json'));
  const record=await read('result'),summary=await read('summary');
  need(record.status==='captured'&&record.sourceHash===sourceHash&&summary.headless&&
    summary.resourceCleanup?.sessionNoLongerAlive&&summary.sourceUnchanged&&record.boardName===summary.boardName&&
    !record.errors.length&&record.bindings.comparison==='matched','FIT_CLEAN_ORIGIN_REQUIRED');
  for(const k of ['pcb-document','routing','connectivity','drc','pcb-net','schematic-net'])
    need(await hash(path.join(folder,k+'.json'))===record.files[k],'FIT_CAPTURE_CHANGED');
  const fabrication=path.join(folder,'fabrication.zip');
  need(await hash(fabrication)===record.fabrication&&record.fabrication===summary.sha256,'FIT_FAB_CHANGED');
  const native=await read('pcb-document'),routing=await read('routing');
  const anchor=native.components.find(c=>c.designator===q.motion.ref);
  need(anchor?.uniqueId&&anchor.primitiveLock===false,'FIT_NATIVE_LOCK');
  const src=await cam({source:q.source,boardName:record.boardName,fabrication});
  const data=await cam({captureDirectory:folder});
  const raw=await load(q.benchmarkRequest);
  need(raw.captureDirectory&&!raw.compareAgent&&!raw.source&&!raw.eagleBoard&&!raw.groundPlane&&
    same(src.bounds,data.bounds)&&src.hashes.source===sourceHash&&data.hashes.fabrication===record.fabrication&&
    !data.identity.edgeContacts.length&&!data.identity.lockedCopper.length,'FIT_ORIGIN_PROFILE');
  const profile={...raw,captureDirectory:folder,congestion:'always'};
  const track=inspectTrackRules(routing.ruleConfiguration,profile.rules);
  if(track)profile.rules={...profile.rules,width:track.width};
  const clearance=typeof profile.rules.clearance==='number'?profile.rules.clearance:
    projectRules(routing.ruleConfiguration,{allowMil:true})?.clearanceMil;
  need(Number.isFinite(clearance),'NATIVE_SPACING_UNAVAILABLE');
  const check=parts=>cam({assemblyScreen:true,sourceParts:data.components,parts,bodies:src.identity.componentShapes,
    standalone:data.identity.standalone,partGapMM:Math.max(profile.partGapMM,mm*clearance)});
  const initial=await check(data.components);
  need(initial.blocked.some(t=>t.land.startsWith(anchor.designator+'.')&&profile.locked.includes(t.body)),
    'FIT_CONFLICT_NOT_CONFIRMED');
  const choices=motionGrid(data,{...profile,rules:{...profile.rules,clearance}},q.motion);
  await mkdir(dir,{mode:0o700});
  await store(dir,'intent',{...q,sourceHash,initial,choices});
  const rows=[];
  for(const [index,option] of choices.entries()){
    const motion={...option,id:anchor.id,uniqueId:anchor.uniqueId,sourceHash};
    const tag='option-'+index;
    const request=await store(dir,tag,{...profile,outputDirectory:path.join(dir,tag)});
    const report=await benchmarkBoard(request,undefined,motion,{source:q.source,boardName:record.boardName});
    const pick=report.congestion?.inspection;
    const row={index,request,motion,moveMM:option.moveMM,eligible:false};
    rows.push(row);
    if(!pick?.geometryPass||report.blocked||!report.C){
      row.reason=report.blocked?.code??'NO_COMPLETE_REPAIR';
      continue;
    }
    const trials=await load(path.join(dir,tag,'trials.json'));
    const plan=trials.groups.find(p=>p.tag===pick.tag);
    const assembly=await check(plan.components);
    const branches=measureBranches(plan,q.paths);
    const part=plan.components.find(c=>c.ref===motion.ref);
    await store(dir,tag+'-evidence',{assembly,branches});
    Object.assign(row,{tag:plan.tag,planDigest:boardDigest(plan),...plan.metrics,branches,
      missingContours:assembly.unknown,issues:assembly.blocked,minGapMM:assembly.pairs[0]?.gapMM,
      contacts:plan.connectedEdges,demands:plan.coverage.demands});
    row.eligible=part.locked&&same([part.x,part.y],motion.after)&&!assembly.blocked.length&&
      plan.check.eligible&&plan.connectedEdges===plan.coverage.demands&&branches.status!=='unresolved'&&
      !assembly.unknown.length;
  }
  const finalists=selectedFit(pickAlternatives(rows,q.limit),choice);
  const result={version:VERSION,sourceHash,boardName:record.boardName,motion:q.motion,
    initial:initial.blocked,candidates:rows,shortlist:finalists.map(p=>p.index),trials:[],
    selected:null,manufacturingReady:false,mechanicalApprovalRequired:true,nativeMutationRequested:false,
    status:finalists.length?'planned':'incomplete'};
  await store(dir,'plan',result);
  if(q.action==='test'&&finalists.length){
    result.status='incomplete';
    const previous=new Set();
    if(q.resumeDirectory){
      const old=await load(path.join(q.resumeDirectory,'intent.json'));
      const plan=await load(path.join(q.resumeDirectory,'plan.json'));
      const entries=await readdir(q.resumeDirectory);
      need(old.action==='test'&&old.sourceHash===sourceHash&&old.outputDirectory===q.resumeDirectory&&
        old.source===q.source&&old.captureDirectory===folder&&old.benchmarkRequest===q.benchmarkRequest&&
        same(old.motion,q.motion)&&same(old.paths,q.paths)&&same(plan.shortlist,result.shortlist)&&
        !entries.includes('result.json'),'FIT_RESUME_SCOPE');
      for(const p of finalists){
        const label='trial-'+p.index;
        if(!entries.includes(label))continue;
        const saved=plan.candidates.find(c=>c.index===p.index);
        need(saved?.planDigest===p.planDigest&&same(saved.motion,p.motion),'FIT_RESUME_PLAN');
        previous.add(p.index);
      }
      need(previous.size,'FIT_NOTHING_SAVED');
    }
    for(const p of finalists){
      const motion={...p.motion,planDigest:p.planDigest};
      const d=path.join(dir,'trial-'+p.index);
      const resumed=previous.has(p.index);
      if(!resumed)result.nativeMutationRequested=true;
      const r=resumed?
        await recheckClosedFit(a,hash,path.join(q.resumeDirectory,'trial-'+p.index),d,motion,record.boardName):
        await rerouteBoard({action:'inspect-local',benchmarkRequest:p.request,source:q.source,
          hostProject:q.hostProject,outputDirectory:d,boardName:record.boardName},a,hash,motion);
      const captureDirectory=path.join(d,'capture');
      const seen=await cam({captureDirectory});
      const assembly=await check(seen.components);
      const branches=measureBranches(seen,q.paths);
      const doc=await load(path.join(captureDirectory,'pcb-document.json'));
      const frozen=[];
      for(const ref of new Set([...profile.locked,...data.forced])){
        const old=native.components.find(c=>c.designator===ref);
        if(!old)continue;
        const c=doc.components.find(v=>v.designator===ref);
        need(c&&old.id===c.id&&old.uniqueId===c.uniqueId&&old.footprint.uuid===c.footprint.uuid&&
          old.layer===c.layer&&old.primitiveLock===c.primitiveLock&&Math.abs((old.rotation-c.rotation+540)%360-180)<.001&&
          same([c.x,c.y],ref===motion.ref?motion.after:[old.x,old.y]),'FIT_ANCHOR_CHANGED');
        frozen.push({ref,x:c.x,y:c.y,rotation:c.rotation,layer:c.layer});
      }
      const branchAgreement=branches.status===p.branches.status&&branches.status!=='unresolved'&&
        branches.paths.length===p.branches.paths.length&&branches.paths.every((actual,i)=>{
          const expected=p.branches.paths[i];
          return ['from','to','net','vias','throughPads'].every(k=>expected[k]===actual[k])&&
            Math.abs(expected.lengthMm-actual.lengthMm)<.01;
        });
      const proof={index:p.index,resumed,motion,tag:r.tag,assembly,branches,branchAgreement,frozen,diskHash:r.diskHash,metrics:r.metrics,
        strictErrors:r.strictErrors,geometryIssues:r.geometryIssues,comparison:r.comparison};
      proof.projectionVerified=!assembly.unknown.length&&!assembly.blocked.length&&!r.strictErrors.length&&
        same(r.geometryIssues,['MECHANICAL_APPROVAL_REQUIRED'])&&r.comparison==='matched'&&r.persisted.matched&&
        !r.copper.shorts.length&&!r.copper.unresolved.length&&!r.copper.opens.length&&branchAgreement&&
        same(seen.identity.mechanicalHoles,data.identity.mechanicalHoles)&&
        same((await load(path.join(captureDirectory,'routing.json'))).ruleConfiguration,routing.ruleConfiguration);
      await store(d,'assembly',proof);
      result.trials.push({index:p.index,resumed,moveMM:p.moveMM,diskHash:r.diskHash,metrics:r.metrics,
        strictErrors:r.strictErrors,projectionVerified:proof.projectionVerified,branchAgreement,minGapMM:assembly.pairs[0]?.gapMM,
        evidence:path.join(d,'assembly.json')});
    }
    if(result.trials.every(p=>p.projectionVerified))result.status='projection_verified';
  }
  need(await hash(q.source)===sourceHash,'FIT_SOURCE_CHANGED');
  await store(dir,'result',result);
  return result;
}
