/** Journal migration and sanitized, scoped settlement diagnostics; no native send. */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  initializeOpenCodeTasks,beginOpenCodeTask,readOpenCodeTask,
  acceptOpenCodeTask,finishOpenCodeTask,markOpenCodeTaskUncertain,
} from './opencode-task-progress.js';

const db=new Database(':memory:');
try{
  // Existing installations have this table and positional INSERT callers.
  db.exec(`CREATE TABLE coach_opencode_task_runs(
    workspace_id TEXT NOT NULL,operation_id TEXT NOT NULL,binding_json TEXT NOT NULL,
    binding_sha256 TEXT NOT NULL,state TEXT NOT NULL,user_message_id TEXT,event_id INTEGER,
    observed_at TEXT NOT NULL,PRIMARY KEY(workspace_id,operation_id));`);
  initializeOpenCodeTasks(db);
  const workspaceId='ws_fixture',operationId='op_fixture';
  beginOpenCodeTask(db,{workspaceId,operationId,sessionId:'ses_fixture',directory:'/fixture',
    task:{workspaceId,taskId:'fixture',taskPath:'.devspace/coach/tasks/fixture/TASK.md',version:1,sha256:'a'.repeat(64)},
    stageId:'test',requestHash:'b'.repeat(64)});
  acceptOpenCodeTask(db,workspaceId,operationId,'msg_fixture');
  const original=readOpenCodeTask(db,workspaceId,operationId)!;
  assert.equal(original.settlementDiagnostic,undefined);
  markOpenCodeTaskUncertain(db,workspaceId,operationId,'OPENCODE_TASK_MODEL_MISMATCH');
  const first=readOpenCodeTask(db,workspaceId,operationId)!.settlementDiagnostic!;
  markOpenCodeTaskUncertain(db,workspaceId,operationId,'OPENCODE_SETTLEMENT_ERROR');
  const updated=readOpenCodeTask(db,workspaceId,operationId)!;
  assert.equal(updated.settlementDiagnostic!.firstCode,first.firstCode);
  assert.equal(updated.settlementDiagnostic!.firstObservedAt,first.firstObservedAt);
  assert.equal(updated.settlementDiagnostic!.lastCode,'OPENCODE_SETTLEMENT_ERROR');
  assert.equal(updated.binding_json,original.binding_json);
  assert.equal(updated.binding_sha256,original.binding_sha256);
  assert.equal(updated.user_message_id,original.user_message_id);
  assert.equal(updated.event_id,null);
  for(const code of ['OPENCODE_ERROR: bearer secret','OPENCODE_'+'A'.repeat(121),'untrusted text']){
    assert.throws(()=>markOpenCodeTaskUncertain(db,workspaceId,operationId,code),/DIAGNOSTIC_INVALID/);
  }
  assert.deepEqual(readOpenCodeTask(db,workspaceId,operationId),updated,'invalid diagnostics have no side effects');
  markOpenCodeTaskUncertain(db,'ws_other',operationId,'OPENCODE_SETTLEMENT_ERROR');
  assert.equal((db.prepare('SELECT count(*) AS n FROM coach_opencode_settlement_diagnostics').get() as {n:number}).n,1);
  initializeOpenCodeTasks(db);
  assert.deepEqual(readOpenCodeTask(db,workspaceId,operationId),updated,'idempotent migration preserves history');
  finishOpenCodeTask(db,workspaceId,operationId,'msg_fixture','COMPLETED',123);
  const terminal=readOpenCodeTask(db,workspaceId,operationId);
  markOpenCodeTaskUncertain(db,workspaceId,operationId,'OPENCODE_OTHER_ERROR');
  assert.deepEqual(readOpenCodeTask(db,workspaceId,operationId),terminal,'late observers cannot modify terminal tasks or diagnostics');
  console.log('OPENCODE_SETTLEMENT_DIAGNOSTICS_PASS: migration, bounded codes, first failure, scope, terminal immutability.');
}finally{db.close();}
