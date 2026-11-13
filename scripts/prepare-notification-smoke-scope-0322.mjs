// Explicit local administrative setup, not a browser-route claim or MCP call.
// Uses production root-validation/config APIs; never writes SQL or creates grants.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { loadConfig } from '/Users/liz/agy/devspace/dist/config.js';
import { WorkspaceRegistry } from '/Users/liz/agy/devspace/dist/workspaces.js';
import { SqliteWorkspaceStore } from '/Users/liz/agy/devspace/dist/workspace-store.js';
import { CoachReviewEventStore } from '/Users/liz/agy/devspace/dist/coach-review-events.js';

const evidence='/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0322_20261113';
const target=JSON.parse(readFileSync(evidence+'/isolated-test-workspace.json','utf8'));
const reportPath=evidence+'/test-scope-setup.json';
assert(!existsSync(reportPath),'Prior setup exists: inspect it instead of replaying');
const config=loadConfig();
const sessions=new SqliteWorkspaceStore(config.stateDir);
const workspaces=new WorkspaceRegistry(config,sessions);
const events=new CoachReviewEventStore(config.stateDir);
const pairPath=config.stateDir+'/coach-current-pairing.json';
const initialPair=JSON.parse(readFileSync(pairPath,'utf8'));
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
const initialTokenHash=tokenHash(initialPair.token);
const http=async path=>{
  const r=await fetch('http://127.0.0.1:7676'+path,{signal:AbortSignal.timeout(5000)});
  assert(r.ok,'HTTP '+r.status);return r.json();
};
async function idle(){
  const m=await http('/monitor/api');
  assert.equal(m.jobs.active,0,'Active jobs');
  assert.equal(m.requests.mcp.inFlight,0,'Active MCP requests');
  assert.equal(m.requests.http.inFlight,0,'Active HTTP requests');
  const db=new Database(events.path,{readonly:true});
  try{assert.equal(db.prepare("SELECT count(*) n FROM coach_agent_runs WHERE state='RUNNING'").get().n,0,'Active Codex runs');}
  finally{db.close();}
  const rows=execFileSync('ps',['-axo','pid=,ppid='],{encoding:'utf8'}).trim().split('\n');
  assert(!rows.some(row=>Number(row.trim().split(/\s+/)[1])===m.process.pid),'Service has child processes');
  return {bootId:m.service.bootId,pid:m.process.pid,jobs:0,codexRuns:0,inFlightRequests:0};
}
const report={workspaceId:target.workspaceId,targetChatUrl:target.targetChatUrl,status:'PREPARING'};
let saved=false;
try{
  const workspace=workspaces.getWorkspace(target.workspaceId);
  assert.equal(workspace.root,target.root);
  const before=events.coachFeedConfig();assert(before,'Missing feed config');
  assert.equal(before.port,8765);
  assert.equal(before.pairedExtensionId,'bapcebjlgncogfpgbhllioaichcldkbl');
  for(const id of before.authorizedWorkspaceIds)workspaces.getWorkspace(id);
  assert(!before.authorizedWorkspaceIds.includes(target.workspaceId),'Already scoped: inspect before replay');
  const after={...before,authorizedWorkspaceIds:[...before.authorizedWorkspaceIds,target.workspaceId]};
  assert(after.authorizedWorkspaceIds.length<=8);
  const db=new Database(events.path,{readonly:true});
  try{
    for(const table of ['coach_review_events','codex_app_review_events','coach_agent_runs'])
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE workspace_id=?`).get(target.workspaceId).n,0,'Test workspace must be empty');
  }finally{db.close();}
  report.before=before;report.after=after;report.preflight=await idle();
  report.status='PREFLIGHT_PASSED';
  writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  assert.deepEqual(events.coachFeedConfig(),before,'Concurrent feed config change');
  events.saveCoachFeedConfig(after);saved=true;
  await idle();
  execFileSync('launchctl',['kill','SIGTERM',`gui/${process.getuid()}/com.liz.devspace`]);
  let healthy;
  for(let i=0;i<60;i++){
    try{const h=await http('/healthz');if(h.ok&&h.bootId!==report.preflight.bootId){healthy=h;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  assert(healthy,'No healthy new boot');
  const pair=JSON.parse(readFileSync(pairPath,'utf8'));
  assert.equal(tokenHash(pair.token),initialTokenHash,'Pairing token unexpectedly rotated');
  const request=async path=>{
    const r=await fetch('http://127.0.0.1:'+pair.port+path,{headers:{Authorization:'Bearer '+pair.token},signal:AbortSignal.timeout(5000)});
    assert(r.ok,'Sidecar HTTP '+r.status);return r.json();
  };
  const scope=await request('/browser-notification/workspaces');
  assert.deepEqual([...scope.workspaceIds].sort(),[...after.authorizedWorkspaceIds].sort());
  assert(!scope.grants.some(g=>g.workspace_id===target.workspaceId),'Unexpected test Chat grant');
  const feed=await request('/events?workspaceId='+encodeURIComponent(target.workspaceId)+'&limit=50');
  assert.equal(feed.pending_count,0);assert.equal(feed.events.length,0);
  report.status='SCOPE_READY_BROWSER_CONSENT_REQUIRED';
  report.bootId=healthy.bootId;report.pairingTokenUnchanged=true;
  report.testPending=0;report.testEvents=0;report.testGrantExists=false;report.testMessageSent=false;
}catch(error){
  report.status=saved?'CONFIG_SAVED_SETUP_INCOMPLETE':'SETUP_FAILED_NO_SCOPE_CHANGE';
  report.error=error.message;
  // Do not blindly restore/restart if another admin or job changed state.
  throw error;
}finally{
  if(existsSync(reportPath))writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  events.close();sessions.close();
}
console.log(JSON.stringify(report,null,2));
