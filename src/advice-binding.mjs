import path from 'node:path';
import {boardDigest} from './board-snapshot.mjs';
import {need,read,shaFile,same,checkFiles,optional} from './confirmation-record.mjs';
import {measuredFacts,chooseMeasured} from './advice-choice.mjs';

const get=(dir,n)=>read(path.join(dir,n+'.json'));
async function receipt(dir,n){
  const data=await get(dir,n),{seal,...body}=data;
  need(seal===boardDigest(body),'ADVICE_CHANGED');
  return data;
}

// Only the winner of a fully checked campaign is reusable as a new design.
// Recalculate the choice from the original and every distinct trial.
export async function adoptedTrial(root,before,source,input,route){
  const dir=path.dirname(root);
  need(await optional(path.join(dir,'decision.json')),'ADVICE_INCOMPLETE');
  const [task,rank,decision,choices]=await Promise.all(['task','ranking','decision','choices'].map(n=>receipt(dir,n)));
  need(task.seal===input.task&&rank.seal===input.ranking&&decision.task===task.seal&&
    decision.ranking===rank.seal&&decision.originalDirectory===task.root&&decision.approved===false&&
    decision.manufacturingReady===false&&decision.selectedForThisTaskOnly===true&&
    rank.choices===choices.seal&&choices.task===task.seal&&source.seal===task.source&&
    task.binding.source===source.sha256&&task.root!==root&&rank.goal===task.goal&&same(decision.required,rank.eligible.slice(0,task.goal?1:6))&&
    rank.rows[input.id]?.hash===input.hash&&route.context.advice===boardDigest({task:task.seal,id:input.id,target:input.hash}),
    'ADVICE_CHANGED');
  need(input.id===decision.selected&&decision.sha256===before.sha256&&decision.board===before.board,'FEEDBACK_NOT_SELECTED');
  const old=await receipt(task.root,'verification');
  need(old.seal===task.binding.verification&&old.sha256===task.binding.board&&
    old.board===path.join(task.root,'delivery/trial.eprj2')&&await shaFile(old.board)===old.sha256&&
    same(await get(task.root,'source'),source)&&await shaFile(path.join(root,'source/work.eprj2'))===source.sha256,
    'ADVICE_CHANGED');
  await checkFiles(old.proof);
  const origin=measuredFacts(0,old,decision.baselineReturn,rank.net);
  need(origin.goal===task.goal,'ADVICE_CHANGED');
  const list=[];
  for(const id of decision.required){
    const folder=path.join(dir,'trial-'+String(id).padStart(2,'0'));
    const [v,t]=await Promise.all([receipt(folder,'verification'),receipt(folder,'tested')]);
    need(v.board===path.join(folder,'delivery/trial.eprj2')&&await shaFile(v.board)===v.sha256&&v.seal===t.verification&&
      t.id===id&&t.task===task.seal&&t.ranking===rank.seal&&same(v.poses,old.poses)&&v.plan===old.plan&&
      t.protectedCopper.protectedHash===choices.options[id-1].summary.protectedHash,'ADVICE_CHANGED');
    await checkFiles(v.proof);
    list.push(measuredFacts(id,v,t.driver,rank.net));
  }
  const choice=chooseMeasured(origin,list,decision.required);
  need(choice.selected===input.id&&same(choice.original,decision.original)&&same(choice.rows,decision.rows)&&
    choice.board===before.board&&choice.sha256===before.sha256,'ADVICE_CHANGED');
  return {original:task.root,seal:decision.seal,version:decision.version,receipt:{original:old.seal,candidate:before.seal,
    selected:'candidate',sha256:before.sha256,target:rank.net,reasons:[]}};
}
