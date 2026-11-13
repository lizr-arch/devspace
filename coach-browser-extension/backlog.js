"use strict";
const backlogEl=id=>document.getElementById(id);
const backlogSend=payload=>chrome.runtime.sendMessage(payload);
let backlogRows=[],backlogScope=null,backlogOffset=0,backlogNext=null,backlogBusy=false,backlogCapturedAt="";
const backlogSelected=new Set();
let backlogPage=null;
let requirementPage=null,requirementOffset=0,requirementNext=null;
function progressDraw(){
  const container=backlogEl("progress-cards");container.replaceChildren();
  const all=DevSpaceBacklog.requirements(requirementPage),filter=backlogEl('requirement-filter').value;
  const tasks=all.filter(r=>filter==='all'||filter==='attention'&&r.state==='NEEDS_USER'||filter==='active'&&r.state!=='COMPLETED'||filter==='completed'&&r.state==='COMPLETED');
  backlogEl("progress-summary").textContent=requirementPage?"本页显示 "+tasks.length+" / "+all.length+" 项需求 · 所选空间共 "+requirementPage.total+" 项已登记需求。筛选仅作用于当前页。更新时间："+requirementPage.capturedAt:"";
  for(const task of tasks){
    const card=document.createElement("article");card.className="progress-card";
    const heading=document.createElement("h2");heading.textContent=task.title;card.append(heading);
    for(const [label,text] of [["项目：",task.projectName],["你的需求：",task.description],["当前进展：",task.status],
      ["已通过审核的任务：",task.tasks.filter(t=>t.state==='APPROVED').length+" / "+task.tasks.length+"（不是需求完成百分比）"],
      ["已验证的结果：",task.tasks.filter(t=>t.state==='APPROVED').map(t=>t.title||'已关联任务').join('；')||"暂无任务通过审核的记录"],
      ["交付结果：",task.delivery||"尚未登记交付结果"],...(task.action?[["为什么需要你：",task.action.reason]]:[]),["下一步建议：",task.next]]){
      const p=document.createElement("p"),strong=document.createElement("strong");strong.textContent=label;p.append(strong,document.createTextNode(text));card.append(p);
    }
    const acceptance=document.createElement('details'),summary=document.createElement('summary');summary.textContent='这项需求怎样才算完成？';acceptance.append(summary);
    const criteria=document.createElement('ul');for(const a of task.acceptance){const li=document.createElement('li');li.textContent=a.title+(a.verification?" · 验收记录："+a.verification:"");criteria.append(li);}acceptance.append(criteria);card.append(acceptance);
    const work=document.createElement('details'),workSummary=document.createElement('summary');workSummary.textContent='各项工作的进展';work.append(workSummary);
    const workList=document.createElement('ul'),workStates={NOT_STARTED:'待开始',RUNNING:'正在处理',APPROVED:'已通过审核',REWORK:'审核要求修改',BLOCKED:'遇到阻碍',FAILED:'本次执行未成功',AWAITING_REVIEW:'等待审核',UNKNOWN:'进度待确认'};
    for(const t of task.tasks){const li=document.createElement('li');li.textContent=(t.title||'已关联任务')+'：'+(t.reworkStarted?'正在修改':workStates[t.state]||'进度待确认');workList.append(li);}work.append(workList);card.append(work);
    if(task.conversationUrl){const link=document.createElement('a');link.href=task.conversationUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent='回到需求对话';card.append(link);}
    const reference=document.createElement("p");reference.className="reference muted";reference.textContent="需求参考编号："+task.requirementId;card.append(reference);container.append(card);
  }
  if(requirementPage&&!tasks.length){const p=document.createElement('p');p.textContent=all.length?'当前页没有符合筛选条件的需求，可切换筛选或翻页。':'此空间还没有登记需求。请回到原对话告诉助手登记需求名称、验收条件和关联任务；历史通知不会自动转为需求。';container.append(p);}
}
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
  if(backlogBusy)return;backlogBusy=true;backlogRows=[];backlogPage=null;requirementPage=null;requirementNext=null;backlogDraw();progressDraw();
  backlogEl("progress-status").textContent="正在更新，请稍候…";
  for(const id of ["refresh","workspace","previous","next","preview","requirement-previous","requirement-next"])backlogEl(id).disabled=true;
  backlogEl("status").textContent="读取只读快照中…";backlogEl("counts").textContent="";
  if(reset)backlogOffset=0;backlogNext=null;
  try{
    const [scope,local]=await Promise.all([backlogSend({type:"COACH_BACKLOG_SCOPE"}),backlogSend({type:"COACH_BACKLOG_LOCAL"})]);
    backlogScope=scope?.ok?scope.workspaceIds:null;
    const select=backlogEl("workspace"),selected=select.value;select.replaceChildren();
    const placeholder=document.createElement("option");placeholder.value="";placeholder.textContent="选择项目空间";select.append(placeholder);
    for(const id of backlogScope||[]){const option=document.createElement("option");option.value=id;option.textContent=scope.projectNames?.[id]?scope.projectNames[id]+" · "+id:id;select.append(option);}
    select.value=backlogScope?.includes(selected)?selected:"";
    let page=null,serverError="",requirementError="";
    if(select.value){
      const result=await backlogSend({type:"COACH_BACKLOG_PAGE",workspaceId:select.value,offset:backlogOffset});
      if(!result?.ok)serverError=result?.error||"读取失败";else page=result.page;
      const requirements=await backlogSend({type:"COACH_REQUIREMENT_PAGE",workspaceId:select.value,offset:requirementOffset});
      if(!requirements?.ok)requirementError=requirements?.error||"读取失败";
      else {DevSpaceBacklog.requirements(requirements.page);requirementPage=requirements.page;requirementNext=requirements.page.nextOffset;}
    }
    const safeLocal=local?.ok?local:{records:[],total:null,states:{}};
    try{backlogRows=DevSpaceBacklog.project(page,safeLocal,backlogScope);}
    catch(error){backlogRows=[];page=null;serverError="读取失败："+error.message;}
    backlogPage=page;progressDraw();
    backlogEl("progress-status").textContent=requirementError?"暂时无法更新需求进度。请稍后点击「更新进度」；不要重复提交任务。若服务尚未升级，请联系助手。错误码："+requirementError:
      !backlogScope?"暂时无法连接项目空间。请检查本机服务与扩展连接后，再点击「更新进度」。":
      !requirementPage?"先选择项目空间，再查看进度；无需操作下方历史记录。":"已更新需求进度。需要你处理的事项优先显示；完成状态以登记的验收记录为依据。";
    backlogCapturedAt=page?.capturedAt||new Date().toISOString();backlogNext=page?.nextOffset??null;
    backlogEl("status").textContent=serverError?"服务端状态不可用："+serverError+"；下面仅展示本地记录，不沿用旧快照。":
      !backlogScope?"工作区范围不可读；仅展示本地记录，不推断范围或审核结果。":
        page?"服务端快照："+backlogCapturedAt+"；跨服务端和本地账本并非原子快照。":"请选择工作区读取服务端状态；当前仅为本地账本。";
    backlogEl("counts").textContent="服务端当前页 "+(page?.rows.length||0)+" / "+(page?.total??"尚未读取")+
      " · 本地账本 "+(safeLocal.total??"读取失败，仅隐藏本地历史，不影响需求进度")+"，状态计数 "+JSON.stringify(safeLocal.states)+(safeLocal.truncated?"（仅显示前 1000 条，本地记录不完整）":"")+
      "。本地不在当前页不等于服务端没有该事件。";
    backlogDraw();
  }catch(error){backlogRows=[];backlogPage=null;requirementPage=null;requirementNext=null;backlogDraw();progressDraw();backlogEl("status").textContent="读取失败："+error.message;backlogEl("progress-status").textContent="暂时无法读取进度。请点击「更新进度」重试；仍失败时，可展开技术详情并把错误信息发给助手。";}
  finally{
    backlogBusy=false;for(const id of ["refresh","workspace"])backlogEl(id).disabled=false;
    backlogEl("previous").disabled=backlogOffset===0;backlogEl("next").disabled=backlogNext===null;
    backlogEl("preview").disabled=!backlogRows.length;
    backlogEl('requirement-previous').disabled=requirementOffset===0;
    backlogEl('requirement-next').disabled=requirementNext===null;
  }
}
backlogEl("refresh").addEventListener("click",()=>void backlogLoad());
backlogEl("workspace").addEventListener("change",()=>{requirementOffset=0;void backlogLoad();});
backlogEl('requirement-filter').addEventListener('change',progressDraw);
backlogEl('requirement-previous').addEventListener('click',()=>{requirementOffset=Math.max(0,requirementOffset-50);void backlogLoad(false);});
backlogEl('requirement-next').addEventListener('click',()=>{if(requirementNext!==null){requirementOffset=requirementNext;void backlogLoad(false);}});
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
