'use strict';
const $=id=>document.getElementById(id);
const ACTIVE=new Set(['queued','running','cancelling']);
let config,selected,submitting=false,refreshing=false,lastTasks=[],paused=false;
let filter='all';
const cancels=new Set(),openResults=new Set();
function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
async function request(path,body){
  const options=body!==undefined?{method:'POST',headers:{'Content-Type':'application/json','X-Office-Token':config.token},body:JSON.stringify(body)}:{};
  const r=await fetch(path,{...options,cache:'no-store'});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Local API error');return data;
}
function updateButtons(){
  const active=lastTasks.filter(t=>ACTIVE.has(t.status)).length;
  $('submit').disabled=!selected||submitting||paused||!$('prompt').value.trim()||active>=config.maxPending;
  $('promptLength').textContent=$('prompt').value.length+' / 4000';
}
function renderTeam(){
  const team=$('team');team.replaceChildren();
  config.agents.forEach((a,i)=>{
    const button=el('button',undefined,'agent'+(lastTasks.some(t=>t.agent===a.id&&ACTIVE.has(t.status))?' working':''));
    button.type='button';button.setAttribute('aria-pressed',String(selected===a.id));button.dataset.agent=a.id;
    button.append(el('strong',String(i+1).padStart(2,'0')+' / '+a.name),el('span',a.role));
    button.onclick=()=>{selected=a.id;$('selected').textContent='Assigned to '+a.name;render();$('prompt').focus()};team.append(button);
  });
}
function render(){
  const focus=document.activeElement,agentFocus=focus?.dataset?.agent,cancelFocus=focus?.dataset?.cancelId;
  const summaryFocus=focus?.tagName==='SUMMARY'?focus.parentElement.dataset.taskId:null;
  for(const id of openResults)if(!lastTasks.some(t=>t.id===id))openResults.delete(id);
  $('active').textContent=lastTasks.filter(t=>ACTIVE.has(t.status)).length;
  $('completed').textContent=lastTasks.filter(t=>t.status==='done').length;
  $('failed').textContent=lastTasks.filter(t=>t.status==='failed').length;
  $('cancelled').textContent=lastTasks.filter(t=>t.status==='cancelled').length;
  const queued=lastTasks.filter(t=>t.status==='queued').length;
  $('queueState').textContent=paused?'Queue paused. Inspect the local process before restarting.':queued+' waiting / '+config.maxPending+' maximum active';
  if(paused)$('queueState').classList.add('warning');else $('queueState').classList.remove('warning');
  renderTeam();
  const list=$('tasks');
  list.querySelectorAll('details[data-task-id]').forEach(d=>{if(d.open)openResults.add(d.dataset.taskId);else openResults.delete(d.dataset.taskId);});
  list.replaceChildren();
  const shown=lastTasks.filter(t=>filter==='all'||(filter==='active'?ACTIVE.has(t.status):!ACTIVE.has(t.status)));
  if(!shown.length)list.textContent=filter==='all'?'No tasks yet.':'No tasks match this filter.';
  shown.forEach(t=>{
    const row=el('article',undefined,'task');row.tabIndex=-1;row.dataset.rowId=t.id;
    const heading=el('strong',config.agents.find(a=>a.id===t.agent)?.name||'Agent');
    const state=t.status.toUpperCase()+' / '+t.stage+(t.queuePosition?' / Position '+t.queuePosition:'');
    row.append(heading,el('p',state,'status'),el('p',t.text,'task-text'));
    if(t.result){
      const label=t.status==='done'?'Result':'Partial output';
      const details=el('details');details.dataset.taskId=t.id;details.open=openResults.has(t.id);
      details.append(el('summary',label),el('p',t.result,'result'));
      if(t.resultTruncated)details.append(el('p','Output was truncated at the local display limit.','warning'));
      row.append(details);
    }
    if(t.error)row.append(el('p',t.error,'warning'));
    if(t.status==='queued'||t.status==='running'||t.status==='cancelling'){
      const cancel=el('button',t.status==='cancelling'?'Stopping...':'Cancel task','secondary');
      cancel.type='button';cancel.dataset.cancelId=t.id;
      cancel.setAttribute('aria-label','Cancel '+(config.agents.find(a=>a.id===t.agent)?.name||'agent')+' task');
      cancel.disabled=t.status==='cancelling'||cancels.has(t.id);
      cancel.onclick=()=>cancelTask(t.id);row.append(cancel);
    }
    list.append(row);
  });
  if(agentFocus)Array.from($('team').querySelectorAll('[data-agent]')).find(b=>b.dataset.agent===agentFocus)?.focus();
  if(cancelFocus){
    const next=Array.from(list.querySelectorAll('[data-cancel-id]')).find(b=>b.dataset.cancelId===cancelFocus&&!b.disabled);
    const row=Array.from(list.querySelectorAll('[data-row-id]')).find(r=>r.dataset.rowId===cancelFocus);
    (next||row||$('filter')).focus();
  }
  if(summaryFocus){const details=Array.from(list.querySelectorAll('details[data-task-id]')).find(d=>d.dataset.taskId===summaryFocus);(details?.querySelector('summary')||$('filter')).focus();}
  updateButtons();
}
async function refresh(){
  if(refreshing||!config)return;
  refreshing=true;
  try{
    const queue=await request('/api/queue');
    if(JSON.stringify(queue.tasks)!==JSON.stringify(lastTasks)||queue.paused!==paused){lastTasks=queue.tasks;paused=queue.paused;render();}
  }catch(e){$('message').textContent='Connection: '+e.message;}
  finally{refreshing=false;}
}
async function cancelTask(id){
  if(cancels.has(id))return;cancels.add(id);render();
  try{
    const t=await request('/api/tasks/'+id+'/cancel',{});
    $('message').textContent=t.status==='cancelling'?'Cancellation requested. Waiting for the process to stop.':'Task cancelled.';
    await refresh();
  }catch(e){$('message').textContent=e.message;}
  finally{cancels.delete(id);render();}
}
$('prompt').addEventListener('input',()=>{if(config)updateButtons();});
$('filter').addEventListener('change',()=>{filter=$('filter').value;if(config)render();});
$('example').onclick=()=>{
  if(!config||config.mode!=='demo')return;
  selected='review';$('selected').textContent='Assigned to Reviewer';$('prompt').value='Demo example: review a fictional project for missing error handling. No model will analyze this text.';
  $('message').textContent='Sample loaded. Select Submit task to exercise the demo queue.';render();$('prompt').focus();
};
$('submit').onclick=async()=>{
  const text=$('prompt').value.trim();if(!text||!selected||submitting||paused)return;
  submitting=true;updateButtons();
  try{await request('/api/tasks',{agent:selected,text});$('prompt').value='';$('message').textContent='Task accepted.';await refresh();}
  catch(e){$('message').textContent=e.message;}
  finally{submitting=false;updateButtons();}
};
(async()=>{try{
  config=await request('/api/config');
  $('mode').textContent=config.mode==='demo'?'DEMO / no model or credits used':'CODEX / read-only workspace; usage allowance applies';
  $('example').hidden=config.mode!=='demo';
  render();await refresh();setInterval(refresh,1000);
}catch(e){$('mode').textContent='Offline: '+e.message;}})();
