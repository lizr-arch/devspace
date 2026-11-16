import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,rmSync,existsSync,lstatSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer as createListener} from "node:net";
import {createServer} from "./server.js";
import {loadConfig} from "./config.js";
import {SqliteWorkspaceStore} from "./workspace-store.js";
const root=mkdtempSync(join(tmpdir(),"coach-api-autorestore-"));
const state=join(root,"state"),workspace=join(root,"project");
mkdirSync(workspace,{recursive:true});
const workspaces=new SqliteWorkspaceStore(state);
workspaces.createSession({id:"ws-recover",root:workspace});
workspaces.close();
const config=loadConfig({DEVSPACE_CONFIG_DIR:join(root,"cfg"),
  DEVSPACE_ALLOWED_ROOTS:root,DEVSPACE_OAUTH_OWNER_TOKEN:"devspace-coach-native-recover-authorization-token",
  DEVSPACE_PUBLIC_BASE_URL:"https://devspace.example.com",DEVSPACE_STATE_DIR:state,
  DEVSPACE_WORKTREE_ROOT:join(root,"worktrees"),DEVSPACE_LOG_LEVEL:"silent",
  DEVSPACE_LOG_REQUESTS:"0",DEVSPACE_LOG_TOOL_CALLS:"0",DEVSPACE_WIDGETS:"off"});
const socket=createListener();
const port=await new Promise<number>((resolve,reject)=>{
  socket.once("error",reject);
  socket.listen(0,"127.0.0.1",()=>{
    const a=socket.address();if(!a||typeof a==="string")reject(Error("no_port"));
    else resolve(a.port);
  });
});
await new Promise<void>(resolve=>socket.close(()=>resolve()));
let api:ReturnType<typeof createServer>|undefined;
try{
  api=createServer(config);
  const consent={workspaceId:"ws-recover",workspaceRoot:workspace,port,
    pairedExtensionId:"bapcebjlgncogfpgbhllioaichcldkbl",
    observeAllNativeAgents:false,authorizedWorkspaceIds:["ws-recover"]};
  const started=await api.ctx.managedCoachSidecar.start(consent);
  const pairingPath=join(state,"coach-pairing-token");
  assert.equal(lstatSync(pairingPath).mode&0o777,0o600,"pairing secret is owner-only local state");
  assert.equal(readFileSync(pairingPath,"utf8"),started.token,"browser credential is persisted locally, not in a task prompt");
  api.ctx.coachReviewEvents.saveCoachFeedConfig(consent);
  assert.equal((await api.ctx.managedCoachSidecar.status("ws-recover"))?.state,"running");
  await api.close();api=undefined;
  // Simulated API process restart; no user calls to start Sidecar.
  api=createServer(config);
  const deadline=Date.now()+3000;
  let status=await api.ctx.managedCoachSidecar.status("ws-recover");
  while(status?.state!=="running"&&Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,40));
    status=await api.ctx.managedCoachSidecar.status("ws-recover");
  }
  assert.equal(status?.state,"running","explicit consent auto-restores without an MCP click");
  const newHandoff=await fetch("http://127.0.0.1:"+port+"/health",{
    headers:{Authorization:"Bearer "+started.token}});
  assert.equal(newHandoff.status,200,"normal API restart preserves the explicitly paired browser credential");
  await api.ctx.managedCoachSidecar.stop("ws-recover");
  assert.equal(existsSync(pairingPath),false,"explicit stop removes the persisted pairing secret");
  api.ctx.coachReviewEvents.clearCoachFeedConfig();
  assert.equal(api.ctx.coachReviewEvents.coachFeedConfig(),undefined);
  await api.close();api=undefined;
  api=createServer(config);
  await new Promise(resolve=>setTimeout(resolve,90));
   assert.equal(await api.ctx.managedCoachSidecar.status("ws-recover"),undefined,
     "explicit stop must prevent future automatic Sidecar startup");
  // Explicit stop is different from process shutdown: a later explicit start
  // must not resurrect the revoked pairing credential.
  const rebound=await api.ctx.managedCoachSidecar.start(consent);
  assert.notEqual(rebound.token,started.token,"explicit stop revokes persisted local pairing");
  const base="http://127.0.0.1:"+port+"/health";
  assert.equal((await fetch(base,{headers:{Authorization:"Bearer "+started.token}})).status,401);
  assert.equal((await fetch(base,{headers:{Authorization:"Bearer "+rebound.token}})).status,200);
  console.log("COACH_SIDECAR_REAL_API_RESTART_AND_EXPLICIT_STOP_PASS");
}finally{
  await api?.close();
  rmSync(root,{recursive:true,force:true});
}
