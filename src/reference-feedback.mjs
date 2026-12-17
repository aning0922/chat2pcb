import path from 'node:path';
import {boardDigest} from './board-snapshot.mjs';
import {need,read,shaFile,same,checkFiles} from './confirmation-record.mjs';
import {parallelRisks} from './inspect-local.mjs';
import {trial,benchmarkFrame,measureCopper,criticalLoops} from './bench-trials.mjs';

const load=(d,n)=>read(path.join(d,n+'.json'));
export function samePaths(a,b){
  return a.status===b.status&&a.status==='measured'&&a.loops.length===b.loops.length&&
    a.loops.every((x,i)=>{
      const y=b.loops[i];
      return x.transitions<=y.transitions&&['supply','return'].every(k=>{
        const p=x[k],q=y[k];
        return p.net===q.net&&p.from===q.from&&p.to===q.to&&p.lengthMm<=q.lengthMm+.001&&
          p.vias+p.throughPads<=q.vias+q.throughPads;
      });
    });
}
export async function readReference(folder,cam){
  const {seal,...r}=await load(folder,'result'),intent=await load(folder,'intent');
  need(r.status==='verified'&&seal===boardDigest(r)&&r.zones.length===2&&
    intent.outputDirectory===folder&&same(intent.plans,r.plans)&&intent.source===r.source&&
    r.work===path.join(folder,'copy','trial.eprj2')&&await shaFile(r.work)===r.digest,'GAP_UNVERIFIED_POUR');
  await checkFiles(r.proof);
  const art=await cam({captureDirectory:path.join(folder,'fresh'),referenceNet:r.net,locateGaps:true});
  const survey=art.connectivity.reference;
  need(art.hashes.fabrication===r.diff.hashes.reopened&&survey.status==='measured'&&same(survey.actual,r.after),
    'GAP_COPPER_CHANGED');
  return {r,survey,intent,art};
}
export function gain(actual,baseline,nets){
  const focus=x=>nets.reduce((n,net)=>n+(x.byNet[net]?.uncoveredMM??0),0);
  return actual.mm>0&&baseline.mm>0&&nets.length>0&&nets.every(n=>actual.byNet[n]?.mm>0&&baseline.byNet[n]?.mm>0)&&
    focus(actual)<focus(baseline)-.001&&actual.uncoveredMM<baseline.uncoveredMM-.001&&
    actual.coveredPercent>baseline.coveredPercent;
}
// Compare each layer independently at a common erosion width. A narrower
// bridge must not be paid for by joining unrelated copper on another layer.
export function referenceSafe(after,before){
  const valid=s=>s?.neckWidthMM>0&&Number.isFinite(s.neckWidthMM)&&
    Number.isSafeInteger(s.unboundIslands)&&s.unboundIslands>=0&&Array.isArray(s.neckRisks)&&
    s.neckRisks.every(r=>[1,2].includes(r.layer)&&Number.isSafeInteger(r.fragments)&&r.fragments>=2);
  if(!valid(after)||!valid(before)||after.neckWidthMM!==before.neckWidthMM||
     after.unboundIslands>before.unboundIslands)return false;
  for(const side of [1,2]){
    const fragments=s=>s.neckRisks.filter(x=>x.layer===side).map(x=>x.fragments).sort((a,b)=>b-a);
    const a=fragments(after),b=fragments(before);
    if(a.length>b.length||a.some((n,i)=>n>b[i]))return false;
  }
  return true;
}
export async function gapTrials(data,options,trials,cam){
  const {r,survey,intent,art}=await readReference(options.gapControl,cam);
  const req=await read(intent.acceptanceRequest);
  const root=path.dirname(req.captureDirectory);
  const orig=await load(root,'review'),src=await load(orig.comparisonDirectory,'trials');
  const previous=await load(orig.comparisonDirectory,'result');
  const review=await load(path.join(root,'review'),'review');
  const plan=src.groups.find(g=>g.tag===review.tag);
  need(plan?.congestion&&plan.check.eligible&&review.diskHash===r.source&&
    same(src.sourceHashes,trials.sourceHashes)&&same(src.links,trials.links)&&
    src.blindGeometryDigest===trials.blindGeometryDigest&&options.groundNets.length===1&&
    options.groundNets[0]===r.net&&same(previous.profile.rules,options.rules)&&
    ['locked','keepouts','distances','primary','partGapMM','edgeGapMM'].every(k=>same(previous.profile[k],options[k]))&&
    !options.rules.differentialPairs?.length&&!data.identity.regions&&!data.identity.contourMil&&
    !data.identity.edgeContacts?.length&&!data.identity.viaRegionsMil&&plan.connections.length<=100,'GAP_INCOMPATIBLE_SOURCE');
  const targets=Object.entries(survey.actual.byNet).filter(([,v])=>v.uncoveredMM>.001)
    .sort((a,b)=>b[1].uncoveredMM-a[1].uncoveredMM).slice(0,3).map(([n])=>n);
  need(targets.length,'GAP_NO_TARGET');
  const frame=benchmarkFrame({...data,components:plan.components},options,false);
  const tree=plan.connections.map(({traceMM,vias,directMM,...d})=>d);
  const pitch=plan.congestion.step,attempts=[],seen=new Set(),groups=[];
  const baseline=measureCopper(art,options.groundNets);
  const poses=g=>g.components.map(c=>[c.ref,c.x,c.y,c.rotation,c.layer]).sort();
  const orders=[[],...targets.map(n=>tree.filter(d=>d.net===n).map(d=>d.id)),
    tree.filter(d=>targets.includes(d.net)).map(d=>d.id)];
  for(const delta of [0,1,-1,2,-2,3,-3,.5,-.5]){
    const step=pitch+delta;
    if(step<2||step>30)continue;
    for(const ids of orders){
      const trim={states:0};
      const g=trial(frame,{...options,step},'reference/'+attempts.length,null,tree,[],false,ids,trim);
      attempts.push({step,priority:ids,connected:g.connectedEdges});
      for(const x of [g,trim.group].filter(Boolean)){
        if(x.status!=='found'||!same(poses(plan),poses(x)))continue;
        const m=measureCopper(x,options.groundNets);
        if(m.vias>baseline.vias||m.lengthMM>baseline.lengthMM*1.02||
            !samePaths(criticalLoops(x,trials.links),r.loops))continue;
        const hash=boardDigest([x.lines,x.vias]);
        if(seen.has(hash)||hash===boardDigest([plan.lines,plan.vias]))continue;
        seen.add(hash);
        groups.push({...x,strategy:'reference',congestion:{...x.congestion,base:plan.congestion.base}});
      }
    }
  }
  need(groups.length,'GAP_NO_SAFE_REROUTE');
  const checks=await cam({...options,scoreGround:r.net,trials:{...trials,groups:[trials.groups[0],plan,...groups]}});
  const original=checks.shift().referenceTrial;
  need(original,'GAP_NO_MODEL_CONTROL');
  const rank=q=>q.uncoveredMM+targets.reduce((a,n)=>a+(q.byNet[n]??0),0);
  const ranked=checks.flatMap((c,i)=>c.eligible&&c.referenceTrial?
    [{tag:groups[i].tag,index:i,risk:parallelRisks(groups[i]).length,rank:rank(c.referenceTrial),...c.referenceTrial}]:[])
    .sort((a,b)=>a.rank-b.rank||a.largestMM-b.largestMM);
  const pick=ranked.find(r=>!r.risk&&r.rank<rank(original)-.001);
  need(pick&&pick.rank<rank(original)-.001,'GAP_NO_BETTER_TRIAL');
  trials.reference={priorDigest:r.digest,baseline,targets,attempts,ranked,original,selected:pick.tag};
  return {group:groups[pick.index],check:checks[pick.index]};
}
