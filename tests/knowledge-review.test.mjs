import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,realpath,symlink,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {designBoard,designInput,designError} from '../src/design-board.mjs';
import {coverage,knowledgeReport} from '../src/knowledge-report.mjs';
import {reportDirectory,validateReply} from '../src/knowledge-review.mjs';

const base={action:'review',knowledgeKit:'/local/k5.zip',designDirectory:'/local/board',outputDirectory:'/local/new'};
const replay={action:'replay',knowledgeKit:base.knowledgeKit,outputDirectory:base.outputDirectory};
const kit='d1bb44706160f7e2d3b8229c394cf1b9bba6ab7f5628644be8e66bc8b59df29a';
const no={approved:false,manufacturingReady:false,automaticAdoption:false};
const comparison={decision:'review',why:['tradeoff'],approved:false};
// Tiny synthetic inventory. The real archive never enters the public suite.
const result={kit,engine:'k5.1',...no,bank:{size:4},
  rules:[{id:'r0'},{id:'r1'},{id:'r2'}],regression:{boards:2,rules:3,loops:4,neighbors:12,measurements:9},
  records:[{id:'p0',comparison},{id:'p1',comparison}]};
const expected=structuredClone({rules:result.rules,loops:result.bank.size,
  records:result.records,regression:result.regression});

test('independent audit is explicit and cannot carry decisions, thresholds or a write instruction',()=>{
 for(const q of [base,replay]){
   assert.deepEqual(designInput.parse(q),q);
   for(const extra of [{apply:true},{selected:'candidate'},{weights:[]},{approved:false},{adapter:'other'},{group:'B'}])
     assert(!designInput.safeParse({...q,...extra}).success);
 }
 assert(!designInput.safeParse({...base,knowledgeKit:'relative'}).success);
 assert(!designInput.safeParse({...base,action:'refine'}).success);
 assert(!designInput.safeParse({...replay,designDirectory:'/local/x'}).success);
});

test('a missing or modified kit cannot trigger any editor action or create a report',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'review-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const knowledgeKit=path.join(dir,'K5.zip');
 const adapter=new Proxy({},{get(){throw Error('must not open an editor');}});
 const q={...base,knowledgeKit,outputDirectory:path.join(dir,'review')};
 await assert.rejects(designBoard(q,adapter),{code:'K5_KIT_REQUIRED'});
 await writeFile(knowledgeKit,'arbitrary bytes');
 await assert.rejects(designBoard(q,adapter),{code:'K5_KIT_CHANGED'});
 assert.deepEqual(await readdir(dir),['K5.zip']);
 assert.equal(designError({code:'K5_KIT_CHANGED'}).independentDecision,'abstain');
});

test('refuse existing paths and aliases into any of the closed originals',async t=>{
 const dir=await realpath(await mkdtemp(path.join(tmpdir(),'k6-output-')));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const old=path.join(dir,'original'),link=path.join(dir,'alias');
 await mkdir(old);
 await symlink(old,link,'dir');
 for(const dest of [old,path.join(old,'new'),path.join(link,'new'),link,dir])
   await assert.rejects(reportDirectory(dest,[old]),{code:'K6_OUTPUT'});
 await reportDirectory(path.join(dir,'new'),[old]);
 assert.deepEqual(await readdir(old),[]);
});

test('reject approval, wrong archive, partial replay, duplicate cases and detached board witnesses',()=>{
 validateReply(result,'replay',[],expected);
 for(const change of [{kit:'untrusted'},{approved:true},{automaticAdoption:true},{manufacturingReady:true},
   {rules:result.rules.slice(1)},{bank:{size:3}},{regression:{...result.regression,neighbors:11}},
   {rules:[{id:'other'},...result.rules.slice(1)]}, {records:[result.records[0],result.records[0]]},
   {records:[result.records[0],{id:'other',comparison}]}])
   assert.throws(()=>validateReply({...result,...change},'replay',[],expected),{code:'K6_UNVERIFIED'});
 const binding={board:'a',films:{reopened:'b'}};
 const board={approved:false,binding,source:'a',cam:'b',witness:{digest:'a',cam:'b'},findings:[],loops:[]};
 const check=changes=>validateReply({...result,comparison,boards:[{...board,...changes}]},'review',[{binding}],expected);
 check({});
 for(const c of [{source:'c'},{approved:true},{cam:'original'},{witness:{digest:'b',cam:'b'}},{findings:[{rule:'other'}]}])
   assert.throws(()=>check(c),{code:'K6_UNVERIFIED'});
});

test('coverage separates absent objects, a null observation, zero and a triggered condition',()=>{
 const rows=coverage(result.rules,{findings:[{rule:'r0',status:'observed',value:0},{rule:'r1',status:'unknown',value:null},
   {rule:'r0',status:'review',value:7}]});
 assert.equal(rows.length,result.rules.length);assert.equal(rows[0].example.value,7);
 assert.equal(rows[0].observed,1);assert.equal(rows[1].unknown,1);
 assert.equal(rows[2].total,0);assert.equal(rows[2].observed,0);
});

test('historical choice, current native replay and independent advice remain separately labeled and escaped',()=>{
 const witness={anchors:[],traces:[],tracks:[],poses:{},scalars:{shadow:.75},nc:{},reference:83.4};
 const board={witness,findings:[],trials:{items:[]},gate:'manual',actions:[],loops:[],reasons:[],
  source:'abc',cam:'def',summary:{},drc:{count:0},unresolvedWindows:['<img src=x>']};
 const html=knowledgeReport({...result,mode:'review',native:{selected:'candidate',sha256:'abc',recordedVersion:'v1',
   recalculated:{selected:'original',reasons:['debug']}},comparison,boards:[board,board]});
 for(const text of ['原工具 · 选择候选','按当前规则复算 · 保留原版','独立评价 · 建议复核','&lt;img src=x&gt;','75%','83.4%'])
   assert.ok(html.includes(text),text);
 assert(!html.includes('<img src=x>'));
});
