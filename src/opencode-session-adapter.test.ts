import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {OpenCodeSessionAdapter,matchesOpenCodeModel,matchesOpenCodeSessionSelection,tryAcquireOpenCodeSessionLock} from "./opencode-session-adapter.js";
import {exposedToolNames,toolNamesFor} from "./server/server-helpers.js";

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
  const listed=await OpenCodeSessionAdapter.listLocalSessions({baseUrl:"http://127.0.0.1:49374",directory:root,
    request:async(method,path,directory)=>{
      assert.equal(method,"GET");assert.equal(path,"/api/session?limit=50");assert.equal(directory,canonicalRoot);
      return {status:200,body:{data:[
        {id:sessionId,title:"approved",location:{directory:canonicalRoot},outcome:"succeeded"},
        {id:"ses_other",title:"PRIVATE_OTHER_ROOT",location:{directory:"/outside"}},
        {id:"bad-id",location:{directory:canonicalRoot}},
      ]}};
    }});
  assert.equal(listed.sessions.length,1);assert.equal(listed.sessions[0].title,"approved");
  assert(!JSON.stringify(listed).includes("PRIVATE_OTHER_ROOT"));
  await assert.rejects(OpenCodeSessionAdapter.listLocalSessions({baseUrl:"https://external.example",directory:root}),/LOOPBACK/);
  const defaultModel={providerID:"openai",id:"fixture",variant:"default"};
  const omittedModel={providerID:"openai",id:"fixture"};
  assert(matchesOpenCodeModel(defaultModel,omittedModel));
  assert(matchesOpenCodeModel(omittedModel,defaultModel),"completion may omit accepted default");
  for(const invalid of [undefined,null,[],{}, {...defaultModel,variant:null},
    {...defaultModel,variant:"medium"},{...defaultModel,id:"other"},
    {...defaultModel,providerID:"other"},{...defaultModel,extra:true}]){
    assert.equal(matchesOpenCodeModel(invalid,defaultModel),false);
    assert.equal(matchesOpenCodeModel(defaultModel,invalid),false);
  }
  assert(matchesOpenCodeModel({...defaultModel,variant:"medium"},{...defaultModel,variant:"medium"}));
  // Real native OpenCode GET includes variant="default" even when create omitted it.
  const baseline={agent:"build",model:{providerID:"opencode-go",id:"deepseek-v4.1-flash"}};
  const nativeIdentity={id:sessionId,location:{directory:canonicalRoot},agent:"build",model:{providerID:"opencode-go",id:"deepseek-v4.1-flash",variant:"default"}};
  assert.equal(matchesOpenCodeSessionSelection(nativeIdentity,baseline),true,"native default must match omitted requested variant");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:{...nativeIdentity.model,variant:undefined}},baseline),true,"omitted native variant is also default");
  assert.equal(matchesOpenCodeSessionSelection(nativeIdentity,{...baseline,model:{...baseline.model,variant:"default"}}),true,"explicit default must match");
  assert.equal(matchesOpenCodeSessionSelection(nativeIdentity,{...baseline,model:{...baseline.model,variant:"medium"}}),false,"different requested variant must fail closed");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:{...nativeIdentity.model,variant:"high"}},baseline),false,"different native variant must fail closed");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:{...nativeIdentity.model,id:"different-model"}},baseline),false,"model id mismatch must fail");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:{...nativeIdentity.model,providerID:"different-provider"}},baseline),false,"provider mismatch must fail");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,agent:"plan"},baseline),false,"agent mismatch must fail");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:undefined},baseline),false,"missing native model must fail");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:{...nativeIdentity.model,unknown:"extra"} as typeof nativeIdentity.model},baseline),false,"unexpected model fields must fail");
  assert.equal(matchesOpenCodeSessionSelection({...nativeIdentity,model:{...nativeIdentity.model,variant:null as unknown as string}},baseline),false,"null variant must not be treated as omitted");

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
  const transcript=[
    {id:"paged_user",type:"user",time:{created:1}},
    ...Array.from({length:118},(_,i)=>({id:`step_${i}`,type:"assistant",time:{created:i+2,completed:i+3},finish:"tool-calls"})),
    {id:"paged_final",type:"assistant",time:{created:121,completed:122},finish:"stop"},
    {id:"later_user",type:"user",time:{created:123}},
    {id:"later_final",type:"assistant",time:{created:124,completed:125},finish:"stop"},
  ];
  const pageCalls:string[]=[];
  let pagingFault:"none"|"repeat"|"http"|"overlap"="none";
  const paged=await OpenCodeSessionAdapter.authorize({
    baseUrl:"http://127.0.0.1:49374",directory:root,sessionId,
    request:async(_method,path)=>{
      if(path===`/api/session/${sessionId}`)return{status:200,body:{id:sessionId,location:{directory:canonicalRoot}}};
      pageCalls.push(path);
      const query=new URL("http://localhost"+path).searchParams;
      const cursor=query.get("cursor");
      assert.equal(query.get("limit"),"50");
      assert.equal(query.get("order"),cursor?null:"asc","opaque cursor must not be combined with order");
      const offset=cursor===null?0:cursor==="opaque +/page2"?50:100;
      if(pagingFault==="http"&&offset===50)return{status:503,body:{}};
      const data=transcript.slice(offset,offset+50);
      if(pagingFault==="overlap"&&offset===50)data.unshift(transcript[49]);
      return{status:200,body:{data,cursor:{previous:null,next:
        offset===0?"opaque +/page2":pagingFault==="repeat"?"opaque +/page2":offset===50?"opaque/page3":null}}};
    },
  });
  const completed=await paged.inspectTurn("paged_user");
  assert.equal(completed.status,"completed");
  if(completed.status==="completed")assert.equal(completed.assistant.id,"paged_final","do not take the later turn's final reply");
  assert.equal(pageCalls.length,3,"completion beyond the default 50 messages requires all pages");
  assert.equal((await paged.waitForTurn("paged_user",100)).id,"paged_final");
  pagingFault="repeat";
  await assert.rejects(paged.inspectTurn("paged_user"),/CURSOR_INVALID/);
  pagingFault="http";
  await assert.rejects(paged.inspectTurn("paged_user"),/MESSAGES_HTTP_503/,"partial history must never become completion evidence");
  pagingFault="overlap";
  await assert.rejects(paged.inspectTurn("paged_user"),/PAGINATION_OVERLAP/);
  let runawayPages=0;
  const runaway=await OpenCodeSessionAdapter.authorize({
    baseUrl:"http://127.0.0.1:49374",directory:root,sessionId,
    request:async(_method,path)=>{
      if(path===`/api/session/${sessionId}`)return{status:200,body:{id:sessionId,location:{directory:canonicalRoot}}};
      runawayPages++;
      return{status:200,body:{data:[{id:`runaway_${runawayPages}`,type:"assistant",time:{created:runawayPages}}],
        cursor:{next:`cursor_${runawayPages}`,previous:null}}};
    },
  });
  await assert.rejects(runaway.inspectTurn("paged_user"),/PAGINATION_LIMIT/);
  assert.equal(runawayPages,200,"a broken server cannot cause unbounded pagination");
  await assert.rejects(adapter.waitForTurn("u1",100),/OUTCOME_UNCERTAIN_TIMEOUT/);
  messageFixture=[{id:"u1",type:"user",time:{created:1}},{id:"u2",type:"user",time:{created:2}},{id:"a2",type:"assistant",time:{created:3,completed:4},finish:"stop"}];
  await assert.rejects(adapter.waitForTurn("u1",100),/ASSOCIATION_AMBIGUOUS/);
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
  const selection={title:"Frozen task root",agent:"build",model:{providerID:"openai",id:"fixture",variant:"medium"}};
  let createRequests=0,createStatus=200;
  const createRequest=async(method:string,path:string,directory:string,data?:unknown)=>{
    createRequests++;
    assert.equal(method,"POST");assert.equal(path,"/api/session");assert.equal(directory,canonicalRoot);
    assert.deepEqual(data,{...selection,location:{directory:canonicalRoot}},
      "root create must not inject parentID, permission overrides, or a developer prompt");
    return {status:createStatus,body:{data:{id:sessionId,location:{directory:canonicalRoot},agent:selection.agent,model:selection.model}}};
  };
  assert.equal((await OpenCodeSessionAdapter.createTaskSession({baseUrl:"http://127.0.0.1:49374",directory:root,...selection,request:createRequest})).id,sessionId);
  await assert.rejects(OpenCodeSessionAdapter.createTaskSession({baseUrl:"https://example.com",directory:root,...selection,request:createRequest}),/LOOPBACK/);
  assert.equal(createRequests,1,"invalid create destination never receives a request");
  createStatus=503;
  await assert.rejects(OpenCodeSessionAdapter.createTaskSession({baseUrl:"http://127.0.0.1:49374",directory:root,...selection,request:createRequest}),/CREATION_UNCERTAIN/);
  assert.equal(createRequests,2,"an uncertain API response is not automatically retried");
  const catalogConfig={readOnly:false,minimalTools:false,widgets:"none",gitRemoteWrite:{enabled:false},godotImport:{enabled:false},toolNaming:"short"} as unknown as Parameters<typeof exposedToolNames>[0];
  const savedSession=process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID;
  const savedDirectory=process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY;
  try {
    delete process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID;
    delete process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY;
    const ordinaryCatalog=exposedToolNames(catalogConfig,toolNamesFor(catalogConfig));
    assert.equal(ordinaryCatalog.includes("opencode_session_observe"),false,"ordinary servers must not advertise test-only observer");
    assert.equal(ordinaryCatalog.includes("opencode_test_session_send"),false,"ordinary servers must not advertise test-only sender");
    process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID=sessionId;
    assert.equal(exposedToolNames(catalogConfig,toolNamesFor(catalogConfig)).includes("opencode_session_observe"),false,"both authorization pins are required");
    process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY=canonicalRoot;
    const optedInCatalog=exposedToolNames(catalogConfig,toolNamesFor(catalogConfig));
    for(const tool of ["opencode_session_observe","opencode_test_session_send"]){
      assert.equal(optedInCatalog.filter(name=>name===tool).length,1,`authorized OpenCode tool ${tool} must appear exactly once in the fingerprinted catalog`);
    }
  } finally {
    if(savedSession===undefined)delete process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID;
    else process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID=savedSession;
    if(savedDirectory===undefined)delete process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY;
    else process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY=savedDirectory;
  }
  console.log("OpenCode Session adapter and gated tool discovery catalog tests passed.");
}finally{
  rmSync(root,{recursive:true,force:true});
}
