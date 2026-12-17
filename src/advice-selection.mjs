import path from 'node:path';
import {writeFile,realpath,readFile} from 'node:fs/promises';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {need,optional,store,checkFiles,shaFile,same} from './confirmation-record.mjs';
import {disabled,load,sealed} from './advice.mjs';
import {measuredFacts,chooseMeasured} from './advice-choice.mjs';
import {verifyNewBoard} from './design-finish.mjs';
import {verifyTrial,trialFolder} from './advice-trial.mjs';
import {stableAdvice,recoverAdvice,makeReplay} from './advice-replay.mjs';
import {advicePlot} from './advice-plot.mjs';
import {circuitReport,selectionReport} from './advice-report.mjs';

export async function verifySeal(dir,name){
  const {seal,...data}=await load(dir,name);
  need(boardDigest(data)===seal,'ADVICE_CHANGED');
  return {...data,seal};
}

export async function readTest(c,id,log){
  const dir=trialFolder(c,id);
  const trialInput=await optional(path.join(dir,'trial-input.json'));
  const tested=await optional(path.join(dir,'tested.json'));
  need(tested&&trialInput&&await realpath(dir)===dir,'ADVICE_INCOMPLETE');
  const {plan,source}=c.env.base;
  const [route,v,marked]=await Promise.all([verifySeal(dir,'routed'),verifySeal(dir,'verification'),
    optional(path.join(dir,'artwork.json'))]);
  const work=path.join(dir,'route/joint/work/work.eprj2');
  const routed=route.result;
  need(same(trialInput,{task:c.task.seal,ranking:c.rank.seal,id,hash:c.rank.rows[id].hash})&&
    same(plan,await load(dir,'plan'))&&same(source,await load(dir,'source'))&&
    route.context.advice===makeReplay(c,id).identity&&route.context.plan===plan.digest&&
    route.context.source===source.seal&&routed.work===work&&routed.dir===path.join(dir,'route/joint')&&
    v.board===path.join(dir,'delivery/trial.eprj2')&&v.sha256===await shaFile(v.board)&&
    routed.sha256===await shaFile(work)&&v.fab.startsWith(dir+path.sep),'ADVICE_CHANGED');
  const art=marked?(await verifySeal(dir,'artwork')).result:
    {work,sha256:routed.sha256,fab:routed.win.manufacturing,review:await load(routed.dir,'dfm'),moved:[]};
  const proof=[...route.files,...v.proof,...(marked?.files??[])];
  need(proof.every(r=>path.resolve(r.file).startsWith(dir+path.sep))&&art.fab===v.fab&&
    art.sha256===v.sha256&&await shaFile(art.work)===v.sha256,'ADVICE_CHANGED');
  await checkFiles(proof);
  const fresh=await verifyNewBoard({root:dir,routed,art,plan,adapter:null,log});
  need(same(v,fresh)&&same(tested,await verifyTrial(c,id,dir,fresh)),'ADVICE_CHANGED');
  await checkFiles(proof);
  return {v,tested,proof};
}

export async function finishAdvice(c,log){
  const {dir,ids,rank,task,env}=c;
  await stableAdvice(c);
  const v=env.base.before;
  let choice={original:{id:0,seal:v.seal,board:v.board,sha256:v.sha256},selected:0,
    board:v.board,sha256:v.sha256,rows:[],reason:c.reason};
  const proofs=[];
  if(ids.length){
    const original=measuredFacts(0,v,c.beforeReturn,rank.net);
    const candidates=[];
    for(const id of ids){
      log('verify-trial',id);
      const entry=await readTest(c,id,log);
      proofs.push(entry.proof);
      candidates.push(measuredFacts(id,entry.v,entry.tested.driver,rank.net));
    }
    choice=chooseMeasured(original,candidates,ids);
  }
  const decision=sealed({schema:'diy.advice-decision/v1',version:VERSION,task:task.seal,ranking:rank.seal,required:ids,
    net:rank.net,originalDirectory:task.root,loop:c.loop,baselineReturn:c.beforeReturn,...choice,
    ...disabled,selectedForThisTaskOnly:true});
  const html=selectionReport(dir,decision,await advicePlot(dir,decision,env.base.plan.spec.board,task.goal==='reference'));
  for(const proof of proofs)await checkFiles(proof);
  await stableAdvice(c);
  const file=path.join(dir,'decision.json'),report=path.join(dir,'comparison.html');
  const prior=await optional(file);
  if(prior)need(same(prior,decision),'ADVICE_CHANGED');
  else await store(dir,'decision',decision);
  try{await writeFile(report,html,{flag:'wx',mode:0o600});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    need(await readFile(report,'utf8')===html,'ADVICE_CHANGED');
  }
  let entry=report;
  if(task.goal==='power'&&decision.rows.length){
    const body=circuitReport(dir,decision,await advicePlot(dir,decision,env.base.plan.spec.board,true));
    entry=path.join(dir,'power.html');
    try{await writeFile(entry,body,{flag:'wx',mode:0o600});}
    catch(e){
      if(e.code!=='EEXIST')throw e;
      need(await readFile(entry,'utf8')===body,'ADVICE_CHANGED');
    }
  }
  return {version:VERSION,status:choice.selected?'verified':'retained',selected:choice.selected,
    board:choice.board,sha256:choice.sha256,eligible:ids,report:entry,file,...disabled};
}

export async function selectAdvice(q,engine,log){
  return finishAdvice(await recoverAdvice(q,engine,log),log);
}
