"use strict";
// Pure projections only. No chrome APIs, storage, networking or mutations.
((root,factory)=>{
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.DevSpaceBacklog=api;
})(globalThis,()=>{
  const id=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
  function localIdentity(key) {
    const match=/^([^:]+):(.+?):(app:[a-f0-9]{64}|dsh:[1-9][0-9]{0,18}|[1-9][0-9]*)$/.exec(key);
    if(!match||!id.test(match[1])||!id.test(match[2]))return null;
    return {workspaceId:match[1],operationId:match[2],eventId:match[3]};
  }
  const keyOf=r=>r.workspaceId+":"+r.operationId+":"+r.eventId;
  function project(page,local,scope) {
    const records=Array.isArray(local?.records)?local.records:[],byKey=new Map(records.map(r=>[r.key,r]));
    const server=page?.rows||[],seen=new Set();
    const rows=server.map(r=>{
      if(!id.test(r.workspaceId)||!id.test(r.operationId)||
         !/^(app:[a-f0-9]{64}|[1-9][0-9]*)$/.test(r.eventId)||r.deliveryWorkspaceId!==page.workspaceId)
        throw Error("服务端返回了不匹配的事件身份");
      const key=keyOf(r);if(seen.has(key))throw Error("事件身份重复");seen.add(key);
      const l=byKey.get(key);
      const localId=l?localIdentity(key):null;
      const ambiguous=!!l&&(!localId||localId.workspaceId!==r.workspaceId||localId.operationId!==r.operationId||localId.eventId!==r.eventId);
      return {...r,key,localState:ambiguous?"AMBIGUOUS_LOCAL_IDENTITY":l?.state||"NO_LOCAL_RECORD",
        localKeyAmbiguous:ambiguous,scope:"SERVER_SCOPED",serverKnown:true};
    });
    for(const l of records){
      if(seen.has(l.key))continue;
      const identity=localIdentity(l.key);
      rows.push({...identity,key:l.key,localState:l.state,createdAt:l.at,executionState:"UNKNOWN",
        reviewDecision:null,historicalDecision:null,domReceiptAt:null,testOnly:false,serverKnown:false,
        scope:!identity||identity.workspaceId==="unknown"?"IDENTITY_UNKNOWN":
          !scope?"SCOPE_UNAVAILABLE":scope.includes(identity.workspaceId)?"LOCAL_ONLY_IN_SCOPE":"OUTSIDE_SCOPE"});
    }
    return rows;
  }
  function preview(rows,reason,capturedAt) {
    if(!rows.length)throw Error("请先勾选要预览的记录");
    if(!reason.trim()||reason.length>500)throw Error("请填写 1–500 字的归档理由");
    return {schema:"DEVSPACE_ARCHIVE_PREVIEW_V1",previewOnly:true,changesApplied:false,
      capturedAt,reason:reason.trim(),count:rows.length,
      warning:"仅预览，不是归档授权。未来执行前必须重新读取状态、核对指纹并另行确认。不会批准任务、补造回执或重发消息。",
      items:rows.map(r=>({key:r.key,eventId:r.eventId??null,workspaceId:r.workspaceId??null,
        operationId:r.operationId??null,evidenceSha256:r.evidenceSha256??null,scope:r.scope,
        executionState:r.executionState,localState:r.localState,reviewDecision:r.reviewDecision??null,
        historicalDecision:r.historicalDecision??null,domReceiptAt:r.domReceiptAt??null,
        testOnly:r.testOnly,serverStateVerifiedInSnapshot:r.serverKnown,
        notificationType:r.notificationType??null,
        hypotheticalEffect:r.serverKnown?"若未来显式归档服务端通知：移出通知待办；保留事件、证据和全部裁决。":
          "仅能预览本地账本整理；服务端状态未核实，不得据此归档服务端事件。",
        warnings:[...(!r.serverKnown?["服务端状态未知；范围外不等于可删除"]:[]),
          ...(r.localKeyAmbiguous?["旧本地 key 的来源命名空间不明确，未合并投递状态"]:[]),
          ...(!r.domReceiptAt?["缺少已读取的服务端 DOM 回执，不表示肯定没发送"]:[]),
          ...(["REWORK","BLOCKED"].includes(r.reviewDecision)?["已有裁决但任务未必完成；后续工作必须保留"]:[]),
          ...(r.notificationType==="PLAN_CONFLICT"?["计划冲突需要修订，不是正式审核请求"]:[]),
          ...(["in_flight","needs_attention"].includes(r.localState)?["发送结果未定，不得重发"]:[]),
          ...(r.testOnly?["TEST_ONLY，不是 Agent 执行或审核完成"]:[])]}))};
  }
  // A review result describes this recorded task, not the whole user requirement.
  // Never derive progress, retry execution or user action from delivery metadata.
  function progress(row) {
    const decision=row.reviewDecision||row.historicalDecision;
    if(!row.serverKnown||row.testOnly)return null;
    const value={reference:row.operationId,status:"进度待确认",result:"当前记录不足以确认任务进度。",
      next:"可回到原对话询问最新进展；请勿仅因状态未知重复提交任务。"};
    if(decision==="APPROVED")return {...value,status:"本次任务审核通过",result:"已有通过裁决，但不代表整个需求已经交付。",next:"回到原对话查看交付结果，并确认是否满足你的需求。"};
    if(decision==="REWORK")return {...value,status:"审核要求修改",result:"这次提交尚未通过，需要修改后再审核；是否已开始修改尚未确认。",next:"可在原对话查看修改要求；此页面不会自动启动修复。"};
    if(decision==="BLOCKED")return {...value,status:"任务遇到阻碍",result:"审核记录为受阻，目前没有足够信息说明具体原因。",next:"回到原对话确认阻碍原因及是否需要你提供信息或授权。"};
    if(row.notificationType==="PLAN_CONFLICT")return {...value,status:"方案需要调整",result:"记录显示方案存在冲突，尚不能确认后续执行进度。",next:"回到原对话查看需要调整的方案。"};
    if(row.executionState==="RUNNING")return {...value,status:"正在执行",result:"服务端记录显示这次任务正在运行。",next:"暂不需要重复提交，可稍后点击「更新进度」。"};
    if(row.executionState==="FAILED")return {...value,status:"本次执行未成功",result:"执行记录显示失败，尚不能确认是否已安排重试。",next:"回到原对话查看失败原因，不要直接重复发送任务。"};
    if(row.executionState==="COMPLETED")return {...value,status:"执行结束，待确认结果",result:"执行步骤已结束，尚未读取到审核通过的裁决。",next:"可稍后更新进度；需要确认交付内容时回到原对话查看。"};
    if(row.inNotificationQueue)return {...value,status:"等待审核确认",result:"已记录审核请求，但无法据此确认审核是否正在进行。",next:"可稍后更新进度，无需重新发送审核通知。"};
    return value;
  }
  function requirements(page){
    const waitingNext=["等待后续任务","已有部分任务通过审核，其余任务尚未开始。可稍后更新进度，或在原对话询问安排。"];
    const states={NOT_STARTED:["待开始","暂不需要你操作。任务尚未开始，可稍后更新进度。"],RUNNING:["正在处理","暂不需要你操作，可稍后更新进度。"],REWORKING:["正在修改","暂不需要你操作，修改后的结果仍需审核。"],REWORK_REQUIRED:["审核要求修改","尚未确认修复是否开始，可在原对话询问进展。"],AWAITING_REVIEW:["等待审核","暂不需要重复提交，审核通过前不算完成。"],AWAITING_ACCEPTANCE:["等待交付验收","任务审核已通过，尚未登记完整需求的交付验收。"],NEEDS_USER:["需要你处理",""],COMPLETED:["已完成","可回到原对话查看交付物；如不符合预期，请说明需要调整的部分。"],BLOCKED:["处理遇到阻碍","可回到原对话了解原因，目前未登记具体需要你操作的事项。"],UNKNOWN:["进度待确认","可在原对话询问进展；不要因状态未知重复提交任务。"]};
    states.AWAITING_NEXT_TASK=waitingNext;
    if(!page||!Array.isArray(page.rows))return [];
    const seen=new Set();
    return page.rows.map(r=>{
      if(!r||!id.test(r.requirementId)||seen.has(r.requirementId)||!states[r.state]||
        ![r.title,r.description,r.projectName].every(s=>typeof s==='string'&&s.trim()&&s.length<=4000)||
        r.conversationUrl!=null&&(typeof r.conversationUrl!=='string'||!/^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{16,64}$/.test(r.conversationUrl))||
        !Array.isArray(r.tasks)||!r.tasks.length||r.tasks.length>50||
        !Array.isArray(r.acceptance)||!r.acceptance.length||r.acceptance.some(a=>!a||typeof a.title!=='string'||a.title.length>500)||
        r.state==='NEEDS_USER'&&(!r.action||typeof r.action.message!=='string'||typeof r.action.reason!=='string')||
        r.state==='COMPLETED'&&(typeof r.delivery!=='string'||!r.delivery||r.tasks.some(t=>t.state!=='APPROVED')))
        throw Error('需求数据不完整，请稍后更新或联系助手核实');
      seen.add(r.requirementId);
      return {...r,status:states[r.state][0],next:r.state==='NEEDS_USER'?r.action.message:states[r.state][1]};
    }).sort((a,b)=>(a.state==='NEEDS_USER'?0:a.state==='COMPLETED'?2:1)-(b.state==='NEEDS_USER'?0:b.state==='COMPLETED'?2:1));
  }
  return {project,preview,localIdentity,progress,requirements};
});
