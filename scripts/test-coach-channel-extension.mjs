/** Real installed MV3 extension + real Sidecar/SQLite + synthetic ChatGPT-origin
 * composer. No Chrome runtime shims, production profile, login, model or ACK. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,writeFile,mkdir,rm,access,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {createServer} from "node:net";
import {randomBytes,createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import Database from "better-sqlite3";
import {CoachReviewEventStore} from "../src/coach-review-events.ts";
import {ManagedCoachSidecar} from "../src/managed-coach-sidecar.ts";
import {JobResourceLocks} from "../src/job-resource-locks.ts";
import {fixtureTask} from "../src/coach-contract-fixture.ts";
import {channelDelivery} from "../src/coach-notification-channels.ts";

const base=process.env.COACH_EXTENSION_TEMP||"/private/var/folders/7_/mc8ys3_j6w3_fp6hxdwnjgkr0000gn/T/opencode";
await mkdir(base,{recursive:true});
const root=await mkdtemp(join(base,"coach-installed-extension-"));
const evidence=resolve(process.env.COACH_EXTENSION_EVIDENCE||join(root,"evidence"));
await mkdir(evidence,{recursive:true});
const workspace=join(evidence,"workspace");await mkdir(join(workspace,".devspace"),{recursive:true});
const profile=join(root,"profile");await mkdir(profile,{mode:0o700});
const events=new CoachReviewEventStore(join(evidence,"state"));
const manager=new ManagedCoachSidecar(new JobResourceLocks(),events.path);
const urlA="https://chatgpt.com/g/isolated-fixture/c/12345678",urlB="https://chatgpt.com/c/87654321",ws="ws_installed_extension";
const pending=new Map(),handlers=new Map(),errors=[],requests=[],checks=[];
let socket,seq=0,proc,extensionId,version,reader;
function command(method,params={},sessionId){
  const id=++seq;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout: "+method));},20000);
    pending.set(id,{resolve:r=>{clearTimeout(timer);resolve(r);},reject:e=>{clearTimeout(timer);reject(e);}});
    socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  });
}
async function evaluate(sessionId,expression){
  const r=await command("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true},sessionId);
  if(r.exceptionDetails)throw Error("Browser evaluation: "+JSON.stringify(r.exceptionDetails));
  return r.result.value;
}
async function until(fn,label){
  for(let i=0;i<160;i++){if(await fn())return;await delay(50);}
  throw Error("Timeout: "+label);
}
async function attach(targetId){
  const {sessionId}=await command("Target.attachToTarget",{targetId,flatten:true});
  await command("Runtime.enable",{},sessionId);return sessionId;
}
const fixtureHtml=`<!doctype html><meta charset="utf-8"><title>Isolated composer fixture — NOT ChatGPT</title>
<style>body{font:16px sans-serif;margin:30px;background:#fff;color:#222}form{margin-top:20px}#prompt-textarea{border:1px solid #555;min-height:90px;padding:12px;white-space:pre-wrap}button{padding:12px;margin-top:10px}</style>
<h1>ISOLATED FIXTURE — NOT CHATGPT</h1><p>No login, model response, or Web GPT ACK exists here.</p>
<form><div id="prompt-textarea" contenteditable="true" aria-label="Ask ChatGPT"></div>
<button type="submit" data-testid="send-button">Submit to isolated fixture</button></form>
<p id="count">Submissions: 0</p><script>
window.fixtureSubmissions=[];
document.querySelector('form').addEventListener('submit',e=>{
e.preventDefault();const editor=document.querySelector('#prompt-textarea');
fixtureSubmissions.push(editor.innerText);editor.textContent='';
document.querySelector('#count').textContent='Submissions: '+fixtureSubmissions.length;});
</script>`;
async function createChat(url){
  const {targetId}=await command("Target.createTarget",{url:"about:blank"});
  const session=await attach(targetId);
  handlers.set(session,async p=>{
    requests.push({url:p.request.url,action:p.request.url===url?"fixture_fulfill":"blocked"});
    if(p.request.url===url)await command("Fetch.fulfillRequest",{requestId:p.requestId,responseCode:200,
      responseHeaders:[{name:"Content-Type",value:"text/html; charset=utf-8"},
        {name:"Content-Security-Policy",value:"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"}],
      body:Buffer.from(fixtureHtml).toString("base64")},session);
    else await command("Fetch.failRequest",{requestId:p.requestId,errorReason:"BlockedByClient"},session);
  });
  await command("Fetch.enable",{patterns:[{urlPattern:"*"}]},session);
  await command("Page.enable",{},session);
  await command("Page.navigate",{url},session);
  await until(()=>evaluate(session,"Array.isArray(window.fixtureSubmissions)"),"fixture document");
  return {targetId,session,url};
}
async function capture(session,name){
  const shot=await command("Page.captureScreenshot",{format:"png",captureBeyondViewport:true},session);
  await writeFile(join(evidence,name+".png"),Buffer.from(shot.data,"base64"));
}
let ui;
const send=async(type,data={})=>evaluate(ui,`chrome.runtime.sendMessage(${JSON.stringify({type,...data})})`);
async function connect(chat,label){
  const tabs=await evaluate(ui,"chrome.tabs.query({})");
  const tab=tabs.find(t=>t.url===chat.url);assert(tab,"real Chrome tab exists");
  await evaluate(ui,`chrome.tabs.update(${tab.id},{active:true})`);
  const state=await send("COACH_CHANNEL_SNAPSHOT");assert(state.ok,JSON.stringify(state));
  assert.equal(state.current.url,chat.url);
  // Exercise the actual extension page controller, not a replacement runtime.
  await evaluate(ui,"document.querySelector('#refresh-state').click()");
  await until(()=>evaluate(ui,`!busy&&snapshot?.current?.url===${JSON.stringify(chat.url)}`),"UI target");
  await evaluate(ui,"document.querySelector('#home-primary button').click()");
  await until(()=>evaluate(ui,"step===1&&!busy"),"wizard opened");
  await evaluate(ui,`document.querySelector('#wizard-project').value=${JSON.stringify(ws)};document.querySelector('#wizard-project').dispatchEvent(new Event('change'))`);
  await evaluate(ui,"document.querySelector('#wizard-next').click()");
  await until(()=>evaluate(ui,"step===2&&!busy"),"wizard channel");
  await evaluate(ui,`document.querySelector('#channel-label').value=${JSON.stringify(label)};document.querySelector('#channel-label').dispatchEvent(new Event('input'))`);
  await evaluate(ui,"document.querySelector('#wizard-next').click()");
  await until(()=>evaluate(ui,"step===3&&!busy"),"wizard consent");
  const before=reader.prepare("SELECT count(*) n FROM browser_notification_channels").get().n;
  await capture(ui,label+"-consent");
  await evaluate(ui,"document.querySelector('#wizard-next').click()");
  await until(()=>evaluate(ui,"step===0&&!busy&&document.querySelector('#connection').textContent==='当前对话已连接'"),"wizard completion");
  assert.equal(reader.prepare("SELECT count(*) n FROM browser_notification_channels").get().n,before+1);
  await capture(ui,label+"-connected");
  return reader.prepare("SELECT * FROM browser_notification_channels WHERE chat_url=?").get(chat.url);
}
function complete(channel,operationId,sessionId="ses_fixture"+operationId){
  const task=fixtureTask(workspace,ws),delivery=channelDelivery(channel),userMessageId="fixture_"+operationId;
  events.beginOpenCodeTask({workspaceId:ws,operationId,sessionId,directory:workspace,task,stageId:"isolated",requestHash:"a".repeat(64),delivery,sendTool:"opencode_task_send"});
  events.acceptOpenCodeTask(ws,operationId,userMessageId);
  return events.recordOpenCodeCompletion(ws,operationId,userMessageId,{
    source:"opencode",workspaceId:ws,operationId,sessionId,userMessageId,assistantMessageId:"fixture_a_"+operationId,
    sourceRoot:workspace,requestHash:"a".repeat(64),task,stageId:"isolated",delivery,sendTool:"opencode_task_send",
    finalFingerprint:"b".repeat(64),assistant:{text:"ISOLATED_COMPLETION_FIXTURE_NOT_MODEL_OUTPUT"},
    report:{schema:"DEVSPACE_CODEX_REPORT_CHECK_V1",valid:true,status:"READY_FOR_REVIEW",
      code:"REPORT_VALID_UNVERIFIED_CLAIMS",reportSha256:"c".repeat(64),testsIndependentlyVerified:false}});
}
try{
  proc=spawn(process.env.CHROME_BINARY||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",[
    "--headless=new","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1",
    "--enable-unsafe-extension-debugging","--no-first-run","--no-default-browser-check",
    "--disable-background-networking","--disable-sync","--password-store=basic","--use-mock-keychain",
    "--host-resolver-rules=MAP chatgpt.com ~NOTFOUND","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
  let lines;
  await until(async()=>{try{lines=(await readFile(join(profile,"DevToolsActivePort"),"utf8")).trim().split("\n");return true;}catch{return false;}},"isolated Chrome startup");
  socket=new WebSocket("ws://127.0.0.1:"+lines[0]+lines[1]);
  await new Promise((resolve,reject)=>{socket.addEventListener("open",resolve,{once:true});socket.addEventListener("error",reject,{once:true});});
  socket.addEventListener("message",({data})=>{
    const m=JSON.parse(data);
    if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}}
    if(m.method==="Runtime.exceptionThrown")errors.push({sessionId:m.sessionId,details:m.params.exceptionDetails});
    if(m.method==="Fetch.requestPaused")void handlers.get(m.sessionId)?.(m.params).catch(e=>errors.push({interception:e.message}));
  });
  version=await command("Browser.getVersion");
  const loaded=await command("Extensions.loadUnpacked",{path:resolve("coach-browser-extension")});
  extensionId=loaded.id;assert(/^[a-p]{32}$/.test(extensionId));
  checks.push("unmodified extension loaded through Chrome Extensions.loadUnpacked");
  const portServer=createServer();await new Promise(r=>portServer.listen(0,"127.0.0.1",r));
  const port=portServer.address().port;await new Promise(r=>portServer.close(r));
  const started=await manager.start({workspaceId:ws,workspaceRoot:workspace,port,pairedExtensionId:extensionId,
    authorizedWorkspaceIds:[ws],pairingToken:randomBytes(32).toString("base64url")});
  reader=new Database(join(evidence,"state","coach-delivery-receipts.sqlite"),{readonly:true,fileMustExist:true});
  const {targetId:uiTarget}=await command("Target.createTarget",{url:"chrome-extension://"+extensionId+"/coach-app.html"});
  ui=await attach(uiTarget);
  await until(()=>evaluate(ui,"typeof globalThis.chrome?.runtime?.sendMessage==='function'&&typeof busy==='boolean'&&!busy"),"actual extension page loaded");
  // Use the extension's real manual-pair message with this test's ephemeral bearer.
  // The token is never printed, persisted in evidence or placed in an agent prompt.
  const paired=await send("COACH_PAIR",{port,token:started.token});assert(paired.ok,JSON.stringify(paired));
  assert.equal(await evaluate(ui,"chrome.runtime.id"),extensionId);
  const a=await createChat(urlA),b=await createChat(urlB);
  const channelA=await connect(a,"chat-A"),channelB=await connect(b,"chat-B");
  assert.notEqual(channelA.channel_id,channelB.channel_id);assert.equal(channelA.workspace_id,channelB.workspace_id);
  checks.push("actual extension wizard creates two independent channels for one project via authenticated HTTP");
  const eventA=complete(channelA,"installedA"),eventB=complete(channelB,"installedB");
  await send("COACH_AUTO_PUMP");await send("COACH_AUTO_PUMP");
  await until(async()=>await evaluate(a.session,"fixtureSubmissions.length")===1&&await evaluate(b.session,"fixtureSubmissions.length")===1,"real content-script submissions");
  const messagesA=await evaluate(a.session,"fixtureSubmissions"),messagesB=await evaluate(b.session,"fixtureSubmissions");
  assert(messagesA[0].includes("installedA")&&!messagesA[0].includes("installedB"));
  assert(messagesB[0].includes("installedB")&&!messagesB[0].includes("installedA"));
  await writeFile(join(evidence,"fixture-submissions.json"),JSON.stringify({boundary:"Synthetic composer captures, NOT real ChatGPT messages",a:messagesA,b:messagesB},null,2)+"\n");
  await capture(a.session,"chat-A-submitted");await capture(b.session,"chat-B-submitted");
  const receipts=reader.prepare("SELECT * FROM delivery_receipts ORDER BY event_id").all();
  assert.equal(receipts.length,2);assert(receipts.every(r=>r.result==="dom_submitted"));
  assert.equal(events.webGptTurnAck(ws,eventA.eventId),undefined);
  assert.equal(events.webGptTurnAck(ws,eventB.eventId),undefined);
  const tasksA=await send("COACH_CHANNEL_TASKS",{channelId:channelA.channel_id});
  assert.equal(tasksA.rows[0].notification,"DOM_SUBMITTED");
  assert.equal(tasksA.rows[0].acknowledgedAt,null);assert.equal(tasksA.rows[0].review,"PENDING");assert.equal(tasksA.rows[0].testedAt,null);
  await writeFile(join(evidence,"raw-dom-receipts.json"),JSON.stringify(receipts,null,2)+"\n");
  checks.push("real content script inserts and clicks once in each isolated composer, with durable Sidecar DOM receipts and no cross-delivery");
  checks.push("DOM receipts do not fabricate Web GPT ACK, independent testing, or review");
  // A retained user draft blocks another completion, without changing that draft.
  await evaluate(a.session,"document.querySelector('#prompt-textarea').textContent='USER_DRAFT_MUST_SURVIVE'");
  complete(channelA,"installedDraftBlocked");
  await send("COACH_AUTO_PUMP");
  assert.equal(await evaluate(a.session,"fixtureSubmissions.length"),1);
  assert.equal(await evaluate(a.session,"document.querySelector('#prompt-textarea').textContent"),"USER_DRAFT_MUST_SURVIVE");
  checks.push("actual content script preserves an existing user draft and does not submit");
  await send("COACH_AUTO_PAUSE",{workspaceId:channelA.channel_id});
  const revoked=await send("COACH_CHANNEL_REVOKE",{channelId:channelB.channel_id});assert(revoked.ok);
  await send("COACH_AUTO_PUMP");
  assert.equal(await evaluate(b.session,"fixtureSubmissions.length"),1);
  // Stop and wake the real worker to verify Chrome storage, not a JS object fixture.
  const targets=(await command("Target.getTargets")).targetInfos;
  const worker=targets.find(t=>t.type==="service_worker"&&t.url.startsWith("chrome-extension://"+extensionId+"/"));
  assert(worker,"real MV3 service worker is running");
  await command("ServiceWorker.enable",{},ui);
  await command("ServiceWorker.stopAllWorkers",{},ui);
  await until(async()=>!(await command("Target.getTargets")).targetInfos.some(t=>t.targetId===worker.targetId),"worker actually stopped");
  const recovered=await send("COACH_CHANNEL_SNAPSHOT");assert(recovered.ok);
  await until(async()=>(await command("Target.getTargets")).targetInfos.some(t=>t.type==="service_worker"&&
    t.url.startsWith("chrome-extension://"+extensionId+"/")&&t.targetId!==worker.targetId),"replacement worker running");
  await send("COACH_AUTO_PUMP");
  assert.equal(await evaluate(a.session,"fixtureSubmissions.length"),1);
  assert.equal(await evaluate(b.session,"fixtureSubmissions.length"),1);
  checks.push("real MV3 worker restart preserves paused/revoked routes and settled delivery deduplication");
  const c=await createChat("https://chatgpt.com/c/44444444");
  const channelC=await connect(c,"chat-C");
  const currentWorker=(await command("Target.getTargets")).targetInfos.find(t=>t.type==="service_worker"&&t.url.startsWith("chrome-extension://"+extensionId+"/"));
  const workerDebug=await attach(currentWorker.targetId);
  await until(()=>evaluate(workerDebug,"!autoBusy"),"worker idle before explicit handover");
  events.beginManagedOpenCodeSession({workspaceId:ws,operationId:"managed-installedB",directory:workspace,
    task:fixtureTask(workspace,ws),delivery:channelDelivery(channelB),baseUrl:"http://127.0.0.1:49374",
    requestHash:"d".repeat(64),model:{providerID:"fixture",id:"fixture"},agent:"build"});
  events.acceptManagedOpenCodeSession(ws,"managed-installedB","ses_fixtureinstalledB",true);
  const handover=await send("COACH_CHANNEL_WORK_CREATE",{workspaceId:ws,sessionId:"ses_fixtureinstalledB",
    expectedHandoffId:null,url:c.url,tabId:channelC.tab_id});
  assert(handover.ok,JSON.stringify(handover));
  await until(()=>evaluate(c.session,"fixtureSubmissions.length===1"),"real handover content-script submission");
  const handoverText=(await evaluate(c.session,"fixtureSubmissions"))[0];
  assert(handoverText.includes("opencode_work_context")&&handoverText.includes("opencode_work_resume"));
  assert(handoverText.includes(handover.handoff.packetSha256));
  assert.equal(reader.prepare("SELECT state FROM coach_work_handoffs WHERE handoff_id=?").get(handover.handoff.handoffId).state,"PENDING",
    "DOM submission is not a receiving-turn confirmation");
  complete(channelB,"installedAfterTransfer","ses_fixtureinstalledB");
  await send("COACH_AUTO_PUMP");await until(()=>evaluate(workerDebug,"!autoBusy"),"pending handover pump idle");
  assert.equal(await evaluate(c.session,"fixtureSubmissions.length"),1,"pending confirmation suppresses completion");
  events.confirmWorkHandoff(ws,"ses_fixtureinstalledB",handover.handoff.handoffId,handover.handoff.packetSha256);
  await send("COACH_AUTO_PUMP");
  await until(()=>evaluate(c.session,"fixtureSubmissions.length===2"),"successor completion");
  assert((await evaluate(c.session,"fixtureSubmissions"))[1].includes("installedAfterTransfer"));
  assert.equal(await evaluate(b.session,"fixtureSubmissions.length"),1,"old target never receives successor completion");
  assert.equal(events.webGptTurnAck(ws,eventB.eventId),undefined);
  await capture(c.session,"chat-C-handover-and-completion");
  checks.push("real installed handover instruction submits once; DOM is not confirmation; fixture MCP receipt enables successor-only immutable completion projection, even when old grant is revoked");
  await assert.rejects(access(join(evidence,"state","coach-pairing-token")),{code:"ENOENT"});
  const extensionSourceSha256={};
  for(const file of (await readdir(resolve("coach-browser-extension"))).sort())
    extensionSourceSha256[file]=createHash("sha256").update(await readFile(resolve("coach-browser-extension",file))).digest("hex");
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,"installed-extension-result.json"),JSON.stringify({
    status:"INSTALLED_EXTENSION_E2E_PASS",extensionId,version,extensionSourceSha256,checks,receipts:receipts.length,
    events:{a:eventA.eventId,b:eventB.eventId},uncaughtErrors:errors,networkRequests:requests,
    boundary:"Real unmodified installed MV3 extension, Chrome APIs/storage/content scripts and Sidecar/SQLite. ChatGPT-origin documents and native task completion are isolated fixtures. No real Web GPT login, ACK, review or same-Session REWORK is attested.",
    productionModified:false,
  },null,2)+"\n");
  console.log(JSON.stringify({status:"INSTALLED_EXTENSION_E2E_PASS",extensionId,checks,domReceipts:receipts.length,realWebGptAck:0,realReviews:0,evidence},null,2));
}catch(error){
  await writeFile(join(evidence,"installed-extension-failure.json"),JSON.stringify({status:"FAILED",error:error.message,extensionId,version,checks,errors,networkRequests:requests},null,2)+"\n");
  console.error(JSON.stringify({status:"INSTALLED_EXTENSION_E2E_FAILED",error:error.message,evidence},null,2));process.exitCode=1;
}finally{
  reader?.close();await manager.close();events.close();
  if(socket?.readyState===WebSocket.OPEN)await command("Browser.close").catch(()=>{});
  socket?.close();proc?.kill("SIGTERM");
  // The fresh profile may contain our ephemeral pairing token. Do not retain it.
  if(proc&&proc.exitCode===null)await Promise.race([new Promise(r=>proc.once("exit",r)),delay(3000)]);
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
