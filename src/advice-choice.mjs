import {need,same} from './confirmation-record.mjs';
import {referenceCost,referenceChecks} from './advice-reference.mjs';
import {powerCost,powerComparison} from './advice-power.mjs';
import {protectedLoops,returnToleranceMm} from './advice-ranking.mjs';

const price=v=>v.lengthMm+3*v.vias;

// The return-cycle weights express an equivalent distance. An improved
// cost cannot override a failed guard. Only disk-backed data is compared.
export function measuredFacts(id,v,driver,net){
  const f=v.functional,ref=v.reference.actual;
  need(v.status==='verified'&&v.manufacturingReady===false&&v.sha256===driver.board&&
    v.films.hashes.reopened===driver.cam&&v.films.nc.viaSubset===v.vias&&
    [v.remaining,v.unresolved,v.strictErrors,v.opens,v.shorts].every(x=>x===0)&&
    Object.values(v.films.differenceMM2).every(x=>x===0)&&
    driver.legs[0].net===net&&driver.paths.length&&ref.byNet[net],'ADVICE_DISK');
  const gaps=Object.fromEntries(Object.entries(ref.byNet).map(([n,t])=>[n,t.maxSegmentGapMM]));
  const returns=[...v.reference.returnPaths,...driver.paths].map(t=>({
    start:t.start,end:t.end,mm:t.path?.projectedMm,transitions:t.path?.transitions}));
  need(returns.length&&returns.every(r=>r.mm>0&&Number.isInteger(r.transitions)&&r.transitions>=0)&&
    Object.values(gaps).every(n=>Number.isFinite(n)&&n>=0)&&Number.isFinite(ref.coveredPercent),'ADVICE_RETURN');
  const goal=driver.loop?.objective;
  const core=['feed','entry','bypass','gateLocal','gateOff','distribution'];
  need(core.filter(k=>!(goal&&k.startsWith('gate')&&!f.gate)).every(k=>f[k]&&Number.isFinite(price(f[k]))),'ADVICE_RETURN');
  const cost=v.lengthMm+6*v.vias+driver.projectedMm+3*driver.transitions+price(f.distribution)+price(f.feed)+
    10*price(f.bypass)+price(f.entry);
  need(Number.isFinite(cost),'ADVICE_RETURN');
  const facts={id,sha256:v.sha256,board:v.board,seal:v.seal,session:v.session,totalMm:v.lengthMm,vias:v.vias,
    targetVias:driver.legs[0].vias,targetMm:driver.legs[0].lengthMm,driveMm:driver.projectedMm,
    transitions:driver.transitions,cost:+cost.toFixed(5),net,gaps,coverage:ref.coveredPercent,
    targetCoverage:ref.byNet[net].coveredPercent,returns,loops:f,issues:v.issues.map(t=>t.code).sort()};
  if(goal){facts.goal=goal;facts.cost=powerCost(facts);need(facts.cost!==null,'ADVICE_RETURN');}
  if(goal==='reference'){
    facts.targets=driver.loop.targets;
    facts.contacts=driver.contacts;
    facts.signals=Object.fromEntries(facts.targets.map(n=>{
      const t=ref.byNet[n];
      need(t&&facts.contacts?.some(p=>p.net===n),'ADVICE_CONTACT');
      return [n,{mm:t.mm,gap:t.maxSegmentGapMM,percent:t.coveredPercent,uncovered:t.uncoveredMM}];
    }));
    facts.cost=referenceCost(facts);
    need(Number.isFinite(facts.cost),'ADVICE_CONTACT');
  }
  return facts;
}

export function measuredReasons(a,b){
  need(a.net===b.net&&a.sha256!==b.sha256&&a.session!==b.session,'ADVICE_DUPLICATE');
  need(a.goal===b.goal,'ADVICE_CHANGED');
  if(a.goal==='reference'){
    const reasons=[...protectedLoops(a.loops,b.loops,returnToleranceMm),...referenceChecks(a,b),
      ...powerComparison(a,b).reasons.filter(t=>['return','return-growth'].includes(t))];
    if(!same(a.issues,b.issues))reasons.push('assembly');
    if(!same(a.targets,b.targets)||!same(a.contacts.map(t=>[t.net,t.pin,t.kind]),b.contacts.map(t=>[t.net,t.pin,t.kind])))
      reasons.push('contact');
    return reasons;
  }
  if(a.goal==='power'){
    const reasons=[...protectedLoops(a.loops,b.loops,returnToleranceMm),...powerComparison(a,b).reasons];
    if(!same(a.issues,b.issues))reasons.push('assembly');
    return reasons;
  }
  const reasons=protectedLoops(a.loops,b.loops);
  if(!(b.vias<a.vias&&b.targetVias===0&&b.transitions<a.transitions))reasons.push('holes');
  if(!(b.gaps[a.net]<a.gaps[a.net]&&b.targetCoverage>=a.targetCoverage))reasons.push('target-gap');
  for(const n of new Set([...Object.keys(a.gaps),...Object.keys(b.gaps)])){
    if(n!==a.net&&!(b.gaps[n]<=a.gaps[n]+.00001))reasons.push('gap/'+n);
  }
  if(!same(a.issues,b.issues))reasons.push('assembly');
  if(!(b.driveMm+3*b.transitions<a.driveMm+3*a.transitions))reasons.push('driver');
  if(b.returns.length!==a.returns.length||a.returns.some(x=>!b.returns.some(y=>
    x.start===y.start&&x.end===y.end&&y.transitions<=x.transitions&&y.mm<=x.mm+returnToleranceMm)))reasons.push('return');
  if(!(b.totalMm+6*b.vias<a.totalMm+6*a.vias&&b.cost<a.cost))reasons.push('cost');
  return reasons;
}

export function chooseMeasured(original,candidates,required){
  need(same(candidates.map(t=>t.id),required)&&new Set(required).size===required.length&&
    new Set([original,...candidates].map(t=>t.session)).size===required.length+1&&
    new Set([original,...candidates].map(t=>t.sha256)).size===required.length+1,'ADVICE_INCOMPLETE');
  const rows=candidates.map(t=>({...t,reasons:measuredReasons(original,t)}));
  const selected=rows.filter(t=>!t.reasons.length).sort((a,b)=>a.cost-b.cost||
    a.gaps[a.net]-b.gaps[b.net]||a.totalMm-b.totalMm||a.id-b.id)[0]??original;
  return {original,rows,selected:selected.id,board:selected.board,sha256:selected.sha256};
}
