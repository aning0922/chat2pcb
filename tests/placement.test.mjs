import test from 'node:test';
import assert from 'node:assert/strict';
import {boardDigest} from '../src/board-snapshot.mjs';
import {placementContext,initialPlacement,qualifyPlacement} from '../src/placement.mjs';
import {placementPreview,trialDemands,proposedSnapshot} from '../src/placement-preview.mjs';
import {previewHtml} from '../src/placement-report.mjs';

const card=(key,nets,model)=>({
  key,ref:key,instanceId:key,x:-800,y:300,rotation:0,layer:1,locked:false,
  footprint:{name:model},bbox:{minX:-855,maxX:-745,minY:270,maxY:330},
  terminals:nets.map((net,i)=>({net,number:String(i+1),padId:key+'-'+i,x:-830+i*60,y:300,
    rotation:0,shape:['RECT',20,25],layer:1}))
});
function sample(){
  const parts=[card('J1',['IN','GND'],'HDR-TH'),card('R1',['IN','OUT'],'R0603'),card('D1',['OUT','GND'],'LED')];
  const body={sourceSha256:'synthetic',components:parts,nets:['GND','IN','OUT'],layerCount:2,
    roles:{supplies:[],interfaces:[{key:'J1'}],links:[]},outline:null,issues:['OUTLINE_UNAVAILABLE_OR_UNSUPPORTED'],
    projectedRules:{trackWidthMil:10,copperToEdgeMil:8,clearanceMil:6},
    copper:{lines:[],arcs:[],vias:[],pours:[],poured:[],regions:[],fills:[],polylines:[]}};
  return {...body,fingerprint:boardDigest(body)};
}
const config={edgeClearance:1,componentClearance:.5,ports:[{key:'J1',edge:'left',rotation:90}],
  board:{x:0,y:0,width:20,height:14}};

test('signal chain from off-board coordinates produces deterministic previews and no writes',async()=>{
  const s=sample();
  const run=()=>placementPreview(s,config);
  const a=await run();assert.deepEqual(a,await run());assert.equal(a.status,'preview');
  assert.equal(a.writable,false);assert.ok(a.candidates.length>=1);
  for(const c of a.candidates){
    assert.deepEqual(c.issues,[]);assert.equal(c.parts.length,3);
    assert.equal(c.trial.status,'not_run');assert.equal(c.trial.demands.length,3);
    const port=c.parts.find(p=>p.uniqueId==='J1');
    assert.equal(port.rotation,90);assert.ok(Math.abs(port.bounds.minX*.0254-1)<.001);
  }
  assert.deepEqual(s,sample());
  a.candidates[0].parts[0].ref='<script>alert(1)</script>';
  a.candidates[0].adjustment={anchor:'U1',dxMM:2,dyMM:-.25,turn:90,flip:['R6'],supports:['<script>']};
  const html=previewHtml(a);
  assert.doesNotMatch(html,/<script>|NaN|undefined/i);
  assert.match(html,/X 2\.000 mm，Y -0\.250 mm/);
  assert.match(html,/组旋转 90°，R6 原面旋转 180°/);
  a.candidates[0].adjustment={port:'J1',fraction:.12};
  assert.match(previewHtml(a),/向 J1 调整 12%/);
});

test('keepouts, locks and exact board identity are checked again for submitted poses',()=>{
  const s=sample(), cfg={...config,ports:[],locks:[{key:'J1',x:3,y:-5,rotation:90}]};
  const ctx=placementContext(s,cfg),candidate=initialPlacement(ctx);
  assert.equal(candidate.status,'candidate');
  const poses=structuredClone(candidate.layout.components);
  poses.find(p=>p.uniqueId==='J1').x+=.01;
  assert.ok(qualifyPlacement(ctx,poses,'test').issues.some(i=>i.code==='LOCK_CHANGED'));
  const blocked=placementContext(s,{...cfg,keepouts:[{id:'screw',x:2,y:-4,width:2,height:2}]});
  assert.deepEqual(initialPlacement(blocked).blockers,['screw']);
  assert.throws(()=>proposedSnapshot(blocked,candidate),/INVALID_PLACEMENT_INPUT/);
  s.components[0].locked=true;
  assert.equal(placementContext(s,cfg).code,'STALE_LOCAL_BOARD');
});

test('missing mechanical constraints, existing copper and unknown inventories block automatic layout',()=>{
  assert.equal(placementContext(sample(),{...config,ports:[]}).code,'PORT_DIRECTION_REQUIRED');
  const tiny=initialPlacement(placementContext(sample(),{...config,board:{...config.board,width:1}}));
  assert.equal(tiny.status,'blocked');assert.ok(tiny.blockers.includes('board'));
  for(const lines of [[{id:'protected'}],null]){
    const {fingerprint,...s}=sample();s.copper.lines=lines;
    assert.equal(placementContext({...s,fingerprint:boardDigest(s)},config).code,'PROTECTED_OR_UNCERTAIN_BOARD');
  }
});

test('the real ground terminal takes precedence over a nearer grounded address pin',()=>{
  const s=sample();
  const chip=card('U1',['3V3','GND','GND'],'SOP');
  chip.terminals[1].name='A0';chip.terminals[2].name='VSS';
  const cap=card('C1',['3V3','GND'],'C0603');
  s.components=[chip,cap];
  s.roles.links=[{key:'C1',intent:'decouplingCandidate',chipSupply:'U1-0',supplyPad:'C1-0',returnPad:'C1-1',chipReturn:'U1-2'}];
  const demands=trialDemands(s);
  assert.equal(demands.length,2);
  assert.deepEqual(demands.map(d=>[d.from,d.to]),[['U1.1','C1.1'],['C1.2','U1.3']]);
});

test('loss of the engine keeps geometry inspectable and blocks transfer',async()=>{
 const q=await placementPreview(sample(),config,{engine:'/unavailable/no-placement-engine'});
 assert.equal(q.status,'preview');
 assert.equal(q.writable,false);
 assert.ok(q.candidates.every(c=>c.trial.status!=='pass'));
 assert.match(q.nextAction,/JLCEDA_PLACEMENT_ENGINE/);
 const controller=new AbortController();
 controller.abort();
 await assert.rejects(placementPreview(sample(),config,{engine:'/unavailable',signal:controller.signal}),{name:'AbortError'});
});
