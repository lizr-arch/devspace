(function(root){
  "use strict";
  function canonical(url){try{const u=new URL(url);return u.protocol==="https:"&&u.hostname==="chatgpt.com"&&!u.port&&!u.username&&!u.password&&/^\/(?:g\/[^/]+\/)?c\/[A-Za-z0-9_-]{8,128}\/?$/.test(u.pathname)?u.origin+u.pathname.replace(/\/$/,""):null;}catch{return null;}}
  function channelState(c,route,tab,now=Date.now()){
    if(c.revoked_at)return {label:"已撤销",code:"revoked"};
    if(c.expires_at<=now)return {label:"授权已过期",code:"expired"};
    if(!route)return {label:"未在本扩展启用",code:"unavailable"};
    if(!route.tabReady)return {label:"原标签页已关闭",code:"tab_missing"};
    if(route.tabId!==undefined&&route.tabId!==c.tab_id)return {label:"标签页恢复结果待核实",code:"tab_mismatch"};
    if(tab&&canonical(tab.url)===c.chat_url&&tab.tabId!==c.tab_id)return {label:"绑定在原标签页，请显式恢复到此页",code:"other_tab"};
    if(tab&&tab.tabId===c.tab_id&&canonical(tab.url)!==c.chat_url)return {label:"标签页地址已变化",code:"wrong_tab"};
    return route.enabled?{label:"通知已开启",code:"ready"}:{label:"通知已暂停",code:"paused"};
  }
  function projectName(snapshot,ws){
    const root=snapshot.projects?.find(p=>p.workspaceId===ws)?.root;
    return snapshot.projectNames?.[ws]||root?.split("/").filter(Boolean).pop()||ws;
  }
  function taskMatches(t,filter){
    if(filter==="active")return ["CREATING","ACCEPTED","RUNNING","UNCERTAIN"].includes(t.execution);
    if(filter==="review")return t.execution==="COMPLETED"&&t.review==="PENDING";
    if(filter==="done")return ["APPROVED","REWORK","BLOCKED"].includes(t.review);
    return true;
  }
  function taskLabels(t){
    const execution={ACCEPTED:"已接收，尚未确认执行",RUNNING:"执行中",COMPLETED:"执行完成",FAILED:"执行失败",UNCERTAIN:"执行状态待核实"};
    const delivery={pending:"等待浏览器投递",in_flight:"浏览器正在尝试投递",needs_attention:"发送结果待人工核实，禁止自动重发",
      manual_sent:"人工标记已发送，无自动提交证明",superseded:"被后续事件替代，不重发",sent:"本地记录已发送，等待服务端提交证明"};
    return {execution:execution[t.execution]||"状态未知",notification:t.notification==="DOM_SUBMITTED"?"浏览器已提交":delivery[t.browserDelivery]||"尚无浏览器提交证明",
      ack:t.acknowledgedAt?"Web GPT 已确认回合":"等待 Web GPT 回合确认",test:t.testedAt?"独立测试已验证":"独立测试未验证",
      review:({APPROVED:"审核通过",REWORK:"需要返工",BLOCKED:"审核阻塞",PENDING:"等待审核"})[t.review]||"审核状态未知"};
  }
  const api={canonical,channelState,projectName,taskMatches,taskLabels};
  if(typeof module!=="undefined")module.exports=api;root.CoachUI=api;
})(globalThis);
