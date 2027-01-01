'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');

const AGENTS = [
  {id:'general', name:'Generalist', role:'Summarize and answer general questions.'},
  {id:'review', name:'Reviewer', role:'Review supplied code for defects, risks and tests.'},
  {id:'docs', name:'Documentation', role:'Explain existing software and propose documentation.'},
  {id:'research', name:'Investigator', role:'Analyze information in the selected workspace.'},
  {id:'planning', name:'Planner', role:'Propose scoped engineering plans and trade-offs.'}
];
const PUBLIC = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/app.js', ['app.js','text/javascript; charset=utf-8']],
  ['/style.css', ['style.css','text/css; charset=utf-8']]
]);
const MAX_TEXT=4000, MAX_RESULT=20000, MAX_TASKS=40, MAX_PENDING=5;
const MAX_LINE=256*1024, MAX_OUTPUT=4*1024*1024;
const ACTIVE=new Set(['queued','running','cancelling']);
const TASK_ID=/^\/api\/tasks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/cancel$/i;
function buildCodexArgs(workspace) {
  return ['--ask-for-approval','never','exec','--sandbox','read-only','--skip-git-repo-check',
    '--ephemeral','--json','-C',workspace,'-'];
}
function consumeEvent(task,event) {
  if(!event || typeof event!=='object' || Array.isArray(event))return;
  if(task.status==='cancelling')return;
  if(event.type==='turn.started')task.stage='Codex started';
  if(event.type==='item.started'||event.type==='item.completed'){
    const item=event.item||{};
    const stages={command_execution:'Tool activity',web_search:'Research activity',agent_message:'Writing answer',reasoning:'Processing'};
    task.stage=typeof item.type==='string'&&Object.hasOwn(stages,item.type)?stages[item.type]:'Working';
    if(item.type==='agent_message'&&event.type==='item.completed'&&typeof item.text==='string'){
      const id=typeof item.id==='string'&&item.id.length<=256?item.id:null;
      if(id){
        task.messageIds||=new Set();
        if(task.messageIds.has(id))return;
        if(task.messageIds.size<1024)task.messageIds.add(id);
      }
      const prefix=task.result?'\n\n':'';
      const capacity=MAX_RESULT-(task.result||'').length;
      const appended=prefix+item.text;
      if(appended.length>capacity)task.resultTruncated=true;
      task.result=(task.result||'')+appended.slice(0,Math.max(0,capacity));
    }
  }
  if(event.type==='turn.completed'){task.stage='Turn completed';task.sawCompletion=true;}
  if(event.type==='turn.failed'||event.type==='error')task.sawError=true;
}
// Accumulate bytes rather than strings so a UTF-8 character split across chunks
// is decoded only once. Oversized lines are discarded without allocating them.
function createJsonlParser(onEvent,{maxLine=MAX_LINE}={}){
  let pending=[],size=0,discarding=false;
  function flush(){
    if(!discarding&&size){
      const line=Buffer.concat(pending,size).toString('utf8');
      let event;try{event=JSON.parse(line);}catch{/* Ignore malformed protocol lines. */}
      if(event!==undefined)onEvent(event);
    }
    pending=[];size=0;discarding=false;
  }
  function append(piece){
    if(discarding||!piece.length)return;
    if(size+piece.length>maxLine){pending=[];size=0;discarding=true;return;}
    pending.push(piece);size+=piece.length;
  }
  return {
    write(chunk){
      if(!Buffer.isBuffer(chunk))chunk=Buffer.from(chunk);
      let start=0,end;
      while((end=chunk.indexOf(10,start))!==-1){append(chunk.subarray(start,end));flush();start=end+1;}
      append(chunk.subarray(start));
    },
    end:flush
  };
}
class UnconfirmedTermination extends Error {}
function abortError(){const error=new Error('Task cancelled');error.name='AbortError';return error;}
function codexRunner(task,{workspace,bin,agent,signal,argsPrefix=[],timeoutMs=180000,killGraceMs=1000}){
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(abortError());
    const prompt=['You are a '+agent.name+'. '+agent.role,
      'Read-only review. Do not modify files, send communications, or publish anything.',
      'Give a concise answer and disclose uncertainty. User task:',task.text].join('\n\n');
    const group=process.platform!=='win32';
    const child=spawn(bin,[...argsPrefix,...buildCodexArgs(workspace)],{
      cwd:workspace,shell:false,windowsHide:true,detached:group,stdio:['pipe','pipe','ignore']
    });
    let outcome=null,settled=false,exited=false,outputBytes=0,killTimer,confirmTimer,exitTimer;
    const parser=createJsonlParser(event=>consumeEvent(task,event));
    const deadline=setTimeout(()=>stop(new Error('Codex exceeded the local task timeout.')),timeoutMs);
    function finish(error){
      if(settled)return;
      settled=true;
      clearTimeout(deadline);clearTimeout(killTimer);clearTimeout(confirmTimer);clearTimeout(exitTimer);
      signal.removeEventListener('abort',cancel);
      child.stdin.destroy();child.stdout.destroy();
      if(error)reject(error);else resolve();
    }
    function send(signalName){
      if(!child.pid||exited)return;
      try{if(group)process.kill(-child.pid,signalName);else child.kill(signalName);}catch{/* Exit can race cancellation. */}
    }
    function stop(error){
      if(settled||outcome)return;
      outcome=error;
      if(exited)return finish(outcome);
      send('SIGTERM');
      killTimer=setTimeout(()=>{
        if(exited||settled)return;
        send('SIGKILL');
        confirmTimer=setTimeout(()=>{
          if(!exited&&!settled){
            child.unref();
            finish(new UnconfirmedTermination('Termination could not be confirmed. Queue paused; inspect the local process before restarting.'));
          }
        },2000);
      },killGraceMs);
    }
    function cancel(){stop(abortError());}
    signal.addEventListener('abort',cancel,{once:true});
    child.stdin.on('error',()=>{});
    child.stdout.on('error',()=>stop(new Error('Could not read Codex output.')));
    child.stdout.on('data',chunk=>{
      if(outcome||settled)return;
      outputBytes+=chunk.length;
      if(outputBytes>MAX_OUTPUT){stop(new Error('Codex output exceeded the local safety cap.'));return;}
      parser.write(chunk);
    });
    child.once('error',()=>{
      if(child.pid){stop(new Error('Codex process reported an error.'));return;}
      finish(new Error('Could not launch Codex CLI. Verify the executable path and authentication.'));
    });
    function closed(code){
      if(settled)return;
      if(outcome)return finish(outcome);
      parser.end();
      if(code!==0||!task.sawCompletion||task.sawError)return finish(new Error('Codex did not complete successfully. Check CLI authentication and version.'));
      if(!task.result)return finish(new Error('Codex returned no assistant message.'));
      finish();
    }
    child.once('exit',code=>{
      exited=true;
      // The child is gone but an inherited pipe may remain open. Bound draining.
      exitTimer=setTimeout(()=>{
        if(!settled)finish(outcome||new Error('Codex exited but its output stream did not close.'));
      },1000);
    });
    child.once('close',code=>{exited=true;closed(code);});
    child.stdin.end(prompt,'utf8');
    if(signal.aborted)cancel();
  });
}
function demoRunner(task,signal,delayMs){
  task.stage='Local demo validation';
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(abortError());
    const cancel=()=>{clearTimeout(timer);signal.removeEventListener('abort',cancel);reject(abortError());};
    const timer=setTimeout(()=>{
      signal.removeEventListener('abort',cancel);
      task.result='Demo complete. This exercised the queue and interface; no model was invoked and no analysis of the task was performed.';
      resolve();
    },delayMs);
    signal.addEventListener('abort',cancel,{once:true});
  });
}
function makeOffice({mode='demo',workspace,bin='codex',argsPrefix=[],timeoutMs=180000,killGraceMs=1000,demoDelayMs=300}={}){
  if(!['demo','codex'].includes(mode))throw new Error('OFFICE_MODE must be demo or codex');
  if(mode==='codex'){
    if(!workspace||!path.isAbsolute(workspace)||!fs.statSync(workspace).isDirectory())throw new Error('Set OFFICE_WORKSPACE to an existing absolute directory');
    workspace=fs.realpathSync(workspace);
  }
  const token=crypto.randomBytes(24).toString('hex');
  let tasks=[],active=null,processing=null,paused=false,stopping=false;
  async function runTask(task,controller){
    task.status='running';task.stage='Starting';task.startedAt=new Date().toISOString();
    try{
      if(mode==='demo')await demoRunner(task,controller.signal,demoDelayMs);
      else await codexRunner(task,{workspace,bin,agent:AGENTS.find(a=>a.id===task.agent),signal:controller.signal,argsPrefix,timeoutMs,killGraceMs});
      task.status='done';task.stage='Completed';
    }catch(error){
      if(error instanceof UnconfirmedTermination)paused=true;
      if(error.name==='AbortError'){task.status='cancelled';task.stage='Cancelled';}
      else{task.stage='Failed';task.status='failed';task.error=error.message;}
    }finally{
      task.finishedAt=new Date().toISOString();
      delete task.sawCompletion;delete task.sawError;delete task.messageIds;
    }
  }
  function pump(){
    if(processing||paused||stopping)return;
    const task=tasks.find(t=>t.status==='queued');if(!task)return;
    const controller=new AbortController();
    active={task,controller};
    processing=runTask(task,controller).finally(()=>{active=null;processing=null;setImmediate(pump);});
  }
  function cancelTask(task){
    if(task.status==='cancelled'||task.status==='cancelling')return true;
    if(task.status==='queued'){task.status='cancelled';task.stage='Cancelled before start';task.finishedAt=new Date().toISOString();return true;}
    if(task.status==='running'&&active?.task===task){task.status='cancelling';task.stage='Stopping local process';active.controller.abort();return true;}
    return false;
  }
  function json(response,status,data){
    response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    response.end(JSON.stringify(data));
  }
  function publicTask(t){
    const {sawCompletion,sawError,messageIds,...rest}=t;
    if(t.status==='queued')rest.queuePosition=tasks.filter(x=>x.status==='queued').indexOf(t)+1;
    return rest;
  }
  function taskList(){return tasks.map(publicTask).reverse();}
  const server=http.createServer(async(req,res)=>{
    const port=server.address().port,origin='http://127.0.0.1:'+port;
    if(req.headers.host!=='127.0.0.1:'+port)return json(res,403,{error:'Unrecognized local host'});
    try{
      const route=new URL(req.url,origin).pathname;
      if(req.method==='GET'){
        if(route==='/api/config')return json(res,200,{mode,agents:AGENTS,token,maxPending:MAX_PENDING});
        if(route==='/api/tasks')return json(res,200,taskList());
        if(route==='/api/queue')return json(res,200,{tasks:taskList(),paused:paused||stopping});
        if(PUBLIC.has(route)){
          const [name,mime]=PUBLIC.get(route);
          res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
            'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
          return res.end(fs.readFileSync(path.join(__dirname,'public',name)));
        }
        return json(res,404,{error:'Not found'});
      }
      const cancelMatch=TASK_ID.exec(route);
      if(req.method!=='POST'||(route!=='/api/tasks'&&!cancelMatch))return json(res,405,{error:'Method not allowed'});
      if(req.headers.origin!==origin||req.headers['x-office-token']!==token||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,403,{error:'Local request verification failed'});
      if(Number(req.headers['content-length'])>20000){req.resume();return json(res,413,{error:'Request too large'});}
      let bytes=0,chunks=[];
      for await(const chunk of req.iterator({destroyOnReturn:false})){
        bytes+=chunk.length;if(bytes>20000){req.resume();return json(res,413,{error:'Request too large'});}chunks.push(chunk);
      }
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return json(res,400,{error:'Invalid JSON'});}
      if(!body||typeof body!=='object'||Array.isArray(body))return json(res,400,{error:'Expected JSON object'});
      if(cancelMatch){
        if(Object.keys(body).length)return json(res,400,{error:'Cancellation requires an empty JSON object'});
        const task=tasks.find(t=>t.id===cancelMatch[1]);if(!task)return json(res,404,{error:'Task not found'});
        if(!cancelTask(task))return json(res,409,{error:'Task has already finished'});
        return json(res,task.status==='cancelling'?202:200,publicTask(task));
      }
      if(paused||stopping)return json(res,503,{error:'Queue is paused; inspect the local process before restarting'});
      if(Object.keys(body).sort().join(',')!=='agent,text'||!AGENTS.some(a=>a.id===body.agent)||typeof body.text!=='string'||!body.text.trim()||body.text.length>MAX_TEXT)
        return json(res,400,{error:'Select an agent and enter 1-4000 characters'});
      if(tasks.filter(t=>ACTIVE.has(t.status)).length>=MAX_PENDING)return json(res,429,{error:'Queue is full'});
      if(tasks.length>=MAX_TASKS){const i=tasks.findIndex(t=>!ACTIVE.has(t.status));if(i>=0)tasks.splice(i,1);}
      const task={id:crypto.randomUUID(),agent:body.agent,text:body.text.trim(),status:'queued',stage:'Queued',createdAt:new Date().toISOString()};
      tasks.push(task);json(res,202,publicTask(task));setImmediate(pump);
    }catch{if(!res.headersSent)json(res,500,{error:'Local request could not be completed'});}
  });
  server.stopOffice=async()=>{
    stopping=true;
    for(const task of tasks)if(task.status==='queued'||task.status==='running')cancelTask(task);
    if(processing)await processing;
    if(server.listening)await new Promise(resolve=>server.close(resolve));
  };
  return server;
}
if(require.main===module){
  const mode=process.env.OFFICE_MODE||'demo';
  const port=Number(process.env.OFFICE_PORT||4181);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid OFFICE_PORT');
  const server=makeOffice({mode,workspace:process.env.OFFICE_WORKSPACE,bin:process.env.CODEX_BIN||'codex'});
  let stopping=false;
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{if(!stopping){stopping=true;server.stopOffice().catch(()=>{process.exitCode=1;});}});
  server.listen(port,'127.0.0.1',()=>console.log('Local Agent Office ('+mode+'): http://127.0.0.1:'+port));
}
module.exports={makeOffice,buildCodexArgs,consumeEvent,createJsonlParser};
