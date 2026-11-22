/** Additive notification-only channels. Never creates filesystem authority. */
import type Database from "better-sqlite3";
import {createHash} from "node:crypto";
import * as z from "zod/v4";
import {canonicalizeJson} from "./operation-registry.js";

export const channelIdSchema=z.string().regex(/^ch_[a-f0-9]{32}$/);
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
export const channelCreateSchema=z.object({
  channelId:channelIdSchema,workspaceId:id,nonce:z.string().regex(/^[a-f0-9]{32}$/),
  url:z.string().max(512),tabId:z.number().int().nonnegative().safe(),
  createdAt:z.number().int().safe(),label:z.string().trim().min(1).max(80),
}).strict();
export const channelRevokeSchema=z.object({
  channelId:channelIdSchema,nonce:z.string().regex(/^[a-f0-9]{32}$/),
  consentRevision:z.number().int().positive().safe(),
}).strict();
export const channelRestoreSchema=channelRevokeSchema.extend({
  url:z.string().max(512),tabId:z.number().int().nonnegative().safe(),
  expectedTabId:z.number().int().nonnegative().safe(),
}).strict();
export interface NotificationChannel {
  channel_id:string;workspace_id:string;chat_url:string;tab_id:number;nonce:string;
  consent_revision:number;created_at:string;expires_at:number;revoked_at:string|null;label:string;
  source:"paired_chrome_extension";permission:"review_notification_only";request_sha256:string;
}
export function initializeNotificationChannels(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS browser_notification_channels(
    channel_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,chat_url TEXT NOT NULL,tab_id INTEGER NOT NULL,
    nonce TEXT NOT NULL UNIQUE,consent_revision INTEGER NOT NULL,created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,revoked_at TEXT,label TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source='paired_chrome_extension'),
    permission TEXT NOT NULL CHECK(permission='review_notification_only'),request_sha256 TEXT NOT NULL)`);
}
export function channelTableExists(db:Database.Database){
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='browser_notification_channels'").get());
}
export function listNotificationChannels(db:Database.Database,scopes:string[]):NotificationChannel[]{
  if(!channelTableExists(db)||!scopes.length)return [];
  return db.prepare(`SELECT * FROM browser_notification_channels WHERE workspace_id IN (${scopes.map(()=>"?").join(",")}) ORDER BY created_at,channel_id`)
    .all(...scopes) as NotificationChannel[];
}
export function createNotificationChannel(db:Database.Database,input:unknown,scopes:string[],now=Date.now()){
  const data=channelCreateSchema.parse(input);
  if(!scopes.includes(data.workspaceId))throw Error("CHANNEL_SCOPE_FORBIDDEN");
  const url=new URL(data.url);
  if(url.protocol!=="https:"||url.hostname!=="chatgpt.com"||url.port||url.username||url.password||
    url.search||url.hash||!/^\/(?:g\/[A-Za-z0-9_-]{1,128}\/)?c\/[A-Za-z0-9_-]{8,128}$/.test(url.pathname)||
    url.origin+url.pathname!==data.url)throw Error("CHANNEL_TARGET_INVALID");
  const requestSha=createHash("sha256").update(canonicalizeJson(data)).digest("hex");
  return db.transaction(()=>{
    const old=db.prepare("SELECT * FROM browser_notification_channels WHERE channel_id=?").get(data.channelId) as NotificationChannel|undefined;
    if(old){
      if(old.request_sha256!==requestSha)throw Error("CHANNEL_ID_PAYLOAD_CONFLICT");
      // Replay returns the original expired/revoked grant; never renews consent.
      return old;
    }
    if(Math.abs(now-data.createdAt)>120_000)throw Error("CHANNEL_REQUEST_EXPIRED");
    if(db.prepare("SELECT 1 FROM browser_notification_channels WHERE nonce=?").get(data.nonce)||
       db.prepare("SELECT 1 FROM browser_notification_grants WHERE nonce=?").get(data.nonce))
      throw Error("CHANNEL_NONCE_CONFLICT");
    if((db.prepare("SELECT count(*) n FROM browser_notification_channels WHERE revoked_at IS NULL AND expires_at>?").get(now) as {n:number}).n>=128)
      throw Error("CHANNEL_LIMIT_REACHED");
    if(db.prepare("SELECT 1 FROM browser_notification_channels WHERE workspace_id=? AND chat_url=? AND revoked_at IS NULL AND expires_at>?")
      .get(data.workspaceId,data.url,now))throw Error("CHANNEL_ALREADY_CONNECTED");
    const row:NotificationChannel={channel_id:data.channelId,workspace_id:data.workspaceId,chat_url:data.url,
      tab_id:data.tabId,nonce:data.nonce,consent_revision:1,created_at:new Date(now).toISOString(),
      expires_at:now+30*24*60*60*1000,revoked_at:null,label:data.label,
      source:"paired_chrome_extension",permission:"review_notification_only",request_sha256:requestSha};
    db.prepare("INSERT INTO browser_notification_channels VALUES(@channel_id,@workspace_id,@chat_url,@tab_id,@nonce,@consent_revision,@created_at,@expires_at,@revoked_at,@label,@source,@permission,@request_sha256)").run(row);
    return row;
  })();
}
export function revokeNotificationChannel(db:Database.Database,input:unknown,scopes:string[]){
  const data=channelRevokeSchema.parse(input);
  const row=db.prepare("SELECT * FROM browser_notification_channels WHERE channel_id=?").get(data.channelId) as NotificationChannel|undefined;
  if(!row||!scopes.includes(row.workspace_id))throw Error("CHANNEL_SCOPE_FORBIDDEN");
  if(row.nonce!==data.nonce||row.consent_revision!==data.consentRevision)throw Error("CHANNEL_GRANT_CONFLICT");
  db.prepare("UPDATE browser_notification_channels SET revoked_at=coalesce(revoked_at,?) WHERE channel_id=?")
    .run(new Date().toISOString(),data.channelId);
  return {revoked:true,channelId:data.channelId};
}
export function channelDelivery(row:NotificationChannel){
  return {workspaceId:row.workspace_id,channelId:row.channel_id,consentRevision:row.consent_revision,
    nonce:row.nonce,source:row.source};
}
/** Same exact conversation only; no expiry renewal, destination change or new nonce. */
export function restoreNotificationChannelTab(db:Database.Database,input:unknown,scopes:string[],now=Date.now()){
  const data=channelRestoreSchema.parse(input);
  return db.transaction(()=>{
    const row=db.prepare("SELECT * FROM browser_notification_channels WHERE channel_id=?").get(data.channelId) as NotificationChannel|undefined;
    if(!row||!scopes.includes(row.workspace_id))throw Error("CHANNEL_SCOPE_FORBIDDEN");
    if(row.nonce!==data.nonce||row.consent_revision!==data.consentRevision||row.chat_url!==data.url||
      row.revoked_at||row.expires_at<=now||(row.tab_id!==data.expectedTabId&&row.tab_id!==data.tabId))
      throw Error("CHANNEL_GRANT_CONFLICT");
    db.prepare("UPDATE browser_notification_channels SET tab_id=? WHERE channel_id=?").run(data.tabId,data.channelId);
    return {...row,tab_id:data.tabId};
  })();
}
