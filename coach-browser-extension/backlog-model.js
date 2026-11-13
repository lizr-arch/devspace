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
  return {project,preview,localIdentity};
});
