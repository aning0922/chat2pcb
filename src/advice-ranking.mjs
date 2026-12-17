import {scorePlacedRetries} from './native-transfer.mjs';
import {constructAlternative} from './advice-search.mjs';
import {covered,referenceChecks,referenceCost} from './advice-reference.mjs';
import {powerComparison,powerCost} from './advice-power.mjs';
import {cam} from './bench-board.mjs';
import {costReturns} from './ground-feedback.mjs';
import {need,same} from './confirmation-record.mjs';

const protectedPaths=['bypass','reset','ldoIn','ldoOut','entry','feed','gateLocal','gateOff'];
export function protectedLoops(a,b,epsilon=1e-5){
  const failed=[];
  for(const k of protectedPaths){
    const x=a?.[k],y=b?.[k];
    if(!x)continue;
    if(!y||![x.lengthMm,x.vias,y.lengthMm,y.vias].every(Number.isFinite)||
       y.vias>x.vias||y.lengthMm>x.lengthMm+epsilon)failed.push(k);
  }
  return failed;
}

// Compare like-for-like *deltas* within one projection. Absolute CAM lengths
// can differ from estimates, particularly at through-hole landings.
export const returnToleranceMm=.01;
export function compareReturns(a,b){
  const key=p=>JSON.stringify([p.start,p.end]);
  const valid=p=>p?.proven===true&&typeof p.start==='string'&&p.start&&typeof p.end==='string'&&p.end&&
    p.start!==p.end&&[1,2].includes(p.startLayer)&&Number.isFinite(p.projectedMm)&&p.projectedMm>0&&
    Number.isInteger(p.transitions)&&p.transitions>=0;
  const unique=xs=>Array.isArray(xs)&&xs.length>0&&xs.every(valid)&&new Set(xs.map(key)).size===xs.length;
  if(!unique(a)||!unique(b)||a.length!==b.length)return {reason:'return',paths:[]};
  const byPins=new Map(b.map(p=>[key(p),p]));
  const paths=[];
  for(const x of a){
    const y=byPins.get(key(x));
    if(!y||x.startLayer!==y.startLayer)return {reason:'return',paths:[]};
    const deltaMm=+(y.projectedMm-x.projectedMm).toFixed(5);
    const extra=y.transitions-x.transitions;
    paths.push({start:x.start,end:x.end,layer:x.startLayer,before:x.projectedMm,after:y.projectedMm,
      deltaMm,extra,regressed:extra>0||deltaMm>returnToleranceMm});
  }
  return {reason:paths.some(p=>p.regressed)?'return-growth':null,paths};
}

export function screenAdvice(base,trial,net){
  const reasons=[];
  if(trial.blocked)reasons.push(trial.blocked);
  if(trial.critical||!Number.isFinite(trial.critical)||trial.missing!==0||base.missing!==0||
    trial.groups!==1||base.groups!==1)reasons.push('return');
  const comparison=compareReturns(base.returns,trial.returns);
  if(comparison.reason&&!reasons.includes(comparison.reason))reasons.push(comparison.reason);
  if(!(trial.marginMil>=base.marginMil&&base.marginMil>=0))reasons.push('margin');
  if(!(trial.gaps[net]<base.gaps[net]))reasons.push('target-gap');
  for(const n of new Set([...Object.keys(base.gaps),...Object.keys(trial.gaps)])){
    if(n!==net&&!(trial.gaps[n]<=base.gaps[n]+.00001))reasons.push('gap/'+n);
  }
  reasons.push(...protectedLoops(base.loops,trial.loops));
  if(!(trial.vias<base.vias))reasons.push('holes');
  // Use the existing boardCost via weight. A shorter trace may not hide
  // a failed local constraint, a broken reference or a missing return.
  if(!(trial.totalMm+6*trial.vias<base.totalMm+6*base.vias))reasons.push('length');
  if(!Number.isFinite(trial.score)||!Number.isFinite(base.score)||!(trial.score<base.score))reasons.push('score');
  return reasons;
}

export async function rankAdvice(env,search,log=()=>{}){
  const {old,s,pick,input,selected}=env;
  if(!selected||!search.options.length)return {rows:[],eligible:[],reason:selected?'no_path':'no_target'};
  const choices=[{r:old},...search.options.map(change=>{
    const r=constructAlternative(env,change);
    need(r&&same(r.summary,change.summary),'ADVICE_CHANGED');
    return {r};
  })];
  // Small independent CAM batches; never start a native session here.
  const extra=new Map(),projections=new Map();
  const extend=selected.edges?async({controllerTrials})=>{
    const checks=selected.loop.returns;
    const output=await cam({controllerTrials:controllerTrials.map(t=>({...t,checks:[...t.checks,...checks]}))});
    for(const r of output){
      extra.set(r.id,costReturns(r,checks).paths);
      if(selected.goal==='reference')projections.set(r.id,r.gapByNet);
    }
    return output;
  }:undefined;
  let index=0;
  async function worker(){
    while(index<choices.length){
      const at=index;index+=4;
      const batch=choices.slice(at,at+4);
      await scorePlacedRetries(s,pick,input.profile,batch,undefined,extend);
      log('advice-copper',at,batch.length);
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  const rows=choices.map(({r,critical,score,evaluation:m},i)=>{
    const g=m?.ground;
    need(g&&g.gaps&&Array.isArray(g.paths),'ADVICE_PROJECTION');
    return {id:i,critical,score,...(selected.goal==='reference'?{signals:covered(r.copper,projections.get(r.identity)),targets:selected.loop.targets}:{}),loops:m.paths,missing:g.missing,gaps:g.gaps,groups:g.groups,returns:selected.edges?[...g.paths,...extra.get(r.identity)]:g.paths,
      groundScore:g.score,marginMil:r.copper.minimumForeignCopperMarginMil,vias:r.copper.holes.length,
      totalMm:+(r.copper.lengthMil*.0254).toFixed(5),hash:r.identity,blocked:i?search.options[i-1].blocked:null};
  });
  const net=selected.hint.net;
  if(selected.edges){
    const origin=rows[0];
    for(const row of rows){
      row.score=row.targets?referenceCost(row):powerCost(row);
      if(row===origin)continue;
      row.returnCheck=powerComparison(origin,row);
      const checks=row.targets?[...referenceChecks(origin,row),...row.returnCheck.reasons.filter(t=>['return','return-growth'].includes(t))]:row.returnCheck.reasons;
      row.reasons=[...checks,...protectedLoops(origin.loops,row.loops,returnToleranceMm)];
      if(row.critical!==0||row.groups!==1||row.missing||origin.missing||origin.groups!==1)row.reasons.push('return');
      if(!(row.marginMil+1e-6>=origin.marginMil&&row.marginMil>=0))row.reasons.push('margin');
      if(row.blocked)row.reasons.push(row.blocked);
    }
    const sorted=rows.slice(1).filter(t=>!t.reasons.length).sort((a,b)=>a.score-b.score||a.totalMm-b.totalMm||a.id-b.id);
    return {net,goal:selected.goal,scope:'predicted-two-layer-copper',rows,eligible:sorted.map(t=>t.id)};
  }
  for(const row of rows.slice(1)){
    row.returnCheck=compareReturns(rows[0].returns,row.returns);
    row.reasons=screenAdvice(rows[0],row,net);
  }
  const eligible=rows.slice(1).filter(t=>!t.reasons.length).sort((a,b)=>a.score-b.score||a.totalMm-b.totalMm||a.id-b.id).map(t=>t.id);
  return {net,scope:'predicted-two-layer-copper',rows,eligible};
}
