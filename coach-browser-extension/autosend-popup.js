"use strict";
const findAuto = id => document.getElementById(id);
const AUTO_CHAT_URL = /^\/(?:g\/[^/]+\/)?c\/[A-Za-z0-9_-]{8,128}\/?$/;
let autoManagedRoutes=[];
let autoLoading=false;
let autoMutating=false;
function autoRouteKey(route) {
  return route.routeId ? "route:"+route.routeId : "workspace:"+route.workspaceId;
}
function autoSelectedRoute() {
  return autoManagedRoutes.find(route=>autoRouteKey(route)===findAuto("auto-route-select").value);
}
function autoRoutePayload(route) {
  return route.routeId?{routeId:route.routeId}:{workspaceId:route.workspaceId};
}
function autoRenderManagedRoutes() {
  const selected=autoSelectedRoute();
  findAuto("auto-target").textContent=selected?.url||"未选择连接";
  findAuto("auto-status").textContent=selected?
    (selected.enabled?"通知已启用":"通知已暂停")+" · "+(selected.routeId?"DSH 精确会话":selected.grantVerified?"工作区授权":"旧版未验证绑定"):
    "请选择连接后操作（不会默认选中唯一连接）";
  findAuto("auto-enable").disabled=!selected||selected.enabled;
  findAuto("auto-pause").disabled=!selected||!selected.enabled;
  findAuto("auto-unbind").disabled=!selected;
  findAuto("auto-restore-notification").disabled=!selected||selected.grantSource!=="paired_chrome_extension";
}
function autoPopupChatUrl(value) {
  try {
    const url = new URL(value);
    if(url.protocol!=="https:"||url.hostname!=="chatgpt.com"||url.port||
       !AUTO_CHAT_URL.test(url.pathname))return null;
    return url.origin+url.pathname.replace(/\/$/,"");
  }catch{return null;}
}
async function autoPopupCurrentUrl() {
  try {
    const tabs=await chrome.tabs.query({active:true,currentWindow:true});
    return autoPopupChatUrl(tabs?.[0]?.url);
  }catch{return null;}
}
function autoConnectionUI(state,url) {
  const button=findAuto("auto-one-click");
  const codexButton=findAuto("auto-codex-workspace-bind");
  const label=findAuto("auto-connection-state");
  const hint=findAuto("auto-one-click-status");
  const desc=findAuto("auto-current-chat-note");
  const dot=findAuto("auto-connection-dot");
  const cancel=findAuto("auto-cancel-pending");
  const routes=[...(state.routes||[]),...(state.multiRoutes||[])];
  const pending=[...(state.pendingBinding||[]),...(state.pendingRouteBinding||[])];
  const current=url?routes.find(r=>autoPopupChatUrl(r?.url)===url):null;
  const waitingFor=url?pending.find(r=>autoPopupChatUrl(r?.url)===url):null;
  const waiting=!!waitingFor;
  dot.dataset.state="neutral";
  // The worker's cancel protocol only cancels legacy workspace challenges.
  cancel.hidden=!waiting||!!waitingFor?.routeId;
  button.dataset.action="connect";
  button.disabled=false;
   // Only enable after scope AND current route checks, never during the fetch.
   codexButton.disabled=true;
  if(!url) {
    label.textContent="请打开具体的 ChatGPT 对话";
    desc.textContent="先切换到要接收 Codex 审核通知的 ChatGPT 对话，再打开本扩展。";
    hint.textContent="观察面板只显示任务记录，不负责绑定。";
    button.textContent="连接当前对话";button.disabled=true;
    codexButton.disabled=true;
  } else if(waiting) {
    codexButton.disabled=true;
    label.textContent=waitingFor.submitted===true?"正在等待 Web GPT 确认":"绑定消息的发送状态待核实";
    desc.textContent=waitingFor.submitted===true?
      "绑定请求已提交到当前对话，正在等待 Web GPT 确认。":
      "无法确认绑定请求是否已经发送；请先查看目标对话或输入框，防止重复发送。";
    hint.textContent=waitingFor.submitted===true?
      "确认后会自动启用通知，无需再点其他按钮。":
       (waitingFor.routeId?"精确会话请求状态待核实；此界面不支持撤销该请求，请勿重复连接。":
         "如确认既没有消息也没有草稿，可先取消此次待核实请求，再重新连接。");
    button.textContent=waitingFor.submitted===true?"等待确认中":"发送状态待核实";button.disabled=true;
    dot.dataset.state="pending";
   } else if(current?.enabled && (current.grantVerified===true||current.routeId)) {
    codexButton.disabled=true;
     label.textContent="当前对话已授权";
     desc.textContent=current.routeId?"已连接 DSH 精确会话："+current.dshSessionId:
       "此对话已关联工作区："+current.workspaceId+"。通知授权不代表审核完成。";
    hint.textContent="浏览器提交不等于 Web GPT 审核通过；是否完成请查看审核回执。";
    button.textContent="当前对话已连接";button.disabled=true;
    dot.dataset.state="connected";
   } else if(current?.grantVerified!==true && !current?.routeId && current) {
    codexButton.disabled=true;
    label.textContent="发现旧版连接，需要更新授权";
    desc.textContent="当前对话保留着旧的工作区绑定，但缺少新通信所需的验证。";
    hint.textContent="点击下方按钮会向本对话发起一次新授权，不会自动重放旧消息。";
    button.textContent="更新当前对话连接";
    dot.dataset.state="pending";
  } else if(current) {
    codexButton.disabled=true;
    label.textContent="当前对话通知已暂停";
    desc.textContent="工作区与对话已经绑定，通知处于暂停状态。";
    hint.textContent="点击恢复即可继续接收新审核事件。";
    button.textContent="恢复当前对话通知";button.dataset.action="resume";
    dot.dataset.state="pending";
  } else {
    label.textContent="当前对话尚未连接";
     desc.textContent="可在下方选择 Codex 工作区授权通知；DSH 会话连接是另一种用途，位于折叠区。";
    hint.textContent="首次连接会向当前对话发送一条授权确认请求，不读取聊天历史。";
    button.textContent="连接当前对话";
  }
  const other=routes.length-(current?1:0);
  const badge=findAuto("ui-version");
  if(badge)badge.textContent=state.version||chrome.runtime.getManifest().version;
  if(other>0 && !current && url)hint.textContent+=" 已有 "+other+" 条其他对话连接，不会受影响。";
}
async function autoStatus() {
  if(autoLoading)return;
  autoLoading=true;
  try {
    const result=await chrome.runtime.sendMessage({type:"COACH_AUTO_STATUS"});
    if(!result?.ok || !result.state)throw new Error("extension_not_ready");
    const state=result.state;
    const currentUrl=await autoPopupCurrentUrl();
    autoConnectionUI(state,currentUrl);
     const scopeResult=await chrome.runtime.sendMessage({type:"COACH_AUTO_NOTIFICATION_SCOPE"})
       .catch(()=>({ok:false,error:"读取工作区范围失败"}));
    const workspaceSelect=findAuto("auto-codex-workspace");
    const previousSelection=workspaceSelect.value;
    workspaceSelect.replaceChildren();
    const placeholder=document.createElement("option");placeholder.value="";
     const scopeOK=scopeResult?.ok&&Array.isArray(scopeResult.workspaceIds);
     placeholder.textContent=scopeOK?"请选择工作区（不会自动猜测）":"Sidecar 授权范围不可用";
    workspaceSelect.append(placeholder);
     if(scopeOK)for(const workspaceId of scopeResult.workspaceIds) {
      const option=document.createElement("option");option.value=workspaceId;option.textContent=workspaceId;
      workspaceSelect.append(option);
    }
     workspaceSelect.value=scopeOK&&scopeResult.workspaceIds.includes(previousSelection)?previousSelection:"";
     workspaceSelect.disabled=!scopeOK;
     findAuto("auto-scope-status").textContent=scopeOK?
        (scopeResult.workspaceIds.length?"工作区范围可读 · "+scopeResult.workspaceIds.length+" 个可选；此列表不代表各工作区均已授权给当前 Chat":"工作区范围可读，但没有可授权的工作区。请先在 Sidecar 配置正式范围。"):
       "工作区范围不可读："+(scopeResult?.error||"未知错误")+"。事件服务在线也不能替代此检查。";
     const routes=[...(state.routes||[]),...(state.multiRoutes||[])];
     const hasCurrent=routes.some(r=>autoPopupChatUrl(r.url)===currentUrl);
     const hasPending=[...(state.pendingBinding||[]),...(state.pendingRouteBinding||[])].some(r=>autoPopupChatUrl(r.url)===currentUrl);
     findAuto("auto-codex-workspace-bind").disabled=!scopeOK||!workspaceSelect.value||!currentUrl||hasCurrent||hasPending||autoMutating;
     autoManagedRoutes=routes;
     const routeSelect=findAuto("auto-route-select"),previousRoute=routeSelect.value;
     routeSelect.replaceChildren();
     const choose=document.createElement("option");choose.value="";choose.textContent="请选择连接（不会自动选择）";routeSelect.append(choose);
    const routeList=findAuto("auto-routes");routeList.replaceChildren();
    for(const route of routes) {
      const li=document.createElement("li");
       li.textContent=route.workspaceId+" · "+(route.enabled?"通知已启用":"通知已暂停")+
         " · "+(route.routeId?"DSH 会话 "+route.dshSessionId:route.grantVerified?"工作区授权已验证":"旧版未验证绑定");
       routeList.append(li);
       const option=document.createElement("option");option.value=autoRouteKey(route);
       option.textContent=li.textContent+(route.routeId?" · "+route.routeId:"");routeSelect.append(option);
     }
     routeSelect.value=routes.some(r=>autoRouteKey(r)===previousRoute)?previousRoute:"";
     autoRenderManagedRoutes();
    findAuto("auto-diagnostic").textContent=state.blocking||
      (state.lastCheck?state.lastCheck.message+"（"+state.lastCheck.code+"）":"尚无投递检查");
     const summary=state.summary||{};
     findAuto("auto-count").textContent="待投递 "+(summary.pending||0)+" · 发送中 "+(summary.in_flight||0)+
       " · 已提交 "+(summary.sent||0)+" · 待人工核实 "+(summary.needs_attention||0)+" · 回执待同步 "+(summary.receipt_pending||0);
    const list=findAuto("auto-list");list.replaceChildren();
    for(const item of state.recent||[]) {
      const li=document.createElement("li");
      li.textContent=item.key+" · "+item.state+" · "+item.reason;
      if(item.state==="pending"||item.state==="needs_attention") {
        const sent=document.createElement("button");
        sent.textContent="确认已手动发送";
        sent.addEventListener("click",()=>{
          if(window.confirm("请先确认消息确实进入对应的 ChatGPT 对话。此操作不会产生 DOM 回执。继续？"))
            void resolveAuto(item.key,"mark_sent");
        });
        li.append(sent);
      }
      if(item.state==="needs_attention") {
        const retry=document.createElement("button");
        retry.textContent="确认未发出后重试";
        retry.addEventListener("click",()=>{
          if(window.confirm("必须先检查 ChatGPT 对话，确认消息尚未发出，否则可能重复发送。继续？"))
            void resolveAuto(item.key,"retry");
        });
        li.append(retry);
      }
      list.append(li);
    }
  }catch{
    const state=findAuto("auto-connection-state");
    state.textContent="扩展后台暂不可用";
    findAuto("auto-connection-dot").dataset.state="error";
    findAuto("auto-one-click").disabled=true;
    findAuto("auto-codex-workspace-bind").disabled=true;
    findAuto("auto-codex-workspace").disabled=true;
     findAuto("auto-one-click-status").textContent="请先在 Chrome 扩展程序页面重新加载 DevSpace Coach Watch。";
     autoManagedRoutes=[];
     autoRenderManagedRoutes();
   }finally{
     autoLoading=false;
   }
}
for(const [id,type] of [
 ["auto-bind","COACH_AUTO_BIND"],["auto-enable","COACH_AUTO_ENABLE"],
 ["auto-pause","COACH_AUTO_PAUSE"],["auto-unbind","COACH_AUTO_UNBIND"],
 ["auto-check","COACH_AUTO_PUMP"]
 ])findAuto(id).addEventListener("click",async()=>{
   if(autoMutating)return;
   const route=autoSelectedRoute();
   if(type!=="COACH_AUTO_BIND"&&type!=="COACH_AUTO_PUMP"&&!route)return;
   if(type==="COACH_AUTO_PUMP"&&!window.confirm("这会尝试向已授权对话投递待处理消息，继续？"))return;
   if(type==="COACH_AUTO_BIND"&&!window.confirm("这是旧版绑定，不完成新式授权，并可能替换该工作区的原绑定。继续？"))return;
   if(type==="COACH_AUTO_UNBIND"&&!window.confirm("仅撤销所选连接，不删除聊天记录。继续？"))return;
   autoMutating=true;
   try {
     const scope=type==="COACH_AUTO_BIND"?{workspaceId:findAuto("auto-workspace").value.trim()}:
       type==="COACH_AUTO_PUMP"?{}:autoRoutePayload(route);
     const result=await chrome.runtime.sendMessage({type,...scope});
    findAuto("auto-feedback").textContent=!result?.ok?(result?.error||"操作失败"):
      type==="COACH_AUTO_PUMP"?(result.state?.blocking||result.state?.lastCheck?.message||"队列已检查"):"操作成功";
   }catch{findAuto("auto-feedback").textContent="后台通信失败";}
   finally{autoMutating=false;}
  await autoStatus();
});
findAuto("auto-restore-notification").addEventListener("click",async()=>{
   const route=autoSelectedRoute();
    if(!route||route.grantSource!=="paired_chrome_extension")return;
   if(!window.confirm("仅在当前标签页是原授权对话时重新关联，并恢复通知。继续？"))return;
   const result=await chrome.runtime.sendMessage({type:"COACH_AUTO_RESTORE_NOTIFICATION_TAB",workspaceId:route.workspaceId})
    .catch(()=>({ok:false,error:"后台通信失败"}));
  findAuto("auto-feedback").textContent=result?.ok?(result.message||"已恢复原标签页"):(result?.error||"恢复失败");
  await autoStatus();
});
async function resolveAuto(key,action){
  try {
    const result=await chrome.runtime.sendMessage({type:"COACH_AUTO_RESOLVE",key,action});
    findAuto("auto-feedback").textContent=result?.ok?"状态已更新":(result?.error||"状态更新失败");
  }catch{findAuto("auto-feedback").textContent="状态更新失败";}
  await autoStatus();
}
findAuto("auto-cancel-pending").addEventListener("click",async()=>{
  const result=await chrome.runtime.sendMessage({type:"COACH_AUTO_BIND_CANCEL"})
    .catch(()=>({ok:false,error:"通信失败"}));
  findAuto("auto-feedback").textContent=result?.ok?
    (result.cancelled?"已取消此对话的待确认绑定":"当前对话没有待确认绑定"):
    (result?.error||"取消失败");
  await autoStatus();
});
findAuto("auto-one-click").addEventListener("click",async()=>{
   const button=findAuto("auto-one-click");
   if(button.disabled||autoMutating)return;
   autoMutating=true;
   button.disabled=true;
   findAuto("auto-codex-workspace-bind").disabled=true;
  const action=button.dataset.action;
  try{
    const currentUrl=await autoPopupCurrentUrl();
    const prior=await chrome.runtime.sendMessage({type:"COACH_AUTO_STATUS"});
     const route=[...(prior?.state?.routes||[]),...(prior?.state?.multiRoutes||[])].find(r=>autoPopupChatUrl(r?.url)===currentUrl);
     if(action==="resume"&&!route)throw new Error("route_changed");
     const payload=action==="resume"?{type:"COACH_AUTO_ENABLE",...autoRoutePayload(route)}:
      {type:"COACH_AUTO_ONE_CLICK"};
    const result=await chrome.runtime.sendMessage(payload);
    findAuto("auto-feedback").textContent=result?.ok?"":(result?.error||"连接请求失败");
    if(result?.ok)findAuto("auto-one-click-status").textContent=result?.message||"已请求，等待 Web GPT 确认。";
   }catch{findAuto("auto-feedback").textContent="通信失败或连接已变化，请刷新状态后重试。";}
   finally{autoMutating=false;}
  await autoStatus();
});
findAuto("auto-codex-workspace-bind").addEventListener("click",async()=>{
  const button=findAuto("auto-codex-workspace-bind");
   if(button.disabled||autoMutating)return;
   autoMutating=true;
   button.disabled=true;
   findAuto("auto-one-click").disabled=true;
  try{
    const result=await chrome.runtime.sendMessage({type:"COACH_AUTO_CODEX_WORKSPACE_BIND",
      workspaceId:findAuto("auto-codex-workspace").value});
     findAuto("auto-feedback").textContent=result?.ok?
       (result.message||"已授权此 Chat 接收所选工作区通知（仅通知权限）"):(result?.error||"Codex 工作区绑定请求失败");
   }catch{findAuto("auto-feedback").textContent="扩展后台通信失败";}
   finally{autoMutating=false;}
  await autoStatus();
});
findAuto("auto-codex-workspace").addEventListener("change",()=>void autoStatus());
findAuto("auto-route-select").addEventListener("change",autoRenderManagedRoutes);
findAuto("auto-refresh").addEventListener("click",()=>void autoStatus());
void autoStatus();
