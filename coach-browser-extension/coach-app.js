/* Extension-page controller. No credentials, direct fetch, innerHTML or chat-history reads. */
"use strict";
const $=id=>document.getElementById(id),UI=globalThis.CoachUI;
let snapshot=null,selected="",step=0,wizardTarget=null,wizardProject="",busy=false,tasks=[],view="home",taskChannel="",online=false;
let workState=null;
const send=(type,data={})=>chrome.runtime.sendMessage({type,...data});
function el(tag,text,className){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(className)n.className=className;return n;}
function feedback(text,error=false){$("feedback").hidden=!text;$("feedback").textContent=text;$("feedback").dataset.error=String(error);}
function action(label,fn,cls="secondary"){const b=el("button",label,cls);b.type="button";b.disabled=busy||!online;b.addEventListener("click",()=>run(fn));return b;}
async function run(fn){
  if(busy)return;busy=true;document.querySelectorAll("button").forEach(b=>{b.disabled=true;});
  try{await fn();}catch(e){feedback(e.message||"操作失败，请检查连接",true);}
  finally{busy=false;document.querySelectorAll("button").forEach(b=>{b.disabled=false;});
    if(snapshot){renderHome();renderConnections();}if(step)renderWizard();}
}
function show(id){view=id;for(const x of ["home","wizard","work-view","tasks-view","connections-view","settings-view"])$(x).hidden=x!==id;
  for(const b of document.querySelectorAll("[data-view]"))b.setAttribute("aria-current",b.dataset.view===id?"page":"false");}
function details(fields){const dl=el("dl");for(const [key,value] of fields){dl.append(el("dt",key),el("dd",String(value??"—")));}return dl;}
function routeFor(c){return snapshot?.state?.routes?.find(r=>r.channelId===c.channel_id);}
function currentChannels(){return (snapshot?.channels||[]).filter(c=>c.chat_url===snapshot.current?.url&&!c.revoked_at&&c.expires_at>Date.now());}
function channelOption(c){return UI.projectName(snapshot,c.workspace_id)+" · "+c.label+(c.revoked_at?" · 已撤销":c.expires_at<=Date.now()?" · 已过期":"");}
function setOptions(node,channels,value){
  node.replaceChildren(el("option","请选择项目连接"));node.firstChild.value="";
  for(const c of channels){const o=el("option",channelOption(c));o.value=c.channel_id;node.append(o);}node.value=value;
}
function renderHome(){
  const current=currentChannels(),c=current.find(c=>c.channel_id===selected);
  const legacy=snapshot?.state?.routes?.find(r=>!r.channelId&&r.url===snapshot.current?.url);
  $("connection").textContent=!online?"本机连接不可用":!snapshot?.current?.url?"请打开 ChatGPT 对话":current.length?"当前对话已连接":legacy?"原有连接已保留":"当前对话尚未连接";
  $("connection-note").textContent=c?UI.projectName(snapshot,c.workspace_id)+" · "+UI.channelState(c,routeFor(c),snapshot.current).label:
    current.length?"请选择要查看的项目连接。":legacy?"此对话仍使用旧版工作区授权，可在连接管理中查看。":"连接项目后，任务结果会发到这个对话。其他对话的连接不受影响。";
  if(!online)$("connection-note").textContent="检查本机服务和配对后刷新。旧状态不代表当前仍可投递。";
  $("project-switch").hidden=!current.length;setOptions($("current-channel"),current,selected);
  $("home-primary").replaceChildren(action(current.length?"查看任务":"连接当前对话",async()=>{
    if(current.length){show("tasks-view");await loadTasks();}else startWizard();
  },"primary"));
   $("home-primary").firstChild.disabled=!online||!snapshot?.current?.url||(!current.length&&snapshot.channelProtocol!==1);
   $("home-primary").append(action("继续已有工作 / 选择本地对话",async()=>{show("work-view");await loadWork();}));
  const recent=taskChannel===selected?tasks[0]:null;
  $("latest-task").hidden=!recent;
  if(recent){const labels=UI.taskLabels(recent);$("latest-task").replaceChildren(el("h2",recent.title),el("p",labels.execution+" · "+labels.review),el("p",labels.ack,"muted"));}
}
function renderConnections(){
  const box=$("connection-list");box.replaceChildren();
  for(const c of snapshot.channels||[]){
    const card=el("article",undefined,"card"),status=UI.channelState(c,routeFor(c),snapshot.current);
    card.append(el("h2",UI.projectName(snapshot,c.workspace_id)+" · "+c.label),el("p",status.label,"tag"));
    const technical=el("details");technical.append(el("summary","连接详情"),details([
      ["精确目标",c.chat_url],["工作区",c.workspace_id],["通道",c.channel_id],["授权版本",c.consent_revision],
      ["标签页",c.tab_id],["有效期",new Date(c.expires_at).toLocaleString()]]));card.append(technical);
    if(!["revoked","expired"].includes(status.code)){
      const controls=el("div",undefined,"actions");
      if(routeFor(c))controls.append(action(routeFor(c).enabled?"暂停通知":"恢复通知",async()=>{
        const r=await send(routeFor(c).enabled?"COACH_AUTO_PAUSE":"COACH_AUTO_ENABLE",{workspaceId:c.channel_id});
        if(!r.ok)throw Error(r.error);await refresh();
      }));
      if(c.chat_url===snapshot.current?.url&&(c.tab_id!==snapshot.current.tabId||!routeFor(c)||
        routeFor(c).tabId!==snapshot.current.tabId))controls.append(action("恢复原对话标签页",async()=>{
        if(!confirm("将此通道恢复到当前同一对话的标签页？不会延长授权有效期，也不会改变通知目标。"))return;
        const r=await send("COACH_CHANNEL_RESTORE",{channelId:c.channel_id});if(!r.ok)throw Error(r.error);await refresh();
      }));
      controls.append(action("撤销连接",async()=>{
        if(!confirm("撤销这条连接？不会删除任务或审核记录，也不会将旧任务转发给其他对话。"))return;
        const r=await send("COACH_CHANNEL_REVOKE",{channelId:c.channel_id});if(!r.ok)throw Error(r.error);await refresh();
      },"danger"));card.append(controls);
    }
    box.append(card);
  }
  const legacy=(snapshot.state?.routes||[]).filter(r=>!r.channelId);
  for(const r of snapshot.requests||[]){
    if(!r.pending)continue;
    const card=el("article",undefined,"card");
    card.append(el("h2","连接创建结果待核实"),el("p",UI.projectName(snapshot,r.workspaceId)+" · "+r.url),
      el("p","仅重试原始授权请求，不创建替代通道、不续期、不发送消息。","footnote"),
      action("核实原始创建请求",async()=>{
        const result=await send("COACH_CHANNEL_RETRY_CREATE",{channelId:r.channelId});
        if(!result.ok)throw Error(result.error);await refresh();
      }));
    box.append(card);
  }
  if(legacy.length){const card=el("div",undefined,"card");card.append(el("h2","原有工作区连接"),el("p","保留 "+legacy.length+" 条旧连接，未自动迁移。"));
    const a=el("a","管理旧连接 ↗");a.href="popup.html";a.target="_blank";a.rel="noopener";card.append(a);box.append(card);}
  if(!box.childNodes.length)box.append(el("p","暂无连接。点击“新增连接”开始。","muted"));
}
async function refresh(){
  const r=await send("COACH_CHANNEL_SNAPSHOT");if(!r?.ok){online=false;renderHome();$("service").textContent="● 服务不可用";$("settings-service").textContent=r?.error||"检查本机服务和配对";throw Error(r?.error||"本机连接不可用");}
  online=true;snapshot=r;$("service").textContent="● 服务在线";$("settings-service").textContent=r.channelProtocol===1?"独立通知通道服务可用":"旧服务：请先升级，原有连接仍保留";
  const current=currentChannels();if(!current.some(c=>c.channel_id===selected))selected=current.length===1?current[0].channel_id:"";
  renderHome();renderConnections();setOptions($("task-channel"),snapshot.channels||[],selected);
  if(selected){await loadTasks();renderHome();}
  $("diagnostics").textContent=JSON.stringify({protocol:r.channelProtocol,scope:r.workspaceIds,projects:r.projects,lastCheck:r.state.lastCheck,
    pendingCreate:r.requests?.filter(x=>x.pending),delivery:r.state.summary},null,2);
  $("version").textContent="扩展版本 "+chrome.runtime.getManifest().version;
  if(r.requests?.some(x=>x.pending))feedback("有通道创建结果待核实。刷新只读状态，不要重复创建。",true);
}
function startWizard(){
  if(!online)throw Error("请先连接本机服务");
  if(!snapshot?.current?.url)throw Error("请在目标 ChatGPT 对话中打开此插件");
  if(snapshot.channelProtocol!==1)throw Error("请先升级本机服务，原有连接不受影响");
  wizardTarget={...snapshot.current};wizardProject="";step=1;show("wizard");renderWizard();
}
function renderWizard(){
  $("step-label").textContent=step+" / 3";$("step-title").textContent=["","选择项目","新建通知通道","确认连接"][step];
  const box=$("wizard-content");box.replaceChildren();$("wizard-back").textContent=step===1?"取消":"返回";
  $("wizard-next").textContent=step===3?"授权并连接当前对话":"下一步";
  if(step===1){
    const select=el("select");select.id="wizard-project";select.setAttribute("aria-label","选择已批准的项目");
    const placeholder=el("option","请选择项目");placeholder.value="";select.append(placeholder);
    for(const ws of snapshot.workspaceIds){const o=el("option",UI.projectName(snapshot,ws));o.value=ws;select.append(o);}
    select.value=wizardProject;select.addEventListener("change",()=>{wizardProject=select.value;renderWizard();});
    box.append(select,el("p",snapshot.projects?.find(p=>p.workspaceId===wizardProject)?.root||wizardProject||"仅列出本机已批准的项目。不确定项目时不要猜测。","muted"));
    box.append(el("p","需要新的项目目录或隔离工作树？请在 Web GPT 中申请；这里不自动扩展文件访问权限。","footnote"));
    $("wizard-next").disabled=!wizardProject||busy;
  }else if(step===2){
    box.append(el("h2","为当前对话新建独立通道"),el("p","同一项目可以连接不同对话。已有通知通道不变，每条任务只发往它自己的目标。"),
      el("p","本操作不会创建 Git 工作树。并行修改代码需要另行隔离执行工作区。","footnote"));
    const label=el("input");label.id="channel-label";label.maxLength=80;label.value=window.channelLabel||"当前对话";label.setAttribute("aria-label","连接名称");
    label.addEventListener("input",()=>{window.channelLabel=label.value;});box.append(el("label","连接名称"),label);
  }else{
    box.append(details([["项目",UI.projectName(snapshot,wizardProject)],["精确目标",wizardTarget.url],["当前标签页",wizardTarget.tabId],
      ["授权用途","仅接收任务通知；不会批准审核或派发任务"],["有效期","30 天；到期后需要显式重新授权"]]),
      el("p","授权后可能投递属于此通道的待处理通知。不会转移旧任务或覆盖其他连接。","footnote"));
  }
}
async function loadTasks(){
  const id=$("task-channel").value||selected;
  tasks=[];taskChannel=id;if(!id){$("task-list").replaceChildren(el("p","请先选择项目连接。"));return;}
  const result=await send("COACH_CHANNEL_TASKS",{channelId:id});if(!result.readOnly)throw Error(result.error||"任务读取失败");tasks=result.rows;renderTasks();
}
function renderTasks(){
  const box=$("task-list");box.replaceChildren();
  for(const t of tasks.filter(t=>UI.taskMatches(t,$("task-filter").value))){
    const labels=UI.taskLabels(t),card=el("article",undefined,"card");card.append(el("h2",t.title),el("p",labels.execution+" · "+labels.review,"tag"));
    if(t.replaced)card.append(el("p","已被新对话接替：此处保留历史记录，不再负责接续。","muted"));
    else if(t.handoffState==="PENDING")card.append(el("p","交接待确认：原生任务继续，暂不发送新通知或新指令。","muted"));
    card.append(details([["执行",labels.execution],["通知",labels.notification],["Web GPT 回合",labels.ack],["独立测试",labels.test],["审核",labels.review]]));
    const tech=el("details");tech.append(el("summary","任务身份"),details([["操作",t.operationId],["来源",t.source],["事件",t.eventId],["Session",t.sessionId]]));card.append(tech);box.append(card);
  }if(!box.childNodes.length)box.append(el("p","此筛选下暂无任务。创建连接不会自动派发任务。","muted"));
}
for(const b of document.querySelectorAll("[data-view]"))b.addEventListener("click",()=>run(async()=>{
  step=0;show(b.dataset.view);if(view==="tasks-view")await loadTasks();if(view==="work-view")await loadWork();
}));
async function loadWork(){
  const result=await send("COACH_CHANNEL_WORKS");if(!result?.ok)throw Error(result?.error||"工作列表不可用");
  workState=result;renderWork();
  const select=$("local-project"),prior=select.value;select.replaceChildren(el("option","请选择已批准的工作区"));select.firstChild.value="";
  for(const ws of snapshot.workspaceIds){const o=el("option",UI.projectName(snapshot,ws));o.value=ws;select.append(o);}select.value=prior;
}
function renderWork(){
  const box=$("work-list");box.replaceChildren();
  for(const w of workState?.works||[]){
    if(![w.title,w.directory,w.sessionId].join(" ").toLowerCase().includes($("work-search").value.toLowerCase()))continue;
    const target=(snapshot.channels||[]).find(c=>c.channel_id===w.channelId);
    const mine=target?.chat_url===snapshot.current?.url;
    const card=el("article",undefined,"card");
    const status=w.handoffState==="PENDING"?
      (w.handoffDelivery==="needs_attention"||w.handoffDelivery==="in_flight"?"交接消息结果待核实，禁止自动重发":
        w.handoffDelivery==="sent"?"已提交交接消息，等待新对话读取确认":"等待发送交接消息"):
      mine?"当前对话负责":w.handoffState==="ACTIVE"?"已在其他对话接续":"可接续";
    card.append(el("h2",w.title),el("p",status,"tag"),el("p",w.directory,"muted"));
    card.append(details([["本地会话",w.sessionId],["原任务数量（最多 20 条）",w.tasks.length],["通知目标",target?.chat_url||"原有通知授权"]]));
    for(const t of w.tasks)card.append(el("p",t.operationId+" · "+t.state+(t.eventId?" · event "+t.eventId:" · 尚无完成事件"),"footnote"));
    if(w.handoff){const info=el("details");info.append(el("summary","交接信息（不是完成 ACK 或审核）"),
      details([["交接编号",w.handoff.handoffId],["交接包 SHA-256",w.handoff.packetSha256],["确认时间",w.handoff.confirmedAt]]));card.append(info);}
    const pending=workState.pendingRequests?.[w.workspaceId+":"+w.sessionId];
    if(pending)card.append(action("核实原交接",async()=>{
      const result=await send("COACH_CHANNEL_WORK_RETRY",{key:w.workspaceId+":"+w.sessionId});
      if(!result?.ok)throw Error(result?.error);await refresh();await loadWork();
    }));
    else if(!mine)card.append(action("在当前对话继续",async()=>{
      if(!snapshot.current?.url)throw Error("请先打开新的 ChatGPT 对话");
      if(!confirm("接替「"+w.title+"」？\n从："+(target?.chat_url||"原通知对话")+"\n到："+snapshot.current.url+
        "\n保留原代码、任务和 OpenCode 会话，不重发指令。会创建当前对话的通知授权并发送一条交接消息。"+
        "\n新对话确认前暂停此会话的新通知和新指令。原聊天、证据和其他会话不变。"))return;
      const result=await send("COACH_CHANNEL_WORK_CREATE",{workspaceId:w.workspaceId,sessionId:w.sessionId,
        expectedHandoffId:w.handoffId,url:snapshot.current.url,tabId:snapshot.current.tabId});
      if(!result?.ok)throw Error(result?.error);await refresh();await loadWork();
      feedback("交接已登记，等待新对话读取并确认。未重跑任务，未写入完成 ACK。");
    },"primary"));
    box.append(card);
  }
  if(!box.childNodes.length)box.append(el("p","已批准范围内暂无托管工作。可以在下面只读查找本地会话；不会自动创建新任务。","muted"));
}
$("refresh-work").addEventListener("click",()=>run(async()=>{await refresh();await loadWork();}));
$("work-search").addEventListener("input",()=>{renderWork();for(const c of $("local-list").children)c.hidden=!c.textContent.toLowerCase().includes($("work-search").value.toLowerCase());});
$("load-local").addEventListener("click",()=>run(async()=>{
  const workspaceId=$("local-project").value;if(!workspaceId)throw Error("请明确选择工作区");
  const result=await send("COACH_CHANNEL_LOCAL_SESSIONS",{workspaceId});
  if(!result?.ok)throw Error(result?.error);
  const box=$("local-list");box.replaceChildren();
  for(const s of result.sessions||[]){
    const managed=workState?.works.find(w=>w.sessionId===s.sessionId&&w.directory===s.directory);
    const card=el("article",undefined,"card");card.append(el("h2",s.title),el("p",managed?"已托管：可在上方接续":"未托管：仅查看，不派发","tag"),
      details([["会话",s.sessionId],["目录",s.directory],["模型",s.model?s.model.providerID+"/"+s.model.id:"未知"],["原生结果",s.outcome]]));
    if(managed)card.append(action("定位已有工作",async()=>{renderWork();$("work-list").scrollIntoView();}));
    box.append(card);
  }
  if(!box.childNodes.length)box.append(el("p","所选目录没有可显示的本地会话。","muted"));
}));
$("wizard-back").addEventListener("click",()=>{if(step===1){step=0;show("home");}else{step--;renderWizard();}});
$("wizard-next").addEventListener("click",()=>run(async()=>{
  if(step<3){step++;renderWizard();return;}
  const result=await send("COACH_CHANNEL_CREATE",{workspaceId:wizardProject,label:window.channelLabel||"当前对话",...wizardTarget});
  if(!result.ok)throw Error(result.error);selected=result.channelId;step=0;await refresh();show("home");feedback("当前对话已连接。回到对话描述任务即可；尚未派发任何任务。");
}));
$("current-channel").addEventListener("change",()=>{selected=$("current-channel").value;renderHome();$("task-channel").value=selected;});
$("task-channel").addEventListener("change",()=>run(loadTasks));$("task-filter").addEventListener("change",renderTasks);
$("refresh-tasks").addEventListener("click",()=>run(loadTasks));$("refresh-state").addEventListener("click",()=>run(refresh));
$("add-connection").addEventListener("click",()=>run(async()=>{await refresh();startWizard();}));
$("pair-local").addEventListener("click",()=>run(async()=>{
  const result=await send("COACH_PAIR_NATIVE");if(!result?.ok)throw Error(result?.error||"配对失败，请使用高级诊断中的本机安全配对");await refresh();
}));
document.querySelector(".brand").addEventListener("click",e=>{e.preventDefault();step=0;show("home");});
run(refresh);
