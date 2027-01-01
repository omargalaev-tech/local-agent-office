'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {makeOffice,buildCodexArgs,consumeEvent}=require('../server');
async function withOffice(fn){
  const server=makeOffice(); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  try{await fn(origin);}finally{await new Promise(resolve=>server.close(resolve));}
}
test('real HTTP entry point, task lifecycle and demo result',async()=>withOffice(async origin=>{
  const page=await fetch(origin);assert.equal(page.status,200);assert.match(await page.text(),/Agent Office/);
  const script=await fetch(origin+'/app.js');assert.equal(script.status,200);
  const config=await (await fetch(origin+'/api/config')).json();assert.equal(config.mode,'demo');assert.equal(config.agents.length,5);
  const res=await fetch(origin+'/api/tasks',{method:'POST',headers:{origin,'content-type':'application/json','x-office-token':config.token},body:JSON.stringify({agent:'review',text:'Dummy review task'})});
  assert.equal(res.status,202);
  const task=await res.json();assert.equal(task.status,'queued');
  let list;
  for(let i=0;i<20;i++){list=await(await fetch(origin+'/api/tasks')).json();if(list[0].status==='done')break;await new Promise(r=>setTimeout(r,50));}
  assert.equal(list[0].status,'done');assert.match(list[0].result,/no model was invoked/);
}));
test('rejects forged origin, missing token, invalid role and path traversal',async()=>withOffice(async origin=>{
  const config=await(await fetch(origin+'/api/config')).json();
  const post=(headers,body)=>fetch(origin+'/api/tasks',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const body={agent:'review',text:'dummy'};
  assert.equal((await post({origin:'http://evil.example','x-office-token':config.token},body)).status,403);
  assert.equal((await post({origin},body)).status,403);
  assert.equal((await post({origin,'x-office-token':config.token},{agent:'../private',text:'dummy'})).status,400);
  assert.equal((await fetch(origin+'/package.json')).status,404);
  assert.equal((await(await fetch(origin+'/api/tasks')).json()).length,0);
}));
test('Codex arguments are read-only and no approval escalation, events omit command output',()=>{
  const args=buildCodexArgs(require('node:path').resolve('.'));
  assert.ok(args.includes('read-only'));assert.ok(args.includes('never'));assert.ok(args.includes('--ephemeral'));
  assert.equal(args.includes('--dangerously-bypass-approvals-and-sandbox'),false);
  const task={};consumeEvent(task,{type:'item.completed',item:{type:'command_execution',command:'private command'}});
  assert.equal(task.stage,'Tool activity');assert.equal(JSON.stringify(task).includes('private command'),false);
  consumeEvent(task,{type:'item.completed',item:{type:'agent_message',text:'dummy answer'}});
  consumeEvent(task,{type:'turn.completed'});assert.equal(task.result,'dummy answer');assert.equal(task.sawCompletion,true);
});
