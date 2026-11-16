/** Delivery-only authority. A paired Chrome grant is NOT conversation ownership. */
import Database from "better-sqlite3";
import {existsSync,lstatSync,realpathSync} from "node:fs";
import {dirname,join} from "node:path";
import * as z from "zod/v4";

export const deliverySchema=z.object({
  workspaceId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
  nonce:z.string().regex(/^[a-f0-9]{32}$/),
  source:z.literal("paired_chrome_extension").optional(),
}).strict();
export type CoachDelivery=z.infer<typeof deliverySchema>;
// Legacy lookup stays inside SQL: SQLite callbacks cannot query their active connection.
export const DELIVERY_ROUTE_SQL="(json_type(p.packet_json,'$.delivery') IS NULL OR "+
  "(json_type(p.packet_json,'$.delivery.source') IS NULL AND EXISTS (SELECT 1 FROM coach_browser_route_claims b "+
  "WHERE b.workspace_id=json_extract(p.packet_json,'$.delivery.workspaceId') AND b.nonce=json_extract(p.packet_json,'$.delivery.nonce'))) OR "+
  "(json_extract(p.packet_json,'$.delivery.source')='paired_chrome_extension' AND coach_delivery_route_valid(json_extract(p.packet_json,'$.delivery'))=1))";

export function deliveryRouteValid(db:Database.Database,input:unknown,receipts?:Database.Database):boolean {
  const parsed=deliverySchema.safeParse(input);
  if(!parsed.success)return false;
  const d=parsed.data;
  if(!d.source){
    const claim=db.prepare("SELECT nonce FROM coach_browser_route_claims WHERE workspace_id=?").get(d.workspaceId) as {nonce:string}|undefined;
    return claim?.nonce===d.nonce;
  }
  // Source is an explicit namespace, never a fallback for an invalid old claim.
  const valid=(r:Database.Database)=>{
    const row=r.prepare("SELECT 1 FROM browser_notification_grants WHERE workspace_id=? AND nonce=? AND revoked_at IS NULL AND expires_at>? AND source='paired_chrome_extension' AND permission='review_notification_only'")
      .get(d.workspaceId,d.nonce,Date.now());
    return Boolean(row);
  };
  if(receipts)return valid(receipts);
  const path=join(dirname(db.name),"coach-delivery-receipts.sqlite");
  if(!existsSync(path)||lstatSync(path).isSymbolicLink()||!lstatSync(path).isFile()||realpathSync(path)!==path)return false;
  const reader=new Database(path,{readonly:true,fileMustExist:true});
  try{return valid(reader);}finally{reader.close();}
}
export function installDeliveryRouteValidator(db:Database.Database,receipts?:Database.Database):void {
  db.function("coach_delivery_route_valid",(json:unknown)=>{
    try{return deliveryRouteValid(db,typeof json==="string"?JSON.parse(json):json,receipts)?1:0;}
    catch{return 0;}
  });
}

/** Exact requested workspace only; never choose a most-recent conversation. */
export function notificationDelivery(db:Database.Database,workspaceId:string){
  const path=join(dirname(db.name),"coach-delivery-receipts.sqlite");
  if(!existsSync(path)||lstatSync(path).isSymbolicLink()||!lstatSync(path).isFile()||realpathSync(path)!==path)
    throw Error("OPENCODE_NOTIFICATION_GRANT_REQUIRED");
  const reader=new Database(path,{readonly:true,fileMustExist:true});
  try{
    const row=reader.prepare("SELECT chat_url,tab_id,nonce,consent_revision,expires_at FROM browser_notification_grants WHERE workspace_id=? AND revoked_at IS NULL AND expires_at>? AND source='paired_chrome_extension' AND permission='review_notification_only'")
      .get(workspaceId,Date.now()) as {chat_url:string;tab_id:number;nonce:string;consent_revision:number;expires_at:number}|undefined;
    if(!row)throw Error("OPENCODE_NOTIFICATION_GRANT_REQUIRED");
    return {delivery:{workspaceId,nonce:row.nonce,source:"paired_chrome_extension" as const},
      chatUrl:row.chat_url,tabId:row.tab_id,consentRevision:row.consent_revision,expiresAt:row.expires_at,
      permission:"review_notification_only" as const,ownerIdentityVerified:false};
  }finally{reader.close();}
}
