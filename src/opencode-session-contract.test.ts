/** Real in-memory MCP discovery. No model, production auth, route claim or POST. */
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,symlinkSync,rmSync,realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {loadConfig} from "./config.js";
import {McpSessionRegistry} from "./mcp-session-registry.js";
import {ManagedCoachSidecar} from "./managed-coach-sidecar.js";
import {configuredOpenCodeTarget,discoverOpenCodeSession,nativeSessionDiscoverySchema} from "./opencode-session-contract.js";
import {registerInfoTools} from "./server/tools-info.js";
import {registerOpenCodeSessionTestTool} from "./server/tools-opencode-session.js";
import type {ServerContext} from "./server/server-types.js";

const dir=realpathSync(mkdtempSync(join(tmpdir(),"native-discovery-")));
const root=join(dir,"approved"),outside=join(dir,"approved-sibling");
mkdirSync(root);mkdirSync(outside);symlinkSync(outside,join(root,"escape"));
const pins={sessionId:"ses_fixture",directory:root,baseUrl:"http://127.0.0.1:49374"};
const tools=["devspace_info","opencode_session_observe","opencode_test_session_send"];
const envNames=["DEVSPACE_OPENCODE_TEST_SESSION_ID","DEVSPACE_OPENCODE_TEST_DIRECTORY","DEVSPACE_OPENCODE_TEST_BASE_URL"] as const;
const saved=Object.fromEntries(envNames.map(k=>[k,process.env[k]]));
let server:McpServer|undefined,client:Client|undefined;
try {
  for(const target of [{}, {DEVSPACE_OPENCODE_TEST_SESSION_ID:"ses_partial"}]){
    const result=await discoverOpenCodeSession(configuredOpenCodeTarget(target),[root],[]);
    assert.equal(result.status,"DEVSPACE_OPENCODE_TEST_SESSION_ID" in target?"INVALID_CONFIGURATION":"UNCONFIGURED");
    assert(!result.target);
  }
  for(const target of [{...pins,sessionId:"not-a-session"},{...pins,directory:"relative"},
    {...pins,directory:join(root,"missing")},{...pins,baseUrl:"https://external.invalid"}]){
    const r=await discoverOpenCodeSession(target,[root],tools);assert.equal(r.status,"INVALID_CONFIGURATION");assert(!r.target);
  }
  for(const directory of [outside,join(root,"escape")]){
    const r=await discoverOpenCodeSession({...pins,directory},[root],tools);
    assert.equal(r.status,"TARGET_OUTSIDE_ALLOWLIST");assert(!r.target,"Do not disclose unapproved targets");
  }
  const config=loadConfig({DEVSPACE_CONFIG_DIR:join(dir,"config"),DEVSPACE_ALLOWED_ROOTS:root,
    DEVSPACE_OAUTH_OWNER_TOKEN:"isolated-discovery-owner-not-production",
    DEVSPACE_STATE_DIR:join(dir,"state"),DEVSPACE_WORKTREE_ROOT:join(dir,"worktrees"),
    DEVSPACE_TOOL_MODE:"full",DEVSPACE_WIDGETS:"off"});
  process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID=pins.sessionId;
  process.env.DEVSPACE_OPENCODE_TEST_DIRECTORY=pins.directory;
  process.env.DEVSPACE_OPENCODE_TEST_BASE_URL=pins.baseUrl;
  const manager=new ManagedCoachSidecar();
  manager.configureRouteAccess({mode:"enforced"});
  const sessions=new McpSessionRegistry();
  const ctx={
    config,managedCoachSidecar:manager,
    runners:{inspectAll:async()=>({runners:[],diagnostics:[]})},
    tasks:{getOperatorPythonBootstrapStatus:()=>({configured:false,available:false})},
    runtime:{bootId:"fixture-boot",startedAt:new Date().toISOString(),tools,requiredCapabilities:{},
      schemaFingerprint:"fixture-fingerprint",mcpSessionStats:()=>sessions.snapshot()},
    opencodeSendingSessions:new Set(),opencodeSettlingOperations:new Set(),
  } as unknown as ServerContext;
  server=new McpServer({name:"native-discovery-fixture",version:"1"});
  registerInfoTools(server,ctx);registerOpenCodeSessionTestTool(server,ctx);
  // The registered target must not drift if the process environment is later edited.
  process.env.DEVSPACE_OPENCODE_TEST_SESSION_ID="ses_later_unregistered";
  client=new Client({name:"discovery-fixture-client",version:"1"});
  const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
  const listed=await client.listTools();
  const actual=listed.tools.find(t=>t.name==="opencode_test_session_send")!;
  const info=await client.callTool({name:"devspace_info",arguments:{}});
  assert(!info.isError,JSON.stringify(info));
  const content=info.structuredContent as any;
  const discovered=nativeSessionDiscoverySchema.parse(content.nativeSession);
  assert.deepEqual(discovered.target,{sessionId:pins.sessionId,directory:root});
  assert.equal(discovered.nativeIdentityVerified,false);assert.equal(discovered.tuiVisibility,"NOT_VERIFIED");
  assert.equal(discovered.status,"CONFIGURED");
  assert.deepEqual(discovered.sendInputSchema.properties,actual.inputSchema.properties);
  assert.deepEqual(discovered.sendInputSchema.required,actual.inputSchema.required);
  assert(discovered.sendInputSchema.properties && Object.hasOwn(discovered.sendInputSchema.properties,"task"));
  assert.deepEqual(content.routeAuthorization.status,"BLOCKED_NO_TRUSTED_VERIFIER");
  await assert.rejects(manager.authorizeRouteAction("snapshot",{authInfo:{clientId:"shared-client"},_meta:{"openai/session":"forged"}}),
    /no trusted route principal verifier/);
  manager.configureRouteAccess({verifier:()=>undefined});
  const configured=await client.callTool({name:"devspace_info",arguments:{}});
  assert.equal((configured.structuredContent as any).routeAuthorization.status,"CONFIGURED_NOT_ATTESTED");
  await assert.rejects(manager.authorizeRouteAction("snapshot",{}),/verifier returned no principal/);
  ctx.managedCoachSidecar={} as ServerContext["managedCoachSidecar"];
  const unknown=await client.callTool({name:"devspace_info",arguments:{}});
  assert.equal((unknown.structuredContent as any).routeAuthorization.status,"UNKNOWN");
  assert.equal((unknown.structuredContent as any).routeAuthorization.verifierConfigured,null);
  ctx.managedCoachSidecar=manager;
  manager.configureRouteAccess({mode:"legacy"});
  const legacy=await client.callTool({name:"devspace_info",arguments:{}});
  assert.equal((legacy.structuredContent as any).routeAuthorization.status,"UNSAFE_LEGACY");
  manager.configureRouteAccess({mode:"enforced"});
  const ro=await discoverOpenCodeSession(pins,[root],["devspace_info","opencode_session_observe"]);
  assert.equal(ro.sendToolRegistered,false);assert.equal(ro.observeToolRegistered,true);
  console.log("PASS native discovery: real MCP schemas agree, registration snapshot, allowlist/symlink/invalid-config denial, no native/TUI attestation, unchanged fail-closed route authorization.");
} finally {
  await client?.close();await server?.close();
  for(const k of envNames){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}
  rmSync(dir,{recursive:true,force:true});
}
