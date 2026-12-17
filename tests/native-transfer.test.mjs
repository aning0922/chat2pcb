import test from 'node:test';
import assert from 'node:assert/strict';
import {bindSynchronizedPads} from '../src/sync-checkpoint.mjs';
import {samePlacedComponentData} from '../src/placement-evidence.mjs';
import {criticalRuns,verifyAddedCopper} from '../src/pcb-validation.mjs';
import {connectionPrimitives} from '../src/pcb-connections.mjs';
import {boardDigest,emptySmdDrill} from '../src/board-snapshot.mjs';
import {divergentBatchProof} from '../src/stopping.mjs';
import {qualifyTransfer,rebindPlacedBoard,planPlacedRoutes,unchangedRules} from '../src/native-transfer.mjs';
import {placementContext,initialPlacement} from '../src/placement.mjs';
import {proposedSnapshot} from '../src/placement-preview.mjs';
import {completeDemands} from '../src/route-feedback.mjs';

function sourcePair(){
  const old={id:'Ae1',number:'1',x:310,y:60,net:'GND',layer:12,hole:['ROUND',4.5,4.5]};
  const live={...old,metallization:true,hole:['ROUND',45]};
  const part={id:'A',uniqueId:'p1',footprint:{uuid:'fa'}};
  const doc=p=>({components:[{...part,pins:[p]}]});
  const comp=p=>({status:'matched',correspondences:[{pcbPrimitiveId:'A',uniqueId:part.uniqueId,projectFootprintUuid:'fa',
    footprintModelSha256:'a'.repeat(64),actualPads:[structuredClone(p)],
    modelPads:[{number:'1',id:'e1',layer:12,plated:true,hole:{holeType:'ROUND',height:45,width:45}}]}]});
  return [doc(old),doc(live),{finish:{disk:{comparison:comp(old)}}},comp(live)];
}

test('a zero-sized SMD drill requires an explicit null native hole and an exact zero round model',()=>{
  const model={layerId:1,hole:{holeType:'ROUND',width:0,height:0},padOffsetX:-.002,padOffsetY:.002};
  const pin={layer:1,hole:null};
  assert.ok(emptySmdDrill(model,pin));
  for(const override of [{holeType:'SLOT'},{width:.0001},{height:12}]){
    assert.equal(emptySmdDrill({...model,hole:{...model.hole,...override}},pin),false);
  }
  for(const override of [{layer:12},{hole:undefined},{hole:['ROUND',5]}]){
    assert.equal(emptySmdDrill(model,{...pin,...override}),false);
  }
});

test('a failed batch may be preserved only for a documented live-only connection error',()=>{
  const matched={status:'matched'},native={layers:2,objects:[{kind:'Via'}]};
  const action={phase:'batch',state:'completed',batch:{splitSameNet:true},afterNative:native,result:{status:'ok'}};
  const strict={strict:true,status:'ok',errors:[]};
  const disk={drc:strict,fullArchive:matched,copperCheckpoint:matched,rulesMatched:true,comparison:{issues:[{code:'PCB_FRESH_DRC_RESULTS_DIFFER'}]}};
  const r={pcbCheck:{boardReady:false,drc:{...strict,errors:[{name:'Connection Error'}]},rulesMatched:true,copper:{fullyConnected:true}},
    pcbCopperBaseline:{native},pcbReopen:{code:'PCB_P3_CHECKPOINT_NOT_PERSISTED',reopened:{freshDiskContext:true},p3Verification:disk}};
  assert.equal(divergentBatchProof(r,action),true);
  for(const edit of [x=>x.finish={},x=>x.pcbCheck.boardReady=true,x=>x.pcbCheck.drc.errors[0].name='Clearance',
    x=>x.pcbReopen.p3Verification.drc.errors.push({}),x=>x.pcbReopen.p3Verification.comparison.issues.push({code:'EXTRA'}),
    x=>x.pcbReopen.p3Verification.fullArchive.status='mismatch',x=>x.pcbCopperBaseline.native.objects.pop()]){
    const other=structuredClone(r);edit(other);
    assert.equal(divergentBatchProof(other,action),false);
  }
});

test('legacy plating and circular hole projection require two matching model and pad records',()=>{
  const pair=sourcePair(),bound=bindSynchronizedPads(...pair);
  assert.equal(bound.status,'matched');
  assert.equal(bound.plating.length,1);assert.equal(bound.changes.length,1);
  assert.deepEqual(bound.expected,pair[1]);
  assert.equal(pair[0].components[0].pins[0].hole.length,3);
  for(const edit of [
    (a,b,h,c)=>c.footprintModelSha256='b'.repeat(64),
    (a,b,h,c)=>c.modelPads[0].hole.holeType='SLOT',
    (a,b,h,c)=>c.modelPads[0].plated=false,
    (a,b,h,c)=>c.actualPads[0].number='2',
    (a,b,h,c)=>c.projectFootprintUuid='fb',
    (a,b,h,c)=>h.finish.disk.comparison.status='unknown',
    (a,b,h,c)=>{a.metallization=false;},
    (a,b,h,c)=>{b.net='3V3';},
    (a,b,h,c)=>{b.hole[1]=44;},
    (a,b,h,c)=>{c.modelPads.push(c.modelPads[0]);},
    (a,b,h,c)=>{b.x+=.1;}
  ]){
    const [a,b,h,c]=sourcePair();
    edit(a.components[0].pins[0],b.components[0].pins[0],h,c.correspondences[0]);
    assert.equal(bindSynchronizedPads(a,b,h,c).status,'mismatch');
  }
  const [a]=sourcePair();
  assert.deepEqual(bindSynchronizedPads(a,a,{},{}).changes,[]);
});

test('placing a component tolerates a new null colour field only',()=>{
  const old={x:2,angle:90,layerId:1,meta:{locked:true}};
  const next={...old,x:5,angle:270,specialColor:null};
  assert.ok(samePlacedComponentData(old,next));
  assert.equal(samePlacedComponentData(old,{...next,specialColor:'#abc'}),false);
  assert.equal(samePlacedComponentData(old,{...next,layerId:2}),false);
  assert.equal(samePlacedComponentData(next,old),false);
  assert.equal(samePlacedComponentData({...old,specialColor:'red'},next),false);
});

test('retain a same-net T in a batch without disabling safe collinear reduction',()=>{
  const line=(startX,startY,endX,endY)=>({kind:'Line',net:'GND',layer:1,lineWidth:10,startX,startY,endX,endY});
  const trunk=[line(1,2,3,2),line(3,2,5,2)],branch=line(3,2,3,4);
  assert.equal(criticalRuns(trunk).length,1);
  assert.equal(criticalRuns([...trunk,branch]).length,3);
  assert.equal(criticalRuns([...trunk,{...branch,layer:2}]).length,2);
  assert.equal(criticalRuns([...trunk,{...branch,net:'OUT'}]).length,2);
});

test('shared copper is split exactly once and replacements are bound one to one',()=>{
  const before={components:[[0,0],[20,0],[10,5]].map(([x,y],i)=>({uniqueId:String(i),
    pins:[{number:'1',net:'N',x,y,layer:1}]}))};
  const endpoint=i=>({uniqueId:String(i),pin:'1'});
  const path=(a,b,waypoints=[])=>({from:endpoint(a),to:endpoint(b),net:'N',layer:1,width:10,waypoints});
  const batch={splitSameNet:true,fanouts:[],paths:[path(0,1),path(0,2,[[10,0]])]};
  const beforeNative={layers:2,objects:[{kind:'Polyline',layer:11,primitiveId:'frame'}]};
  const objects=connectionPrimitives(batch,before,'mil',beforeNative);
  assert.equal(objects.length,3);
  assert.deepEqual(objects.map(o=>[o.startX,o.startY,o.endX,o.endY]),[[0,0,10,0],[10,0,20,0],[10,0,10,5]]);
  assert.throws(()=>connectionPrimitives({...batch,paths:[path(0,1),{...path(0,2,[[10,0]]),width:15}]},before,'mil',beforeNative),/AMBIGUOUS_SHARED_WIDTH/);
  assert.throws(()=>connectionPrimitives(batch,before,'mil',{layers:2,objects:[...beforeNative.objects,objects[0]]}),/EMPTY_TWO_LAYER/);
  const log=objects.map((o,i)=>({...o,primitiveId:'created'+i}));
  const action={batch,before,beforeNative,pathPlan:{objects},nativeResult:{status:'ok',log}};
  const added=log.map((o,i)=>i===2?o:{...o,primitiveId:'new'+i,startX:o.endX,endX:o.startX});
  const verify=xs=>verifyAddedCopper(action,xs,'mil',objects).status;
  assert.equal(verify(added),'matched');
  for(const edit of [{endX:.1},{primitiveLock:false},{layer:2},{net:'OTHER'},{lineWidth:9},{primitiveId:'frame'},{primitiveId:'created1'}]){
    assert.equal(verify([{...added[0],...edit},...added.slice(1)]),'mismatch');
  }
  assert.equal(verify(added.slice(1)),'mismatch');
  assert.equal(verify([...added,added[0]]),'mismatch');
});

function trial(){
  const board={x:0,y:0,width:24,height:18};
  const opts={board,componentClearance:.5,edgeClearance:1};
  const parts=[['J1','IN','GND'],['R1','IN','OUT'],['D1','OUT','GND']].map(([key,...nets])=>({
    key,ref:key,instanceId:key,layer:1,x:-250,y:200,rotation:0,locked:false,footprint:{name:'SMD',uuid:'m'+key},
    bbox:{minX:-310,maxX:-190,minY:170,maxY:230},terminals:nets.map((net,i)=>({number:String(i+1),
      padId:key+'-'+i,net,x:-280+i*60,y:200,layer:1,rotation:0,shape:['RECT',21,26],hole:null,plated:true}))}));
  const sha='b'.repeat(64);
  const data={sourceSha256:sha,components:parts,nets:['GND','IN','OUT'],layerCount:2,
    roles:{supplies:[],interfaces:[],links:[]},outline:null,issues:['OUTLINE_UNAVAILABLE_OR_UNSUPPORTED'],
    rules:{mock:true},projectedRules:{trackWidthMil:10,copperToEdgeMil:8,clearanceMil:6},
    copper:{lines:[],arcs:[],vias:[],pours:[],poured:[],regions:[],fills:[],polylines:[]}};
  const s={...data,fingerprint:boardDigest(data)},ctx=placementContext(s,opts),pick=initialPlacement(ctx);
  const proposed=proposedSnapshot(ctx,pick),check={status:'pass'};
  pick.trial={status:'pass',check,selection:'original',demands:completeDemands(proposed),
    history:[{operation:'original',status:'verified',check,board:proposed.fingerprint,poseFingerprint:pick.fingerprint}]};
  const report={status:'preview',sourceSha256:sha,inputDigest:ctx.inputDigest,candidates:[pick]};
  const document={status:'ok',truncated:false,projectUuid:'P',documentUuid:'D',components:pick.parts.map(p=>({
    id:p.uniqueId,designator:p.uniqueId,uniqueId:p.uniqueId,layer:p.layer,x:p.x,y:p.y,rotation:p.rotation,
    footprint:{uuid:'m'+p.uniqueId},primitiveLock:p.fixed,pins:p.terminals.map(t=>({...t,id:t.padId,metallization:true,padShape:t.shape}))}))};
  const b=pick.layout.board;
  const read={status:'ok',document,comparison:{status:'matched'},fullPreservation:{status:'matched'},native:{
    status:'ok',layers:2,ruleConfiguration:data.rules,objects:[{kind:'Polyline',layer:11,polygon:['R',b.x,b.y,b.width,b.height,0,0]}]}};
  return {s,report,pick,opts,sha,read};
}

test('reject stale sources, layout constraints, positions and mutated requests before applying a candidate',()=>{
  for(const change of [t=>t.sha='f'.repeat(64),t=>t.s.nets.pop(),t=>t.opts.edgeClearance=2,
    t=>t.pick.layout.components[0].x++,t=>t.pick.layout.board.width++,t=>t.pick.parts[0].terminals[0].y++,
    t=>t.pick.trial.demands.pop(),t=>t.pick.trial.demands[0].width++,t=>t.pick.trial.history[0].board='bad']){
    const t=trial();change(t);
    assert.throws(()=>qualifyTransfer(t.s,t.opts,t.report,t.pick,t.sha));
  }
});

test('replan only from readback, checking layer, measured pad, model and preservation',async()=>{
  const {s,report,pick,opts,sha,read}=trial();
  const bind=()=>rebindPlacedBoard(s,report,pick,read,sha,opts);
  const pad=read.document.components[0].pins[0];
  pad.x+=.075;
  const bound=bind();
  assert.ok(bound.components.some(c=>c.terminals.some(t=>t.padId===pad.id&&t.x===pad.x)));
  bound.components[0].x+=1;
  await assert.rejects(()=>planPlacedRoutes(bound,pick,'unreachable'),/STALE_NATIVE_TRANSFER/);
  pad.x+=.05;assert.throws(bind,/PAD_DRIFT/);pad.x-=.05;
  pad.net='OTHER';assert.throws(bind,/PAD_TRANSFER_MISMATCH/);
  read.native.layers=4;assert.throws(bind,/NATIVE_PLACEMENT_NOT_VERIFIED/);
  assert.throws(()=>unchangedRules({}),/MISSING_RULE_TABLE/);
});
