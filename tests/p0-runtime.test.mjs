import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {editorEnvironment, JlcEdaAdapter, VERSION} from '../src/adapter.mjs';
import {action, load} from '../src/workflow.mjs';
import {withWorkLock} from '../src/work-lock.mjs';
import {fingerprint} from '../src/drawing.mjs';

const launcher = fileURLToPath(new URL('../jlc-eda',import.meta.url));
const lockModule = new URL('../src/work-lock.mjs',import.meta.url).href;
async function sandbox(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(),'临时 PCB ')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config = path.join(dir,'三端 配置');
  const cli = (args,extra={},status=0) => {
    const env = {PATH:path.dirname(process.execPath)+':/usr/bin:/bin',JLC_EDA_CONFIG_DIR:config,...extra};
    const run = spawnSync(launcher,args,{cwd:dir,env,encoding:'utf8',timeout:15000});
    assert.equal(run.status,status,run.stderr || run.stdout);
    return run.stdout ? JSON.parse(run.stdout) : run.stderr;
  };
  return {dir,config,cli};
}

test('isolated host profiles preview, update, invalidate old sessions and preserve edited files', async t=>{
  const {config,cli,dir} = await sandbox(t);
  const hosts = ['codex','claude','dsh'];
  for (const host of hosts) assert.equal(cli(['setup',host]).state,'missing');
  await assert.rejects(access(config),{code:'ENOENT'});
  for (const host of hosts) assert.equal(cli(['setup',host,'--apply']).state,'ready');
  const alias = path.join(dir,'配置别名');
  await symlink(config,alias);
  assert.ok(cli(['status'],{JLC_EDA_CONFIG_DIR:alias}).clients.every(x=>x.state==='ready'));
  const file = path.join(config,'claude.json');
  const {env} = JSON.parse(await readFile(file)).mcpServers.jlc_eda;
  const old = new JlcEdaAdapter({env, executable:'stub',runner:async()=>({value:[]})});
  assert.equal((await old.dispatch('jlc_eda_sessions')).status,'ok');
  const relocated = {JLCEDA_CLI_PATH:path.join(dir,'new cli')};
  assert.equal(cli(['setup','claude'],relocated).state,'stale');
  assert.equal(cli(['setup','claude','--apply'],relocated).state,'ready');
  assert.equal((await old.dispatch('jlc_eda_sessions')).code,'STALE_CLIENT_PROFILE');
  assert.equal(cli(['remove','claude','--apply']).state,'missing');
  assert.deepEqual(cli(['status']).clients.map(x=>x.state),['ready','missing','ready']);
  const edited = (await readFile(path.join(config,'dsh.yaml'),'utf8'))+'\n';
  await writeFile(path.join(config,'dsh.yaml'),edited);
  for (const op of ['setup','remove']) assert.match(cli([op,'dsh','--apply'],{},1),/保留/);
  assert.equal(await readFile(path.join(config,'dsh.yaml'),'utf8'),edited);
});

test('doctor reports missing optional engine independently from missing editor and strips Electron Node mode',async t=>{
  const {cli,dir}=await sandbox(t);
  const r=cli(['doctor'],{JLCEDA_CLI_PATH:path.join(dir,'absent')},1);
  assert.equal(r.runtimeVersion,VERSION);
  assert.equal(r.code,'CLI_NOT_FOUND');
  assert.equal(r.placementEngine.status,'missing');
  const env={ELECTRON_RUN_AS_NODE:'1'};
  const a=new JlcEdaAdapter({env,executable:'stub',runner:async (_file,_args,opts)=>{
    assert.equal(opts.env.ELECTRON_RUN_AS_NODE,undefined);
    return {value:{connected:false}};
  }});
  assert.equal((await a.dispatch('jlc_eda_doctor')).status,'needs_ui');
  assert.equal(env.ELECTRON_RUN_AS_NODE,'1');
});

test('macOS editor IPC is separate from the private host temp directory',async t=>{
  const {dir}=await sandbox(t);
  const env={TMPDIR:dir};
  if(process.platform==='darwin'){
    const normal=spawnSync('/usr/bin/getconf',['DARWIN_USER_TEMP_DIR'],{encoding:'utf8'}).stdout.trim();
    assert.equal((await editorEnvironment(env)).TMPDIR,normal);
  }
  assert.equal((await editorEnvironment({...env,JLCEDA_EDITOR_TMPDIR:dir})).TMPDIR,dir);
  await assert.rejects(editorEnvironment({...env,JLCEDA_EDITOR_TMPDIR:'relative'}),{code:'INVALID_EDITOR_TMPDIR'});
  assert.equal(env.TMPDIR,dir);
});

test('invalid templates reserve nothing, corrected input creates once, unrelated contents survive',async t=>{
  const {dir}=await sandbox(t);
  const outputDirectory=path.join(dir,'工作 副本');
  const blankTemplatePath=path.join(dir,'blank.eprj2');
  const args={outputDirectory,blankTemplatePath,requestId:'first'};
  const a=new JlcEdaAdapter();
  const create=(other={})=>a.dispatch('jlc_eda_create_work_project',{...args,...other});
  assert.equal((await create()).code,'WORK_TEMPLATE_UNAVAILABLE');
  const text=path.join(dir,'bad.txt');
  await writeFile(text,'wrong type');
  assert.equal((await create({blankTemplatePath:text})).code,'WORK_FORMAT_UNSUPPORTED');
  for(const bytes of ['', 'not a local database']){
    await writeFile(blankTemplatePath,bytes);
    assert.equal((await create()).code,'WORK_TEMPLATE_INVALID');
  }
  await assert.rejects(access(outputDirectory),{code:'ENOENT'});
  const bytes=Buffer.alloc(512);
  bytes.write('SQLite format 3\0');
  await writeFile(blankTemplatePath,bytes);
  const existing=path.join(dir,'existing');
  await mkdir(existing);
  await writeFile(path.join(existing,'mine'),'original');
  assert.equal((await create({outputDirectory:existing})).code,'OUTPUT_ALREADY_EXISTS');
  assert.equal(await readFile(path.join(existing,'mine'),'utf8'),'original');
  let opens=0;
  const file=path.join(outputDirectory,'work.eprj2');
  const session={sessionId:'owned',headless:true,path:file,status:'alive',origin:'cli'};
  a.jlc_eda_sessions=async()=>({status:'ok',sessions:opens?[session]:[]});
  a.call=async()=>{opens++;return {value:session};};
  a.invoke=async()=>({status:'ok',anchor:'#prjPath='+encodeURIComponent(file)});
  a.jlc_eda_inspect_project=async()=>({status:'ok',project:{uuid:'project'},documents:[{uuid:'page',itemType:'Schematic Page'}]});
  a.registerWorkSession=async()=>{};
  a.jlc_eda_read_document=async()=>({status:'ok',counts:{components:0,wires:0}});
  assert.equal((await create()).blankVerified,true);
  assert.equal((await create()).reused,true);
  assert.equal(opens,1);
  assert.equal((await create({requestId:'second'})).code,'OUTPUT_ALREADY_EXISTS');
  assert.deepEqual(await readFile(file),bytes);
  assert.deepEqual(await readFile(blankTemplatePath),bytes);
});

function contend(dir,target,operation) {
  const env={TMPDIR:dir};
  const source = 'import {withWorkLock} from '+JSON.stringify(lockModule)+';'+
    'import {writeFile} from "node:fs/promises";'+
    'console.log(JSON.stringify(await withWorkLock('+JSON.stringify(target)+',async()=>{'+operation+'})))';
  const child=spawnSync(process.execPath,['--input-type=module','-e',source],{env,encoding:'utf8',timeout:8000});
  assert.equal(child.status,0,child.stderr);
  return child.stdout && JSON.parse(child.stdout);
}

test('a second process using another TMPDIR and a symlink cannot create or overwrite the same work',async t=>{
  const {dir}=await sandbox(t);
  const alias=path.join(dir,'别名');
  await symlink(dir,alias);
  const work=path.join(dir,'新板'), report=path.join(work,'report');
  await withWorkLock(work,async()=>{
    for(const exists of [false,true]){
      if(exists){await mkdir(work);await writeFile(report,'first');}
      const other=contend(dir,path.join(alias,'新板'),'await writeFile('+JSON.stringify(report)+',"second");return true;');
      assert.equal(other.code,'WORK_OPERATION_IN_PROGRESS');
      assert.equal(other.nativeMutationRequested,false);
    }
  });
  assert.equal(await readFile(report,'utf8'),'first');
  assert.equal(contend(dir,work,'return "released";'),'released');
});

test('a dead PID releases exclusion without replaying a pending write or changing an old journal',async t=>{
  const {dir,cli}=await sandbox(t);
  const input={op:'place'};
  const record={requestId:'old',actions:{place:{state:'pending',retryable:false,hash:fingerprint(input)}}};
  const file=path.join(dir,'work-project.json');
  const original=JSON.stringify(record);
  contend(dir,dir,'await writeFile('+JSON.stringify(file)+','+JSON.stringify(original)+');process.exit(0);');
  assert.equal(cli(['work-status',dir]).actions[0].state,'pending');
  let writes=0;
  await assert.rejects(withWorkLock(dir,async()=>action({invoke:()=>{writes++;}}, {},{dir,r:await load(dir)},'place',input)),
    {code:'ACTION_OUTCOME_UNKNOWN'});
  assert.equal(writes,0);
  assert.equal(await readFile(file,'utf8'),original);
});

test('cancelled queued work cannot invoke a native request',async()=>{
  let calls=0;
  const a=new JlcEdaAdapter({executable:'stub',runner:async()=>{calls++;return {value:[]};}});
  const controller=new AbortController();
  const work=a.dispatch('jlc_eda_sessions',{},controller);
  controller.abort();
  assert.equal((await work).code,'CANCELLED_BEFORE_START');
  assert.equal(calls,0);
  assert.equal((await a.dispatch('jlc_eda_sessions')).status,'ok');
  assert.equal(calls,1);
});
