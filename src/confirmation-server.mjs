// Explicit opt-in, ephemeral, one-case server. No editor or browser is launched
// by visiting a URL. Only an exact, same-origin POST can make a decision.
import http from 'node:http';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {access} from 'node:fs/promises';
import {reviewPage} from './confirmation-page.mjs';
import {readCase,readStatus,validateDecision,decisionInput,need} from './confirmation-record.mjs';
import {confirmBoard} from './confirm-board.mjs';

const has=async f=>{try{await access(f);return true;}catch{return false;}};
async function phase(dir){
  const work=path.join(dir,'continuation');
  for(const [f,stage]of [
    ['02-edge.json','单孔对照已完成。正在核对指定接点、保存并复验。'],
    ['01-control.json','先做单孔对照，未选接点的每条错误都应保留。'],
    ['01-fit.json','正在复算已选位置、试布并检查装配间隙。'],
    ['01-repair.json','正在重导入、核对变更并重新试布。']
  ])if(await has(path.join(work,f)))return stage;
  return '正在核验本次工程和选择，原件保持不变。';
}

export async function serveCase(dir,adapter,hash){
  need(adapter?.headlessOnly&&path.isAbsolute(dir),'CASE_HIDDEN_LOCAL_ONLY');
  const c=await readCase(dir);
  let state=await readStatus(c);
  const prefix='/'+randomBytes(24).toString('hex')+'/';
  const nonce=randomBytes(18).toString('base64');
  let origin,busy=false,expiry,settled,closed;
  const done=new Promise(resolve=>{settled=resolve;});
  function finish(){
    if(closed||busy)return;
    closed=true;
    clearTimeout(expiry);
    server.close(()=>settled(state));
  }
  function idle(ms){
    clearTimeout(expiry);
    expiry=setTimeout(finish,ms);
  }
  const server=http.createServer(async(req,res)=>{
    const respond=(status,data,isPage=false)=>{
      if(res.writableEnded)return;
      res.writeHead(status,{'Content-Type':(isPage?'text/html':'application/json')+'; charset=utf-8',
        'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'"});
      res.end(isPage?data:JSON.stringify(data));
    };
    try{
      if(!origin||'http://'+req.headers.host!==origin||!req.url.startsWith(prefix))
        return respond(404,{status:'not_found'});
      const key=req.url.slice(prefix.length);
      if(req.method==='GET'&&(key===''||key==='state')){
        const value=busy?{status:'running',stage:await phase(dir)}:state;
        if(key==='state')return respond(200,value);
        if(busy)return respond(200,'<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><p>已提交，正在复验。页面会自动刷新。</p>',true);
        return respond(200,reviewPage(value,true,nonce),true);
      }
      if(key!=='decide'||req.method!=='POST'||req.headers.origin!==origin||
        req.headers['x-review-id']!==c.reviewId||req.headers['content-type']!=='application/json')
        return respond(403,{status:'blocked',code:'CASE_LOCAL_REQUEST_REQUIRED'});
      let size=0;const parts=[];
      for await(const part of req){
        size+=part.length;
        if(size>16384)return respond(413,{status:'blocked',code:'CASE_RESPONSE_SIZE'});
        parts.push(part);
      }
      const input=decisionInput.parse(JSON.parse(Buffer.concat(parts).toString('utf8')));
      validateDecision(c,input);
      if(busy)return respond(409,{status:'running',stage:await phase(dir)});
      if(!['needs_confirmation','deferred'].includes(state.status))return respond(409,state);
      busy=true;clearTimeout(expiry);
      respond(202,{status:'running',stage:'已收到选择，正在核对输入。'});
      try{state=await confirmBoard(input,adapter,hash);}
      catch(error){state={...state,status:'blocked',code:error.code??'CASE_NOT_VERIFIED'};}
      finally{busy=false;idle(state.status==='deferred'?900000:30000);}
    }catch(error){respond(400,{status:'blocked',code:error.code??'CASE_RESPONSE_INVALID'});}
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  origin='http://127.0.0.1:'+server.address().port;
  idle(900000);
  return {url:origin+prefix,done,close:finish};
}
