/** Isolated headless Chromium DOM/layout test. Never loads the user's profile or ChatGPT. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,writeFile,mkdir,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const chrome=process.env.CHROME_BINARY||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const base=process.env.TMPDIR||"/private/var/folders/7_/mc8ys3_j6w3_fp6hxdwnjgkr0000gn/T/opencode";
const temp=await mkdtemp(join(base,"coach-channel-browser-"));
const evidence=resolve(process.env.COACH_UI_EVIDENCE||join(temp,"evidence"));await mkdir(evidence,{recursive:true});
const allowed=new Set(["coach-app.html","coach-app.css","coach-app.js","coach-ui-model.js"]);
const http=createServer(async(req,res)=>{
  const file=(req.url||"").slice(1);if(!allowed.has(file)){res.writeHead(404).end();return;}
  res.setHeader("Content-Type",file.endsWith(".html")?"text/html":file.endsWith(".css")?"text/css":"application/javascript");
  res.end(await readFile(resolve("coach-browser-extension",file)));
});
await new Promise(r=>http.listen(0,"127.0.0.1",r));
const proc=spawn(chrome,["--headless=new","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1",
  "--no-first-run","--no-default-browser-check","--disable-background-networking","--disable-sync",
  "--password-store=basic","--use-mock-keychain","--user-data-dir="+join(temp,"profile"),"about:blank"],{stdio:"ignore"});
let socket,sequence=0;const pending=new Map(),errors=[];
function command(method,params={}){
  const id=++sequence;return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout: "+method));},15000);
    pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
    socket.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression){
  const r=await command("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
  if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;
}
async function until(expression){
  for(let i=0;i<100;i++){if(await evaluate(expression))return;await delay(30);}throw Error("DOM condition timeout: "+expression);
}
async function click(selector){await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);}
async function capture(name){
  assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"),"horizontal overflow: "+name);
  const r=await command("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});
  await writeFile(join(evidence,name+".png"),Buffer.from(r.data,"base64"));
}
try{
  let port;
  for(let i=0;i<150;i++){try{port=Number((await readFile(join(temp,"profile/DevToolsActivePort"),"utf8")).split("\n")[0]);break;}catch{await delay(50);}}
  assert(port,"isolated Chrome did not start");
  const targets=await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json());
  socket=new WebSocket(targets.find(t=>t.type==="page").webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener("open",resolve,{once:true});socket.addEventListener("error",reject,{once:true});});
  socket.addEventListener("message",({data})=>{
    const m=JSON.parse(data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}}
    if(m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails);
    if(m.method==="Page.javascriptDialogOpening")void command("Page.handleJavaScriptDialog",{accept:true});
  });
  await command("Page.enable");await command("Runtime.enable");
  await command("Emulation.setDeviceMetricsOverride",{width:380,height:760,deviceScaleFactor:1,mobile:false});
  const mock=String.raw`
    globalThis.fixture={offline:false,calls:[],channels:[],routes:[],current:{url:"https://chatgpt.com/g/project/c/12345678",tabId:7}};
    globalThis.chrome={runtime:{getManifest:()=>({version:"0.4.0"}),sendMessage:async m=>{
      const f=fixture;f.calls.push(m);
      if(m.type==="COACH_CHANNEL_SNAPSHOT")return f.offline?{ok:false,error:"fixture offline"}:{
        ok:true,channelProtocol:1,workspaceIds:["ws_project","ws_second"],
        projects:[{workspaceId:"ws_project",root:"/approved/TriaRegna",mode:"checkout"},{workspaceId:"ws_second",root:"/approved/DevSpace",mode:"checkout"}],
        projectNames:{ws_project:"TriaRegna",ws_second:"DevSpace"},current:f.current,channels:f.channels,
        state:{routes:f.routes,summary:{},lastCheck:null},requests:[]};
      if(m.type==="COACH_CHANNEL_CREATE"){
        const id="ch_"+"a".repeat(32);f.channels.push({channel_id:id,workspace_id:m.workspaceId,chat_url:m.url,tab_id:m.tabId,label:m.label,
          consent_revision:1,expires_at:Date.now()+86400000,revoked_at:null});
        f.routes.push({channelId:id,workspaceId:id,projectWorkspaceId:m.workspaceId,url:m.url,tabId:m.tabId,enabled:true,tabReady:true});
        return {ok:true,channelId:id};
      }
      if(m.type==="COACH_CHANNEL_TASKS")return {readOnly:true,rows:[{title:"真实界面测试夹具",operationId:"fixture-op",source:"opencode",
        sessionId:"ses_fixture",eventId:1,execution:"COMPLETED",notification:"DOM_SUBMITTED",acknowledgedAt:null,testedAt:null,review:"PENDING"}]};
      if(m.type==="COACH_AUTO_PAUSE"||m.type==="COACH_AUTO_ENABLE"){f.routes[0].enabled=m.type==="COACH_AUTO_ENABLE";return {ok:true};}
      if(m.type==="COACH_CHANNEL_REVOKE"){f.channels[0].revoked_at="fixture";f.routes=[];return {ok:true};}
      if(m.type==="COACH_CHANNEL_WORKS")return {ok:true,pendingRequests:{},works:[{
        workspaceId:"ws_project",sessionId:"ses_existing",title:"已有地形工作",directory:"/approved/TriaRegna",
        notificationWorkspaceId:"ws_project",channelId:"old_channel",handoffId:null,handoffState:null,
        tasks:[{operationId:"already-accepted",state:"RUNNING",eventId:null}]}]};
      if(m.type==="COACH_CHANNEL_LOCAL_SESSIONS")return {ok:true,sessions:[
        {sessionId:"ses_existing",title:"已有地形工作",directory:"/approved/TriaRegna",outcome:"unknown"},
        {sessionId:"ses_unmanaged",title:"本地未托管对话",directory:"/approved/TriaRegna",outcome:"succeeded"}]};
      return {ok:true};
    }}};
  `;
  await command("Page.addScriptToEvaluateOnNewDocument",{source:mock});
  await command("Page.navigate",{url:"http://127.0.0.1:"+http.address().port+"/coach-app.html"});
  await until(`document.querySelector("#connection")?.textContent==="当前对话尚未连接"`);
  await capture("01-home-unconnected");
  assert.equal(await evaluate("fixture.calls.filter(c=>c.type==='COACH_CHANNEL_CREATE').length"),0);
  await click("#home-primary button");await until("!document.querySelector('#wizard').hidden");
  assert(await evaluate("document.querySelector('#wizard-next').disabled"));
  await evaluate("document.querySelector('#wizard-project').value='ws_project';document.querySelector('#wizard-project').dispatchEvent(new Event('change'))");
  await capture("02-choose-project");
  await click("#wizard-next");await until("document.querySelector('#step-label').textContent==='2 / 3'");
  await capture("03-channel");
  await click("#wizard-next");await until("document.querySelector('#step-label').textContent==='3 / 3'");
  assert.equal(await evaluate("fixture.calls.filter(c=>c.type==='COACH_CHANNEL_CREATE').length"),0,"no mutation before final consent");
  await capture("04-confirm");
  await click("#wizard-next");await until("document.querySelector('#connection').textContent==='当前对话已连接'");
  assert.equal(await evaluate("fixture.calls.filter(c=>c.type==='COACH_CHANNEL_CREATE').length"),1);
  assert.equal(await evaluate("fixture.calls.find(c=>c.type==='COACH_CHANNEL_CREATE').url"),"https://chatgpt.com/g/project/c/12345678");
  await capture("05-connected");
  await click('[data-view="tasks-view"]');await until("document.querySelector('#task-list').textContent.includes('等待 Web GPT')");
  assert((await evaluate("document.querySelector('#task-list').textContent")).includes("独立测试未验证"));
  await capture("06-task-evidence-states");
  await click('[data-view="connections-view"]');await until("document.querySelector('#connection-list button')!==null");
  await capture("07-connections");
  await click("#connection-list button");await until("document.querySelector('#connection-list').textContent.includes('通知已暂停')");
  await click('[data-view="settings-view"]');await until("!document.querySelector('#settings-view').hidden");
  await capture("08-settings");
  await click('[data-view="work-view"]');await until("document.querySelector('#work-list').textContent.includes('已有地形工作')");
  assert.equal(await evaluate("fixture.calls.filter(c=>c.type==='COACH_CHANNEL_WORK_CREATE').length"),0,"listing is not takeover consent");
  await capture("11-existing-work");
  await evaluate("document.querySelector('#work-search').value='not-found';document.querySelector('#work-search').dispatchEvent(new Event('input'))");
  assert(!(await evaluate("document.querySelector('#work-list').textContent")).includes("已有地形工作"));
  await evaluate("document.querySelector('#work-search').value='';document.querySelector('#work-search').dispatchEvent(new Event('input'));document.querySelector('#local-project').value='ws_project';document.querySelector('#work-view details').open=true");
  await click("#load-local");await until("document.querySelector('#local-list').textContent.includes('未托管')");
  assert(!(await evaluate("document.querySelector('#local-list').textContent")).includes("纳管并派发"));
  await capture("12-local-conversations");
  await click('[data-view="settings-view"]');
  await evaluate("fixture.offline=true");await click("#refresh-state");
  await until("document.querySelector('#service').textContent.includes('不可用')");
  await click('[data-view="home"]');assert(await evaluate("document.querySelector('#home-primary button').disabled"));
  await capture("09-offline");
  await evaluate("fixture.offline=false;fixture.current={url:null,tabId:7}");
  await click('[data-view="settings-view"]');await click("#refresh-state");
  await until("document.querySelector('#connection').textContent==='请打开 ChatGPT 对话'");
  await click('[data-view="home"]');assert(await evaluate("document.querySelector('#home-primary button').disabled"));
  await command("Emulation.setDeviceMetricsOverride",{width:720,height:900,deviceScaleFactor:1,mobile:false});
  await capture("10-wide-non-chat");
  assert.deepEqual(errors,[],"uncaught browser errors");
   const result={status:"HEADLESS_CHROMIUM_UI_PASS",screenshots:12,widths:[380,720],uncaughtErrors:errors.length,
    checks:["wizard has no pre-consent mutation","exact project URL preserved","one explicit create","task DOM/ACK/test/review separated",
       "pause state","offline blocks main action","non-chat blocks connect","no horizontal overflow","existing work search without takeover","unmanaged conversations read-only"],
    boundary:"Real Chromium DOM/layout; chrome runtime/API fixture only. Not a real extension install, ChatGPT wakeup or task review."};
  await writeFile(join(evidence,"browser-result.json"),JSON.stringify(result,null,2)+"\n");console.log(JSON.stringify({...result,evidence},null,2));
}finally{
  socket?.close();proc.kill("SIGTERM");await new Promise(r=>http.close(r));
  // Only this test's fresh profile is removed. Evidence is kept.
  await rm(join(temp,"profile"),{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{});
}
