"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'../coach-browser-extension');
const model=require(path.join(root,'backlog-model.js'));
const row={eventId:'258',workspaceId:'ws_a',deliveryWorkspaceId:'ws_a',operationId:'smoke',executionState:'NOT_EXECUTED',testOnly:true,reviewDecision:null,historicalDecision:null,domReceiptAt:'now',evidenceSha256:'a'.repeat(64)};
test('server page and local ledger are different sets; no cross-workspace guessing',()=>{
 const local={records:[{key:'ws_a:smoke:258',state:'sent'},{key:'ws_old:old:3',state:'pending'},{key:'unknown:smoke:258',state:'pending'}]};
 const before=JSON.stringify(local);
 const rows=model.project({workspaceId:'ws_a',rows:[row]},local,['ws_a']);
 assert.equal(rows.length,3);assert.equal(rows[0].localState,'sent');assert.equal(rows[1].scope,'OUTSIDE_SCOPE');
 assert.equal(rows[1].serverKnown,false);assert.equal(rows[1].reviewDecision,null);
 assert.equal(rows[2].scope,'IDENTITY_UNKNOWN');assert.equal(JSON.stringify(local),before);
 assert.equal(model.project(null,local,null)[0].scope,'SCOPE_UNAVAILABLE');
});
test('exact App IDs and colon-containing operation IDs remain intact',()=>{
 const key='ws_a:op:with:colon:app:'+'b'.repeat(64);
 assert.deepEqual(model.localIdentity(key),{workspaceId:'ws_a',operationId:'op:with:colon',eventId:'app:'+'b'.repeat(64)});
 assert.equal(model.localIdentity('bad'),null);
 assert.deepEqual(model.localIdentity('ws_a:wake:dsh:12'),{workspaceId:'ws_a',operationId:'wake',eventId:'dsh:12'});
 const collision=model.project({workspaceId:'ws_a',rows:[{...row,operationId:'wake:dsh',eventId:'12'}]},
   {records:[{key:'ws_a:wake:dsh:12',state:'sent'}]},['ws_a']);
 assert.equal(collision[0].localState,'AMBIGUOUS_LOCAL_IDENTITY');
 assert.throws(()=>model.project({workspaceId:'wrong',rows:[row]},null,[]),/身份/);
 assert.throws(()=>model.project({workspaceId:'ws_a',rows:[row,row]},null,[]),/重复/);
});
test('preview is detached, non-executable and preserves uncertainty/rework/test boundaries',()=>{
 const rows=model.project({workspaceId:'ws_a',rows:[{...row,reviewDecision:'REWORK'}]},{records:[{key:'ws_old:old:3',state:'needs_attention'}]},['ws_a']);
 const before=JSON.stringify(rows);const result=model.preview(rows,'历史通知整理','fixture-time');
 assert.equal(result.previewOnly,true);assert.equal(result.changesApplied,false);assert.equal(result.count,2);
 assert.match(result.items[0].warnings.join(' '),/未必完成/);assert.match(result.items[0].warnings.join(' '),/TEST_ONLY/);
 assert.match(result.items[1].warnings.join(' '),/不得重发/);assert.equal(result.items[1].evidenceSha256,null);
 result.items[0].executionState='changed';assert.equal(JSON.stringify(rows),before);
 assert.throws(()=>model.preview(rows,'','now'),/理由/);assert.throws(()=>model.preview([],'reason','now'),/勾选/);
});
test('dedicated inventory worker messages never write storage, pair, inject or send',async()=>{
 const local={coachAutoLedger:{'ws_old:op:1':{state:'pending',reason:'PRIVATE_REASON',receiptIdentity:{token:'SECRET'}}}};
 const session={coachPairing:{port:8765,token:'A'.repeat(43)}};const history=[];let listener;
 const storage=data=>({get:async k=>({[k]:data[k]}),set:async()=>{throw Error('WRITE_FORBIDDEN');},remove:async()=>{throw Error('WRITE_FORBIDDEN');}});
 const chrome={storage:{local:storage(local),session:storage(session)},runtime:{onInstalled:{addListener(){}},onStartup:{addListener(){}},onMessage:{addListener(f){listener=f;}}},alarms:{onAlarm:{addListener(){}}}};
 let badPage=false;
 const context=vm.createContext({chrome,AbortSignal,setTimeout,clearTimeout,Date,URL,fetch:async(url,init)=>{
   history.push({url,method:init.method});assert.equal(init.method,'GET');
   const body=url.includes('/notification-backlog?')?{schema:'DEVSPACE_NOTIFICATION_BACKLOG_V1',readOnly:true,workspaceId:badPage?'other':'ws_a',offset:0,limit:50,total:1,nextOffset:null,rows:[row]}:
     {workspaceIds:['ws_a'],grants:[{nonce:'DO_NOT_EXPOSE'}],projectNames:{ws_a:'可读项目名',ws_secret:'OUTSIDE_NAME'}};
   return {ok:true,text:async()=>JSON.stringify(body)};
 },importScripts(){}});
 vm.runInContext(fs.readFileSync(path.join(root,'worker.js'),'utf8'),context);
 const send=payload=>new Promise(resolve=>{assert.equal(listener(payload,{},resolve),true);});
 const before=JSON.stringify({local,session});
 const localReply=await send({type:'COACH_BACKLOG_LOCAL'});assert.equal(localReply.total,1);
 assert(!JSON.stringify(localReply).includes('SECRET'));assert(!JSON.stringify(localReply).includes('PRIVATE_REASON'));
 const scope=await send({type:'COACH_BACKLOG_SCOPE'});assert.equal(scope.ok,true);assert(!JSON.stringify(scope).includes('DO_NOT_EXPOSE'));
 assert.equal(scope.projectNames.ws_a,'可读项目名');assert(!JSON.stringify(scope).includes('OUTSIDE_NAME'));
 assert.equal((await send({type:'COACH_BACKLOG_PAGE',workspaceId:'ws_a',offset:0})).ok,true);
 badPage=true;assert.equal((await send({type:'COACH_BACKLOG_PAGE',workspaceId:'ws_a',offset:0})).ok,false);
 assert.equal((await send({type:'COACH_BACKLOG_PAGE',workspaceId:'ws_a',offset:-1})).ok,false);
 assert.equal(JSON.stringify({local,session}),before);assert.equal(history.length,3);
});
