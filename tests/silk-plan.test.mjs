import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSilkBinding} from '../src/silk-plan.mjs';
import {incrementalSchemas} from '../src/incremental.mjs';
import {manufacturingSchemas} from '../src/manufacturing.mjs';
import {digest} from '../src/facts.mjs';
test('a silk proposal binds the original file, design and exact translations, never copper',()=>{
 const sha=digest('source'),design=digest('layout');
 const changes={labels:[{ref:'Q8',heightMm:1.143,at:[8,2]}],
   silkBinding:{sourceSha256:sha,designSha256:design,labelsSha256:digest(JSON.stringify([['Q8',1.143,8,2]]))}};
 const params=incrementalSchemas.jlc_eda_incremental_pcb.parse({
   requestId:'plan',sourcePath:'/input',outputDirectory:'/out',phase:'plan',changes
 });
 assert.equal(checkSilkBinding(params.changes,sha,design),true);
 assert.equal(checkSilkBinding(params.changes,sha,digest('changed')),false);
 assert.equal(checkSilkBinding(params.changes,digest('changed'),design),false);
 for(const mutate of [c=>c.labels[0].at[1]+=1,c=>c.labels[0].heightMm=.5,
   c=>c.labels[0].ref='Q1',c=>c.labels.push(c.labels[0]),c=>c.addLines.push({}),c=>c.labels=[]]){
   const copy=structuredClone(params.changes);mutate(copy);
   assert.equal(checkSilkBinding(copy,sha,design),false);
 }
 assert.ok(checkSilkBinding({labels:[{ref:'A'}]},sha,design));
});
test('top label search keeps user limits bounded',()=>{
 const schema=manufacturingSchemas.jlc_eda_export_manufacturing;
 const base={requestId:'test',sourcePath:'/source',outputDirectory:'/out',phase:'plan_silk'};
 assert.ok(schema.safeParse({...base,silk:{locked:['J1'],gap:.2,radius:3}}).success);
 for(const silk of [{gap:.12},{radius:12},{locked:[1]},{allowOverlap:true}]){
   assert.equal(schema.safeParse({...base,silk}).success,false);
 }
});

test('an old synchronized board without a matching checkpoint cannot create or open a copy',async()=>{
 const {pcbWorkflow}=await import('../src/pcb.mjs');
 const {mkdtemp,writeFile,rm,access}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const root=await mkdtemp(join(tmpdir(),'missing-checkpoint-'));
 try{
  const sourcePath=join(root,'board.eprj2'),outputDirectory=join(root,'blocked');
  await writeFile(sourcePath,'synthetic input');
  for(const sourceCheckpointPath of [undefined,join(root,'missing')]){
   await assert.rejects(pcbWorkflow.jlc_eda_derive_work_project.call({},{
    sourcePath,outputDirectory,sourceCheckpointPath,sourcePcbState:'synchronized_unrouted',phase:'open'
   }),e=>e.status==='needs_input'&&e.code.startsWith('DERIVE_SYNC_CHECKPOINT_'));
   await assert.rejects(access(outputDirectory),{code:'ENOENT'});
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
