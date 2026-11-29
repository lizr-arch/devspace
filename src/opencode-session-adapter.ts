import {realpath} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const execFileAsync=promisify(execFile);

export interface OpenCodeSessionIdentity {
  id:string;
  location:{directory:string};
  agent?:string;
  model?:{providerID:string;id:string;variant?:string};
}

export interface OpenCodeSessionObservation {
  sessionId:string;
  directory:string;
  model?:OpenCodeSessionIdentity["model"];
  agent?:string;
  status:"busy"|"idle"|"blocked"|"failed"|"unknown";
  latestMessage?:{id:string;role:string;createdAt:number;summary:string};
  latestToolAction?:{name:string;status:string;summary:string};
  lastActivityAt:number|null;
  summary:string[];
  source:string[];
  observedAt:string;
  freshnessMs:number;
  nextSafeAction:string;
}

/** One identity rule for creation and settlement; only omitted/default variants
 * are equivalent. Missing identities, nulls and unknown fields fail closed. */
export function matchesOpenCodeModel(actual:unknown,expected:unknown):boolean {
  const valid=(value:unknown):value is NonNullable<OpenCodeSessionIdentity["model"]>=>{
    if(!value||typeof value!=="object"||Array.isArray(value))return false;
    const model=value as Record<string,unknown>;
    return typeof model.providerID==="string"&&model.providerID.length>0&&
      typeof model.id==="string"&&model.id.length>0&&
      (model.variant===undefined||typeof model.variant==="string")&&
      Object.keys(model).every(key=>["providerID","id","variant"].includes(key));
  };
  return valid(actual)&&valid(expected)&&actual.providerID===expected.providerID&&
    actual.id===expected.id&&(actual.variant??"default")===(expected.variant??"default");
}

/** Match the exact native Session selection. OpenCode serializes an omitted
 * model variant as "default"; that one equivalence is intentional. */
export function matchesOpenCodeSessionSelection(
  actual: OpenCodeSessionIdentity,
  expected: {agent?: string; model?: OpenCodeSessionIdentity["model"]},
): boolean {
  return Boolean(expected.agent)&&actual.agent===expected.agent&&matchesOpenCodeModel(actual.model,expected.model);
}

export type OpenCodeTurnInspection=
   | {status:"pending";running?:boolean}
  | {status:"ambiguous";reason:string}
  | {status:"failed";assistant:Record<string,unknown>}
  | {status:"completed";assistant:Record<string,unknown>};

/** Synchronous acquisition prevents async preflight from racing another sender. */
export function tryAcquireOpenCodeSessionLock(locks:Set<string>,sessionId:string):(()=>void)|null{
  if(locks.has(sessionId))return null;
  locks.add(sessionId);
  let released=false;
  return()=>{if(released)return;released=true;locks.delete(sessionId);};
}

export interface OpenCodeApiResponse<T> {
  status:number;
  body:T;
}

export interface OpenCodeSessionAdapterOptions {
  baseUrl:string;
  directory:string;
  sessionId:string;
  /** Injected for tests; production uses the official `opencode api` client. */
  request?:(method:"GET"|"POST",path:string,directory:string,data?:unknown)=>Promise<OpenCodeApiResponse<unknown>>;
}

export class OpenCodeSessionAdapter {
  /** Read one bounded native page; filter exact Location, never expose other roots. */
  static async listLocalSessions(options:{baseUrl:string;directory:string;request?:OpenCodeSessionAdapterOptions["request"]}){
    const directory=await realpath(options.directory);
    if(!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(options.baseUrl))throw Error("OPENCODE_BASE_URL_MUST_BE_LOOPBACK");
    const response=await (options.request??officialApiRequest(options.baseUrl))("GET","/api/session?limit=50",directory);
    if(response.status!==200)throw Error("OPENCODE_SESSIONS_UNAVAILABLE");
    const rows=unwrapData<unknown[]>(response.body);
    if(!Array.isArray(rows))throw Error("OPENCODE_SESSIONS_INVALID");
    return {readOnly:true,limit:50,sessions:rows.filter(isRecord).filter(r=>/^ses_[A-Za-z0-9]+$/.test(r.id)&&r.location?.directory===directory)
      .map(r=>({sessionId:r.id,title:boundedText(r.title??r.id,160),directory,
        agent:typeof r.agent==="string"?boundedText(r.agent,80):undefined,
        model:r.model?{providerID:boundedText(r.model.providerID,100),id:boundedText(r.model.id,100),variant:typeof r.model.variant==="string"?boundedText(r.model.variant,80):undefined}:undefined,
        outcome:boundedText(r.outcome??"unknown",40),updatedAt:typeof r.time?.updated==="number"?r.time.updated:null}))};
  }
  private readonly directory:string;
  private readonly requestImpl:NonNullable<OpenCodeSessionAdapterOptions["request"]>;

  private constructor(private readonly options:OpenCodeSessionAdapterOptions,directory:string){
    this.directory=directory;
    this.requestImpl=options.request??officialApiRequest(options.baseUrl);
  }

  static async authorize(options:OpenCodeSessionAdapterOptions):Promise<OpenCodeSessionAdapter>{
    if(!/^ses_[A-Za-z0-9]+$/.test(options.sessionId))throw new Error("OPENCODE_SESSION_ID_INVALID");
    if(!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(options.baseUrl))throw new Error("OPENCODE_BASE_URL_MUST_BE_LOOPBACK");
    return new OpenCodeSessionAdapter(options,await realpath(options.directory));
  }

  /** Root session, not a headless subagent. Never changes global permissions. */
  static async createTaskSession(options:{
    baseUrl:string;directory:string;title:string;agent:string;
    model:{providerID:string;id:string;variant?:string};
    request?:OpenCodeSessionAdapterOptions["request"];
  }):Promise<OpenCodeSessionIdentity>{
    if(!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(options.baseUrl))throw Error("OPENCODE_BASE_URL_MUST_BE_LOOPBACK");
    const directory=await realpath(options.directory);
    const response=await (options.request??officialApiRequest(options.baseUrl))("POST","/api/session",directory,{
      title:options.title,agent:options.agent,model:options.model,location:{directory},
    });
    if(response.status!==200)throw Error("OPENCODE_SESSION_CREATION_UNCERTAIN");
    return unwrapData<OpenCodeSessionIdentity>(response.body);
  }

  async readSession():Promise<OpenCodeSessionIdentity>{
    const response=await this.requestImpl("GET",`/api/session/${encodeURIComponent(this.options.sessionId)}`,this.directory);
    if(response.status!==200)throw new Error(`OPENCODE_SESSION_READ_HTTP_${response.status}`);
    const session=unwrapData<OpenCodeSessionIdentity>(response.body);
    if(session.id!==this.options.sessionId)throw new Error("OPENCODE_SESSION_ID_MISMATCH");
    const actual=await realpath(session.location.directory).catch(()=>session.location.directory);
    if(actual!==this.directory)throw new Error("OPENCODE_SESSION_DIRECTORY_MISMATCH");
    return session;
  }

  async prompt(text:string):Promise<unknown>{
    if(!text.trim())throw new Error("OPENCODE_PROMPT_EMPTY");
    const response=await this.requestImpl("POST",`/api/session/${encodeURIComponent(this.options.sessionId)}/prompt`,this.directory,{text});
    if(response.status===400)throw new Error(`OPENCODE_PROMPT_REJECTED_HTTP_${response.status}`);
    if(response.status!==200)throw new Error(`OPENCODE_PROMPT_OUTCOME_UNCERTAIN_HTTP_${response.status}`);
    return unwrapData(response.body);
  }

  async assertSessionIdle():Promise<void>{
    await this.readSession();
    const active=await this.requestImpl("GET","/api/session/active",this.directory);
    if(active.status!==200)throw new Error(`OPENCODE_ACTIVE_SESSIONS_HTTP_${active.status}`);
    const sessions=unwrapData<Record<string,{type?:string}>>(active.body);
    const state=sessions?.[this.options.sessionId]?.type;
    if(state==="busy"||state==="retry")throw new Error("OPENCODE_SESSION_BUSY_DO_NOT_SEND");
  }

  async messages():Promise<unknown[]>{
    await this.readSession();
    const base=`/api/session/${encodeURIComponent(this.options.sessionId)}/message`;
    const messages:unknown[]=[];
    const seenCursors=new Set<string>(),seenIds=new Set<string>();
    let cursor:string|undefined;
    // The native default is a bounded newest-first page, not a transcript.
    // Preserve the opaque response cursor; never construct one from message IDs.
    for(let page=0;page<200;page++){
      const query=cursor?`limit=50&cursor=${encodeURIComponent(cursor)}`:"limit=50&order=asc";
      const response=await this.requestImpl("GET",`${base}?${query}`,this.directory);
      if(response.status!==200)throw new Error(`OPENCODE_MESSAGES_HTTP_${response.status}`);
      const data=unwrapData<unknown[]>(response.body);
      if(!Array.isArray(data))throw new Error("OPENCODE_MESSAGES_INVALID");
      for(const message of data){
        if(!isRecord(message)||typeof message.id!=="string"||seenIds.has(message.id))
          throw new Error("OPENCODE_MESSAGES_PAGINATION_OVERLAP_OR_INVALID");
        seenIds.add(message.id);messages.push(message);
      }
      const paging=isRecord(response.body)?response.body.cursor:undefined;
      if(paging!==undefined&&(!isRecord(paging)||!("next" in paging)))
        throw new Error("OPENCODE_MESSAGES_CURSOR_INVALID");
      const next=paging?.next;
      if(next===undefined||next===null)return messages;
      if(typeof next!=="string"||!next||seenCursors.has(next)||!data.length)
        throw new Error("OPENCODE_MESSAGES_CURSOR_INVALID");
      seenCursors.add(next);cursor=next;
    }
    throw new Error("OPENCODE_MESSAGES_PAGINATION_LIMIT");
  }

  /** Correlate a completed turn by its exact accepted user message and sequence boundary. */
  async inspectTurn(userMessageId:string):Promise<OpenCodeTurnInspection>{
    const messages=await this.messages() as Array<Record<string,unknown>>;
    const ordered=messages.filter(isRecord).sort((a,b)=>messageCreated(a)-messageCreated(b));
    const userIndex=ordered.findIndex(message=>message.id===userMessageId&&message.type==="user");
    if(userIndex<0)return {status:"pending"};
    const nextUserIndex=ordered.findIndex((message,index)=>index>userIndex&&message.type==="user");
    if(nextUserIndex>=0&&messageCreated(ordered[nextUserIndex])===messageCreated(ordered[userIndex]))
      return {status:"ambiguous",reason:"Adjacent native user messages share a timestamp; reply ordering cannot be proven."};
    const end=nextUserIndex<0?ordered.length:nextUserIndex;
    const assistants=ordered.slice(userIndex+1,end).filter(message=>message.type==="assistant");
    const failed=assistants.find(message=>Boolean(message.error)||message.finish==="error");
    if(failed)return {status:"failed",assistant:failed};
    const completed=assistants.filter(message=>typeof (message.time as {completed?:number}|undefined)?.completed==="number"&&message.finish==="stop").at(-1);
    if(completed)return {status:"completed",assistant:completed};
    if(nextUserIndex>=0)return {status:"ambiguous",reason:"A later native user message appeared before a terminal assistant reply."};
    return {status:"pending",running:assistants.length>0};
  }

  /** Read only native Session status and bounded recent message evidence. */
  async observe():Promise<OpenCodeSessionObservation>{
    const [session,messagesResponse,activeResponse]=await Promise.all([
      this.readSession(),
      this.requestImpl("GET",`/api/session/${encodeURIComponent(this.options.sessionId)}/message?limit=50&order=desc`,this.directory),
      this.requestImpl("GET","/api/session/active",this.directory),
    ]);
    if(messagesResponse.status!==200)throw new Error(`OPENCODE_MESSAGES_HTTP_${messagesResponse.status}`);
    if(activeResponse.status!==200)throw new Error(`OPENCODE_ACTIVE_SESSIONS_HTTP_${activeResponse.status}`);
    const messages=unwrapData<unknown[]>(messagesResponse.body);
    const active=unwrapData<Record<string,{type?:string}>>(activeResponse.body);
    if(!Array.isArray(messages)||!active||typeof active!=="object")throw new Error("OPENCODE_OBSERVATION_INVALID");
    const ordered=messages.filter(isRecord).sort((a,b)=>messageCreated(a)-messageCreated(b));
    const latest=ordered.at(-1);
    const activeType=active[this.options.sessionId]?.type;
    const pendingTool=ordered.flatMap(message=>Array.isArray(message.content)?message.content.filter(isRecord):[])
      .reverse().find(part=>part.type==="tool"&&isRecord(part.state)&&part.state.status==="running");
    const outcome=(session as OpenCodeSessionIdentity&{outcome?:string}).outcome;
    const status:OpenCodeSessionObservation["status"]=activeType==="busy"?"busy":activeType==="retry"?"blocked":
      outcome==="failed"||outcome==="interrupted"?"failed":
      activeType==="idle"||(!activeType&&outcome==="succeeded")?"idle":"unknown";
    const toolPart=pendingTool??ordered.flatMap(message=>Array.isArray(message.content)?message.content.filter(isRecord):[])
      .reverse().find(part=>part.type==="tool");
    const toolState=toolPart&&isRecord(toolPart.state)?toolPart.state:{};
    const createdAt=latest?messageCreated(latest):0;
    const observedAt=new Date().toISOString();
    const activity=Math.max(Number((session as {time?:{updated?:number;busy?:number;idle?:number}}).time?.updated??0),createdAt)||null;
    const latestMessage=latest?{id:String(latest.id??""),role:String(latest.type??"unknown"),createdAt,
      summary:messageSummary(latest)}:undefined;
    const latestToolAction=toolPart?{name:String(toolPart.tool??toolPart.name??"unknown"),
      status:String(toolState.status??"unknown"),summary:boundedText(toolState.title??toolState.output??toolState.error??"Tool action recorded",500)}:undefined;
    const current=Date.now();
    return {sessionId:session.id,directory:this.directory,model:session.model,agent:session.agent,status,latestMessage,
      latestToolAction,lastActivityAt:activity,summary:ordered.slice(-8).map(messageSummary),
      source:["OpenCode Session API: session.get","OpenCode Session API: session.status via session.active","OpenCode Session API: session.messages"],
      observedAt,freshnessMs:activity===null?0:Math.max(0,current-activity),
      nextSafeAction:status==="busy"||status==="blocked"?"Observe again; do not send a concurrent instruction.":
        status==="idle"?"A new instruction may be sent through the pinned send tool with a new operationId.":
          status==="failed"?"Review the latest native messages before deciding whether to retry.":"Status is unknown; reconcile native Session evidence before sending."};
  }

  async waitForTurn(userMessageId:string,timeoutMs=180_000):Promise<Record<string,unknown>>{
    const deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){
      const inspection=await this.inspectTurn(userMessageId);
      if(inspection.status==="completed")return inspection.assistant;
      if(inspection.status==="failed")throw new Error("OPENCODE_ASSISTANT_TURN_FAILED");
      if(inspection.status==="ambiguous")throw new Error("OPENCODE_TURN_ASSOCIATION_AMBIGUOUS");
      await new Promise(resolve=>setTimeout(resolve,750));
    }
    throw new Error("OPENCODE_TURN_OUTCOME_UNCERTAIN_TIMEOUT");
  }
}

function isRecord(value:unknown):value is Record<string,any>{return Boolean(value&&typeof value==="object");}
function messageCreated(message:Record<string,any>):number{return Number(message.time?.created??0);}
function boundedText(value:unknown,max:number):string{return String(value??"").replace(/\s+/g," ").slice(0,max);}
function messageSummary(message:Record<string,any>):string{
  const text=Array.isArray(message.content)?message.content.filter(isRecord).filter(part=>part.type==="text").map(part=>part.text).join(" "):"";
  const toolNames=Array.isArray(message.content)?message.content.filter(isRecord).filter(part=>part.type==="tool").map(part=>String(part.tool??part.name??"tool")):[];
  return boundedText([message.type??"message",toolNames.length?`tools: ${toolNames.join(", ")}`:"",text].filter(Boolean).join(" — "),1000);
}

function unwrapData<T>(body:unknown):T{
  if(body&&typeof body==="object"&&"data" in body)return (body as {data:T}).data;
  return body as T;
}

function officialApiRequest(baseUrl:string):NonNullable<OpenCodeSessionAdapterOptions["request"]>{
  return async(method,path,directory,data)=>{
    const service=await execFileAsync("opencode",["service","status"],{encoding:"utf8",timeout:10_000});
    if(service.stdout.trim()!==baseUrl)throw new Error("OPENCODE_SERVICE_ADDRESS_MISMATCH");
    // Use the official CLI's configured background-service connection so its
    // local authentication is preserved; --server would require re-supplying
    // OPENCODE_PASSWORD and risks widening credential handling in DevSpace.
    const args=["api",method,path,"--header",`x-opencode-directory: ${directory}`];
    if(data!==undefined)args.push("--data",JSON.stringify(data));
    let stdout="";
    try{
      const result=await execFileAsync("opencode",args,{encoding:"utf8",timeout:120_000,maxBuffer:8*1024*1024});
      stdout=result.stdout;
    }catch(error){
      const e=error as Error&{stdout?:string;stderr?:string;code?:number|string};
      const responseText=e.stdout?.trim()||e.stderr?.trim()||e.message;
      throw new Error(`OPENCODE_API_CLI_FAILED:${String(e.code??"unknown")}:${responseText}`);
    }
    let body:unknown;
    try{body=JSON.parse(stdout);}catch{throw new Error("OPENCODE_API_RESPONSE_NOT_JSON");}
    return{status:200,body};
  };
}
