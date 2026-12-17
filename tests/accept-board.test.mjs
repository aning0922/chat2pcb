import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {passiveValue,parseNativeBom,comparePart,bomSummary,parameterReview} from '../src/accept-parameters.mjs';
import {acceptBoard,assessmentInput,classify,verifySnapshot} from '../src/accept-board.mjs';
import {boardDigest} from '../src/board-snapshot.mjs';
import {shaFile,evidenceSet} from '../src/confirmation-record.mjs';

const fixture=async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'accept-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return name=>path.join(dir,name);
};
test('exact SI equality across units without inferring part numbers or ambiguous units',()=>{
  assert.equal(passiveValue('C20','22nF'),passiveValue('C20','0.022 µF'));
  assert.equal(passiveValue('R19','3.0 KΩ'),passiveValue('R19','3000ohm'));
  assert.equal(passiveValue('L4','70μH'),passiveValue('L4','0.07mH'));
  assert.notEqual(passiveValue('R1','1mΩ'),passiveValue('R1','1MΩ'));
  for(const [ref,s] of [['C20','22'],['R2','1 2'],['LED1','22k'],['C3','10kΩ'],['L3','D100'],['C4','4.7uF/16V']])
    assert.equal(passiveValue(ref,s),null);
});

const header='Quantity,Comment,Designator,Footprint,Value,Supplier Part,Manufacturer Part\r\n';
test('double-quoted BOM cells, grouped refs, BOM-encoded TSV and invalid quantities',()=>{
  const out=parseNativeBom(Buffer.from(header+'2,"a,""b""","R1,R2",R0805,1k,C100,ABC\r\n'));
  assert.equal(out.get('R2').comment,'a,"b"');
  const tsv='\uFEFF'+header.replaceAll(',','\t')+'1\tD\tD20\tSMD\t\t\t';
  assert.equal(parseNativeBom(Buffer.from(tsv,'utf16le')).get('D20').footprint,'SMD');
  for(const row of ['1,,R3,F,,,\n1,,R3,F,,,','2,,R1,F,,,','1,,"X,F,,,','1,,R1,F,,'])
    assert.throws(()=>parseNativeBom(Buffer.from(header+row)),/ACCEPT_BOM/);
});

test('unassigned supplier and assembly exclusion never conceal a missing designator',()=>{
  const e={components:{a:{props:{Designator:'R1',FootprintName:'R0805',Value:'1K'}},
    b:{props:{Designator:'U2','Add into BOM':'no'}}}};
  const d={components:[{uniqueId:'a',designator:'R1'},{uniqueId:'b',designator:'U2'}]};
  const b=parseNativeBom(Buffer.from(header+'1,,R1,R0805,1000Ω,,'));
  assert.deepEqual(bomSummary(d,e,b),{listed:1,excluded:['U2'],unassigned:['R1'],differences:[]});
  assert.equal(bomSummary(d,e,new Map()).differences[0].field,'missing');
});

test('catalog part candidates stay separate from nominal, package and output checks',()=>{
  const x={ref:'C80',kind:'schematic-device',footprint:'f'};
  const a={Footprint:'f',Value:'0.1uF','Supplier Footprint':'0805','Supplier Part':'p','Manufacturer Part':'q'};
  const b={Footprint:'f',Value:'100nF'},row={footprint:'C0805',value:'100nF',supplier:'',part:''};
  assert.equal(comparePart(x,a,b,row).candidate,'p');
  assert.equal(comparePart(x,{...a,Value:'10uF'},b,row).status,'value_conflict');
  assert.equal(comparePart(x,{...a,'Supplier Footprint':'CAP-TH'},b,row).status,'package_conflict');
  assert.equal(comparePart(x,{...a,Value:''},b,row).status,'unproven');
  assert.equal(comparePart(x,a,b,{...row,supplier:'p'}).status,'output_mismatch');
  const changed=comparePart({...x,kind:'rebound-passive'},{...a,Name:'5pF'},{...b,Name:'100nF BYPASS'},
    {...row,comment:'100nF BYPASS'});
  assert.equal(changed.status,'value_conflict');
});

test('unknown edits and unproven socket supplements fail closed',()=>{
  const inspect=(changes,assemblyOnly=[])=>parameterReview({doc:{components:[]},context:{changes,assembly:[]},
    conn:{comparison:{assemblyOnly}},electrical:{components:{}},logical:{components:{}}});
  assert.throws(()=>inspect([{kind:'unknown'}]),/ACCEPT_UNSUPPORTED_CHANGE/);
  assert.throws(()=>inspect([],[{uniqueId:'x'}]),/ACCEPT_ASSEMBLY_MISSING/);
  assert.throws(()=>inspect([{kind:'socketed-part'}]),/ACCEPT_SOCKET_BINDING/);
});

test('stiffener checks cover the full via, not only its center',()=>{
  const inspect=x=>parameterReview({doc:{components:[]},context:{changes:[]},conn:{comparison:{}},pair:{models:[]},
    current:{identity:{viaRegionsMil:[[0,0,50,60]]},vias:[['N',x,20,4,10]]}});
  assert.throws(()=>inspect(4),/ACCEPT_VIA_OUTSIDE/);
  assert.equal(inspect(6).physical[0].minMarginMM,.0254);
});

test('headless capture and sealed replay are separate strict request types',async()=>{
  const q={action:'run',captureDirectory:'/baseline',outputDirectory:'/new'};
  assert(assessmentInput.safeParse(q).success);
  assert(!assessmentInput.safeParse({...q,freshDirectory:'/old'}).success);
  assert(!assessmentInput.safeParse({...q,manufacturingReady:true}).success);
  assert(!assessmentInput.safeParse({...q,action:'check'}).success);
  await assert.rejects(acceptBoard({...q,action:'capture'},{headlessOnly:false}),/HEADLESS_ONLY/);
});

test('snapshot tied to a different board or missing an export cannot pass',async t=>{
  const f=await fixture(t),fields={sourceSha256:'a'.repeat(64),status:'captured',files:{}};
  await writeFile(f('receipt.json'),JSON.stringify({...fields,seal:boardDigest(fields)}));
  await assert.rejects(verifySnapshot(f('.'),'b'.repeat(64),evidenceSet()),/SNAPSHOT_BINDING/);
  await assert.rejects(verifySnapshot(f('.'),fields.sourceSha256,evidenceSet()),/SNAPSHOT_INCOMPLETE/);
});

const fixtureIssues=()=>({software:{digest:'d',pcb:'p',source:'s'},automatic:[],materials:[],supplements:[],
  design:[{code:'value_conflict',refs:['R18'],to:'10k'}],physical:[{code:'mount_fit',refs:['H2']}]});
test('an empty physical checklist carries no implicit physical approval',async()=>{
  const r=await classify({...fixtureIssues(),design:[],physical:[]});
  assert.equal(r.design.status,'checked');
  assert.equal(r.physical.status,'no_open_items');
});
test('records require issue, category, revision and external file binding',async t=>{
  const f=await fixture(t),cases=fixtureIssues(),first=await classify(cases),proofFile=f('evidence');
  await writeFile(proofFile,'synthetic measurement');
  const r={id:first.design.items[0].id,category:'design',by:'test',outcome:'keep_as_designed',
    finding:'synthetic',proofFile,sha256:await shaFile(proofFile)};
  const check=async(entries,c=cases)=>{
    await writeFile(f('records'),JSON.stringify({reviewId:first.reviewId,entries}));
    return classify(c,f('records'));
  };
  const partial=await check([r]);
  assert.equal(partial.design.status,'recorded');assert.equal(partial.physical.pending,1);
  assert.equal(partial.status,'needs_confirmation');
  assert.equal((await check([{...r,outcome:'requires_change'}])).status,'review_failed');
  await assert.rejects(check([r,r]),/RECORD_SCOPE/);
  await assert.rejects(check([{...r,category:'physical'}]),/RECORD_SCOPE/);
  await assert.rejects(check([{...r,outcome:'verified_in_process'}]),/RECORD_KIND/);
  await assert.rejects(check([r],{...cases,software:{...cases.software,digest:'other'}}),/STALE_RECORD/);
  await assert.rejects(check([r],{...cases,design:[{...cases.design[0],to:'8k'}]}),/STALE_RECORD/);
  const ok=await check([r,{...r,category:'physical',id:first.physical.items[0].id,outcome:'verified_in_process'}]);
  assert.equal(ok.status,'verified');assert.equal(ok.physical.status,'recorded');
  await writeFile(proofFile,'changed');
  await assert.rejects(check([r]),/CASE_EVIDENCE_CHANGED/);
});

import {nominal,oscillatorKHz,enableWindow,inferConstraints,designTarget} from '../src/design-constraints.mjs';
import {powerGain} from '../src/bench-trials.mjs';
import {powerAudit} from '../src/power-audit.mjs';
const entry=(ref,pins,props={})=>({props:{Designator:ref,...props},pinInfoMap:Object.fromEntries(
  Object.entries(pins).map(([n,[name,net]])=>[n,{name,net,number:n}]))});
const cap=(ref,net,value)=>entry(ref,{1:['1',net],2:['2','earth']},{Value:value});
const hub=()=>({components:{ic:entry('IC94',{11:['VDD5','port'],12:['GND','earth'],13:['VDD33','a'],14:['VDD18','b']},
  {'Manufacturer Part':'SL2.1A','Supplier Part':'C192893'}),a:cap('C20','b','0.1uF'),b:cap('C91','a','100nF')}});
const outputs=()=>({materials:[],automatic:[],design:[]});

test('nominal readings distinguish engineering labels from inconsistent properties',()=>{
  assert.equal(nominal('C9',{Name:'47uF/10V'}),47e-6);
  assert.equal(nominal('R52',{Name:'22k EN'}),22000);
  assert.equal(nominal('R52',{Value:'22k',Name:'240k'}),null);
  assert.equal(nominal('C12',{Value:'104'}),null);
});
test('frequency model is bounded and startup uses the declared divider tolerance',()=>{
  assert(oscillatorKHz(22000)>1500);
  assert(Math.abs(oscillatorKHz(200000)-484.92548)<1e-4);
  const w=enableWindow(120000,22000,[12,24],.01);
  assert(w.highStartNoPullV>10.83&&w.highStartNoPullV<10.84);
  assert(w.nominalStartV>w.nominalStopV);
  const q={sourceSha256:'a'.repeat(64),evidence:'/x',sha256:'f'.repeat(64),ref:'U11'};
  assert(!designTarget.safeParse({...q,inputV:[24,12]}).success);
  assert(!designTarget.safeParse({...q,inputV:[12,24],frequencyKHz:1700}).success);
});
test('manufacturer constraints follow actual pins under renumbering and rail renaming',()=>{
  const g=hub(),a=outputs(),r=inferConstraints(g,g,a);
  assert.equal(r.conflicts,2);
  assert.deepEqual(a.design.map(s=>s.refs[0]),['C91','C20']);
  assert(a.design.every(i=>i.requiresChange));
  g.components.x=cap('C101','b','4700nF');
  const b=outputs();
  assert.equal(inferConstraints(g,g,b).conflicts,1);
  assert.equal(b.design[0].refs[0],'C91');
  g.components.y=cap('C102','a','4.7µF');
  assert.equal(inferConstraints(g,g,outputs()).conflicts,0);
});
test('an ambiguous or mismatched model never borrows a rule from a similar chip',()=>{
  const g=hub();g.components.ic.pinInfoMap[13].name='GND';
  assert.equal(inferConstraints(g,g,outputs()).findings[0].rule,'model_mapping');
  const d=hub();d.components.ic.props['Manufacturer Part']='SL2.1S';
  assert(!inferConstraints(d,d,outputs()).controllers[0].matched);
  delete d.components.ic.props['Supplier Part'];
  assert.equal(inferConstraints(d,d,outputs()).controllers.length,0);
  assert.throws(()=>inferConstraints(g,g,outputs(),null,[{ref:'U3'}]),/TARGET_NOT_UNIQUE/);
});
test('hard component conflicts cannot be waived using a signed record',async t=>{
  const g=hub(),a=outputs();inferConstraints(g,g,a);
  const c={...fixtureIssues(),...a},r=await classify(c);
  assert.equal(r.status,'review_failed');assert.equal(r.design.rejected,2);
  const f=await fixture(t);
  await writeFile(f('file'),'synthetic');
  const decision={by:'test',id:r.design.items[0].id,category:'design',finding:'accept',
    outcome:'keep_as_designed',proofFile:f('file'),sha256:await shaFile(f('file'))};
  await writeFile(f('record'),JSON.stringify({reviewId:r.reviewId,entries:[decision]}));
  await assert.rejects(classify(c,f('record')),/DESIGN_CONFLICT_NOT_WAIVABLE/);
});
test('per-leg acceptance rejects new vias, route swaps and hidden return detours',()=>{
  const leg=(from,to,lengthMm)=>({net:'s',from,to,lengthMm,vias:0,throughPads:0});
  const loops={status:'measured',loops:[{supply:leg('X.8','C1.1',4),return:leg('C1.2','X.9',3),transitions:0}],transitions:0};
  const baseline={loops,viaCount:3,originalMM:32};
  const verify=(m,via=3)=>powerGain(baseline,{vias:via,lengthMM:32},m);
  const c=structuredClone(loops);c.loops[0].supply.lengthMm=2;
  assert(verify(c));assert(!verify(c,4));
  c.loops[0].return.lengthMm=3.1;assert(!verify(c));
  c.loops[0].return.lengthMm=3;c.loops[0].return.from='C3.2';assert(!verify(c));
});
test('power audit preserves connector scope even with an IC-like reference',()=>{
  const d={components:{j:entry('U98',{1:['1','p'],2:['2','g']},{FootprintName:'FPC-SMD-4'})}};
  const out=powerAudit({components:[],connectivity:{}},d,[{owner:'U98'}],{loops:[]},['g']);
  assert.equal(out.declared[0].kind,'connector');assert.equal(out.rails.length,0);
  assert.equal(out.changedEndpoints,false);
});
