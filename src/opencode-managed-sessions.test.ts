/** Storage-only safety checks; no native API, browser or model request. */
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {
  initializeManagedOpenCodeSessions,beginManagedOpenCodeSession,readManagedOpenCodeSession,
  managedOpenCodeSessionByTask,managedOpenCodeSessionById,acceptManagedOpenCodeSession,
  markManagedOpenCodeSessionUncertain,type ManagedOpenCodeBinding,
} from "./opencode-managed-sessions.js";

const root=mkdtempSync(join(tmpdir(),"managed-session-storage-")),path=join(root,"sessions.sqlite");
const a=new Database(path),b=new Database(path);
const binding:ManagedOpenCodeBinding={
  workspaceId:"ws_test",operationId:"create-one",directory:root,baseUrl:"http://127.0.0.1:49374",
  requestHash:"a".repeat(64),agent:"build",model:{providerID:"openai",id:"fixture",variant:"medium"},
  delivery:{workspaceId:"ws_chat",nonce:"1".repeat(32),source:"paired_chrome_extension"},
  task:{workspaceId:"ws_test",taskId:"task",taskPath:".devspace/coach/tasks/task/TASK.md",version:1,sha256:"b".repeat(64)},
};
try{
  initializeManagedOpenCodeSessions(a);initializeManagedOpenCodeSessions(b);
  beginManagedOpenCodeSession(a,binding);
  assert.equal(readManagedOpenCodeSession(b,"ws_test","create-one")?.state,"CREATING");
  // Reordered object keys are the same frozen identity, including older journals.
  beginManagedOpenCodeSession(b,{...binding,model:{id:"fixture",variant:"medium",providerID:"openai"}});
  assert.throws(()=>beginManagedOpenCodeSession(b,{...binding,agent:"plan"}),/BINDING_CONFLICT/);
  assert.throws(()=>beginManagedOpenCodeSession(b,{...binding,operationId:"competing-create"}),/UNIQUE/);
  assert.equal(managedOpenCodeSessionByTask(b,"ws_test",binding.task)?.operation_id,"create-one");
  assert.equal(managedOpenCodeSessionByTask(b,"ws_other",binding.task),undefined);
  markManagedOpenCodeSessionUncertain(a,"ws_test","create-one");
  assert.equal(readManagedOpenCodeSession(b,"ws_test","create-one")?.state,"UNCERTAIN");
  acceptManagedOpenCodeSession(b,"ws_test","create-one","ses_storage");
  assert.equal(managedOpenCodeSessionById(a,"ws_test","ses_storage")?.state,"UNCERTAIN");
  assert.throws(()=>acceptManagedOpenCodeSession(a,"ws_test","create-one","ses_replacement"),/ACCEPTANCE_SCOPE/);
  acceptManagedOpenCodeSession(a,"ws_test","create-one","ses_storage",true);
  acceptManagedOpenCodeSession(b,"ws_test","create-one","ses_storage");
  markManagedOpenCodeSessionUncertain(b,"ws_test","create-one");
  assert.equal(managedOpenCodeSessionById(a,"ws_test","ses_storage")?.state,"READY","late acknowledgements cannot downgrade READY");
  assert.equal(managedOpenCodeSessionById(a,"ws_other","ses_storage"),undefined);
  const second={...binding,operationId:"create-two",task:{...binding.task,taskId:"second-task"}};
  beginManagedOpenCodeSession(b,second);
  assert.throws(()=>acceptManagedOpenCodeSession(b,"ws_test","create-two","ses_storage"),/UNIQUE/);
  a.prepare("UPDATE coach_opencode_sessions SET state='READY' WHERE operation_id='create-two'").run();
  assert.throws(()=>readManagedOpenCodeSession(b,"ws_test","create-two"),/STATE_CORRUPT/);
  a.prepare("UPDATE coach_opencode_sessions SET binding_json='{}' WHERE operation_id='create-one'").run();
  assert.throws(()=>readManagedOpenCodeSession(b,"ws_test","create-one"),/BINDING_CORRUPT/);
  console.log("OPENCODE_MANAGED_STORAGE_PASS: two-connection task/Session uniqueness, monotonic acceptance, scope and corruption checks.");
}finally{a.close();b.close();rmSync(root,{recursive:true,force:true});}
