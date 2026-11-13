"use strict";
const backlogEl=id=>document.getElementById(id);
const backlogSend=payload=>chrome.runtime.sendMessage(payload);
let backlogRows=[],backlogScope=null,backlogOffset=0,backlogNext=null,backlogBusy=false,backlogCapturedAt="";
const backlogSelected=new Set();
function backlogClearPreview(){
  backlogSelected.clear();backlogEl("preview-output").textContent="尚未生成预览。本版本没有执行入口。";
  backlogEl("preview-status").textContent="";
}
function backlogDraw(){
  backlogClearPreview();const list=backlogEl("rows");list.replaceChildren();
  const filter=backlogEl("filter").value;
  for(const r of backlogRows){
    if(filter==="server"&&!r.serverKnown||filter==="outside"&&r.scope!=="OUTSIDE_SCOPE"||
       filter==="review"&&(!r.serverKnown||!r.inNotificationQueue||r.testOnly||r.notificationType==="PLAN_CONFLICT")||
       filter==="reviewed"&&(!r.serverKnown||!(r.reviewDecision||r.historicalDecision))||
       filter==="conflict"&&r.notificationType!=="PLAN_CONFLICT"||
       filter==="pending"&&r.localState!=="pending"||filter==="test"&&!r.testOnly)continue;
    const tr=document.createElement("tr"),check=document.createElement("input");check.type="checkbox";
    check.setAttribute("aria-label","选择 "+r.key);
    check.addEventListener("change",()=>{
      if(check.checked)backlogSelected.add(r.key);else backlogSelected.delete(r.key);
      backlogEl("preview-output").textContent="选择已变化，请重新生成预览。";
      backlogEl("preview-status").textContent="";
    });
    const first=document.createElement("td");first.append(check);tr.append(first);
    const scopeNames={SERVER_SCOPED:"服务端已授权范围",OUTSIDE_SCOPE:"本地范围外",LOCAL_ONLY_IN_SCOPE:"本地记录（不在服务端当前页，状态未核实）",SCOPE_UNAVAILABLE:"范围暂不可读",IDENTITY_UNKNOWN:"本地身份待核实"};
    const values=[(r.testOnly?"TEST_ONLY · ":"")+(r.workspaceId||"未知工作区")+"\n"+(r.operationId||r.key)+"\n事件 "+(r.eventId||"未知")+" · "+(r.createdAt||"时间未知"),
      scopeNames[r.scope]+"\n"+(r.source||"历史本地账本"),
      r.testOnly?"未执行 Agent":r.executionState||"UNKNOWN",
      "本地："+r.localState+"\n服务端 DOM 回执："+(r.domReceiptAt||"未读取到；不等于未发送"),
      r.serverKnown?(r.reviewDecision||r.historicalDecision|| (r.testOnly?"测试通知，不作任务审核":r.notificationType==="PLAN_CONFLICT"?"PLAN_CONFLICT：等待计划修订，不是正式审核请求":r.inNotificationQueue?"待审核":"无裁决 / 不在可投递队列")):"服务端状态未知"];
    for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}
    list.append(tr);
  }
}
async function backlogLoad(reset=true){
  if(backlogBusy)return;backlogBusy=true;backlogRows=[];backlogDraw();
  for(const id of ["refresh","workspace","previous","next","preview"])backlogEl(id).disabled=true;
  backlogEl("status").textContent="读取只读快照中…";backlogEl("counts").textContent="";
  if(reset)backlogOffset=0;backlogNext=null;
  try{
    const [scope,local]=await Promise.all([backlogSend({type:"COACH_BACKLOG_SCOPE"}),backlogSend({type:"COACH_BACKLOG_LOCAL"})]);
    backlogScope=scope?.ok?scope.workspaceIds:null;
    const select=backlogEl("workspace"),selected=select.value;select.replaceChildren();
    const placeholder=document.createElement("option");placeholder.value="";placeholder.textContent="请选择（不会自动选择）";select.append(placeholder);
    for(const id of backlogScope||[]){const option=document.createElement("option");option.value=id;option.textContent=id;select.append(option);}
    select.value=backlogScope?.includes(selected)?selected:"";
    let page=null,serverError="";
    if(select.value){
      const result=await backlogSend({type:"COACH_BACKLOG_PAGE",workspaceId:select.value,offset:backlogOffset});
      if(!result?.ok)serverError=result?.error||"读取失败";else page=result.page;
    }
    if(!local?.ok)throw Error("本地账本读取失败");
    backlogRows=DevSpaceBacklog.project(page,local,backlogScope);
    backlogCapturedAt=page?.capturedAt||new Date().toISOString();backlogNext=page?.nextOffset??null;
    backlogEl("status").textContent=serverError?"服务端状态不可用："+serverError+"；下面仅展示本地记录，不沿用旧快照。":
      !backlogScope?"工作区范围不可读；仅展示本地记录，不推断范围或审核结果。":
        page?"服务端快照："+backlogCapturedAt+"；跨服务端和本地账本并非原子快照。":"请选择工作区读取服务端状态；当前仅为本地账本。";
    backlogEl("counts").textContent="服务端当前页 "+(page?.rows.length||0)+" / "+(page?.total??"尚未读取")+
      " · 本地账本 "+local.total+"，状态计数 "+JSON.stringify(local.states)+(local.truncated?"（仅显示前 1000 条，本地记录不完整）":"")+
      "。本地不在当前页不等于服务端没有该事件。";
    backlogDraw();
  }catch(error){backlogRows=[];backlogDraw();backlogEl("status").textContent="读取失败："+error.message;}
  finally{
    backlogBusy=false;for(const id of ["refresh","workspace"])backlogEl(id).disabled=false;
    backlogEl("previous").disabled=backlogOffset===0;backlogEl("next").disabled=backlogNext===null;
    backlogEl("preview").disabled=!backlogRows.length;
  }
}
backlogEl("refresh").addEventListener("click",()=>void backlogLoad());
backlogEl("workspace").addEventListener("change",()=>void backlogLoad());
backlogEl("filter").addEventListener("change",backlogDraw);
backlogEl("reason").addEventListener("input",()=>{
  backlogEl("preview-output").textContent="理由已变化，请重新生成预览。";backlogEl("preview-status").textContent="";
});
backlogEl("previous").addEventListener("click",()=>{backlogOffset=Math.max(0,backlogOffset-50);void backlogLoad(false);});
backlogEl("next").addEventListener("click",()=>{if(backlogNext!==null){backlogOffset=backlogNext;void backlogLoad(false);}});
backlogEl("preview").addEventListener("click",()=>{
  try{const preview=DevSpaceBacklog.preview(backlogRows.filter(r=>backlogSelected.has(r.key)),backlogEl("reason").value,backlogCapturedAt);
    backlogEl("preview-output").textContent=JSON.stringify(preview,null,2);backlogEl("preview-status").textContent="预览已生成，0 条变更已执行。";
  }catch(error){backlogEl("preview-status").textContent=error.message;}
});
void backlogLoad();
