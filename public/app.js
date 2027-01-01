'use strict';
const $=id=>document.getElementById(id);
let config,selected,submitting=false,refreshing=false,lastTasks=[];
function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
async function request(path,body){
  const options=body?{method:'POST',headers:{'Content-Type':'application/json','X-Office-Token':config.token},body:JSON.stringify(body)}:{};
  const r=await fetch(path,{...options,cache:'no-store'});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Local API error');return data;
}
function render(tasks){
  $('active').textContent=tasks.filter(t=>['queued','running'].includes(t.status)).length;
  $('completed').textContent=tasks.filter(t=>t.status==='done').length;
  $('failed').textContent=tasks.filter(t=>t.status==='failed').length;
  const team=$('team');team.replaceChildren();
  config.agents.forEach((a,i)=>{
    const button=el('button',undefined,'agent'+(tasks.some(t=>t.agent===a.id&&['queued','running'].includes(t.status))?' working':''));
    button.type='button';button.setAttribute('aria-pressed',String(selected===a.id));
    button.append(el('strong',String(i+1).padStart(2,'0')+' · '+a.name),el('span',a.role));
    button.onclick=()=>{selected=a.id;$('selected').textContent='Assigned to '+a.name;render(lastTasks);$('prompt').focus()};team.append(button);
  });
  const list=$('tasks');list.replaceChildren();
  if(!tasks.length)list.textContent='No tasks yet.';
  tasks.forEach(t=>{
    const row=el('article',undefined,'task');
    row.append(el('strong',config.agents.find(a=>a.id===t.agent)?.name||'Agent'),el('p',t.status.toUpperCase()+' · '+t.stage,'status'),el('p',t.text));
    if(t.result){const details=el('details');details.append(el('summary','Result'),el('p',t.result));row.append(details);}
    if(t.error)row.append(el('p',t.error));list.append(row);
  });
  $('submit').disabled=!selected||submitting;
}
async function refresh(){if(refreshing)return;refreshing=true;try{const ts=await request('/api/tasks');if(JSON.stringify(ts)!==JSON.stringify(lastTasks)){lastTasks=ts;render(ts);}}catch(e){$('message').textContent=e.message;}finally{refreshing=false;}}
$('submit').onclick=async()=>{const text=$('prompt').value.trim();if(!text||!selected||submitting)return;
  submitting=true;$('submit').disabled=true;
  try{await request('/api/tasks',{agent:selected,text});$('prompt').value='';$('message').textContent='Task accepted.';await refresh();}
  catch(e){$('message').textContent=e.message;}
  finally{submitting=false;$('submit').disabled=!selected;}
};
(async()=>{try{config=await request('/api/config');$('mode').textContent=config.mode==='demo'?'DEMO / no model or credits used':'CODEX / read-only workspace; usage allowance applies';render(lastTasks);await refresh();setInterval(refresh,1000);}catch(e){$('mode').textContent='Offline: '+e.message;}})();
