import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {digest} from './facts.mjs';
import {boardDigest,canonical} from './board-snapshot.mjs';

const run=promisify(execFile);
const fail=code=>{throw Object.assign(Error(code),{code,status:'unsupported'});};
export const engineVersion='v1.26.1';
const macArm64='819a7460c254f261dbb041584735ef98e379475374ba2a08e7221aa23361f973';

// This subset only exports native, empty copper inventories. The solver
// rounds lengths to 0.001 mil for its own identity. Keep the full local hash.
export function semanticHash(board){
  const round=v=>{
    if(typeof v==='number')return Math.sign(v)*Math.round(Math.abs(v)*1000)/1000;
    if(Array.isArray(v))return v.map(round);
    if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,round(x)]));
    return v;
  };
  const {semanticSha256,...fields}=board;
  const text=JSON.stringify(canonical(round(fields))).replace(/[<>&\u2028\u2029]/g,
    c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  return digest(text);
}

export function toSolverBoard(snapshot) {
  const {fingerprint,...fields}=snapshot;
  if(fingerprint!==boardDigest(fields))fail('STALE_LOCAL_BOARD');
  if(snapshot.layerCount!==2)fail('UNSUPPORTED_STACK');
  if(!snapshot.projectedRules||!snapshot.outline||snapshot.issues.length)fail('BOARD_INPUT_INCOMPLETE');
  const copper={availability:{},arcsAvailable:true};
  for(const key of ['lines','arcs','vias','pours','poured','regions','fills']){
    if(snapshot.copper[key]?.length!==0)fail('COPPER_NOT_PROVEN_EMPTY');
    copper[key]=[];
    copper.availability[key==='lines'?'routing':key]='available';
  }
  const components=snapshot.components.map(c=>{
    if(!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(c.ref))fail('AMBIGUOUS_SOLVER_DESIGNATOR');
    const pads=c.terminals.map(p=>({
      primitiveId:p.padId,padNumber:p.number,net:p.net,layer:p.layer,x:p.x,y:p.y,
      width:p.shape[1],height:p.shape[2],rotation:p.rotation,shape:p.shape,
      ...(p.hole?{hole:p.hole,metallization:p.plated}:{})
    }));
    return {primitiveId:c.instanceId,uniqueId:c.key,designator:c.ref,layer:c.layer,
      x:c.x,y:c.y,rotation:c.rotation,...(c.locked?{locked:true}:{}),bbox:c.bbox,pads};
  });
  const board={components,outline:snapshot.outline,copperLayers:2,copper,
    rules:{...snapshot.projectedRules,powerWidthMil:0},routedLines:0};
  return {...board,semanticSha256:semanticHash(board)};
}

export async function simulatePlacement(snapshot,spread,executable=process.env.JLCEDA_PLACEMENT_ENGINE,signal){
  return runEngine(snapshot,null,executable,spread,false,undefined,signal);
}
export async function solveOffline(snapshot,request,executable=process.env.JLCEDA_PLACEMENT_ENGINE){
  return runEngine(snapshot,request,executable);
}
export async function solveAndCheck(snapshot,request,executable=process.env.JLCEDA_PLACEMENT_ENGINE,signal){
  return runEngine(snapshot,request,executable,undefined,true,undefined,signal);
}
export async function checkOfflineCandidate(snapshot,request,candidate,executable=process.env.JLCEDA_PLACEMENT_ENGINE,signal){
  return runEngine(snapshot,request,executable,undefined,true,candidate,signal);
}
export async function requirePlacementEngine(executable){
  if(!executable||!path.isAbsolute(executable))fail('EXPLICIT_ENGINE_PATH_REQUIRED');
  if(process.platform!=='darwin'||process.arch!=='arm64'||digest(await readFile(executable))!==macArm64)
    fail('UNVERIFIED_PLACEMENT_ENGINE');
}

async function runEngine(snapshot,request,executable,spread,verify=false,alternative,signal){
  signal?.throwIfAborted();
  const board=toSolverBoard(snapshot);
  await requirePlacementEngine(executable);
  const cwd=await mkdtemp(path.join(os.tmpdir(),'jlc-solve-'));
  const options={cwd,timeout:45000,maxBuffer:1024*1024,signal};
  try{
    if((await run(executable,['--version'],options)).stdout.trim()!=='easyeda-agent '+engineVersion)fail('ENGINE_VERSION_MISMATCH');
    await writeFile(path.join(cwd,'board.json'),JSON.stringify(board));
    if(request===null){
      await run(executable,['pcb','layout','simulate','--board','board.json',...(spread?['--spread']:[]),'--out','sim.json'],options);
      const sim=JSON.parse(await readFile(path.join(cwd,'sim.json'),'utf8'));
      if(sim.schema!=='easyeda.pcb.layout-sim/v1'||sim.boardSemanticSha256!==board.semanticSha256)fail('UNBOUND_SIMULATION');
      return sim;
    }
    await writeFile(path.join(cwd,'request.json'),JSON.stringify(request));
    if(alternative){
      await writeFile(path.join(cwd,'local-candidate.json'),JSON.stringify(alternative));
      const args=['pcb','layout','check','--board','board.json','--from','request.json',
        '--candidate','local-candidate.json','--out','local-check.json'];
      try{await run(executable,args,options);}
      catch(e){fail(e.killed?'SOLVER_TIMEOUT':'INDEPENDENT_CHECK_FAILED');}
      const check=JSON.parse(await readFile(path.join(cwd,'local-check.json'),'utf8'));
      if(check.status!=='pass'||check.boardSemanticHash!==board.semanticSha256||
         check.requestHash!==alternative.requestHash||check.candidateId!==alternative.id)
        fail('INDEPENDENT_CHECK_FAILED');
      return check;
    }
    const args=['pcb','layout','solve','--board','board.json','--from','request.json','--out','report.json'];
    let error;
    try{await run(executable,args,options);}catch(e){error=e;}
    if(error?.killed)fail('SOLVER_TIMEOUT');
    let report;
    try{report=JSON.parse(await readFile(path.join(cwd,'report.json'),'utf8'));}
    catch{throw error??Error('SOLVER_REPORT_MISSING');}
    if(report.schemaVersion!==1||report.status==='pass'&&(!report.candidates?.length||error||
      report.candidates.some(c=>c.baseSemanticHash!==board.semanticSha256||c.requestHash!==report.requestHash)||
      !report.layout?.candidates?.length||report.layout.candidates.some(c=>c.board?.semanticHash!==board.semanticSha256)))
      fail('UNBOUND_SOLVE_REPORT');
    const checks=[];
    if(verify&&report.status==='pass'){
      for(const [i,c] of report.candidates.entries()){
        const file='check-'+i+'.json';
        await run(executable,['pcb','layout','check','--board','board.json','--from','request.json',
          '--candidate','report.json','--candidate-id',c.id,'--out',file],options);
        const check=JSON.parse(await readFile(path.join(cwd,file),'utf8'));
        if(check.status!=='pass'||check.boardSemanticHash!==board.semanticSha256||
          check.requestHash!==report.requestHash||check.candidateId!==c.id)fail('INDEPENDENT_CHECK_FAILED');
        checks.push(check);
      }
    }
    return {report,checks,exitCode:error?.code??0,localFingerprint:snapshot.fingerprint,semanticSha256:board.semanticSha256,
      engineVersion,writable:false};
  }finally{await rm(cwd,{recursive:true,force:true});}
}

// A bounded input qualification, with every part held in place. It checks
// both directions of one unambiguous supply pair, never an entire board.
export async function probeSolver(snapshot){
  const pairs=snapshot.roles.links.filter(x=>x.intent==='decouplingCandidate');
  if(pairs.length!==1)fail('SINGLE_SUPPLY_PAIR_REQUIRED');
  const pair=pairs[0];
  function endpoint(id){
    const c=snapshot.components.find(c=>c.terminals.some(p=>p.padId===id));
    const pin=c?.terminals.find(p=>p.padId===id);
    if(!pin?.net)fail('SUPPLY_ENDPOINT_UNKNOWN');
    return {label:c.ref+'.'+pin.number,net:pin.net};
  }
  function demand(id,a,b){
    const from=endpoint(a), to=endpoint(b);
    if(from.net!==to.net)fail('SUPPLY_ENDPOINT_NET_MISMATCH');
    return {id,net:from.net,from:from.label,to:to.label,width:snapshot.projectedRules?.trackWidthMil,layers:[1,2],maxVias:2};
  }
  const demands=[demand('supply',pair.chipSupply,pair.supplyPad),demand('return',pair.returnPad,pair.chipReturn)];
  const request={schemaVersion:1,units:'mil',layout:{groups:[],fixedRefs:snapshot.components.map(c=>c.ref),
    minGap:0,maxStates:10,maxCandidates:1},routing:{demands,step:5,maxDetour:250,maxStates:100000},
    maxStates:230000,maxCandidates:1};
  const {report,engineVersion,localFingerprint,semanticSha256,exitCode}=await solveOffline(snapshot,request);
  const result=report.candidates?.[0];
  if(report.status==='pass'&&!demands.every(d=>result.routes?.some(r=>r.demandId===d.id&&r.routes?.length&&
      r.routes.every(p=>p.net===d.net))))fail('SOLVER_PAIR_COVERAGE_MISSING');
  return {status:report.status,engineVersion,exitCode,localFingerprint,semanticSha256,request,
    states:report.states,searchComplete:report.searchComplete,metrics:result?.metrics,routes:result?.routes,
    writable:false,scope:'one fixed supply/return pair only'};
}
