// Real isolated Chrome renderer, mocked extension messages. NOT extension E2E.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdir,writeFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const evidence=process.env.DEVSPACE_BACKLOG_UI_EVIDENCE||await mkdtemp(join(tmpdir(),'backlog-ui-'));
await mkdir(evidence,{recursive:true,mode:0o700});
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.__messages=[];window.__serverFail=false;window.__scopeFail=false;
    window.chrome={runtime:{async sendMessage(msg){
      window.__messages.push(msg);
      if(msg.type==='COACH_BACKLOG_SCOPE')return window.__scopeFail?{ok:false,error:'offline'}:{ok:true,workspaceIds:['ws_a'],projectNames:{ws_a:'演示项目'}};
      if(msg.type==='COACH_BACKLOG_LOCAL')return {ok:true,total:2,truncated:false,states:{sent:1,pending:1},records:[
        {key:'ws_a:smoke:258',state:'sent',at:'fixture'},{key:'ws_old:pending:3',state:'pending',at:'fixture'}]};
      if(msg.type==='COACH_REQUIREMENT_PAGE'){
        if(window.__serverFail)return {ok:false,error:'http_503'};
        const base={description:'将进度用用户能理解的方式展示',projectName:'演示项目',acceptance:[{id:'a1',title:'用户知道下一步做什么'}],tasks:[{state:'RUNNING'}],revision:1,updatedAt:'FIXTURE_TIME',delivery:null,action:null};
        return {ok:true,page:{workspaceId:msg.workspaceId,capturedAt:'FIXTURE_TIME',total:3,offset:msg.offset,nextOffset:null,rows:[
          {...base,requirementId:'one',title:'改善进度展示',state:'RUNNING',conversationUrl:'https://chatgpt.com/c/12345678-abcd-1234-abcd-123456789abc'},
          {...base,requirementId:'two',title:'确认新版扩展',state:'NEEDS_USER',action:{message:'打开扩展管理，点击重新加载',reason:'需要由你确认浏览器加载'}},
          {...base,requirementId:'three',title:'已完成的需求 <img src=x onerror=alert(1)>',state:'COMPLETED',tasks:[{state:'APPROVED'}],delivery:'已交付并登记验收；回到原对话查看结果'}
        ]}};
      }
      if(msg.type==='COACH_BACKLOG_PAGE'){
        if(window.__serverFail)return {ok:false,error:'http_503'};
        return {ok:true,page:{workspaceId:msg.workspaceId,capturedAt:'FIXTURE_TIME',total:51,offset:msg.offset,
          nextOffset:msg.offset===0?50:null,rows:msg.offset===0?[
            {eventId:'258',workspaceId:'ws_a',operationId:'smoke',deliveryWorkspaceId:'ws_a',testOnly:true,executionState:'NOT_EXECUTED',domReceiptAt:'FIXTURE_RECEIPT',evidenceSha256:'a'.repeat(64)},
            {eventId:'2',workspaceId:'ws_a',operationId:'<img src=x onerror=alert(1)>',deliveryWorkspaceId:'ws_a'},
            ...Array.from({length:48},(_,i)=>({eventId:String(300+i),workspaceId:'ws_a',operationId:'fixture-'+i,deliveryWorkspaceId:'ws_a'}))
          ]:[{eventId:'259',workspaceId:'ws_a',operationId:'page-two',deliveryWorkspaceId:'ws_a'}]}};
      }
      throw Error('Mutating or unexpected message: '+msg.type);
    }}};
  });
  const url=pathToFileURL(fileURLToPath(new URL('../coach-browser-extension/backlog.html',import.meta.url))).href;
  await page.goto(url);
  await page.locator('#progress-status').filter({hasText:'先选择项目空间'}).waitFor();
  assert.equal(await page.locator('#technical').getAttribute('open'),null);
  assert.match(await page.locator('#progress-status').textContent(),/先选择项目空间/);
  assert.equal(await page.locator('#progress-cards article').count(),0);
  await page.screenshot({path:join(evidence,'progress-first-use.png'),fullPage:true});
  await page.locator('#technical summary').click();
  assert.equal(await page.locator('#workspace').inputValue(),'');
  assert.match(await page.locator('#workspace option[value="ws_a"]').textContent(),/演示项目/);
  assert.equal(await page.locator('#rows tr').count(),2);
  await page.locator('#workspace').selectOption('ws_a');
  // Malformed diagnostic identity invalidates the technical snapshot, not
  // independently validated requirement progress. Never create markup.
  await page.locator('#status').filter({hasText:'读取失败'}).waitFor();
  assert.equal(await page.locator('#rows tr').count(),0);
  assert.equal(await page.locator('#progress-cards article').count(),3);
  assert.equal(await page.locator('img').count(),0);
  // Replace the mock page adapter with valid identities and literal unsafe text in execution state.
  await page.evaluate(()=>{
    const send=chrome.runtime.sendMessage;
    chrome.runtime.sendMessage=async msg=>{
      const result=await send(msg);
      if(msg.type==='COACH_BACKLOG_PAGE'&&result.ok){
        if(result.page.rows[1])result.page.rows[1].operationId='safe-identity';
        result.page.rows[0].executionState='<img src=x onerror=alert(1)>';
      }
      return result;
    };
  });
  await page.locator('#refresh').click();
  await page.locator('#status').filter({hasText:'服务端快照'}).waitFor();
  assert.equal(await page.locator('#rows tr').count(),51);
  assert.equal(await page.locator('#progress-cards article').count(),3);
  assert.match(await page.locator('#progress-cards article').first().textContent(),/需要你处理/);
  assert.match(await page.locator('#progress-cards').textContent(),/改善进度展示/);
  assert.equal(await page.locator('#progress-cards a').getAttribute('rel'),'noopener noreferrer');
  await page.locator('#requirement-filter').selectOption('attention');assert.equal(await page.locator('#progress-cards article').count(),1);
  await page.locator('#requirement-filter').selectOption('completed');assert.equal(await page.locator('#progress-cards article').count(),1);
  assert.match(await page.locator('#progress-cards').textContent(),/已交付并登记验收/);
  await page.locator('#requirement-filter').selectOption('all');
  assert(!((await page.locator('#progress-cards').textContent()).includes('TEST_ONLY')));
  await page.locator('#technical summary').click();
  await page.screenshot({path:join(evidence,'progress-cards.png'),fullPage:true});
  await page.locator('#technical summary').click();
  assert.equal(await page.locator('img').count(),0);
  await page.locator('#rows input[type=checkbox]').first().check();
  await page.locator('#reason').fill('历史测试通知整理');await page.locator('#preview').click();
  await page.locator('#preview-status').filter({hasText:'0 条变更'}).waitFor();
  const preview=JSON.parse(await page.locator('#preview-output').textContent());
  assert.equal(preview.previewOnly,true);assert.equal(preview.changesApplied,false);assert.equal(preview.items[0].testOnly,true);
  await page.screenshot({path:join(evidence,'backlog-preview.png'),fullPage:true});
  await page.locator('#reason').fill('新理由');assert.match(await page.locator('#preview-output').textContent(),/理由已变化/);
  await page.locator('#filter').selectOption('outside');
  assert.equal(await page.locator('#rows input:checked').count(),0);
  assert.equal(await page.locator('#rows tr').count(),1);
  await page.locator('#rows input').check();await page.locator('#preview').click();
  const outside=JSON.parse(await page.locator('#preview-output').textContent());
  assert.equal(outside.items[0].serverStateVerifiedInSnapshot,false);assert.equal(outside.items[0].evidenceSha256,null);
  await page.locator('#next').click();await page.locator('#status').filter({hasText:'服务端快照'}).waitFor();
  assert.equal(await page.locator('#rows input:checked').count(),0);
  assert.match(await page.locator('#preview-output').textContent(),/尚未生成/);
  await page.evaluate(()=>{window.__serverFail=true;});await page.locator('#refresh').click();
  await page.locator('#status').filter({hasText:'服务端状态不可用'}).waitFor();
  assert.equal(await page.locator('#progress-cards article').count(),0);
  assert.match(await page.locator('#progress-status').textContent(),/暂时无法更新需求进度/);
  assert.equal(await page.locator('#next').isDisabled(),true);
  await page.evaluate(()=>{window.__scopeFail=true;});await page.locator('#refresh').click();
  await page.locator('#status').filter({hasText:'工作区范围不可读'}).waitFor();
  await page.locator('#filter').selectOption('all');
  assert.match(await page.locator('#rows').textContent(),/范围暂不可读/);
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:join(evidence,'backlog-offline-narrow.png'),fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const messages=await page.evaluate(()=>window.__messages);
  assert(messages.every(m=>['COACH_BACKLOG_SCOPE','COACH_BACKLOG_LOCAL','COACH_BACKLOG_PAGE','COACH_REQUIREMENT_PAGE'].includes(m.type)));
  assert.deepEqual(errors,[]);
  const result={status:'PASS',browser:await browser.version(),boundary:'isolated Chrome renderer with mocked extension messages; not production extension E2E',messages,pageErrors:errors,evidence};
  await writeFile(join(evidence,'ui-results.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
} finally {await browser.close();}
