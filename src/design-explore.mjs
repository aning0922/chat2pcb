import {busProfile} from './bus-paths.mjs';
import {resolveBoardConstraints} from './auto-board.mjs';
import {placementContext} from './placement.mjs';
import {placementPreview} from './placement-preview.mjs';
import {measuredTarget} from './return-redesign.mjs';
import {bindMotion,motionCandidates,motionConstraints} from './layout-motion.mjs';
import {VERSION} from './version.mjs';
import {need} from './confirmation-record.mjs';

export async function exploreDesign(base,q,engine){
  const {before,plan,poses,snapshot}=base;
  const wet=bindMotion(plan,before,poses,measuredTarget(plan,before,q.priority,poses),q.motion);
  const constraints=resolveBoardConstraints(snapshot,motionConstraints(plan,wet));
  const ctx=placementContext(snapshot,constraints);
  need(ctx.status==='ok',ctx.code);
  const report=q.route?await placementPreview(snapshot,constraints,{engine,profile:{...busProfile(plan),wet}}):
    motionCandidates(ctx,wet);
  const describe=c=>{
    const t=c.trial;
    return {fingerprint:c.fingerprint,move:c.adjustment,poses:c.parts.map(p=>({ref:p.ref,layer:p.layer,
      angle:p.rotation,x:+(p.x*.0254).toFixed(5),y:+(p.y*.0254).toFixed(5)})),
      ...(t?{status:t.status,code:t.code,lengthMm:t.metrics?t.metrics.uniqueLength*.0254:null,vias:t.metrics?.newVias,
        loops:t.module?.paths,predictedGapsMm:t.module?.ground?.gaps,
        ...(wet.mechanics.strategy?{cost:t.module?.wetCost,checked:t.check?.status,returns:t.module?.ground?.paths,screen:t.screen}:{})}: {status:'geometry'})};
  };
  const study=c=>!!c.adjustment?.otherFace;
  const candidates=report.candidates.filter(c=>!study(c)).map(describe);
  const sideTrials=(report.sideTrials??report.candidates.filter(study)).map(c=>({...describe(c),writable:false,reason:'MOTION_SIDE_REVIEW'}));
  const passed=candidates.filter(c=>c.status==='pass');
  return {version:VERSION,status:'preview',route:q.route,board:before.sha256,plan:plan.digest,units:'mm',
    locked:wet.mechanics.locked,groups:wet.mechanics.groups,...(wet.mechanics.strategy?{sideTrials}:{}),candidates,rejected:report.rejected,
    trialsPassed:passed.length,writable:false,manufacturingReady:false,nativeMutationRequested:false,
    next:q.route?'只有经过独立工程重开和制造复验才可判断是否采用。':'仅校核摆位。用 route 为 true 的请求联合试布。'};
}
