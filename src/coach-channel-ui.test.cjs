const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const UI=require("../coach-browser-extension/coach-ui-model.js");
test("UI preserves project paths and separates all evidence states",()=>{
  assert.equal(UI.canonical("https://chatgpt.com/g/project/c/12345678?x=1"),"https://chatgpt.com/g/project/c/12345678");
  assert.equal(UI.canonical("https://evil.invalid/c/12345678"),null);
  const labels=UI.taskLabels({execution:"COMPLETED",notification:"DOM_SUBMITTED",review:"PENDING"});
  assert.match(labels.ack,/等待/);assert.match(labels.test,/未验证/);assert.match(labels.review,/等待/);
  assert.match(UI.taskLabels({execution:"COMPLETED",browserDelivery:"needs_attention"}).notification,/禁止自动重发/);
  assert(UI.taskMatches({execution:"RUNNING",review:"PENDING"},"active"));
  assert(!UI.taskMatches({execution:"ACCEPTED",review:"PENDING"},"done"));
  assert(UI.taskMatches({execution:"COMPLETED",review:"REWORK"},"done"));
  assert.equal(UI.projectName({projects:[{workspaceId:"a",root:"/safe/project"}]},"a"),"project");
  assert.equal(UI.projectName({},"a"),"a");
});
test("revocation and expiry dominate enabled UI state",()=>{
  const c={expires_at:100,chat_url:"https://chatgpt.com/c/12345678",tab_id:1};
  assert.equal(UI.channelState({...c,revoked_at:"now"},{enabled:true},null,1).code,"revoked");
  assert.equal(UI.channelState(c,{enabled:true},null,101).code,"expired");
  assert.equal(UI.channelState(c,null,null,1).code,"unavailable");
  assert.equal(UI.channelState(c,{tabReady:false},null,1).code,"tab_missing");
  assert.equal(UI.channelState(c,{tabReady:true,tabId:2},null,1).code,"tab_mismatch");
  assert.equal(UI.channelState(c,{enabled:false,tabReady:true},null,1).code,"paused");
});
test("simple entry, accessible status and no unsafe rendering",()=>{
  const manifest=JSON.parse(fs.readFileSync("coach-browser-extension/manifest.json","utf8"));
  assert.equal(manifest.action.default_popup,"coach-app.html");
  const html=fs.readFileSync("coach-browser-extension/coach-app.html","utf8");
  const js=fs.readFileSync("coach-browser-extension/coach-app.js","utf8");
  assert(html.includes('aria-live="polite"'));assert(html.includes("选择已批准的项目")||js.includes("选择已批准的项目"));
  assert(!/\.innerHTML\s*=|eval\(|new Function/.test(js));
  assert(!/fetch\(/.test(js),"credentials and network access stay in background");
  assert(js.includes("授权并连接当前对话"));assert(js.includes('send("COACH_PAIR_NATIVE")'));
});
