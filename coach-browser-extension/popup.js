"use strict";
const el=id=>document.getElementById(id);
let latest={paired:false,online:false,pending:0,events:[]};
function message(payload){return new Promise((resolve,reject)=>{
  chrome.runtime.sendMessage(payload,response=>{
    if(chrome.runtime.lastError) reject(new Error("extension_not_ready"));
    else resolve(response);
  });
});}
function render(value){
  latest=value||latest;
  el("status").textContent=latest.online ?
    "事件服务在线 · 待处理 "+latest.pending+" 项" :
    (latest.paired ? "事件服务离线（已配对）" : "本机服务尚未配对");
  el("tasks").textContent=latest.events.length ?
    latest.events.map(e=>"#"+e.event_id+" · "+(e.event_type==="PLAN_CONFLICT"?"计划冲突 · ":
      e.event_type==="DSH_MAILBOX_WAKE"?"信箱唤醒 · ":"")+e.operation_id).join("\n") : "无待处理事件";
  el("copy").disabled=!latest.online || !latest.events.length;
}
async function reload(){
  try{
    const state=await message({type:"COACH_STATUS"});
    el("extension-id").textContent=state.extensionId||"—";
    render(state.status);
    if(typeof autoStatus==="function")await autoStatus();
  }catch{el("feedback").textContent="扩展后台尚未就绪";}
}
el("pair").addEventListener("click",async()=>{
  const port=Number(el("port").value);
  const token=el("token").value.trim();
  el("token").value="";
  try{
    const result=await message({type:"COACH_PAIR",port,token});
    el("feedback").textContent=result.ok ? "配对成功" : "配对失败："+result.message;
  }catch{el("feedback").textContent="配对通信失败";}
  await reload();
});
el("unpair").addEventListener("click",async()=>{
  if(!window.confirm("将清除本机配对和全部本地连接记录；这不等于 Sidecar 已确认撤销远端授权。继续？"))return;
  try{
    const result=await message({type:"COACH_UNPAIR"});
    el("feedback").textContent=result?.ok?"已清除本地配对与连接；远端授权请在 Sidecar 核对。":"清除未完成，请检查连接状态。";
  }catch{el("feedback").textContent="清除失败：后台通信中断。";}
  el("token").value="";await reload();
});
el("pair-native").addEventListener("click",async()=>{
  try{const result=await message({type:"COACH_PAIR_NATIVE"});el("feedback").textContent=result.ok?"配对成功":("无法安全配对："+result.message);}
  catch{el("feedback").textContent="本机配对主机不可用；可继续手动配对。";}
  await reload();
});
el("auto-dsh-one-click").addEventListener("click",async()=>{
  if(!window.confirm("这是固定历史工作区的旧版连接，会直接绑定当前 Chat 并启用通知。确定继续？"))return;
  try{
    const result=await message({type:"COACH_AUTO_DSH_ONE_CLICK"});
    el("feedback").textContent=result?.ok ? result.message : ("一键绑定失败："+(result?.error||"未知错误"));
  }catch{el("feedback").textContent="扩展后台尚未就绪";}
  await reload();
});
el("refresh").addEventListener("click",async()=>{
  try{render(await message({type:"COACH_REFRESH"}));}
  catch{el("feedback").textContent="刷新失败";}
});
el("copy").addEventListener("click",async()=>{
  const reviews=latest.events.filter(e=>e.event_type==="READY_FOR_GPT_REVIEW").map(e=>e.operation_id).join(", ");
  const conflicts=latest.events.filter(e=>e.event_type==="PLAN_CONFLICT").map(e=>e.operation_id).join(", ");
  const wakeIds=latest.events.filter(e=>e.event_type==="DSH_MAILBOX_WAKE").map(e=>e.operation_id);
  const instruction="请先查询 DevSpace MCP coach_realtime_status 并读取对应不可变证据，不要重复运行已完成的 Agent。"+
    (reviews?"独立审核以下任务的真实源码、Git 差异与测试证据并写回有证据的裁决："+reviews+"。":"")+
    (conflicts?"以下任务报告 PLAN_CONFLICT，请核对反证并明确修订契约，不要提交正式审核裁决或自动继续："+conflicts+"。":"")+
    (wakeIds.length?"另请读取共享信箱 MAILBOX.md 中 messageId="+wakeIds.join(" / ")+
      " 的 DSH wake 块，核对 contentSha256 后按 topic 处理。":"");
  try{await navigator.clipboard.writeText(instruction);el("feedback").textContent="已复制，请自行发送到 ChatGPT。";}
  catch{el("feedback").textContent="复制失败，请手动记录事件 ID。";}
});
el("open-panel").addEventListener("click",()=>chrome.sidePanel.open({windowId:chrome.windows.WINDOW_ID_CURRENT})
  .catch(()=>{el("feedback").textContent="无法打开任务面板，请检查扩展侧边栏权限。";}));
void reload();
