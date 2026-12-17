import path from 'node:path';
import {mkdir,realpath,writeFile,copyFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {VERSION} from './version.mjs';
import {need,store,shaFile,same,optional,checkFiles} from './confirmation-record.mjs';
import {makeReplay,dryReplay,stableAdvice,recoverAdvice,trackSignature,checkCopper} from './advice-replay.mjs';
import {routedDesign,finishedArtwork,verifyNewBoard} from './design-finish.mjs';
import {load,sealed,disabled} from './advice.mjs';
import {constructAlternative} from './advice-search.mjs';
import {measuredReturn} from './advice-return.mjs';
import {saveQuality} from './design-quality.mjs';
import {reviewAccepted} from './board-review.mjs';
import {sourceReport,designReport} from './diy-report.mjs';

export const trialFolder=(c,id)=>path.join(c.dir,'trial-'+String(id).padStart(2,'0'));
const html=(dir,name,value)=>writeFile(path.join(dir,name+'.html'),value,{flag:'wx',mode:0o600});
const panels=o=>o.objects.filter(x=>['Polyline','Pour'].includes(x.kind))
  .map(({primitiveId,...obj})=>obj).sort((a,b)=>a.layer-b.layer);
const strict=o=>o.objects.every(x=>['Line','Via','Polyline','Pour','Poured'].includes(x.kind));

export function comparePhysical(c,id,v,review,board,trial){
  const {task,env,original}=c,baseline=env.base.before;
  const edit=c.search.options[id-1];
  const scope=new Set(edit.summary.nets??(env.selected.edges?[edit.summary.net]:[env.selected.hint.net,edit.summary.net]));
  const fixed=trackSignature(original.objects,scope);
  need(same(task.poses,v.poses)&&v.plan===task.binding.design&&v.pins===baseline.pins&&
    ['rules','netlist','outline','ports','materials'].every(k=>task.identity[k]===review.identity[k])&&
    same(v.material,baseline.material),'ADVICE_NATIVE_POSE');
  need(strict(original)&&strict(board)&&same(panels(original),panels(board))&&
    same(fixed,trackSignature(board.objects,scope))&&v.vias===edit.summary.vias&&
    Math.abs(v.lengthMm-edit.summary.totalMm)<.001&&trial.identity===edit.summary.hash&&
    trial.advice.task===task.seal&&trial.advice.id===id&&
    same(trial.summary,edit.summary)&&same(trial.check,edit.check),'ADVICE_NATIVE_CHANGED');
  const expected=constructAlternative(env,edit);
  need(expected&&same(expected.copper,trial.copper)&&same(expected.candidate,trial.candidate),'ADVICE_COPPER');
  checkCopper(expected.copper,board);
  need(v.session!==baseline.session&&v.status==='verified'&&v.manufacturingReady===false&&
    [v.opens,v.shorts,v.strictErrors,v.unresolved,v.remaining].every(n=>n===0)&&
    review.drills.viaSubset===v.vias&&review.drills.nonPlated===baseline.films.nc.nonPlated&&
    review.drills.plated-v.vias===baseline.films.nc.plated-baseline.vias,'ADVICE_DISK');
  return {fixedPrimitives:fixed.length,fixedBranches:edit.summary.fixed,poses:v.poses.length,
    nets:[...scope].filter(Boolean),protectedHash:edit.summary.protectedHash};
}

async function begin(root,c,id){
  const {source,plan}=c.env.base;
  // New directory is the claim. A missing receipt can never turn into a
  // second derive, route or export request on resume.
  await mkdir(root,{mode:0o700});
  need(await realpath(root)===root,'ADVICE_CHANGED');
  await store(root,'trial-input',{task:c.task.seal,ranking:c.rank.seal,id,hash:c.rank.rows[id].hash});
  await mkdir(path.join(root,'steps'),{mode:0o700});
  await store(root,'plan',plan);
  await store(root,'source',source);
  const src=path.join(root,'source'),work=path.join(src,'work.eprj2');
  await mkdir(src,{mode:0o700});
  await copyFile(source.path,work,constants.COPYFILE_EXCL);
  need(await shaFile(work)===source.sha256,'ADVICE_CHANGED');
  const dir=path.dirname(path.dirname(source.path));
  const sheet=await optional(path.join(dir,'sheet.json'));
  if(sheet){
    const image=path.join(root,'schematic.png');
    need(sheet.source===source.sha256&&sheet.path===path.join(dir,'schematic.png'),'ADVICE_CHANGED');
    await copyFile(sheet.path,image,constants.COPYFILE_EXCL);
    need(await shaFile(image)===sheet.sha256,'ADVICE_CHANGED');
  }
  await html(root,'source',sourceReport(plan,source,sheet));
}

export async function verifyTrial(c,id,root,v){
  const {plan,source}=c.env.base;
  const review=await reviewAccepted(root,{source,plan,before:v});
  const board=await load(root,'reopened/routing');
  const trial=await load(root,'route/joint/joint');
  const protectedCopper=comparePhysical(c,id,v,review,board,trial);
  const driver=await measuredReturn(root,v,c.loop);
  await checkFiles(v.proof);
  return sealed({id,task:c.task.seal,ranking:c.rank.seal,board:v.board,verification:v.seal,
    sha256:v.sha256,driver,protectedCopper,review:review.digest,manufacturingReady:false,approved:false});
}

async function newTrial(c,id,root,adapter,hash,log,recorder){
  const {source,plan}=c.env.base;
  const replay=makeReplay(c,id);
  await begin(root,c,id);
  const routed=await routedDesign({root,source,plan,adapter,hash,log,wet:c.env.input.profile.wet,replay});
  const call=recorder(adapter,path.join(root,'steps'),log);
  const art=await finishedArtwork({root,routed,id:'paired-'+replay.identity.slice(0,16),call,plan});
  const v=await verifyNewBoard({root,routed,art,plan,adapter,log});
  const record=await verifyTrial(c,id,root,v);
  await saveQuality(root,plan,v);
  await html(root,'result',designReport(plan,v));
  await stableAdvice(c);
  await store(root,'tested',record);
  return record;
}

export async function testAdvice(q,adapter,hash,log,recorder,finish){
  need(adapter.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const c=await recoverAdvice(q,adapter.env.JLCEDA_PLACEMENT_ENGINE,log);
  const done=[],written=[];
  const ids=q.candidate?[q.candidate]:c.ids;
  need(!q.candidate||c.ids.includes(q.candidate),'ADVICE_EXCLUDED');
  for(const id of ids)await dryReplay(c,id);
  for(const id of ids){
    await stableAdvice(c);
    const root=trialFolder(c,id);
    const previous=await optional(path.join(root,'tested.json'));
    if(previous){
      need(await realpath(root)===root&&same(previous,await verifyTrial(c,id,root,await load(root,'verification'))),
        'ADVICE_CHANGED');
    }else{
      log('trial-start',id);
      try{await newTrial(c,id,root,adapter,hash,log,recorder);}
      catch(e){if(e.code==='EEXIST')need(false,'DESIGN_UNKNOWN_RESULT');throw e;}
      written.push(id);
    }
    done.push(id);log('trial-verified',id);
  }
  if(!q.candidate)return {...await finish(c,log),done,written,nativeMutationRequested:!!written.length};
  return {version:VERSION,status:done.length?'tested':'retained',done,written,reason:c.reason,
    board:c.env.base.before.board,sha256:c.env.base.before.sha256,...disabled,nativeMutationRequested:!!written.length};
}
