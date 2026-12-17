// Verified two-layer additions on an isolated copy. Never mutate the input.
import path from 'node:path';
import {constants} from 'node:fs';
import {copyFile,mkdir,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod/v3';
import {VERSION} from './version.mjs';
import {boardDigest} from './board-snapshot.mjs';
import {need,file,read,store,same,shaFile,checkFiles} from './confirmation-record.mjs';
import {assessmentInput,verifyEngineering,verifySnapshot} from './accept-board.mjs';
import {captureSaved} from './accept-capture.mjs';
import {boardTarget} from './reroute-board.mjs';
import {planPlane,matchesPlane} from './copper-plane.mjs';
import {routingScript,readOwnedRouting} from './p3.mjs';
import {scripts} from './native-scripts.mjs';
import {pcbScript} from './pcb.mjs';
import {criticalLoops} from './bench-trials.mjs';
import {evidenceSet} from './confirmation-record.mjs';

export const pourInput=z.object({
  action:z.enum(['run','preview']),acceptanceRequest:file,outputDirectory:file,
  layers:z.array(z.union([z.literal(1),z.literal(2)])).min(1).max(2).refine(x=>new Set(x).size===x.length).default([2,1])
}).strict();
const load=(d,key)=>read(path.join(d,key+'.json'));
const ordered=items=>items.slice().sort((a,b)=>a.primitiveId.localeCompare(b.primitiveId));
const plain=r=>ordered(r.objects.filter(o=>!['Pour','Poured'].includes(o.kind)));

export function outlinePlan(cam,doc,routing,net,layers){
  const id=cam.identity;
  need(!cam.pours&&!id.regions&&!id.edgeContacts?.length&&!id.viaRegionsMil&&!id.contourMil&&
    !Object.keys(id.extras??{}).length&&
    routing.layers===2&&!routing.objects.some(o=>['Pour','Poured','Region','Fill'].includes(o.kind)),
    'POUR_UNSUPPORTED_BOUNDARY');
  need(cam.connectivity.reference?.status==='measured'&&cam.connectivity.reference.net===net,'POUR_UNPROVEN_NET');
  const config=routing.ruleConfiguration.config;
  const [l,b,r,t]=cam.bounds;
  const record={pcbLayoutBaseline:{plan:{board:{x:l,y:t,width:r-l,height:t-b,cornerRadius:cam.radius}}},pcbRuleBaseline:{config}};
  return insetPlanes(config,cam.bounds,cam.radius,net,layers).map(plane=>planPlane(plane,'mil',record,doc,routing));
}

// Shared geometric calculation. Each caller independently verifies the
// declared boundary and net before passing these shapes to the native writer.
export function insetPlanes(config,bounds,rad,net,layers){
  need(bounds.length===4&&bounds.every(Number.isFinite)&&Number.isFinite(rad)&&rad>=0,'POUR_UNSUPPORTED_BOUNDARY');
  const track=config.Physics.Track.copperThickness1oz;
  const spacing=config.Spacing['Safe Spacing'].copperThickness1oz;
  need(track.isSetDefault&&track.unit==='mm'&&spacing?.isSetDefault&&spacing.unit==='mm','POUR_UNKNOWN_RULE');
  const width=track.form.data['1'].defaultValue;
  const i=spacing.row.indexOf('Copper/Plane Zone'),j=spacing.column.indexOf('Board Outline');
  const clearance=spacing.tables['1'].content[Math.max(i,j)]?.[Math.min(i,j)];
  need(i>=0&&j>=0&&Number.isFinite(clearance)&&clearance>0&&width>0,'POUR_NO_EDGE_RULE');
  const [l,b,r,t]=bounds;
  const inset=(clearance+width/2+.03)/.0254;
  const inner=Math.max(0,rad-inset),cut=inner*.62;
  const [x,y,u,v]=[l+inset,b+inset,r-inset,t-inset];
  need(u-x>2*cut+1&&v-y>2*cut+1,'POUR_TOO_SMALL');
  // Keep shallow chamfers where the full stroke fits. A larger radius needs
  // chords inscribed in the inset arc. Retain the clearance and rounding margin.
  let points=cut>.1?[[x+cut,y],[u-cut,y],[u,y+cut],[u,v-cut],[u-cut,v],[x+cut,v],[x,v-cut],[x,y+cut]]:
    [[x,y],[u,y],[u,v],[x,v]];
  if(Math.hypot(inner,inner-cut)>inner+.025/.0254){
    need(2*rad<=Math.min(r-l,t-b)+.0001,'POUR_UNSUPPORTED_BOUNDARY');
    const centers=[[r-rad,b+rad],[r-rad,t-rad],[l+rad,t-rad],[l+rad,b+rad]];
    points=centers.flatMap(([cx,cy],i)=>Array.from({length:5},(_,j)=>{
      const angle=(i-1+j/4)*Math.PI/2;
      return [cx+inner*Math.cos(angle),cy+inner*Math.sin(angle)];
    }));
  }
  const vertices=points.filter(([px,py],i)=>{
    const [qx,qy]=points[(i+points.length-1)%points.length];
    return Math.hypot(px-qx,py-qy)>.001;
  }).map(p=>p.map(z=>+z.toFixed(4)));
  return layers.map(layer=>({net,name:'AUTO_GND_'+layer,layer,vertices,width:+(width/.0254).toFixed(6)}));
}
function preCheck(before,r){
  need(r.layers===2&&same(before.ruleConfiguration,r.ruleConfiguration)&&
    same(before.ruleProfiles,r.ruleProfiles)&&before.defaultRuleProfile===r.defaultRuleProfile&&
    same(plain(before),plain(r)),'POUR_PROTECTED_COPPER');
}
export function verifyFill(before,r,plans){
  preCheck(before,r);
  const pours=r.objects.filter(o=>o.kind==='Pour'),fills=r.objects.filter(o=>o.kind==='Poured');
  need(pours.length===plans.length&&fills.length===plans.length,'POUR_COUNT');
  return plans.map(p=>{
    const matches=pours.filter(o=>matchesPlane(o,p));
    need(matches.length===1,'POUR_SCOPE');
    const f=fills.find(x=>x.pourPrimitiveId===matches[0].primitiveId&&x.layer===p.layer);
    need(f?.pourFills?.length,'POUR_NO_FILL');
    return {layer:p.layer,id:matches[0].primitiveId,net:p.net,regions:f.pourFills.length};
  });
}

async function writeCopy(a,dir,from,doc,baseline,plans,digest){
  const work=path.join(dir,'trial.eprj2'),save=(k,z)=>store(dir,k,z);
  await mkdir(dir,{mode:0o700});
  await copyFile(from,work,constants.COPYFILE_EXCL);
  need(await shaFile(work)===digest,'POUR_COPY_MISMATCH');
  const sessions=async()=>(await a.call(['session','list'])).value;
  const first=await sessions();
  let sid;
  const isolated=async()=>{
    const rows=await sessions();
    need(!rows.some(r=>!r.headless&&!first.some(x=>x.sessionId===r.sessionId))&&
      rows.filter(r=>r.sessionId===sid&&r.headless&&r.path===work&&r.status==='alive'&&r.origin==='cli').length===1,
      'POUR_HIDDEN_COPY_REQUIRED');
  };
  try{
    const opened=(await a.call(['open','--path',work,'--headless','true'],35000)).value;
    need(opened.headless===true&&opened.path===work&&opened.sessionId&&!first.some(s=>s.sessionId===opened.sessionId),
      'UNOWNED_SESSION');
    sid=opened.sessionId;
    await save('open',opened);await isolated();
    let info=await a.invoke(sid,scripts.project({waitForReady:true}));
    for(let i=0;info.status!=='ok'&&i<7;i++){
      await delay(300);info=await a.invoke(sid,scripts.project({waitForReady:true}));
    }
    need(info.status==='ok','POUR_PROJECT_UNAVAILABLE');
    const boards=info.boards.filter(b=>b.pcbDocumentUuid===doc.documentUuid);
    need(boards.length===1,'POUR_WRONG_BOARD');
    const t=await boardTarget(a,info,sid,boards[0].name);
    need(t.pcbDocumentUuid===doc.documentUuid,'POUR_PCB_BINDING');
    const before=await readOwnedRouting(a,t);
    await save('before',before);
    preCheck(baseline,before);
    need(before.objects.length===baseline.objects.length,'POUR_UNEXPECTED_OBJECTS');
    const call=async(operation,extra={})=>{
      await isolated();
      return a.invokeLossless(sid,routingScript({...t,operation,...extra}),65000);
    };
    for(const plan of plans){
      const create=await call('create_plane',{plan});
      await save('create-'+plan.layer,create);
      need(create.status==='ok'&&create.id,'POUR_CREATE_FAILED');
      const rebuild=await call('rebuild_plane',{plan,planeId:create.id});
      await save('rebuild-'+plan.layer,rebuild);
      need(rebuild.status==='ok','POUR_REBUILD_FAILED');
    }
    const filled=await readOwnedRouting(a,t);
    await save('filled',filled);
    verifyFill(before,filled,plans);
    const drc=await call('check');
    await save('tested-drc',drc);
    need(drc.strict&&drc.userInterface===false&&drc.status==='ok'&&!drc.errors.length&&
      same(drc.beforeRules,before.ruleConfiguration)&&same(drc.afterRules,drc.beforeRules),'POUR_DRC');
    await isolated();
    const saved=await a.invoke(sid,pcbScript({...t,operation:'save'}),45000);
    await save('save',saved);
    need(saved.nativeSaveResult===true,'POUR_SAVE_UNKNOWN');
  }finally{
    if(sid){
      const closed=(await a.call(['session','close','--session',sid,'--destroy'],27000)).value;
      await save('close',closed);
      need(closed.status==='closed'&&!(await sessions()).some(s=>s.sessionId===sid&&s.status==='alive'),'CLOSE_FAILED');
    }
  }
  return work;
}

export async function pourBoard(input,a,cam){
  const q=pourInput.parse(input),dir=q.outputDirectory;
  need(q.action==='preview'||a?.headlessOnly,'HEADLESS_ONLY_REQUIRED');
  const origin=assessmentInput.parse(await read(q.acceptanceRequest));
  need(origin.action==='check','POUR_CAPTURE_REQUIRED');
  await mkdir(dir,{mode:0o700});
  try{
    const b=await verifyEngineering(origin,dir,cam);
    const net=b.power.reference.net,from=path.join(origin.captureDirectory,'trial.eprj2');
    need(net&&!b.design.length&&!b.physical.length,'POUR_NEEDS_REVIEW');
    const source=b.software.digest,referenceNet=net;
    const original=origin.freshDirectory;
    const doc=await load(original,'pcb-document'),before=await load(original,'routing');
    const prior=await cam({captureDirectory:original,referenceNet});
    const plans=outlinePlan(prior,doc,before,net,q.layers);
    const base={version:VERSION,source,net,plans,manufacturingReady:false,selected:null};
    await store(dir,'intent',{...q,...base});
    if(q.action==='preview')return {...base,status:'preview',nativeMutationRequested:false};
    need((await a.dispatch('jlc_eda_doctor',{})).editorConnected,'EDITOR_REQUIRED');
    const target=path.join(dir,'copy');
    const work=await writeCopy(a,target,from,doc,before,plans,source);
    const digest=await shaFile(work),fresh=path.join(dir,'fresh');
    need(digest!==source&&await shaFile(from)===source,'POUR_NOT_PERSISTED');
    await captureSaved(a,target,work,digest,doc,fresh);
    const measured=await auditPour({dir,fresh,original,doc,before,plans,digest,prior,net,software:b.software},cam);
    await checkFiles(b.proof);
    const result={...base,...measured,work,digest,status:'verified',nativeMutationRequested:true};
    await store(dir,'result',{...result,seal:boardDigest(result)});
    return result;
  }catch(e){
    await store(dir,'failure',{status:'blocked',code:e.code??'POUR_REVIEW_FAILED',manufacturingReady:false});
    throw e;
  }
}

export async function auditPour({dir,fresh,original,doc,before,plans,digest,prior,net,software},cam){
  const proof=evidenceSet();
  const {summary}=await verifySnapshot(fresh,digest,proof);
  const copy=path.join(dir,'copy');
  for(const k of ['open','before','filled','tested-drc','save','close',...plans.flatMap(p=>['create-'+p.layer,'rebuild-'+p.layer])])
    await proof.pin(path.join(copy,k+'.json'));
  const opened=await load(copy,'open'),closed=await load(copy,'close');
  need(opened.headless&&closed.headless&&opened.sessionId===closed.sessionId&&closed.status==='closed'&&
    opened.sessionId!==summary.sessionId&&(await load(copy,'save')).nativeSaveResult===true&&
    await shaFile(path.join(copy,'trial.eprj2'))===digest,'POUR_SESSION');
  const stored=await load(copy,'filled'),route=await load(fresh,'routing');
  const zones=verifyFill(before,route,plans);
  need(same(zones,verifyFill(before,stored,plans)),'POUR_CHANGED_ON_DISK');
  for(const z of zones){
    const create=await load(copy,'create-'+z.layer),rebuild=await load(copy,'rebuild-'+z.layer);
    need(create.status==='ok'&&create.id===z.id&&rebuild.status==='ok'&&
      rebuild.rebuilt?.includes(z.id),'POUR_REBUILD_NOT_WITNESSED');
  }
  const tested=await load(copy,'tested-drc'),drc=await load(fresh,'drc');
  for(const row of [tested,drc])need(row.status==='ok'&&row.strict===true&&row.userInterface===false&&
    !row.errors.length&&same(row.beforeRules,before.ruleConfiguration)&&same(row.beforeRules,row.afterRules),'POUR_DRC');
  const now=await load(fresh,'pcb-document');
  const sort=d=>d.components.map(c=>{
    const local=x=>x?.libraryUuid===d.projectUuid?{...x,libraryUuid:'$local'}:x;
    return {...c,footprint:local(c.footprint),device:local(c.device)};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  need(now.documentUuid===doc.documentUuid&&same(sort(doc),sort(now)),'POUR_PART_CHANGED');
  for(const k of ['schematic-net','pcb-net']){
    const l=await load(original,k),r=await load(fresh,k);
    need(same(l.components,r.components),'POUR_NET_CHANGED');
  }
  const conn=await load(fresh,'connectivity'),oldConn=await load(original,'connectivity');
  need(conn.comparison.status==='matched'&&same(conn.netlist.components,oldConn.netlist.components)&&
    same(conn.comparison.assemblyOnly??[],oldConn.comparison.assemblyOnly??[]),'POUR_LOGIC');
  const data=await cam({captureDirectory:fresh,referenceNet:net});
  const c=data.connectivity,old=prior.connectivity;
  need(!c.opens.length&&!c.shorts.length&&!c.unresolved.length&&same(c.isolatedCopper,old.isolatedCopper)&&
    c.slotGaps.every(g=>g.passGap)&&c.reference?.status==='measured','POUR_CAM_CONNECTIVITY');
  const diff=await cam({compareFabrication:true,original:path.join(original,'fabrication.zip'),
    reopened:path.join(fresh,'fabrication.zip'),newGroundLayers:plans.map(p=>p.layer)});
  await store(dir,'comparison',{diff,before:old.reference,after:c.reference});
  need(diff.hashes.original===prior.hashes.fabrication&&diff.hashes.reopened===summary.sha256&&
    diff.hashes.reopened===data.hashes.fabrication&&same(diff.drills,software.drillRecords),'POUR_FAB_BINDING');
  const a=old.reference.actual,b=c.reference.actual;
  need(a.mm===b.mm&&b.uncoveredMM<=a.uncoveredMM+.00001,'POUR_COVERAGE_REGRESSION');
  for(const layer of [1,2]){
    const add=diff.addedMM2[layer]??0;
    need(Math.abs(b.groundedAreaMM2[layer-1]-a.groundedAreaMM2[layer-1]-add)<.00003,'POUR_UNASSIGNED_COPPER');
  }
  const links=software.loops.loops.map(({supply:s,return:r})=>({
    intent:'decouplingCandidate',owner:s.from.split('.')[0],key:s.to.split('.')[0],
    chipSupply:s.from,supplyPad:s.to,returnPad:r.from,chipReturn:r.to}));
  const loops=criticalLoops(data,links);
  need(same(loops,software.loops),'POUR_TRACE_LOOPS');
  await checkFiles(proof.rows());
  return {zones,strictErrors:0,remaining:0,opens:0,shorts:0,connections:software.connections,
    protected:plain(route).length,loops,before:a,after:b,diff,proof:proof.rows()};
}
