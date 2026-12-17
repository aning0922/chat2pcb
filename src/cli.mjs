import { JlcEdaAdapter,hashFile } from './adapter.mjs';
import {prepareTransfer} from './native-transfer.mjs';
import { readFile } from 'node:fs/promises';
import {probeSolver} from './board-solve.mjs';
import {serveCase} from './confirmation-server.mjs';
import {confirmBoard} from './confirm-board.mjs';
import {improveReference} from './improve-reference.mjs';
import {designBoard,designError} from './design-board.mjs';
import {reviseBoard} from './revise-board.mjs';
import {pourBoard} from './pour-board.mjs';
import {acceptBoard} from './accept-board.mjs';
import {fitBoard} from './fit-board.mjs';
import {edgeBoard} from './edge-board.mjs';
import {compatibilityBoard} from './compat-board.mjs';
import {rerouteBoard} from './reroute-board.mjs';
import {reviewReroute,compareRoutes} from './bench-reopen.mjs';
import {benchmarkBoard,prepareReroute,cam} from './bench-board.mjs';
import {autoBoard,planConnections} from './auto-board.mjs';
const [command = 'doctor', json = '{}'] = process.argv.slice(2);
if(command==='confirm-board'&&json==='--serve'){
  const a=new JlcEdaAdapter({env:{...process.env,JLC_EDA_HEADLESS_ONLY:'1'}});
  try{
    const session=await serveCase(process.argv[4],a,hashFile);
    process.stdout.write(JSON.stringify({status:'listening',url:session.url,loopbackOnly:true})+'\n');
    await session.done;
  }catch(e){
    process.stderr.write(JSON.stringify({status:'blocked',code:e.code??'CASE_SERVER_ERROR'})+'\n');
    process.exitCode=1;
  }finally{await a.dispose();}
}else if(['benchmark-board','prepare-reroute','review-reroute','compare-routes'].includes(command)){
  try{
    const result=command==='compare-routes'?await compareRoutes(json,cam):command==='review-reroute'?await reviewReroute(json,cam):
      await (command==='prepare-reroute'?prepareReroute:benchmarkBoard)(json);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    if(result.status==='incomplete')process.exitCode=2;
  }catch(e){
    process.stderr.write(JSON.stringify({status:'blocked',code:e.code??'INVALID_BENCH_REQUEST',
      detail:e.detail,fields:e.issues?.map(i=>i.path.join('.')),writable:false,nativeMutationRequested:false})+'\n');
    process.exitCode=1;
  }
}else if(['design-board','auto-board','optimize-batch','reroute-board','compat-board','edge-board','fit-board','confirm-board','accept-board','pour-board','improve-reference','revise-board'].includes(command)){
  const adapter=new JlcEdaAdapter({env:{...process.env,JLC_EDA_HEADLESS_ONLY:'1'}});
  try{
    const input=JSON.parse(await readFile(json,'utf8'));
    const result=command==='design-board'?await designBoard(input,adapter,hashFile,{log:(...s)=>console.error(...s)}):
      command==='revise-board'?await reviseBoard(input,adapter,cam):
      command==='improve-reference'?await improveReference(input,adapter,cam):
      command==='pour-board'?await pourBoard(input,adapter,cam):
      command==='accept-board'?await acceptBoard(input,adapter,cam):
      command==='confirm-board'?await confirmBoard(input,adapter,hashFile):
      command==='fit-board'?await fitBoard(input,adapter,hashFile):
      command==='edge-board'?await edgeBoard(input,adapter,hashFile):
      command==='compat-board'?await compatibilityBoard(input,adapter):
      command==='reroute-board'?await rerouteBoard(input,adapter,hashFile):command==='auto-board'?await autoBoard(input,adapter,hashFile,{log:(...s)=>console.error(...s.filter(Boolean))}):
      await planConnections(input);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    if(result.status==='blocked')process.exitCode=1;
    if(['partial','incomplete','needs_confirmation','needs_input','review_failed','deferred','in_progress_or_interrupted'].includes(result.status))process.exitCode=2;
  }catch(error){
    process.stderr.write(JSON.stringify({status:'blocked',code:error.code??'INVALID_BOARD_REQUEST',detail:error.detail,
      fields:error.issues?.map(i=>i.path.join('.')),...(command==='design-board'?designError(error):{})})+'\n');
    process.exitCode=1;
  }finally{await adapter.dispose();}
}else if(command==='prepare-transfer'){
  try{
    const proposal=await prepareTransfer(json,hashFile);
    process.stdout.write(JSON.stringify(proposal,null,2)+'\n');
  }catch(error){
    process.stderr.write(JSON.stringify({status:'blocked',code:error.code??'INVALID_TRANSFER',
      writable:false,nativeMutationRequested:false})+'\n');
    process.exitCode=1;
  }
}else if(command==='verify-solver'){
  try{
    const result=await probeSolver(JSON.parse(await readFile(json,'utf8')));
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    if(result.status!=='pass')process.exitCode=1;
  }catch(error){
    console.error(JSON.stringify({status:'blocked',code:error.code??'INVALID_SNAPSHOT',writable:false,
      nextAction:'请核对双层无铜快照、去耦归属和 JLCEDA_PLACEMENT_ENGINE 的绝对路径。'}));
    process.exitCode=1;
  }
}else{
const aliases = { doctor: 'jlc_eda_doctor', sessions: 'jlc_eda_sessions',
  open: 'jlc_eda_open_project', inspect: 'jlc_eda_inspect_project', read: 'jlc_eda_read_document',
  search: 'jlc_eda_search_devices', device: 'jlc_eda_read_device', model: 'jlc_eda_read_library_model',
  connectivity: 'jlc_eda_read_connectivity' };
let input;
try { input = JSON.parse(json); }
catch { process.stderr.write('The second argument must be a JSON object.\n'); process.exit(2); }
const adapter=new JlcEdaAdapter();
let result;
try { result=await adapter.dispatch(aliases[command] || command, input); }
finally { const cleanup=await adapter.dispose();if(result&&(cleanup.cleanup.length||cleanup.retained.length))result.processCleanup=cleanup; }
process.stdout.write(JSON.stringify(result, null, 2) + '\n');
if (result.status === 'failed') process.exitCode = 1;
}
