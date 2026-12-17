// Feed actual return-plane gaps into a new routing experiment. Native
// reflow, a second close/reopen, and geometry take precedence over the model.
import {z} from 'zod/v3';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {VERSION} from './version.mjs';
import {file,read,need,store,shaFile,same} from './confirmation-record.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {captureAcceptance} from './accept-capture.mjs';
import {pourBoard} from './pour-board.mjs';
import {rerouteBoard} from './reroute-board.mjs';
import {gain,readReference,samePaths,referenceSafe} from './reference-feedback.mjs';
import {measureCopper} from './bench-trials.mjs';

const base={priorDirectory:file,outputDirectory:file};
export const improveInput=z.discriminatedUnion('action',[
  z.object({...base,action:z.literal('run'),hostProject:file}).strict(),
  z.object({...base,action:z.literal('finish'),routeDirectory:file}).strict()
]);
const load=(d,n)=>read(path.join(d,n+'.json'));
const pose=data=>data.components.map(c=>[c.ref,c.x,c.y,c.layer,c.rotation]).sort();
export async function improveReference(input,a,cam){
  const q=improveInput.parse(input),dir=q.outputDirectory;
  need(a?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const prior=await readReference(q.priorDirectory,cam);
  const req=await read(prior.intent.acceptanceRequest);
  const original=path.dirname(req.captureDirectory);
  const origReview=await load(original,'review');
  const originalBench=await load(original,path.basename(origReview.comparisonDirectory)==='inspection'?
    'inspection-request':'benchmark');
  const context=await load(original,'prepare');
  const parentDigest=prior.r.digest;
  need(!req.caseDirectory&&!req.records&&req.action==='check'&&prior.r.source===await shaFile(path.join(req.captureDirectory,'trial.eprj2')),
    'REFERENCE_HISTORY_SCOPE');
  await mkdir(dir,{mode:0o700});
  await store(dir,'intent',{...q,parentDigest});
  const keep={version:VERSION,prior:parentDigest,manufacturingReady:false,selected:null};
  const route=q.routeDirectory??path.join(dir,'routed');
  if(q.action==='run'){
    const benchmarkRequest=await store(dir,'feedback',{...originalBench,gapControl:q.priorDirectory});
    try{
      await rerouteBoard({action:'inspect-local',source:context.source,hostProject:q.hostProject,
        boardName:(await load(req.freshDirectory,'summary')).boardName,benchmarkRequest,outputDirectory:route},a,shaFile);
    }catch(e){
      if(!['GAP_NO_TARGET','GAP_NO_SAFE_REROUTE','GAP_NO_BETTER_TRIAL'].includes(e.code))throw e;
      const result={...keep,status:'retained',reason:e.code,nativeMutationRequested:false};
      await store(dir,'result',result);return result;
    }
  }
  const selected=await load(route,'selection');
  const folder=selected.finalDirectory??route;
  need(selected.status==='inspected'&&[route,path.join(route,'reprojected')].includes(folder),
    'REFERENCE_ROUTE_REJECTED');
  const next=await load(folder,'review'),report=await load(next.comparisonDirectory,'result');
  const trace=report.reference;
  need(trace?.priorDigest===parentDigest&&report.profile.gapControl===q.priorDirectory&&
    next.captureDirectory===path.join(folder,'capture')&&
    (await load(folder,'prepare')).sourceSha256===context.sourceSha256,'REFERENCE_ROUTE_BINDING');
  const captureDirectory=next.captureDirectory,freshDirectory=path.join(dir,'rerouted-read');
  await captureAcceptance({action:'capture',captureDirectory,outputDirectory:freshDirectory},a);
  const acceptanceRequest=await store(dir,'acceptance',{...req,captureDirectory,freshDirectory,
    outputDirectory:path.join(dir,'acceptance')});
  const trialDir=path.join(dir,'refill');
  await pourBoard({action:'run',acceptanceRequest,outputDirectory:trialDir,layers:prior.intent.layers},a,cam);
  const candidate=await readReference(trialDir,cam);
  const baseline=measureCopper(prior.art,[prior.r.net]),metrics=measureCopper(candidate.art,[prior.r.net]);
  need(same(pose(prior.art),pose(candidate.art))&&same(prior.r.plans,candidate.r.plans)&&
    same(prior.art.bounds,candidate.art.bounds)&&same(prior.art.radius,candidate.art.radius)&&
    prior.r.connections===candidate.r.connections,'REFERENCE_COMPARISON_SCOPE');
  const before=prior.survey,after=candidate.survey;
  const better=metrics.vias<=baseline.vias&&metrics.lengthMM<=baseline.lengthMM*1.02&&
    samePaths(candidate.r.loops,prior.r.loops)&&gain(after.actual,before.actual,trace.targets)&&
    referenceSafe(after,before);
  const fields={...keep,status:better?'improved':'retained',nativeMutationRequested:true,
    selected:better?candidate.r.digest:parentDigest,candidate:candidate.r.digest,
    reason:better?'MEASURED_GAIN':'RETAIN_PRIOR_COPPER',targets:trace.targets,attempts:trace.attempts.length,
    baseline,metrics,before,after};
  const result={...fields,seal:boardDigest(fields)};
  await store(dir,'result',result);
  return result;
}
