import {strict as assert} from 'node:assert';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {designPlan,bindDesign} from '../src/diy-design.mjs';
import {designBoard} from '../src/design-board.mjs';

const spec=k=>JSON.parse(readFileSync(new URL('../examples/design-board/'+k+'.json',import.meta.url))).brief;
function calculate(k,patch={}){
  const q=spec(k);return designPlan({...q,circuit:{...q.circuit,...patch}});
}
test('a frequency change results in different parts and the loaded RC band encloses the endpoints',()=>{
  const a=calculate('filter'),b=calculate('filter',{targetHz:160});
  assert.notEqual(a.digest,b.digest);
  assert.notDeepEqual(a.parts.map(v=>v.supplierId),b.parts.map(v=>v.supplierId));
  const [low,high]=a.metrics.poleHz;
  assert(low>1425&&low<1426&&high>1803&&high<1805);
  assert.equal(a.nodes.GND.length,4);
  assert.equal(a.pinCount,11);
  assert.throws(()=>calculate('filter',{targetHz:1}),/DESIGN_NO_FEASIBLE_PARTS/);
});
test('divider rejects a nominal gain when the high input corner exceeds the limit',()=>{
  const a=calculate('divider');
  assert.equal(a.options.top[0].seriesOhm,10000);
  assert.equal(a.options.top[0].secondOhm,15000);
  const [lo,hi]=a.metrics.gain;
  assert(lo<.60&&hi>.60&&hi*5.25<3.3);
  const fallback=calculate('divider',{maxOutputV:3.15});
  assert.equal(fallback.options.top[0].seriesOhm,15000);assert(fallback.metrics.outputMaxV<3.15);
  assert.throws(()=>calculate('divider',{maxOutputV:2.9}),/DESIGN_NO_FEASIBLE_PARTS/);
  assert.throws(()=>calculate('divider',{sourceOhmMax:1e5,loadOhmMin:1000}),/DESIGN_NO_FEASIBLE_PARTS/);
});
test('NTC model is monotone, R25 is exact and the probe stays external',()=>{
  const a=calculate('ntc',{rangeC:[0,50]});
  const [low,mid,high]=a.metrics.samples;
  assert(low.nominalV>mid.nominalV&&mid.nominalV>high.nominalV&&mid.ohm===10000);
  assert(a.metrics.probePowerMaxMW<=.5);
  assert.deepEqual(a.nodes.SENSE,['J3.1','R1.2','R2.1']);
  assert.throws(()=>calculate('ntc',{maxProbeMW:.001}),/DESIGN_NO_FEASIBLE_PARTS/);
});
test('board edge, stack, NaN, invalid probe intervals and unsupported inputs cannot silently pass',async()=>{
  const q=spec('ntc');
  for(const board of [{probe:'right'},{layers:4},{widthMM:0},{widthMM:NaN}])
    await assert.rejects(designBoard({brief:{...q,board:{...q.board,...board}}}));
  await assert.rejects(designBoard({brief:q,renderMode:'visible'}));
  assert.throws(()=>calculate('ntc',{rangeC:[90,10]}));
  assert.throws(()=>calculate('filter',{maxInputV:230}));
});
test('part binding uses fresh library identities and rejects a false manufacturer match',()=>{
  const a=calculate('filter');
  const catalogue=new Map(a.parts.map(p=>[p.supplierId,{...p,uuid:'local'+p.supplierId,libraryUuid:'local_lib',
    footprint:{uuid:'fp'+p.supplierId},symbol:{uuid:'sym'+p.supplierId}}]));
  const assigned=bindDesign(a,catalogue);
  assert.equal(assigned.nets.flatMap(x=>x.endpoints).length,a.pinCount);
  assert(assigned.components.every(c=>c.deviceUuid.startsWith('local')));
  catalogue.get('C492401').manufacturerPart='different';
  assert.throws(()=>bindDesign(a,catalogue),/DESIGN_PART_MISMATCH/);
});
test('a plan has no editor dependency and a change of dimensions changes its binding',async()=>{
  const q=spec('divider');
  const a=await designBoard({brief:q});
  assert(a.status==='planned'&&!a.nativeMutationRequested&&!a.manufacturingReady);
  assert.notEqual(a.plan.digest,designPlan({...q,board:{...q.board,widthMM:31}}).digest);
});

import {recorder,checkSymbols,checkPins} from '../src/design-board.mjs';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

test('a native receipt is reused only for the same request and still-matching result',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'diy-proof-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let count=0;
  const call=recorder({headlessOnly:true,dispatch:async()=>({status:'ok',value:++count})},dir);
  assert.equal((await call('place','draw_schematic',{value:1})).value,1);
  assert.equal((await call('place','draw_schematic',{value:1})).value,1);
  await assert.rejects(call('place','draw_schematic',{value:2}),/DESIGN_STEP_MISMATCH/);
  const file=path.join(dir,'place.json');
  const saved=JSON.parse(await readFile(file));saved.result.value=3;
  await writeFile(file,JSON.stringify(saved));
  await assert.rejects(call('place','draw_schematic',{value:1}),/DESIGN_RECEIPT_CHANGED/);
  await rm(file);
  await assert.rejects(call('place','draw_schematic',{value:1}),/DESIGN_UNKNOWN_RESULT/);
  await assert.rejects(call('other','create_work_project',{renderMode:'visible'}),/HEADLESS_ONLY/);
  assert.equal(count,1);
});
test('native schematic rotation is inverted, pin swaps and package changes are rejected',()=>{
  const plan=calculate('divider');
  const components=plan.parts.map(x=>({designator:x.ref,manufacturerPart:x.manufacturerPart,
    supplierId:x.supplierId,footprint:{name:x.package},properties:{Value:x.label},...x.pose,rotation:(360-x.pose.rotation)%360,
    pins:[{number:'1'},{number:'2'}]}));
  checkSymbols(plan,{components});
  const cap=components.find(x=>x.designator==='C1');
  cap.rotation=90;assert.throws(()=>checkSymbols(plan,{components}),/DESIGN_SYMBOL_CHANGED/);
  cap.rotation=270;cap.footprint.name='C0805';assert.throws(()=>checkSymbols(plan,{components}),/DESIGN_SYMBOL_CHANGED/);
  const matched=Object.entries(plan.nodes).flatMap(([net,pins])=>pins.map(p=>{
    const [designator,number]=p.split('.');return {net,designator,number};
  }));
  const comparison={status:'matched',matchedPinAssignments:matched.length,matched};
  checkPins(plan,comparison);
  matched[0].net='GND';assert.throws(()=>checkPins(plan,comparison),/DESIGN_NETLIST/);
});
test('a source cannot be started with a visible or missing adapter',async()=>{
  await assert.rejects(designBoard({brief:spec('ntc'),action:'source',blankTemplatePath:'/blank',outputDirectory:'/unused'},
    {headlessOnly:false}),/HEADLESS_ONLY/);
});

import {checkCatalogue} from '../src/diy-design.mjs';
test('catalogue identity alone cannot override the selected rating and geometry',()=>{
  const part=calculate('filter').parts.find(t=>t.kind==='capacitor');
  const p={'Supplier Part':part.supplierId,'Manufacturer Part':part.manufacturerPart,Symbol:'s',Footprint:'p',
    'Add into BOM':'yes','Convert to PCB':'yes',Value:part.label,'Supplier Footprint':'0603',Tolerance:'±10%',
    'Voltage Rating':'50V','Temperature Coefficient':'X7R'};
  const read=patch=>checkCatalogue(part,{parameters:{...p,...patch},symbol:{uuid:'s'},footprint:{uuid:'p'}});
  read({});
  for(const patch of [{Value:'100nF'},{'Voltage Rating':'6.3V'},{Tolerance:'±20%'},{'Supplier Footprint':'0805'},
    {Footprint:'q'},{'Convert to PCB':'no'},{'Temperature Coefficient':'Y5V'}])
    assert.throws(()=>read(patch),/DESIGN_UNPROVEN_RATING/);
});

import {sourceReport} from '../src/diy-report.mjs';
import {designError} from '../src/design-board.mjs';
test('the source handoff shows the external sensor, orientation and unresolved simulation limits',()=>{
  const plan=calculate('ntc');
  const text=sourceReport(plan,{parts:6,pins:12,nets:4,sha256:'0'.repeat(64)},null);
  assert(text.includes('J3 在上侧')&&text.includes('未计入板上物料')&&text.includes('C14663'));
  assert(text.includes('B 值误差')&&text.includes('尚未布线')&&!text.includes('undefined'));
  assert(designError({code:'DESIGN_UNKNOWN_RESULT'}).hint.includes('不重发'));
});
test('a remote probe gets a free edge when the input and output move',()=>{
  const brief=spec('ntc');
  brief.board={widthMM:47,heightMM:28,input:'top',output:'bottom'};
  const a=designPlan(brief);
  assert.deepEqual(a.constraints.ports.map(x=>[x.key,x.edge,x.rotation]),[['J1','top',0],['J2','bottom',0],['J3','left',270]]);
  assert.deepEqual(a.nodes,calculate('ntc').nodes);
});

import {planJunctions} from '../src/schematic-junction.mjs';
test('horizontal bus joins separately split taps with visible connector elbows',()=>{
  const part=(ref,x,y,rotation)=>({uniqueId:ref,id:ref,pins:[{number:'1',x,y,rotation}]});
  const doc={truncated:false,components:[part('A',40,80,180),part('B',50,70,90),part('C',120,100,180)]};
  const n={name:'TEST',busY:100,endpoints:doc.components.map(c=>({ref:c.uniqueId,pin:'1',stubLength:20}))};
  const run=()=>planJunctions({nets:[n]},doc).get('TEST');
  assert.deepEqual(run().lines,[[40,80,20,80],[20,80,20,100],[50,70,50,100],[20,100,50,100],[50,100,120,100]]);
  assert.deepEqual(run().labelAt,[85,88]);
  doc.components[2].pins[0].rotation=0;assert.throws(run,/BEHIND_PIN/);
  doc.components[2].pins[0].rotation=180;doc.components[1].pins[0].x=20;
  assert.throws(run,/TAP_CONFLICT/);
  doc.components[1].pins[0].x=50;doc.components.push(part('D',70,50,90));
  assert.throws(()=>planJunctions({nets:[n,{name:'other',endpoints:[{ref:'D',pin:'1',stubLength:70}]}]},doc),/CROSSING/);
});

test('Chinese planning result and independent rejection counts are shown before any editor work',async()=>{
  for(const k of ['ntc','filter','divider']){
    const res=await designBoard({brief:spec(k)});
    assert(res.summary.includes('试算')&&res.summary.includes('R1')&&!res.summary.includes('undefined'));
  }
  assert.throws(()=>calculate('divider',{maxOutputV:2.9}),e=>{
    const hint=designError(e);return hint.hint.includes('超过输出上限')&&hint.hint.includes('分压偏差')&&hint.nativeMutationRequested===false;
  });
});

import {connectionsFor,checkedPoses} from '../src/design-finish.mjs';
import {matchesPlaneOrder} from '../src/copper-plane.mjs';
import {boundPlaneObjects} from '../src/incremental-source.mjs';
import {chooseBoard} from '../src/auto-board.mjs';

test('label-only continuation accepts an unranked singleton plane, never a multi-plane priority change',()=>{
  assert(matchesPlaneOrder(0,0,1)&&matchesPlaneOrder(1,0,1)&&matchesPlaneOrder(1,1,2));
  for(const q of [[0,0,2],[1,0,2],[0,0,0],[0,-1,1],[1.5,.5,2]])assert(!matchesPlaneOrder(...q));
  assert.throws(()=>boundPlaneObjects([],{objects:[{kind:'Poured'}]}),/PLANE_EVIDENCE/);
  assert.throws(()=>boundPlaneObjects([{type:'POUR',id:'x',body:{}}],{layers:2,objects:[]}),/PLANE_EVIDENCE/);
});

test('the planned tree accounts for every independent connector, test point and return pad',()=>{
  for(const k of ['filter','ntc','divider'])for(const testPoints of [true,false]){
    const plan=designPlan({...spec(k),testPoints});
    const tree=connectionsFor(plan);
    assert.equal(tree.pairs.length,plan.pinCount-Object.keys(plan.nodes).length);
    assert(tree.back.length>=2);
    plan.nodes.GND.push('WRONG.2');assert.throws(()=>connectionsFor(plan),/BRANCH_GRAPH/);
  }
});

test('calculation stops before an editor write if the required solver is absent',async()=>{
  let count=0;
  const q={brief:spec('ntc'),action:'run',blankTemplatePath:'/missing.eprj2',outputDirectory:'/out'};
  await assert.rejects(designBoard(q,{headlessOnly:true,env:{},dispatch:()=>count++}),/EXPLICIT_ENGINE_PATH_REQUIRED/);
  assert.equal(count,0);
});

test('a silk-only candidate cannot pass automatic routing or bypass paste or drill gates',()=>{
  const v={status:'verified',remaining:0,strictErrors:0,persisted:true,filesValid:true,drillsMatched:true,outlineMatched:true,
    reviewCompleted:true,pasteConflicts:0,blockers:0,silkOutside:.02,silkOverlaps:1,critical:{status:'not_applicable'},
    vias:0,lengthMm:1,annulusWarnings:0,labelMoves:['C1']};
  const repair=q=>chooseBoard([q],'decoupling',{pendingSilk:true});
  assert.equal(chooseBoard([v]),null);assert.equal(repair(v),v);
  for(const patch of [{drillsMatched:false},{pasteConflicts:1},{labelMoves:[]},{silkOutside:NaN},{blockers:1},{remaining:1}])
    assert.equal(repair({...v,...patch}),null);
});

test('reopened board angles wrap to the planned orientation, never to a reversed header or a new net',()=>{
  const plan={spec:{board:{widthMM:25.4,heightMM:25.4}},nodes:{IN:['J1.1'],GND:['J1.2']},
    parts:[{ref:'J1',supplierId:'C1',manufacturerPart:'TEST'}],constraints:{ports:[{key:'J1',edge:'left',rotation:270}]}};
  const pose={uniqueId:'u',x:100,y:-400,layer:1,rotation:270};
  const layout={unit:'mil',board:{x:0,y:0,width:1000,height:1000,layers:2},components:[pose]};
  const c={...pose,...plan.parts[0],designator:'J1',rotation:-90.00000000000001,
    primitiveBounds:{minX:45,minY:-500,maxX:155,maxY:-300},pins:[{number:'1',net:'IN'},{number:'2',net:'GND'}]};
  const run=()=>checkedPoses(plan,layout,{components:[c]});
  assert.equal(run()[0].angle,270);
  c.rotation=90;assert.throws(run,/DESIGN_POSE/);
  c.rotation=270;c.layer=2;assert.throws(run,/DESIGN_POSE/);
  c.layer=1;c.x=102;assert.throws(run,/DESIGN_POSE/);
  c.x=100;c.pins[0].net='GND';assert.throws(run,/DESIGN_NETLIST/);
});
import {verifyReleaseChecks} from '../src/design-finish.mjs';
test('the final DFM gate requires both clean surfaces, complete Gerber parsing and full part coverage',()=>{
  const face={silkOverlapOpenings:0,silkOutsideBoardAreaMm2:0,openViaInPaste:0};
  const art={sha256:'test',review:{summary:{top:face,bottom:face},silkPlan:{moves:[]}}};
  const ok={matched:true},plan=calculate('filter');
  const checks={sourceSha256:'test',sourceUnchanged:true,filesValid:true,designUnchanged:true,drillCheck:ok,
    outlineCheck:ok,padChecks:ok,placementCheck:ok,bomCheck:{...ok,coveredRefs:plan.parts.map(p=>p.ref),
    totalQuantity:plan.parts.length},issues:[],geometryCoverage:Object.fromEntries(
      ['.GTL','.GBL','.GTS','.GBS','.GTP'].map(k=>[k,{complete:true}]))};
  const run=()=>verifyReleaseChecks(plan,art,checks);run();
  checks.geometryCoverage['.GBL'].complete=false;assert.throws(run,/INCOMPLETE_GEOMETRY/);
  checks.geometryCoverage['.GBL'].complete=true;face.silkOverlapOpenings=1;assert.throws(run,/RESIDUAL_SILK/);
  face.silkOverlapOpenings=0;checks.bomCheck.coveredRefs.pop();assert.throws(run,/MANUFACTURING_CHECK/);
});

test('an interrupted silk derive can only check the returned hidden session, never repeat the open',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'diy-silk-open-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'work.eprj2'),seen=[];
  const input={renderMode:'headless',phase:'derive',sourcePath:'/closed',outputDirectory:dir,requestId:'id'};
  const log={kind:'incremental_pcb_work_project',sessionId:'session',renderMode:'headless',path:file,requestId:'id',
    source:{path:input.sourcePath,sha256:'hash'},taskOpenAttempt:{state:'returned',beforeSessionIds:[],
      response:{sessionId:'session',path:file,headless:true}}};
  const call=recorder({headlessOnly:true,dispatch:async(name,q)=>{
    seen.push(q.phase);
    assert.equal(name,'jlc_eda_incremental_pcb');
    return q.phase==='derive'?{status:'unknown',code:'TASK_OPEN_PATH_UNCONFIRMED',sessionId:'session',path:file}:
      {status:'ok',recoveredOpen:true,nativeOpenRequested:false,nativeMutationRequested:false,target:{sessionId:'session'},source:log.source};
  }},dir);
  await assert.rejects(call('silk-derive','incremental_pcb',input),{code:'TASK_OPEN_PATH_UNCONFIRMED'});
  const initial=await readFile(path.join(dir,'silk-derive.json'),'utf8');
  for(const alter of [{sessionId:'different'},{renderMode:'visible'},{taskOpenAttempt:{state:'unknown'}}]){
    await writeFile(path.join(dir,'work-project.json'),JSON.stringify({...log,...alter}));
    await assert.rejects(call('silk-derive','incremental_pcb',input),{code:'DESIGN_UNKNOWN_RESULT'});
  }
  await writeFile(path.join(dir,'work-project.json'),JSON.stringify(log));
  for(let k=0;k<2;k++)assert.equal((await call('silk-derive','incremental_pcb',input)).nativeOpenRequested,false);
  assert.deepEqual(seen,['derive','recover']);
  assert.equal(initial,await readFile(path.join(dir,'silk-derive.json'),'utf8'));
});
