'use strict';
// A test-only protocol fixture; no model, network, Codex installation or credentials.
const required=['--ask-for-approval','never','exec','--sandbox','read-only','--skip-git-repo-check','--ephemeral','--json','-C'];
if(!required.every((arg,i)=>process.argv[i+2]===arg)||process.argv.at(-1)!=='-')process.exit(2);
let prompt='';
process.stdin.setEncoding('utf8');
process.stdin.on('data',text=>prompt+=text);
const write=event=>process.stdout.write(JSON.stringify(event)+'\n');
process.stdin.on('end',()=>{
  if(!prompt.includes('Read-only review.')||!prompt.includes('User task:'))process.exit(3);
  write({type:'turn.started'});
  if(prompt.includes('[fixture:slow]')){
    write({type:'item.started',item:{type:'command_execution',command:'mock-private-command'}});
    setInterval(()=>{},1000);
    return;
  }
  if(prompt.includes('[fixture:failure]')){
    write({type:'turn.failed'});
    process.exitCode=1;return;
  }
  if(prompt.includes('[fixture:flood]')){
    process.stdout.write('x'.repeat(4*1024*1024+100));
    setInterval(()=>{},1000);return;
  }
  process.stdout.write('malformed json\n');
  write(null);
  write({type:'item.started',item:{type:'command_execution',command:'mock-private-command'}});
  process.stdout.write('x'.repeat(300*1024)+'\n');
  if(prompt.includes('[fixture:long]')){
    write({type:'item.completed',item:{id:'long',type:'agent_message',text:'L'.repeat(25000)}});
  }else{
    const event=Buffer.from(JSON.stringify({type:'item.completed',item:{id:'answer',type:'agent_message',text:'Mock result: \u041f\u0440\u0438\u0432\u0435\u0442'}})+'\n');
    const split=event.indexOf(0xd0)+1;
    process.stdout.write(event.subarray(0,split));
    setTimeout(()=>{
      process.stdout.write(event.subarray(split));
      process.stdout.write(event); // duplicate completed event must not duplicate result
      process.stdout.write(JSON.stringify({type:'turn.completed'})); // no final newline
    },15);
    return;
  }
  write({type:'turn.completed'});
});
