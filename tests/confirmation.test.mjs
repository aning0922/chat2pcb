import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {acceptDecision,readCase,readStatus,sealCase,evidenceSet,overview} from '../src/confirmation-record.mjs';
import {checkAssemblyHeight,edgeOptions,fitOptions,repairRisks,inferEdits,previewLimits} from '../src/confirmation-options.mjs';
import {selectedFit} from '../src/fit-board.mjs';
import {confirmBoard} from '../src/confirm-board.mjs';
import {reviewPage} from '../src/confirmation-page.mjs';
import {serveCase} from '../src/confirmation-server.mjs';

async function fixture(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'decision-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const f=path.join(dir,'data.json');
  await writeFile(f,'{"v":1}');
  const pins=evidenceSet();await pins.pin(f);
  const c=await sealCase(dir,{status:'needs_confirmation',mode:'rehearsal',kind:'edge',boardName:'B & C',
    title:'<script>not markup</script>',remaining:['manual'],options:[{id:'scoped',title:'one',description:'scope'}],
    risks:[{id:'arc',text:'a'},{id:'circle',text:'b'}],facts:[],details:[]},pins);
  const q={action:'decide',caseDirectory:dir,reviewId:c.reviewId,choice:'scoped',actor:'rehearsal',
    acknowledged:['arc','circle'],note:'fixture'};
  return {dir,f,c,q};
}

test('nothing can resume on the wrong board, an omitted risk or an invented option',async t=>{
  const {q,dir}=await fixture(t);
  let writes=0;
  for(const change of [{reviewId:'0'.repeat(64)},{acknowledged:['arc']},{acknowledged:['arc','arc']},
    {choice:'not-offered'},{note:'  '},{actor:'user'},{extra:true}])
    await assert.rejects(acceptDecision({...q,...change},async()=>writes++));
  assert.equal(writes,0);
  await assert.rejects(access(path.join(dir,'decision.json')));
  await assert.rejects(confirmBoard(q,{headlessOnly:false}),/HEADLESS_ONLY/);
});

test('decline is terminal, deferral can be changed and neither calls the executor',async t=>{
  const {q,dir}=await fixture(t);
  const decide=choice=>acceptDecision({...q,choice,acknowledged:[]},()=>assert.fail('unexpected write'));
  assert.equal((await decide('defer')).status,'deferred');
  assert.equal((await decide('defer')).status,'deferred');
  assert.equal((await decide('decline')).status,'declined');
  assert.equal((await decide('decline')).reused,true);
  await assert.rejects(acceptDecision(q,async()=>{}),/CASE_ALREADY_DECIDED/);
  await assert.rejects(access(path.join(dir,'continuation')));
});

test('same decision is consumed once, audit evidence is checked on status and retry',async t=>{
  const {q,c,dir}=await fixture(t);
  const output=path.join(dir,'continuation','r.json');
  let calls=0;
  const run=async()=>{calls++;await writeFile(output,'{}');return {strictErrors:0,physical:true};};
  const first=await acceptDecision(q,run);
  assert.equal(first.status,'rehearsal_verified');
  assert.equal(first.userConfirmed,false);
  assert.equal(first.manufacturingReady,false);
  assert.equal((await acceptDecision(q,run)).reused,true);
  assert.equal((await readStatus(c)).reused,true);
  await writeFile(output,'{"changed":true}');
  await assert.rejects(acceptDecision(q,run),/CASE_EVIDENCE_CHANGED/);
  assert.equal(calls,1);
});

test('concurrent requests cannot dispatch the same work twice',async t=>{
  const {q}=await fixture(t);
  let count=0;
  const calls=await Promise.allSettled(Array.from({length:6},()=>acceptDecision(q,async()=>{
    count++;await new Promise(r=>setTimeout(r,25));return {strictErrors:0};
  })));
  assert.equal(count,1);
  assert.ok(calls.some(v=>v.value?.status==='rehearsal_verified'));
  assert.equal((await acceptDecision(q,()=>assert.fail())).reused,true);
});

test('unknown writes stay unverified and are never repeated',async t=>{
  const {q}=await fixture(t);
  const a=await acceptDecision(q,async()=>{throw Object.assign(Error(),{code:'SAVE_UNCONFIRMED'});});
  assert.equal(a.status,'review_failed');
  assert.equal((await acceptDecision(q,()=>assert.fail())).code,'SAVE_UNCONFIRMED');
});

test('changed or removed source, modified case and mismatched disk identity stop the decision',async t=>{
  const {q,f,dir}=await fixture(t);
  const run=()=>acceptDecision(q,()=>assert.fail());
  await writeFile(f,'changed');
  await assert.rejects(run(),/CASE_EVIDENCE_CHANGED/);
  await rm(f);
  await assert.rejects(run(),/CASE_EVIDENCE_MISSING/);
  const meta=path.join(dir,'case.json'),doc=JSON.parse(await readFile(meta));
  doc.options[0].id='altered';
  await writeFile(meta,JSON.stringify(doc));
  await assert.rejects(readCase(dir),/CASE_IDENTITY_CHANGED/);
});

test('repair inference fails closed for mixed, wired, ambiguous or unbounded changes',()=>{
  const pair={different:[],onlySchematic:[],onlyPcb:[],refs:[],missing:[],overrides:[],extra:[]};
  assert.deepEqual(inferEdits({...pair,missing:[{ref:'K',net:''}]},[]),{restoreLands:['K']});
  assert.equal(inferEdits({...pair,missing:[{ref:'K',net:'A'}]},[]),undefined);
  assert.equal(inferEdits({...pair,missing:[{ref:'K',net:''}],refs:[{}]},[]),undefined);
  assert.equal(inferEdits({...pair,onlyPcb:[{},{}]},[]),undefined);
  const holes=[{ref:'Z',shortfallMM:.01}];
  assert.equal(inferEdits(pair,holes),undefined);
  assert.deepEqual(inferEdits(pair,holes,.05),{boreTrial:{ref:'Z',maxMM:.05}});
  assert.throws(()=>repairRisks([{kind:'unreviewed'}]),/UNKNOWN_REPAIR/);
});

test('only the exact reviewed pose and branch measurements are eligible',()=>{
  const row={eligible:true,index:9,planDigest:'d',motion:{ref:'R',after:[2,4]},branches:{paths:[{lengthMm:3}]},
    tag:'T',vias:2,lengthMM:9,minGapMM:.5};
  assert.deepEqual(selectedFit([{...row,index:8},row],row),[row]);
  for(const edit of [{index:8},{minGapMM:.1},{lengthMM:1},{planDigest:'changed'},
    {motion:{ref:'R',after:[2,5]}},{branches:{paths:[{lengthMm:4}]}}])
    assert.throws(()=>selectedFit([row],{...row,...edit}),/FIT_SELECTION_CHANGED/);
  const opt=fitOptions({candidates:[{...row,contacts:8,demands:8,moveMM:.0508,
    motion:{ref:'R',before:[0,4],after:[2,4]},branches:{paths:[]}}],shortlist:[9]},[],{blocked:[]},
    {designator:'R',layer:1,rotation:0});
  assert.match(opt.choices[0].title,/0.0508/);
});

test('an arc is preferred as a single-hole control, with the actual values exposed',()=>{
  const r=edgeOptions({scope:[{net:'D',id:'Q',land:'A'},{net:'L',id:'R',land:'B'}],
    screen:{contacts:[{land:'A',net:'D',diameterMM:1.5,endMarginMM:2},
      {land:'B',net:'L',diameterMM:1,arc:{crossingMM:1.05,toTangentMM:.8}}]}},
    [{column:'TH Pad',previous:.28,unit:'mm'},{column:'Board Outline',previous:.3,unit:'mm'}]);
  assert.equal(r.controlId,'R');
  assert.match(r.risks.find(t=>t.id==='arc').text,/0.800/);
  assert.match(r.risks.find(t=>t.id==='spacing').text,/0.28000/);
});

test('local page is escaped, nonconsenting by default and bound to one loopback origin',async t=>{
  const {c,q,dir}=await fixture(t);
  const page=reviewPage(overview(c));
  assert.ok(!page.includes('<script>not markup</script>'));
  assert.ok(!page.match(/<input[^>]*checked/));
  assert.match(page,/id="submit" disabled/);
  const local=await serveCase(dir,{headlessOnly:true});
  t.after(()=>local.close());
  const url=new URL(local.url);
  assert.equal(url.hostname,'127.0.0.1');
  const view=await fetch(url);
  assert.match(view.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal((await fetch(url.origin+'/state')).status,404);
  const body=JSON.stringify({...q,choice:'defer',acknowledged:[]});
  const headers={origin:url.origin,'content-type':'application/json','x-review-id':q.reviewId};
  const post=(h,b)=>fetch(local.url+'decide',{method:'POST',headers:h,body:b});
  assert.equal((await post({...headers,origin:'https://example.invalid'},body)).status,403);
  assert.equal((await post({...headers,'x-review-id':'wrong'},body)).status,403);
  assert.equal((await post(headers,JSON.stringify({...q,caseDirectory:'/elsewhere'}))).status,400);
  assert.equal((await post(headers,body)).status,202);
  for(let i=0;i<20;i++){
    const s=await (await fetch(local.url+'state')).json();
    if(s.status==='deferred')break;
    await new Promise(r=>setTimeout(r,12));
  }
  assert.equal((await readStatus(c)).status,'deferred');
});

test('new inputs infer bounded previews from geometry, never override explicit zero or ambiguous anchors',()=>{
  const input={holes:[{ref:'D',shortfallMM:.026}],hits:[{land:'P.2.4'}],locked:['P.2'],bounds:[-800,0,200,600]};
  const r=previewLimits(input);
  assert.equal(r.maxBoreMM,.0508);
  assert.equal(r.motion.ref,'P.2');
  assert.equal(r.motion.maxMM,3.81);
  assert.deepEqual(previewLimits({...input,motion:false,maxBoreMM:0}),{motion:false,maxBoreMM:0,notes:[]});
  assert.equal(previewLimits({...input,hits:[...input.hits,{land:'J.1'}]}).motion,undefined);
  assert.equal(previewLimits({...input,holes:[{shortfallMM:2}]}).maxBoreMM,undefined);
});

async function ranked(t){
  const {dir,q}=await fixture(t);
  const dest=path.join(dir,'positions');
  await (await import('node:fs/promises')).mkdir(dest);
  const candidates=[13,7,4,8,2].map((index,i)=>({index,eligible:true,contacts:5,demands:5,missingContours:[],issues:[],
    moveMM:i===2?.4:.5,motion:{maxMM:.6,requiredMM:.18},minGapMM:i===1?.3:.55,
    lengthMM:i===0?10:i===3?12:11,vias:i===0?3:1}));
  const c=await sealCase(dest,{status:'needs_confirmation',mode:'user',kind:'fit',boardName:'m',
    title:'select',remaining:[],options:candidates.map(row=>({index:row.index,id:'position-'+row.index,title:String(row.index)})),
    context:{finalists:candidates},risks:[{id:'arc'},{id:'circle'}],facts:[],details:[]},evidenceSet());
  const request={...q,caseDirectory:dest,reviewId:c.reviewId,choice:'recommended',actor:'delegated'};
  return {c,request};
}
test('delegation ranks only displayed choices, records its trade-off and never becomes personal approval',async t=>{
  const {c,request}=await ranked(t);
  const before=overview(c);
  assert.equal(before.recommendation.id,'position-4');
  assert.match(before.recommendation.reason,/1.000 mm/);
  assert.match(reviewPage(before),/交给工具选/);
  for(const diff of [{actor:'user'},{choice:'position-4'},{acknowledged:[]},{note:''}])
    await assert.rejects(acceptDecision({...request,...diff},()=>assert.fail()));
  const receipt=await acceptDecision(request,async(_,q)=>{
    assert.equal(q.choice,'position-4');
    return {strictErrors:0};
  });
  assert.equal(receipt.userConfirmed,false);
  assert.equal(receipt.resolvedChoice,'position-4');
  assert.equal(receipt.decidedBy,'tool');
  assert.equal(receipt.status,'design_verified');
  assert.equal((await readStatus(c)).reused,true);
  assert.equal((await acceptDecision(request,()=>assert.fail())).reused,true);
});
test('no implicit recommendations for process exceptions or incomplete mechanical evidence',async t=>{
  const {q}=await fixture(t);
  await assert.rejects(acceptDecision({...q,choice:'recommended'},()=>assert.fail()),/CASE_OPTION_UNKNOWN/);
  const {c}=await ranked(t);
  for(const change of [{eligible:false},{contacts:4},{minGapMM:.1},{moveMM:.7},{missingContours:['x']},{issues:['blocked']},{index:50}]){
    const alt=structuredClone(c);
    Object.assign(alt.context.finalists[2],change);
    assert.equal(overview(alt).recommendation,undefined);
  }
  assert.equal(overview({...c,options:c.options.slice(1)}).recommendation,undefined);
});

test('height screen combines opposite faces and checks identity, not the sum of parts on a face',()=>{
  const a={ref:'J2',part:'Alpha',supplierId:'C51',heightMM:5};
  const b={ref:'R5',part:'Beta',supplierId:'C52',heightMM:2};
  const c={ref:'J1',part:'Gamma',supplierId:'C53',heightMM:6.4};
  const doc={components:[a,b,c].map((p,i)=>({...p,designator:p.ref,manufacturerPart:p.part,layer:i===2?2:1}))};
  const q={boardMM:1.6,limitMM:12,parts:[a,b,c]};
  const res=checkAssemblyHeight(q,doc);
  assert.equal(res.requiredMM,13);assert.equal(res.spareMM,-1);
  assert.equal(checkAssemblyHeight({...q,limitMM:13},doc).spareMM,0);
  assert.equal(checkAssemblyHeight({...q,parts:[b,a]},doc).requiredMM,6.6);
  for(const parts of [[a,a],[{...c,part:'other'}],[{...a,ref:'T'}],[{...a,supplierId:'other'}]])
    assert.ok(checkAssemblyHeight({...q,parts},doc).error);
  assert.ok(checkAssemblyHeight(q,{components:[...doc.components,doc.components[0]]}).error);
});
test('unset or invalid dimensions cannot assert a mechanical fit',async()=>{
  const base={action:'start',runRequest:'/nonexistent',outputDirectory:'/none'};
  const one={ref:'J2',part:'top',supplierId:'C2',heightMM:3.2};
  for(const spec of [{limitMM:0},{boardMM:-1},{parts:[]},{parts:[{...one,heightMM:0}]}])
    await assert.rejects(confirmBoard({...base,assemblyHeight:{boardMM:1,limitMM:12,parts:[one],...spec}},{}),
      e=>!!e.issues?.some(t=>t.path[0]==='assemblyHeight'));
});
