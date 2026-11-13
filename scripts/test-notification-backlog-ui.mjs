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
      if(msg.type==='COACH_BACKLOG_SCOPE')return window.__scopeFail?{ok:false,error:'offline'}:{ok:true,workspaceIds:['ws_a']};
      if(msg.type==='COACH_BACKLOG_LOCAL')return {ok:true,total:2,truncated:false,states:{sent:1,pending:1},records:[
        {key:'ws_a:smoke:258',state:'sent',at:'fixture'},{key:'ws_old:pending:3',state:'pending',at:'fixture'}]};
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
  await page.locator('#status').filter({hasText:'请选择工作区'}).waitFor();
  assert.equal(await page.locator('#workspace').inputValue(),'');
  assert.equal(await page.locator('#rows tr').count(),2);
  await page.locator('#workspace').selectOption('ws_a');
  // Malformed identity must invalidate the entire page, never create markup.
  await page.locator('#status').filter({hasText:'读取失败'}).waitFor();
  assert.equal(await page.locator('#rows tr').count(),0);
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
  assert.equal(await page.locator('#next').isDisabled(),true);
  await page.evaluate(()=>{window.__scopeFail=true;});await page.locator('#refresh').click();
  await page.locator('#status').filter({hasText:'工作区范围不可读'}).waitFor();
  await page.locator('#filter').selectOption('all');
  assert.match(await page.locator('#rows').textContent(),/范围暂不可读/);
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:join(evidence,'backlog-offline-narrow.png'),fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const messages=await page.evaluate(()=>window.__messages);
  assert(messages.every(m=>['COACH_BACKLOG_SCOPE','COACH_BACKLOG_LOCAL','COACH_BACKLOG_PAGE'].includes(m.type)));
  assert.deepEqual(errors,[]);
  const result={status:'PASS',browser:await browser.version(),boundary:'isolated Chrome renderer with mocked extension messages; not production extension E2E',messages,pageErrors:errors,evidence};
  await writeFile(join(evidence,'ui-results.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
} finally {await browser.close();}
