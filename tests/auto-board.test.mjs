import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {autoBoardInput,autoBoard,chooseBoard,planConnections} from '../src/auto-board.mjs';
import {connectedSide,optimizeConnections} from '../src/same-net.mjs';

function example(){
 const kinds=['Track','SMD Pad','TH Pad','Via','Board Outline'];
 const spacing={unit:'mm',row:kinds,column:kinds,tables:{1:{status:1,content:kinds.map(()=>kinds.map(()=>.1))}}};
 const config={Spacing:{'Safe Spacing':{copperThickness1oz:spacing}},Physics:{Track:{copperThickness1oz:{form:{data:{1:{minValue:.1,maxValue:1}}}}}}};
 const rows=[['left',70,150],['tap',180,150],['end',340,150]];
 const components=rows.map(([uniqueId,x,y])=>({uniqueId,designator:uniqueId,pins:[{id:uniqueId+'p',number:'7',x,y,layer:1,
  padShape:['RECT',20,20,0],rotation:0,net:'SIG'}]}));
 components[1].pins.push({...components[1].pins[0],id:'other-pin',number:'8',y:90,net:'CONTROL'});
 const document={status:'ok',counts:{components:3},truncated:false,components,projectUuid:'project',documentUuid:'doc'};
 const board={x:0,y:320,width:420,height:320,layers:2};
 const native={status:'ok',layers:2,objects:[{kind:'Polyline',net:null,layer:11,polygon:['R',0,320,420,320,0,0]}],
  ruleConfiguration:{config}};
 const path=(a,b,waypoints=[])=>({net:'SIG',from:{uniqueId:a,pin:'7'},to:{uniqueId:b,pin:'7'},width:10,layer:1,waypoints});
 const batch={paths:[path('left','tap'),path('left','end',[[70,240],[340,240]])],fanouts:[]};
 return {document,native,plan:{board},batch,unit:'mil',eligible:[1]};
}

test('removes only the selected detour on an arbitrary net and leaves input unchanged',()=>{
 const input=example(),copy=structuredClone(input),out=optimizeConnections(input);
 assert.equal(out.status,'improved');assert.equal(out.changes[0].from.uniqueId,'tap');
 assert.equal(out.batch.paths[1].to.uniqueId,'end');assert.equal(out.batch.paths[1].width,10);
 assert.equal(out.after.lengthMil,270);assert.equal(out.before.lengthMil,560);
 assert.deepEqual(input,copy);assert.deepEqual(out.batch.paths[0],copy.batch.paths[0]);
 assert.equal(optimizeConnections({...input,batch:out.batch}).status,'retained');
});
test('mm input preserves the physical width and index restrictions can freeze all edges',()=>{
 const q=example();
 for(const p of q.batch.paths){p.width*=.0254;p.waypoints=p.waypoints.map(pair=>pair.map(x=>x*.0254));}
 q.unit='mm';const out=optimizeConnections(q);
 assert.equal(out.after.lengthMil,270);assert.equal(out.batch.paths[1].width,.254);
 assert.equal(optimizeConnections({...q,eligible:[]}).status,'retained');
 for(const eligible of [[2],[-1],[0,0],[.5]])assert.throws(()=>optimizeConnections({...q,eligible}),/CHANGEABLE/);
});
test('never reconnects across a removed edge through its own destination subtree',()=>{
 const q=example(),p=q.batch.paths[1],skip={...p,from:p.to,to:{uniqueId:'isolated',pin:'1'}};
 const group=connectedSide([...q.batch.paths,skip],1,p.from);
 assert.equal(group.size,2);assert(!group.has(JSON.stringify(['isolated','1'])));
});
test('a one-pad stub must not become the new through path',()=>{
 const q=example();q.document.components[1].pins.pop();
 const r=optimizeConnections(q);
 assert.equal(r.status,'retained');assert.ok(r.skipped.SINGLE_PAD_TRANSIT);
});
test('a local saving must not increase distance to a multi-pad source',()=>{
 const q=example(),left=q.document.components[0];
 left.pins.push({...left.pins[0],id:'aux',x:35,y:70,number:'3',net:'AUX'});
 q.document.components[1].pins[1].x=215; q.batch.paths[0].waypoints=[[70,40],[180,40]];
 const r=optimizeConnections(q);
 assert.equal(r.status,'retained');assert.ok(r.skipped.LONGER_FUNCTIONAL_PATH);
});
test('a shorter path through another pad is rejected even if the source graph connects',()=>{
 const q=example(),c=q.document.components[0];
 q.document.components.push({uniqueId:'keep',pins:[{...c.pins[0],id:'protected',x:260,y:150,net:'OTHER'}]});
 q.document.counts.components++;
 const result=optimizeConnections(q);assert.equal(result.status,'retained');assert.ok(result.skipped.REPAIR_OBSTACLE_CLEARANCE);
});
test('refuses copper, plane or via targets, unbound pins, ambiguous pins, incomplete reads and other stacks',()=>{
 for(const change of [q=>q.native.objects.push({kind:'Line'}),q=>q.native.layers=4,q=>q.document.truncated=true,
  q=>q.batch.fanouts=[{}],q=>q.batch.paths[0].from={viaAt:[1,2]},q=>q.batch.paths[1].net='OTHER',
  q=>q.document.components.push(q.document.components[0]),q=>q.batch.paths.pop()]){
  const q=example();change(q);assert.throws(()=>optimizeConnections(q));
 }
});
test('selection rejects incomplete or physically unsafe results before comparing vias and length',()=>{
 const x={route:'native',status:'verified',critical:{status:'not_applicable'},persisted:true,strictErrors:0,remaining:0,filesValid:true,drillsMatched:true,outlineMatched:true,
  reviewCompleted:true,pasteConflicts:0,blockers:0,silkOutside:0,silkOverlaps:0,annulusWarnings:0,vias:0,lengthMm:90};
 for(const change of [{status:'blocked'},{persisted:false},{strictErrors:1},{remaining:1},{filesValid:false},{drillsMatched:false},
  {outlineMatched:false},{reviewCompleted:false},{pasteConflicts:1},{blockers:1},{silkOutside:.02},{lengthMm:NaN}]){
  assert.equal(chooseBoard([{...x,...change}]),null);
 }
 assert.equal(chooseBoard([x,{...x,route:'joint',lengthMm:15,vias:2}]).route,'native');
 assert.equal(chooseBoard([x,{...x,route:'joint',lengthMm:80}]).route,'joint');
 const short={...x,critical:{status:'measured',worstMm:5,transitions:0},vias:4};
 const sparse={...x,critical:{status:'measured',worstMm:19,transitions:0},lengthMm:60};
 assert.equal(chooseBoard([short,sparse]),short);
 assert.equal(chooseBoard([short,sparse],'vias'),sparse);
 assert.equal(chooseBoard([short,sparse],'length'),sparse);
 assert.equal(chooseBoard([{...x,critical:{status:'unresolved'}}]),null);
});
test('auto-board defaults to preview and never starts on an interactive adapter',async()=>{
 const input={sourcePath:'/sample',constraints:{edgeClearance:1,componentClearance:.5},outputDirectory:'/out'};
 assert.equal(autoBoardInput.parse(input).action,'preview');
 assert(!autoBoardInput.safeParse({...input,renderMode:'visible'}).success);
 assert(!autoBoardInput.safeParse({...input,routing:'guess'}).success);
 await assert.rejects(autoBoard(input,{headlessOnly:false}),/HEADLESS_ONLY_REQUIRED/);
});
test('reusing an output cannot launch a second attempt',async()=>{
 const base=await mkdtemp(path.join(await realpath(os.tmpdir()),'pcb-scope-'));
 try{
  const sourcePath=path.join(base,'x.eprj2'),outputDirectory=path.join(base,'run');
  await mkdir(outputDirectory);await writeFile(sourcePath,'sample');
  await writeFile(path.join(base,'work-project.json'),JSON.stringify({path:sourcePath,circuit:{}}));
  let called=0;
  await assert.rejects(autoBoard({sourcePath,outputDirectory,action:'run',constraints:{edgeClearance:1,componentClearance:.5}},
   {headlessOnly:true,dispatch:()=>called++},async()=>'digest'),e=>e.code==='EEXIST');
  assert.equal(called,0);
 }finally{await rm(base,{force:true,recursive:true});}
});
test('offline historical batch requires a matched, project-bound layout and explicit editable indices',async()=>{
 const workDirectory=await mkdtemp(path.join(await realpath(os.tmpdir()),'pcb-branches-'));
 try{
  const q=example(),j={kind:'task_work_project',path:path.join(workDirectory,'work.eprj2'),sessionId:'s',projectUuid:'project',
   schematicPageUuid:'page',schematicUuid:'sch',pcbDocumentUuid:'doc',pcbLayoutBaseline:{plan:q.plan},pcbRuleBaseline:q.native.ruleConfiguration,
   pcbActions:{'layout/first':{state:'completed',plan:q.plan,result:{status:'ok',fullPreservation:{status:'matched'},comparison:{status:'matched'},native:q.native,document:q.document}}}};
  const save=()=>writeFile(path.join(workDirectory,'work-project.json'),JSON.stringify(j));
  const params={workDirectory,layoutRequestId:'first',unit:'mil',batch:q.batch,changeablePaths:[1]};
  await save();assert.equal((await planConnections(params)).status,'improved');
  await assert.rejects(planConnections({...params,changeablePaths:[]}));
  j.projectUuid='other';await save();await assert.rejects(planConnections(params),/NOT_BOUND/);
 }finally{await rm(workDirectory,{force:true,recursive:true});}
});

import {resolveBoardConstraints,boardVariants} from '../src/auto-board.mjs';
import {JlcEdaAdapter} from '../src/adapter.mjs';
test('portable reference labels bind to the active board or stop on an ambiguous reference',()=>{
 const snap={components:[{key:'chip',ref:'U8',terminals:[{number:'4',padId:'P4'}]},{key:'cap',ref:'C8',terminals:[{number:'1',padId:'P9'}]}]};
 const input={edgeClearance:1,componentClearance:.5,locks:[{key:'U8',x:1,y:-2,rotation:90}],distances:[{from:'U8.4',to:'C8.1',maximum:3}]};
 const out=resolveBoardConstraints(snap,input);
 assert.equal(out.locks[0].key,'chip');assert.equal(out.distances[0].from,'P4');assert.equal(out.distances[0].to,'P9');
 assert.equal(input.locks[0].key,'U8');
 snap.components.push({ref:'X',key:'U8',terminals:[]});
 assert.throws(()=>resolveBoardConstraints(snap,input),/NOT_UNIQUE/);
});
test('placement comparison runs only independently qualified candidates and limits the number of copies',()=>{
 const candidate=(source,status='pass')=>({source,trial:{status}});
 const report={candidates:[candidate('bad','incomplete'),candidate('spread'),candidate('local'),candidate('satellites')]};
 assert.equal(boardVariants(report,'auto','compare').length,2);
 assert.equal(boardVariants(report,'auto','native')[0].pick.source,'spread');
 assert.deepEqual(boardVariants(report,'compare','native').map(v=>v.name),['1-spread-native','2-local-native','3-satellites-native']);
 assert.equal(boardVariants(report,'bad','joint').length,0);
});
test('a damaged UTF-8 read triggers only bounded session list reads, never inferred paths',async()=>{
 for(const keep of [false,true]){
  const calls=[],adapter=new JlcEdaAdapter({env:{JLC_EDA_HEADLESS_ONLY:'1'},executable:'/unused',runner:async(_,args)=>{
   calls.push(args);return {value:[{sessionId:'owned',origin:'cli',status:'alive',headless:true,
    path:keep||calls.length===1?'/tmp/\uFFFD.eprj2':'/tmp/板.eprj2'},
    {sessionId:'second',origin:'cli',status:'alive',headless:true,path:'/tmp/other.eprj2'}]};
  }});
  if(keep){
   const list=await adapter.jlc_eda_sessions();
   assert.equal(list.sessions[0].path,null);assert.equal(list.sessions[0].pathError,'SESSION_PATH_ENCODING_UNVERIFIED');
   assert(!adapter.hiddenSessionIds.has('owned'));assert(adapter.hiddenSessionIds.has('second'));
   assert.equal(list.sessions[1].path,'/tmp/other.eprj2');
  }
  else assert.equal((await adapter.jlc_eda_sessions()).sessions[0].path,'/tmp/板.eprj2');
  assert.deepEqual(calls,Array(keep?3:2).fill(['session','list']));
 }
});

import {measureLoops} from '../src/loop-length.mjs';
test('critical length follows the named return pad and actual through vias, not the nearest pad on GND',()=>{
 const pin=(id,x,y,number,net)=>({id,number,net,layer:1,x,y});
 const chip={designator:'U9',uniqueId:'owner',pins:[pin('power',0,0,'4','V'),pin('g',0,90,'3','REF'),pin('other',75,90,'1','REF')]};
 const cap={designator:'C9',uniqueId:'store',pins:[pin('a',80,0,'1','V'),pin('b',80,90,'2','REF')]};
 const doc={status:'ok',truncated:false,components:[chip,cap]};
 const link={intent:'decouplingCandidate',key:'store',owner:'owner',supplyPad:'a',returnPad:'b',chipSupply:'power',chipReturn:'g'};
 const roles={links:[link]};
 const line=(id,layer,net,x,y,u,v)=>({primitiveId:id,kind:'Line',layer,net,startX:x,startY:y,endX:u,endY:v});
 const via=(id,x)=>({primitiveId:id,kind:'Via',net:'REF',x,y:90});
 const native={status:'ok',layers:2,objects:[line('p',1,'V',0,0,80,0),line('r',1,'REF',0,90,20,90),
  line('b',2,'REF',20,90,60,90),line('c',1,'REF',60,90,80,90),via('v1',20),via('v2',60)]};
 const out=measureLoops(roles,doc,native);
 assert.equal(out.status,'measured');assert.equal(out.worstMm,4.064);assert.equal(out.transitions,2);
 assert.equal(out.loops[0].return.to,'U9.3');
 assert.equal(measureLoops({links:[]},doc,native).status,'not_applicable');
 assert.equal(measureLoops({links:[{...link,owner:'unrelated'}]},doc,native).status,'unresolved');
 native.objects.pop();assert.equal(measureLoops(roles,doc,native).status,'unresolved');
});

test('a returned hidden open can prove a damaged session-list path by the native anchor alone',async t=>{
 const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'hidden-anchor-')));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'面板.eprj2');
 await writeFile(file,'snapshot');
 const live={sessionId:'local',status:'alive',origin:'cli',headless:true,renderId:11,path:dir+'/面\uFFFD.eprj2'};
 const request={sessionId:'local',renderMode:'headless',path:file,projectUuid:'project',
  taskOpenAttempt:{state:'returned',beforeSessionIds:[],path:file,response:{...live,path:file}}};
 let rows=[live],anchor=file,projectUuid='project',probes=0;
 const api=new JlcEdaAdapter({env:{JLC_EDA_HEADLESS_ONLY:'1'},executable:'/unused',runner:async(_,args)=>{
   if(args[0]==='session'){assert.equal(args[1],'list');return {value:rows};}
   assert.equal(args[0],'invoke');assert.equal(args[2],live.sessionId);
   assert(args.at(-1).includes('getUrlAnchor()')&&args.at(-1).includes('getCurrentProjectInfo()'));
   probes++;
   return {value:{status:'ok',nativeJsonAscii:JSON.stringify({status:'ok',projectUuid,anchor:'#prjPath='+encodeURIComponent(anchor)})}};
 }});
 await assert.rejects(api.invoke(live.sessionId,'not-an-identity-read'),{code:'BACKGROUND_ONLY_SESSION_REQUIRED'});
 for(const edit of [{headless:false},{renderId:12},{status:'closed'},{origin:'user'}]){
   rows=[{...live,...edit}];
   assert.equal(await api.attestWorkPath(request,file),false);
 }
 rows=[live,live];assert.equal(await api.attestWorkPath(request,file),false);
 rows=[live];
 for(const patch of [{state:'unknown'},{beforeSessionIds:['local']},{response:{...live,path:file,headless:false}}])
   assert.equal(await api.attestWorkPath({...request,taskOpenAttempt:{...request.taskOpenAttempt,...patch}},file),false);
 assert.equal(probes,0);
 anchor=dir+'/other.eprj2';assert.equal(await api.attestWorkPath(request,file),false);
 anchor=file;projectUuid='other';assert.equal(await api.attestWorkPath(request,file),false);
 assert(!api.hiddenSessionIds.has(live.sessionId));
 projectUuid='project';assert(await api.attestWorkPath(request,file));
 assert.equal(probes,3);assert(api.hiddenSessionIds.has(live.sessionId));
 rows=[{...live,headless:false}];await api.call(['session','list']);
 assert(!api.hiddenSessionIds.has(live.sessionId));assert.equal(api.attestedWork.size,0);
});
