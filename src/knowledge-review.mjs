// Optional post-design audit. Never pass a writable editor adapter to this module.
import path from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {realpath,mkdir,readFile,writeFile,lstat} from 'node:fs/promises';
import {need,read,optional,checkFiles,store,same,shaFile} from './confirmation-record.mjs';
import {readComparison,readBaseline} from './return-cycle.mjs';
import {reviewAccepted} from './board-review.mjs';
import {busProfile} from './bus-paths.mjs';
import {knowledgeReport} from './knowledge-report.mjs';
import {unzipSync} from 'fflate';
import {digest} from './facts.mjs';
import {VERSION} from './version.mjs';

const kitHash='d1bb44706160f7e2d3b8229c394cf1b9bba6ab7f5628644be8e66bc8b59df29a';
const script=fileURLToPath(new URL('../scripts/k6-review.py',import.meta.url));
const flags={nativeMutationRequested:false,automaticAdoption:false,manufacturingReady:false,approved:false};
const blocked=code=>Object.assign(Error(code),{code});
const args=['run','--no-config','--offline','--no-project','--python','3.12',
  ...['gerbonara==1.6.3','shapely==2.2.0','numpy==2.5.5','scipy==1.18.1'].flatMap(x=>['--with',x]),
  'python','-I','-B',script];

function independent(input){
  return new Promise((resolve,reject)=>{
    const child=execFile('uv',args,{timeout:180000,maxBuffer:16*1024*1024,windowsHide:true},(error,out,stderr)=>{
      if(error)return reject(blocked(error.code==='ENOENT'||/offline mode|No interpreter|No solution/i.test(stderr)
        ?'K6_RUNTIME':'K6_UNVERIFIED'));
      try{resolve(JSON.parse(out));}catch{reject(blocked('K6_UNVERIFIED'));}
    });
    child.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(blocked('K6_UNVERIFIED'));});
    child.stdin.end(JSON.stringify(input));
  });
}

export async function reportDirectory(file,roots){
  const parent=await realpath(path.dirname(file)).catch(()=>null);
  need(parent&&path.normalize(file)===file&&parent===path.dirname(file)&&
    !roots.some(r=>file===r||file.startsWith(r+path.sep)),'K6_OUTPUT');
  const exists=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw blocked('K6_OUTPUT');});
  need(!exists,'K6_OUTPUT');
  return file;
}

async function inputs(root,log){
  const current=await readComparison(root,log);
  const rows=[[root,current]];
  if(current.original){
    const p=await realpath(current.original);
    need(p===current.original&&p!==root,'K6_UNVERIFIED');
    rows.unshift([p,await readBaseline(p,log)]);
  }
  const specs=[],native=[];
  for(const [dir,v] of rows){
    const review=await reviewAccepted(dir,v);
    const {identity,binding,checks,drills,connectors,pending,digest}=review;
    specs.push({root:dir,binding,bypass:busProfile(v.plan).sections.bypass});
    native.push({digest,identity,binding,checks,drills,connectors,pending});
  }
  const {receipt}=current;
  if(receipt){
    const [a,b]=native;
    need(a.binding.verification===receipt.original&&b.binding.verification===receipt.candidate&&
      a.binding.source===b.binding.source&&a.binding.design===b.binding.design&&
      ['netlist','materials','outline','rules'].every(k=>a.identity[k]===b.identity[k])&&
      a.binding.board!==b.binding.board&&a.binding.films.reopened!==b.binding.films.reopened,'K6_UNVERIFIED');
  }
  const {selected,sha256,target,reasons}=receipt??{selected:'single',sha256:native[0].binding.board};
  return {rows,specs,native:{selected,sha256,target,reasons,boards:native,
    recordedVersion:current.prior?.version??current.paired?.version,recalculated:current.currentVote??undefined}};
}

async function unchanged([dir,{source,before,plan}]){
  await checkFiles(before.proof);
  need(await shaFile(before.board)===before.sha256&&await shaFile(source.path)===source.sha256&&
    await shaFile(source.journal)===source.checkpoint&&same(plan,await read(path.join(dir,'plan.json')))&&
    same(source,await read(path.join(dir,'source.json')))&&same(before,await read(path.join(dir,'verification.json'))),
    'K6_UNVERIFIED');
}

// Read only the expected data from the exact pinned bytes. Never trust a
// worker's own counts to decide whether it returned a complete report.
async function reviewContract(kit,mode){
  const info=await lstat(kit).catch(()=>null);
  need(info?.isFile()&&info.size<40*1024**2,'K5_KIT_REQUIRED');
  const bytes=await readFile(kit);
  need(digest(bytes)===kitHash,'K5_KIT_CHANGED');
  const names=['references','rules'];
  if(mode==='replay')names.push('development','trials');
  const files=unzipSync(bytes,{filter:entry=>names.some(name=>entry.name.endsWith('/data/k45/'+name+'.json'))});
  const data=name=>{
    const matches=Object.keys(files).filter(k=>k.endsWith('/'+name+'.json'));
    need(matches.length===1,'K6_UNVERIFIED');
    return JSON.parse(Buffer.from(files[matches[0]]).toString('utf8'));
  };
  const rules=data('rules').map(({evidence,...rule})=>rule);
  const loops=data('references').length;
  const contract={rules,loops};
  if(mode==='replay'){
    const measurements=rules.reduce((sum,rule)=>sum+Object.values(rule.stats).reduce((a,b)=>a+b,0),0);
    contract.records=data('trials');
    // The pinned adapter selects three independent neighbors for each loop.
    contract.regression={boards:data('development').length,rules:rules.length,loops,neighbors:3*loops,measurements};
  }
  return contract;
}

export function validateReply(result,mode,specs,expected){
  need(result?.engine==='k5.1'&&result.kit===kitHash&&result.approved===false&&
    result.automaticAdoption===false&&result.manufacturingReady===false&&result.bank?.size===expected.loops&&
    Array.isArray(result.rules)&&same(result.rules,expected.rules)&&
    new Set(result.rules.map(r=>r.id)).size===expected.rules.length,'K6_UNVERIFIED');
  const valid=x=>x?.approved===false&&['reject','keep','prefer','abstain','review'].includes(x.decision);
  if(mode==='replay'){
    need(result.regression&&same(result.regression,expected.regression)&&
      Array.isArray(result.records)&&same(result.records,expected.records)&&
      new Set(result.records.map(x=>x.id)).size===expected.records.length&&
      result.records.every(r=>valid(r.comparison)),'K6_UNVERIFIED');
    return;
  }
  need(valid(result.comparison)&&result.boards?.length===specs.length&&result.boards.every((b,i)=>
    b.approved===false&&same(b.binding,specs[i].binding)&&b.source===b.binding.board&&
    b.cam===b.binding.films.reopened&&b.witness.digest===b.source&&b.witness.cam===b.cam&&
    b.findings.every(f=>result.rules.some(r=>r.id===f.rule))&&
    b.loops.every(t=>t.neighbors.every(n=>n.approved===false&&result.references[n.case]?.id===n.case))),
    'K6_UNVERIFIED');
}

export async function measureKnowledge(q,log){
  const {knowledgeKit:kit,action:mode}=q;
  const expected=await reviewContract(kit,mode);
  const data=mode==='review'?await inputs(await realpath(q.designDirectory),log):{rows:[],specs:[],native:null};
  const {rows,specs,native}=data;
  const roots=rows.flatMap(([dir,v])=>[dir,path.dirname(path.dirname(v.source.path))]);
  if(q.outputDirectory)await reportDirectory(q.outputDirectory,roots);
  const result=await independent({kit,mode,boards:specs});
  validateReply(result,mode,specs,expected);
  for(const row of rows)await unchanged(row);
  if(rows.length){
    const [dir,v]=rows.at(-1);
    need(same(v.prior??null,await optional(path.join(dir,'feedback-input.json'))??null)&&
      (v.paired?v.paired.seal===(await read(path.join(path.dirname(dir),'decision.json'))).seal:
        same(v.receipt??null,await optional(path.join(dir,'feedback.json'))??null)),'K6_UNVERIFIED');
    if(rows.length===2&&native.boards[0].identity.ports!==native.boards[1].identity.ports)
      need(result.comparison.decision==='reject','K6_UNVERIFIED');
  }
  const value={schema:'diy.independent-review/v1',version:VERSION,mode,native,...result,...flags};
  return {value,rows,roots};
}

export async function reviewDesign(q,log){
  const {value,roots}=await measureKnowledge(q,log),{native,mode}=value,result=value;
  const dest=q.outputDirectory;
  const html=knowledgeReport(value);
  await reportDirectory(dest,roots);
  await mkdir(dest,{mode:0o700});
  const file=await store(dest,'review',value),report=path.join(dest,'review.html');
  await writeFile(report,html,{flag:'wx',mode:0o600});
  return {version:VERSION,status:'reviewed',mode,file,report,sha256:await shaFile(file),nativeChoice:native?.selected,
    independentDecision:result.comparison?.decision,boards:result.boards?.length,comparisons:result.records?.length,
    rules:result.rules.length,references:result.bank.size,...flags};
}
