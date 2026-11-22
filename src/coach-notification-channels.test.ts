import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {initializeNotificationChannels,createNotificationChannel,revokeNotificationChannel,restoreNotificationChannelTab,
  channelDelivery,listNotificationChannels} from "./coach-notification-channels.js";
import {deliveryRouteValid,deliverySchema,installDeliveryRouteValidator,DELIVERY_ROUTE_SQL} from "./coach-delivery-route.js";
const db=new Database(":memory:");
db.exec("CREATE TABLE browser_notification_grants(workspace_id TEXT PRIMARY KEY,nonce TEXT);CREATE TABLE coach_browser_route_claims(workspace_id TEXT,nonce TEXT)");
initializeNotificationChannels(db);
const input={channelId:"ch_"+"1".repeat(32),workspaceId:"ws_project",nonce:"a".repeat(32),
  url:"https://chatgpt.com/g/project/c/12345678",tabId:1,createdAt:Date.now(),label:"对话 A"};
try{
  const a=createNotificationChannel(db,input,["ws_project"]);
  const b=createNotificationChannel(db,{...input,channelId:"ch_"+"2".repeat(32),nonce:"b".repeat(32),tabId:2,url:"https://chatgpt.com/c/87654321"},["ws_project"]);
  const otherProject=createNotificationChannel(db,{...input,channelId:"ch_"+"3".repeat(32),nonce:"c".repeat(32),workspaceId:"ws_second"},["ws_second"]);
  assert.equal(listNotificationChannels(db,["ws_project"]).length,2,"same project, two exact chats");
  assert.equal(listNotificationChannels(db,["ws_second"]).length,1,"same chat, two explicitly scoped projects");
  assert(deliveryRouteValid(db,channelDelivery(a),db));assert(deliveryRouteValid(db,channelDelivery(b),db));
  assert(!deliverySchema.safeParse({...channelDelivery(a),consentRevision:undefined}).success);
  assert(!deliverySchema.safeParse({...channelDelivery(a),source:undefined}).success);
  for(const patch of [{workspaceId:"ws_second"},{nonce:b.nonce},{channelId:b.channel_id},{consentRevision:2},{source:undefined},{channelId:undefined}])
    assert(!deliveryRouteValid(db,{...channelDelivery(a),...patch},db),"cross-grant mix must fail");
  assert.deepEqual(createNotificationChannel(db,input,["ws_project"],Date.now()+180000),a,"lost-reply replay preserves expiry");
  assert.throws(()=>createNotificationChannel(db,{...input,label:"different"},["ws_project"]),/PAYLOAD_CONFLICT/);
  assert.throws(()=>createNotificationChannel(db,{...input,channelId:"ch_"+"4".repeat(32),nonce:"d".repeat(32)},["ws_project"]),/ALREADY_CONNECTED/);
  assert.throws(()=>createNotificationChannel(db,{...input,workspaceId:"outside"},["ws_project"]),/SCOPE_FORBIDDEN/);
  for(const url of ["https://evil.invalid/c/12345678","https://chatgpt.com:444/c/12345678",input.url+"?x=1",input.url+"/","https://user@chatgpt.com/c/12345678"])
    assert.throws(()=>createNotificationChannel(db,{...input,url},["ws_project"]));
  const restored=restoreNotificationChannelTab(db,{channelId:a.channel_id,nonce:a.nonce,consentRevision:1,url:a.chat_url,tabId:9,expectedTabId:1},["ws_project"]);
  assert.equal(restored.expires_at,a.expires_at);assert.equal(restored.tab_id,9);assert(deliveryRouteValid(db,channelDelivery(a),db));
  assert.throws(()=>restoreNotificationChannelTab(db,{channelId:a.channel_id,nonce:a.nonce,consentRevision:1,url:b.chat_url,tabId:9,expectedTabId:1},["ws_project"]),/GRANT_CONFLICT/);
  revokeNotificationChannel(db,{channelId:a.channel_id,nonce:a.nonce,consentRevision:1},["ws_project"]);
  assert(!deliveryRouteValid(db,channelDelivery(a),db));assert(deliveryRouteValid(db,channelDelivery(b),db));
  assert(createNotificationChannel(db,input,["ws_project"]).revoked_at,"replay never revives revoked grant");
  db.prepare("UPDATE browser_notification_channels SET expires_at=0 WHERE channel_id=?").run(b.channel_id);
  assert(!deliveryRouteValid(db,channelDelivery(b),db));assert(deliveryRouteValid(db,channelDelivery(otherProject),db));
  // A channel-shaped payload must never fall back to legacy ownership SQL.
  db.prepare("INSERT INTO coach_browser_route_claims VALUES(?,?)").run("ws_project",a.nonce);
  installDeliveryRouteValidator(db,db);
  const malformed={...channelDelivery(a),source:undefined};
  assert.equal((db.prepare(`SELECT CASE WHEN ${DELIVERY_ROUTE_SQL} THEN 1 ELSE 0 END valid FROM (SELECT ? packet_json) p`)
    .get(JSON.stringify({delivery:malformed})) as {valid:number}).valid,0);
  console.log("CHANNEL_STORAGE_PASS: independent channels, project/chat fan-in, replay, scope/nonce/version isolation, expiry/revoke and exact-tab restore without renewal.");
}finally{db.close();}
