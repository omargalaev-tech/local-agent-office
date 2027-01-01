'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const readline = require('node:readline');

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
const MAX_TEXT = 4000, MAX_RESULT = 20000, MAX_TASKS = 40, MAX_PENDING = 5;
function buildCodexArgs(workspace) {
  return ['--ask-for-approval','never','exec','--sandbox','read-only','--skip-git-repo-check',
    '--ephemeral','--json','-C',workspace,'-'];
}
function consumeEvent(task, event) {
  if (event.type === 'turn.started') task.stage = 'Codex started';
  if (event.type === 'item.started' || event.type === 'item.completed') {
    const item = event.item || {};
    const stages = {command_execution:'Tool activity',web_search:'Research activity',agent_message:'Writing answer',reasoning:'Processing'};
    task.stage = stages[item.type] || 'Working';
    if (item.type === 'agent_message' && event.type === 'item.completed' && typeof item.text === 'string') {
      task.result = (task.result ? task.result + '\n\n' : '') + item.text;
      task.result = task.result.slice(0,MAX_RESULT);
    }
  }
  if (event.type === 'turn.completed') { task.stage = 'Turn completed'; task.sawCompletion = true; }
  if (event.type === 'turn.failed' || event.type === 'error') { task.sawError = true; }
}
function codexRunner(task, {workspace,bin,agent}) {
  return new Promise((resolve,reject) => {
    const prompt = ['You are a '+agent.name+'. '+agent.role,
      'Read-only review. Do not modify files, send communications, or publish anything.',
      'Give a concise answer and disclose uncertainty. User task:', task.text].join('\n\n');
    const child = spawn(bin,buildCodexArgs(workspace), {cwd:workspace,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
    const lines = readline.createInterface({input:child.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{try{consumeEvent(task,JSON.parse(line));}catch{/* Ignore unknown protocol lines. */}});
    child.stdin.on('error',()=>{});
    child.stdin.end(prompt, 'utf8');
    let timedOut = false;
    const timeout=setTimeout(()=>{timedOut=true;child.kill();},180000);
    child.once('error',()=>{clearTimeout(timeout);reject(new Error('Could not launch Codex CLI. Verify the executable path and authentication.'));});
    child.once('close',code=>{
      clearTimeout(timeout);
      if(timedOut) return reject(new Error('Codex exceeded the three-minute local timeout.'));
      if(code!==0 || !task.sawCompletion || task.sawError) return reject(new Error('Codex did not complete successfully. Check CLI authentication and version.'));
      if(!task.result) return reject(new Error('Codex returned no assistant message.'));
      resolve();
    });
  });
}
async function demoRunner(task) {
  task.stage = 'Local demo validation';
  await new Promise(resolve=>setTimeout(resolve,300));
  task.result = 'Demo complete. This exercised the queue and interface; no model was invoked and no analysis of the task was performed.';
}
function makeOffice({mode='demo',workspace,bin='codex'}={}) {
  if (!['demo','codex'].includes(mode)) throw new Error('OFFICE_MODE must be demo or codex');
  if (mode==='codex') {
    if (!workspace || !path.isAbsolute(workspace) || !fs.statSync(workspace).isDirectory()) throw new Error('Set OFFICE_WORKSPACE to an existing absolute directory');
    workspace=fs.realpathSync(workspace);
  }
  const token=crypto.randomBytes(24).toString('hex');
  let tasks=[], processing=false;
  async function pump() {
    if(processing)return;
    const task=tasks.find(t=>t.status==='queued');if(!task)return;
    processing=true;
    task.status='running'; task.stage='Starting';task.startedAt=new Date().toISOString();
    try {
      if(mode==='demo') await demoRunner(task);
      else await codexRunner(task,{workspace,bin,agent:AGENTS.find(a=>a.id===task.agent)});
      task.status='done';task.stage='Completed';
    } catch (error) {
      task.stage='Failed';task.status='failed';task.error=error.message;
    } finally {task.finishedAt=new Date().toISOString();processing=false;setImmediate(pump);}
  }
  function json(response,status,data) {
    response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    response.end(JSON.stringify(data));
  }
  function publicTask(t) {const {sawCompletion,sawError,...rest}=t;return rest;}
  const server=http.createServer(async(req,res)=>{
    const port=server.address().port, origin='http://127.0.0.1:'+port;
    if(req.headers.host!=='127.0.0.1:'+port) return json(res,403,{error:'Unrecognized local host'});
    try {
      const url=new URL(req.url,origin), route=url.pathname;
      if(req.method==='GET'){
        if(route==='/api/config')return json(res,200,{mode,agents:AGENTS,token});
        if(route==='/api/tasks')return json(res,200,tasks.map(publicTask).reverse());
        if(PUBLIC.has(route)){
          const [name,mime]=PUBLIC.get(route);
          res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
            'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
          return res.end(fs.readFileSync(path.join(__dirname,'public',name)));
        }
        return json(res,404,{error:'Not found'});
      }
      if(req.method!=='POST' || route!=='/api/tasks')return json(res,405,{error:'Method not allowed'});
      if(req.headers.origin!==origin || req.headers['x-office-token']!==token || !/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,403,{error:'Local request verification failed'});
      let bytes=0, chunks=[];
      for await(const chunk of req){ bytes+=chunk.length;if(bytes>20000)return json(res,413,{error:'Request too large'});chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return json(res,400,{error:'Invalid JSON'});}
      if(!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).sort().join(',')!=='agent,text' ||
         !AGENTS.some(a=>a.id===body.agent) || typeof body.text!=='string' || !body.text.trim() || body.text.length>MAX_TEXT)
        return json(res,400,{error:'Select an agent and enter 1–4000 characters'});
      if(tasks.filter(t=>t.status==='queued'||t.status==='running').length>=MAX_PENDING)return json(res,429,{error:'Queue is full'});
      if(tasks.length>=MAX_TASKS){const i=tasks.findIndex(t=>t.status==='done'||t.status==='failed');if(i>=0)tasks.splice(i,1);}
      const task={id:crypto.randomUUID(),agent:body.agent,text:body.text.trim(),status:'queued',stage:'Queued',createdAt:new Date().toISOString()};
      tasks.push(task);json(res,202,publicTask(task));setImmediate(pump);
    } catch { if(!res.headersSent)json(res,500,{error:'Local request could not be completed'}); }
  });
  return server;
}
if(require.main===module){
  const mode=process.env.OFFICE_MODE||'demo';
  const port=Number(process.env.OFFICE_PORT||4181);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid OFFICE_PORT');
  const server=makeOffice({mode,workspace:process.env.OFFICE_WORKSPACE,bin:process.env.CODEX_BIN||'codex'});
  server.listen(port,'127.0.0.1',()=>console.log('Local Agent Office ('+mode+'): http://127.0.0.1:'+port));
}
module.exports={makeOffice,buildCodexArgs,consumeEvent};
