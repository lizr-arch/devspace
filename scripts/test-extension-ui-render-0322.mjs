// Real isolated Chrome rendering, mocked chrome.* boundary. Not an extension E2E.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

const evidence='/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0322_20261113';
const root='file:///Users/liz/agy/devspace/coach-browser-extension/';
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const page=await browser.newPage({viewport:{width:352,height:1040},deviceScaleFactor:1});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    window.__messages=[];
    window.__scopeFail=false;
    const chat='https://chatgpt.com/c/12345678-abcd-1234-abcd-123456789abc';
    window.chrome={
      runtime:{getManifest:()=>({version:'0.3.22'}),sendMessage:(payload,callback)=>{
        window.__messages.push(payload);
        let reply;
        if(payload.type==='COACH_STATUS')reply={extensionId:'render-test-not-real-extension',status:{online:true,paired:true,pending:0,events:[]}};
        else if(payload.type==='COACH_AUTO_STATUS')reply={ok:true,state:{version:'0.3.22',routes:[],multiRoutes:[],pendingBinding:[],pendingRouteBinding:[],recent:[],summary:{pending:0}}};
        else if(payload.type==='COACH_AUTO_NOTIFICATION_SCOPE')reply=window.__scopeFail?
          {ok:false,error:'render_fixture_scope_unavailable'}:{ok:true,workspaceIds:['ws_render_fixture']};
        else if(payload.type==='COACH_AGENT_EVENTS')reply={paired:true,online:true,events:[],nextCursor:0,gap:0,reset:false};
        else throw Error('Unexpected command in read-only render test: '+payload.type);
        if(callback)callback(reply);
        return Promise.resolve(reply);
      }},
      tabs:{query:async()=>[{id:1,url:chat}]},
      windows:{WINDOW_ID_CURRENT:-2},sidePanel:{open:async()=>{}}
    };
  });
  await page.goto(root+'popup.html');
  await page.locator('#auto-scope-status').filter({hasText:'工作区范围可读'}).waitFor();
  assert.equal(await page.locator('#ui-version').textContent(),'0.3.22');
  assert.equal(await page.locator('button.primary').count(),1);
  assert.equal(await page.locator('#auto-codex-workspace-bind').isDisabled(),true);
  assert.equal(await page.locator('#auto-one-click').isVisible(),false);
  assert.match(await page.locator('#status').textContent(),/事件服务在线/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:evidence+'/popup-default-render.png',fullPage:true});
  await page.locator('#auto-codex-workspace').selectOption('ws_render_fixture');
  await page.waitForFunction(()=>!document.getElementById('auto-codex-workspace-bind').disabled);
  await page.evaluate(()=>{window.__scopeFail=true;});
  await page.locator('summary').filter({hasText:'投递诊断与待核实记录'}).click();
  await page.locator('#auto-refresh').click();
  await page.locator('#auto-scope-status').filter({hasText:'render_fixture_scope_unavailable'}).waitFor();
  assert.equal(await page.locator('#auto-codex-workspace-bind').isDisabled(),true);
  assert.match(await page.locator('#status').textContent(),/事件服务在线/);
  await page.screenshot({path:evidence+'/popup-scope-error-render.png',fullPage:true});
  const popupMessages=await page.evaluate(()=>window.__messages);
  assert.ok(popupMessages.every(x=>['COACH_STATUS','COACH_AUTO_STATUS','COACH_AUTO_NOTIFICATION_SCOPE'].includes(x.type)));
  await page.goto(root+'panel.html');
  await page.locator('#state').filter({hasText:'实时观察中'}).waitFor();
  await page.locator('#pause').click();
  assert.equal(await page.locator('#pause').textContent(),'继续面板刷新');
  assert.match(await page.locator('#note').textContent(),/不会停止本地 Codex/);
  await page.screenshot({path:evidence+'/panel-render.png',fullPage:true});
  assert.deepEqual(errors,[]);
  const result={status:'PASS',browser:await browser.version(),boundary:'isolated Chrome renderer with mocked chrome APIs; no real extension reload, pairing, grants or delivery',pageErrors:errors,popupMessages};
  await writeFile(evidence+'/chrome-render-test.json',JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result,null,2));
} finally {
  await browser.close();
}
