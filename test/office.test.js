'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {makeOffice,buildCodexArgs,consumeEvent,createJsonlParser}=require('../server');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function withOffice(fn,options={}){
  const server=makeOffice(options);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const config=await(await fetch(origin+'/api/config')).json();
  const post=(route,body,headers={})=>fetch(origin+route,{method:'POST',headers:{origin,'content-type':'application/json','x-office-token':config.token,...headers},body:JSON.stringify(body)});
  const list=async()=>await(await fetch(origin+'/api/tasks')).json();
  const submit=async(text,agent='review')=>{
    const r=await post('/api/tasks',{agent,text});assert.equal(r.status,202);return r.json();
  };
  const cancel=id=>post('/api/tasks/'+id+'/cancel',{});
  async function wait(id,condition){
    for(let i=0;i<100;i++){const t=(await list()).find(t=>t.id===id);if(t&&condition(t))return t;await delay(50);}
    assert.fail('Timed out waiting for task state');
  }
  try{await fn({origin,config,post,list,submit,cancel,wait,server});}finally{await server.stopOffice();}
}
const fixture={mode:'codex',workspace:path.resolve(__dirname,'..'),bin:process.execPath,argsPrefix:[path.resolve(__dirname,'../fixtures/mock-codex.cjs')],timeoutMs:5000,killGraceMs:200};
test('real HTTP entry point, task lifecycle, and clearly labelled demo result',async()=>withOffice(async({origin,config,submit,wait})=>{
  const page=await fetch(origin);assert.equal(page.status,200);assert.match(await page.text(),/Load demo example/);
  const script=await fetch(origin+'/app.js');assert.equal(script.status,200);
  assert.equal(config.mode,'demo');assert.equal(config.agents.length,5);assert.equal(config.maxPending,5);
  const task=await submit('Dummy review task');assert.equal(task.status,'queued');
  assert.match((await wait(task.id,t=>t.status==='done')).result,/no model was invoked/);
}));
test('rejects forged origin, missing token, invalid role, cancellation body and unserved files',async()=>withOffice(async({origin,post,list,submit,cancel,wait})=>{
  const body={agent:'review',text:'dummy'};
  assert.equal((await post('/api/tasks',body,{origin:'http://evil.example'})).status,403);
  assert.equal((await post('/api/tasks',body,{'x-office-token':''})).status,403);
  assert.equal((await post('/api/tasks',{agent:'../private',text:'dummy'})).status,400);
  assert.equal((await fetch(origin+'/package.json')).status,404);
  assert.equal((await list()).length,0);
  const task=await submit('fixture task');
  const route='/api/tasks/'+task.id+'/cancel';
  assert.equal((await post(route,{}, {origin:'http://evil.example'})).status,403);
  assert.equal((await post(route,{command:'anything'})).status,400);
  await wait(task.id,t=>t.status==='done');
  assert.equal((await cancel(task.id)).status,409);
}));
test('FIFO queue positions, queued and running cancellation, idempotent cancelled state',async()=>withOffice(async({submit,wait,cancel,list})=>{
  const a=await submit('First'),b=await submit('Second'),c=await submit('Third');
  await wait(a.id,t=>t.status==='running');
  assert.equal((await wait(b.id,t=>t.status==='queued')).queuePosition,1);
  assert.equal((await wait(c.id,t=>t.status==='queued')).queuePosition,2);
  assert.equal((await cancel(b.id)).status,200);
  assert.equal((await cancel(b.id)).status,200);
  const bDone=await wait(b.id,t=>t.status==='cancelled');
  assert.equal(bDone.startedAt,undefined);
  assert.equal((await wait(c.id,t=>t.status==='queued')).queuePosition,1);
  await cancel(a.id);
  const aDone=await wait(a.id,t=>t.status==='cancelled');assert.equal(aDone.result,undefined);
  const cDone=await wait(c.id,t=>t.status==='done');
  assert.ok(cDone.startedAt>=aDone.finishedAt);
  assert.equal((await list()).length,3);
},{demoDelayMs:1000}));
test('queue rejects a sixth active task',async()=>withOffice(async({submit,post})=>{
  for(let i=0;i<5;i++)await submit('Sample '+i);
  assert.equal((await post('/api/tasks',{agent:'review',text:'sixth'})).status,429);
},{demoDelayMs:3000}));
test('Codex args are read-only and no approval escalation; event data is bounded',()=>{
  const args=buildCodexArgs(path.resolve('.'));
  assert.ok(args.includes('read-only'));assert.ok(args.includes('never'));assert.ok(args.includes('--ephemeral'));
  assert.equal(args.includes('--dangerously-bypass-approvals-and-sandbox'),false);
  const task={};consumeEvent(task,null);consumeEvent(task,{type:'item.started',item:{type:{toString:1}}});
  consumeEvent(task,{type:'item.completed',item:{type:'command_execution',command:'mock-private-command'}});
  assert.equal(task.stage,'Tool activity');assert.equal(JSON.stringify(task).includes('mock-private-command'),false);
  consumeEvent(task,{type:'item.completed',item:{id:'1',type:'agent_message',text:'dummy answer'}});
  consumeEvent(task,{type:'item.completed',item:{id:'1',type:'agent_message',text:'dummy answer'}});
  consumeEvent(task,{type:'turn.completed'});assert.equal(task.result,'dummy answer');assert.equal(task.sawCompletion,true);
  consumeEvent(task,{type:'item.completed',item:{type:'agent_message',text:'x'.repeat(25000)}});
  assert.equal(task.result.length,20000);assert.equal(task.resultTruncated,true);
});
test('JSONL parser handles split UTF-8, malformed data, oversized lines and final partial line',()=>{
  const events=[];
  const parser=createJsonlParser(e=>events.push(e),{maxLine:40});
  const bytes=Buffer.from('{"text":"\u041f\u0440\u0438\u0432\u0435\u0442"}\n');
  const split=bytes.indexOf(0xd0)+1;
  parser.write(bytes.subarray(0,split));parser.write(bytes.subarray(split));
  parser.write(Buffer.from('bad\n'+'x'.repeat(80)+'\n{"ok":true}'));parser.end();
  assert.deepEqual(events,[{text:'\u041f\u0440\u0438\u0432\u0435\u0442'},{ok:true}]);
});
test('optional Codex runner uses actual child process and mock JSONL, not a model',async()=>withOffice(async({submit,wait})=>{
  const t=await submit('[fixture:success]');
  const final=await wait(t.id,t=>t.status==='done');
  assert.equal(final.result,'Mock result: \u041f\u0440\u0438\u0432\u0435\u0442');
  assert.equal(JSON.stringify(final).includes('mock-private-command'),false);
  assert.equal(final.messageIds,undefined);
  const long=await submit('[fixture:long]');
  const limited=await wait(long.id,t=>t.status==='done');
  assert.equal(limited.result.length,20000);assert.equal(limited.resultTruncated,true);
},fixture));
test('actual mock child cancellation holds queue until exit and next task runs',async()=>withOffice(async({submit,wait,cancel})=>{
  const a=await submit('[fixture:slow]'),b=await submit('[fixture:success]');
  await wait(a.id,t=>t.stage==='Tool activity');
  assert.equal((await wait(b.id,t=>t.status==='queued')).queuePosition,1);
  const res=await cancel(a.id);assert.equal(res.status,202);
  assert.equal((await res.json()).status,'cancelling');
  const ended=await wait(a.id,t=>t.status==='cancelled');
  const next=await wait(b.id,t=>t.status==='done');assert.ok(next.startedAt>=ended.finishedAt);
},fixture));
test('actual mock child timeout and nonzero exit do not stop following work',async()=>withOffice(async({submit,wait})=>{
  const slow=await submit('[fixture:slow]');
  const timed=await wait(slow.id,t=>t.status==='failed');assert.match(timed.error,/timeout/);
  const bad=await submit('[fixture:failure]');
  assert.match((await wait(bad.id,t=>t.status==='failed')).error,/did not complete/);
  const good=await submit('[fixture:success]');
  assert.match((await wait(good.id,t=>t.status==='done')).result,/Mock result/);
},{...fixture,timeoutMs:1200}));
test('actual mock child flood is terminated by bounded output cap',async()=>withOffice(async({submit,wait})=>{
  const flood=await submit('[fixture:flood]');
  assert.match((await wait(flood.id,t=>t.status==='failed')).error,/safety cap/);
  const good=await submit('[fixture:success]');
  assert.match((await wait(good.id,t=>t.status==='done')).result,/Mock result/);
},fixture));

test('oversized HTTP task body is rejected without creating work',async()=>withOffice(async({post,list})=>{
  const r=await post('/api/tasks',{agent:'review',text:'x'.repeat(21000)});
  assert.equal(r.status,413);assert.equal((await list()).length,0);
}));
test('missing CLI executable fails safely without claiming a completed task',async()=>withOffice(async({submit,wait})=>{
  const a=await submit('No executable exists');
  const final=await wait(a.id,t=>t.status==='failed');
  assert.match(final.error,/Could not launch/);assert.equal(final.result,undefined);
},{...fixture,bin:path.join(__dirname,'not-an-executable'),argsPrefix:[]}));
test('graceful office shutdown stops a running mock child without starting queued work',async()=>withOffice(async({submit,wait,server})=>{
  const first=await submit('[fixture:slow]'),queued=await submit('[fixture:success]');
  await wait(first.id,t=>t.stage==='Tool activity');
  assert.equal((await wait(queued.id,t=>t.status==='queued')).startedAt,undefined);
  await server.stopOffice();
  assert.equal(server.listening,false);
},fixture));
