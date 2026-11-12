import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {OpenCodeSessionAdapter,tryAcquireOpenCodeSessionLock} from "./opencode-session-adapter.js";

const root=mkdtempSync(join(tmpdir(),"opencode-session-adapter-"));
const canonicalRoot=realpathSync(root);
const sessionId="ses_0123456789ABCDEF";
const calls:Array<{method:string;path:string;directory:string;data?:unknown}>=[];
let returnedDirectory=canonicalRoot;
let activeType:string|undefined;
let messageFixture:unknown[]|undefined;
const adapter=await OpenCodeSessionAdapter.authorize({
  baseUrl:"http://127.0.0.1:49374",directory:root,sessionId,
  request:async(method,path,directory,data)=>{
    calls.push({method,path,directory,data});
     if(method==="GET"&&path===`/api/session/${sessionId}`)
       return{status:200,body:{data:{id:sessionId,location:{directory:returnedDirectory},model:{providerID:"openai",id:"gpt-6-luna",variant:"medium"},outcome:"succeeded",time:{updated:3}}}};
     if(method==="POST"&&path.endsWith("/prompt"))return{status:200,body:{data:{id:"msg_user_1",type:"user"}}};
      if(method==="GET"&&path.startsWith(`/api/session/${sessionId}/message`))return{status:200,body:{data:messageFixture??[{id:"msg_user_1",type:"user",time:{created:1},content:[{type:"text",text:"do work"}]},{id:"msg_assistant_1",type:"assistant",time:{created:2,completed:3},finish:"stop",content:[{type:"text",text:"ok"},{type:"tool",tool:"bash",state:{status:"completed",title:"tests passed"}}]}]}};
     if(method==="GET"&&path==="/api/session/active")return{status:200,body:{data:activeType?{[sessionId]:{type:activeType}}:{}}};
    throw new Error(`Unexpected request ${method} ${path}`);
  },
});

try{
  const sessionLocks=new Set<string>();
  const unlockFirst=tryAcquireOpenCodeSessionLock(sessionLocks,sessionId);
  assert.ok(unlockFirst);
  assert.equal(tryAcquireOpenCodeSessionLock(sessionLocks,sessionId),null,"second MCP connection cannot pass async preflight while first holds pinned-session lock");
  unlockFirst();
  const unlockSecond=tryAcquireOpenCodeSessionLock(sessionLocks,sessionId);
  assert.ok(unlockSecond,"lock becomes available after first send releases it");
  unlockSecond?.();
  sessionLocks.clear();
  const identity=await adapter.readSession();
  assert.equal(identity.id,sessionId);
  assert.equal(identity.model?.providerID,"openai");
  assert.equal(identity.model?.id,"gpt-6-luna");
  assert.equal(identity.model?.variant,"medium");
  const accepted=await adapter.prompt("first turn");
  assert.deepEqual(accepted,{id:"msg_user_1",type:"user"});
  const assistant=await adapter.waitForTurn("msg_user_1",100);
  assert.equal(assistant.id,"msg_assistant_1");
  assert.equal((await adapter.inspectTurn("msg_user_1")).status,"completed");
  assert.equal((await adapter.inspectTurn("missing_user")).status,"pending");
  messageFixture=[
    {id:"u1",type:"user",time:{created:10}},
    {id:"a1",type:"assistant",time:{created:10,completed:11},finish:"stop"},
    {id:"u2",type:"user",time:{created:10}},
    {id:"a2",type:"assistant",time:{created:10,completed:12},finish:"stop"},
  ];
  assert.equal((await adapter.inspectTurn("u1")).status,"ambiguous","same-timestamp adjacent users cannot establish a safe turn boundary");
  messageFixture=[{id:"u1",type:"user",time:{created:1}},{id:"u2",type:"user",time:{created:2}},{id:"a2",type:"assistant",time:{created:3,completed:4},finish:"stop"}];
  assert.equal((await adapter.inspectTurn("u1")).status,"ambiguous","later user before a reply must not be attributed to earlier turn");
  messageFixture=[{id:"u1",type:"user",time:{created:1}},{id:"a1",type:"assistant",time:{created:2},finish:"stop"}];
  assert.equal((await adapter.inspectTurn("u1")).status,"pending","terminal marker without completed timestamp is not settled");
  messageFixture=undefined;
  const beforeObservationPosts=calls.filter(call=>call.method==="POST").length;
  const observation=await adapter.observe();
  assert.equal(observation.status,"idle");
  assert.equal(observation.sessionId,sessionId);
  assert.equal(observation.latestMessage?.id,"msg_assistant_1");
  assert.deepEqual(observation.latestToolAction,{name:"bash",status:"completed",summary:"tests passed"});
  assert.ok(observation.source.includes("OpenCode Session API: session.messages"));
  assert.ok(calls.some(call=>call.method==="GET"&&call.path.includes("limit=50&order=desc")),"observation must request newest bounded native messages");
  assert.equal(calls.filter(call=>call.method==="POST").length,beforeObservationPosts,"observation must never mutate the Session");
  assert.ok(calls.every(call=>call.directory===canonicalRoot),"must scope every API call to the authorized directory");
  assert.ok(calls.some(call=>call.method==="POST"&&call.data&&"text" in (call.data as object)));

  returnedDirectory=join(canonicalRoot,"wrong-directory");
  await assert.rejects(adapter.assertSessionIdle(),/OPENCODE_SESSION_DIRECTORY_MISMATCH/);
  assert.equal(calls.filter(call=>call.method==="POST").length,1,"mismatched session must be rejected before prompt POST");
  returnedDirectory=canonicalRoot;
  activeType="busy";
  await assert.rejects(adapter.assertSessionIdle(),/OPENCODE_SESSION_BUSY_DO_NOT_SEND/);
  assert.equal(calls.filter(call=>call.method==="POST").length,1,"busy native Session must reject a concurrent prompt");
  await assert.rejects(OpenCodeSessionAdapter.authorize({baseUrl:"http://example.com",directory:root,sessionId}),/OPENCODE_BASE_URL_MUST_BE_LOOPBACK/);
  await assert.rejects(OpenCodeSessionAdapter.authorize({baseUrl:"http://127.0.0.1:49374",directory:root,sessionId:"not-a-session"}),/OPENCODE_SESSION_ID_INVALID/);
  console.log("OpenCode Session adapter tests passed: pinned ID, loopback endpoint, exact directory, prompt and completed-turn polling.");
}finally{
  rmSync(root,{recursive:true,force:true});
}
