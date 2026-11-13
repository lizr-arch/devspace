"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {progress,requirements}=require('../coach-browser-extension/backlog-model.js');
test('unknown and notification delivery never imply progress or completion',()=>{
 assert.equal(progress({serverKnown:false}),null);
 assert.equal(progress({serverKnown:true,testOnly:true}),null);
 for(const localState of ['sent','pending','in_flight']){
  const task=progress({serverKnown:true,localState,domReceiptAt:'now'});
  assert.equal(task.status,'进度待确认');
 }
});
test('requirements are explicit, ordered for the user and reject false completion',()=>{
 const base={requirementId:'r',title:'用户需求',description:'原始需求',projectName:'项目',acceptance:[{title:'验收条件'}],tasks:[{state:'RUNNING'}],state:'RUNNING'};
 const cards=requirements({rows:[{...base,requirementId:'done',state:'COMPLETED',tasks:[{state:'APPROVED'}],delivery:'交付结果'},base,{...base,requirementId:'action',state:'NEEDS_USER',action:{message:'加载扩展',reason:'浏览器确认'}}]});
 assert.deepEqual(cards.map(r=>r.requirementId),['action','r','done']);
 assert.equal(cards[0].next,'加载扩展');
 assert.throws(()=>requirements({rows:[{...base,state:'COMPLETED',delivery:'声称完成'}]}),/不完整/);
 assert.throws(()=>requirements({rows:[{...base,state:'NEEDS_USER'}]}),/不完整/);
 assert.throws(()=>requirements({rows:[base,base]}),/不完整/);
 assert.throws(()=>requirements({rows:[{...base,conversationUrl:'javascript:alert(1)'}]}),/不完整/);
});
test('review decisions distinguish task acceptance, rework, blocked and history',()=>{
 const row={serverKnown:true,operationId:'ref',executionState:'COMPLETED'};
 assert.match(progress({...row,reviewDecision:'APPROVED'}).result,/不代表整个需求/);
 assert.match(progress({...row,historicalDecision:'REWORK'}).result,/是否已开始修改尚未确认/);
 assert.match(progress({...row,reviewDecision:'BLOCKED'}).next,/确认阻碍原因/);
 assert.equal(progress(row).status,'执行结束，待确认结果');
 assert.equal(progress({...row,executionState:'RUNNING'}).status,'正在执行');
 assert.equal(progress({...row,executionState:'FAILED'}).status,'本次执行未成功');
 assert.equal(progress({...row,notificationType:'PLAN_CONFLICT'}).status,'方案需要调整');
 assert.equal(progress({...row,executionState:'UNKNOWN',inNotificationQueue:true}).status,'等待审核确认');
});
