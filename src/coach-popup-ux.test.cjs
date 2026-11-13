"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const vm=require("node:vm");
const root=join(__dirname,"../coach-browser-extension");
const html=readFileSync(join(root,"popup.html"),"utf8");
const source=readFileSync(join(root,"autosend-popup.js"),"utf8");
const worker=readFileSync(join(root,"auto-worker.js"),"utf8");
const url="https://chatgpt.com/c/12345678-abcd-1234-abcd-123456789abc";
const realRoute={workspaceId:"wsp-current",url,enabled:true,tabReady:true,grantVerified:true};
function mock(){
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 const elements=new Map(ids.map(id=>[id,{id,dataset:{},textContent:"",disabled:false,hidden:false,value:"",
   children:[],replaceChildren(){this.children=[];},append(child){this.children.push(child);},
   handlers:{},addEventListener(name,fn){this.handlers[name]=fn;}}]));
 const emitted=[];
 let routes=[],multiRoutes=[],pendingRouteBinding=[],scope={ok:true,workspaceIds:["wsp-current"]},chat=url;
 let confirmResult=true,statusError=false;
 const document={getElementById(id){return elements.get(id)||null;},
  createElement(tag){return{tag,textContent:"",children:[],handlers:{},append(c){this.children.push(c);},addEventListener(n,fn){this.handlers[n]=fn;}}}};
 const chrome={tabs:{async query(){return[{id:7,url:chat}]}},
   runtime:{getManifest(){return{version:"0.3.16"};},async sendMessage(payload){emitted.push(payload);
      if(payload.type==="COACH_AUTO_STATUS"){
        if(statusError)throw new Error("offline");
        return{ok:true,state:{version:"0.3.16",routes,multiRoutes,pendingRouteBinding,pendingBinding:[],recent:[],summary:{pending:0},url:routes.length?url:""}};
      }
      if(payload.type==="COACH_AUTO_NOTIFICATION_SCOPE")return scope;
     return{ok:true,message:"已发送绑定请求"};}}};
 const context=vm.createContext({document,chrome,URL,console,window:{confirm:()=>confirmResult}});
 vm.runInContext(source.replace(/void autoStatus\(\);\s*$/,""),context);
 function run(state,chat=url){context.__s=state;context.__url=chat;vm.runInContext("autoConnectionUI(__s,__url)",context);}
 return {elements,emitted,run,context,updateRoutes:r=>{routes=r;},
   configure:options=>{
     if(options.multiRoutes)multiRoutes=options.multiRoutes;
     if(options.pendingRouteBinding)pendingRouteBinding=options.pendingRouteBinding;
     if(options.scope)scope=options.scope;
     if("chat" in options)chat=options.chat;
     if("confirm" in options)confirmResult=options.confirm;
     if("statusError" in options)statusError=options.statusError;
   },
   refresh:()=>vm.runInContext("autoStatus()",context),
   action:async id=>elements.get(id).handlers.click(),
   click:async()=>elements.get("auto-one-click").handlers.click()};
}
test("only one prominent connection button and legacy/manual controls are disclosed",()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length,"all UI IDs must be unique");
 for(const id of ["auto-one-click","auto-connection-state","auto-current-chat-note","auto-feedback",
      "auto-dsh-one-click","auto-bind","auto-enable","auto-pause","auto-unbind","pair-native",
      "auto-cancel-pending","auto-status","auto-routes","auto-target","auto-diagnostic","auto-count",
      "auto-list","auto-workspace","open-panel","tasks","refresh","copy","feedback","status","extension-id"])
   assert.ok(ids.includes(id),id+" missing");
 const disclosure=html.indexOf("<details>"),main=html.indexOf('id="auto-codex-workspace-bind"'),legacy=html.indexOf('id="auto-dsh-one-click"');
 assert.ok(disclosure>main && legacy>disclosure,"legacy UI must not sit beside primary CTA");
 assert.ok(html.indexOf('id="auto-one-click"')>disclosure,"DSH connection is a separate workflow");
 assert.equal((html.match(/class="primary"/g)||[]).length,1);
 assert.match(html,/连接当前对话/);
 assert.doesNotMatch(html.slice(0,disclosure),/一键绑定并启用 DSH/);
 assert.ok(html.includes('<script src="autosend-popup.js"></script>'));
});
test("connection shows correct status for unbound, pending, claimed, paused and legacy",()=>{
 const m=mock(),get=id=>m.elements.get(id);
 m.run({routes:[],pendingBinding:[]},null);
 assert.equal(get("auto-one-click").disabled,true);
 m.run({routes:[],pendingBinding:[]});
 assert.equal(get("auto-one-click").textContent,"连接当前对话");
 assert.equal(get("auto-one-click").disabled,false);
 m.run({routes:[],pendingBinding:[{url,submitted:true}]});
 assert.equal(get("auto-one-click").disabled,true);
 assert.equal(get("auto-cancel-pending").hidden,false);
 assert.match(get("auto-current-chat-note").textContent,/已提交/);
 m.run({routes:[],pendingBinding:[{url}]});
 assert.equal(get("auto-one-click").textContent,"发送状态待核实");
 assert.match(get("auto-current-chat-note").textContent,/无法确认/);
 m.run({routes:[realRoute],pendingBinding:[]});
 assert.equal(get("auto-one-click").disabled,true);
 assert.equal(get("auto-one-click").textContent,"当前对话已连接");
 assert.equal(get("auto-connection-dot").dataset.state,"connected");
 m.run({routes:[{...realRoute,enabled:false}],pendingBinding:[]});
 assert.equal(get("auto-one-click").dataset.action,"resume");
 assert.equal(get("auto-one-click").disabled,false);
 m.run({routes:[{...realRoute,grantVerified:false}],pendingBinding:[]});
 assert.equal(get("auto-one-click").textContent,"更新当前对话连接");
 assert.equal(get("auto-one-click").dataset.action,"connect");
});
test("popup button sends approved one-click request or resumes matching route, never guesses scope",async()=>{
 const m=mock();m.updateRoutes([]);m.run({routes:[],pendingBinding:[]});
 await m.click();assert.ok(m.emitted.some(x=>x.type==="COACH_AUTO_ONE_CLICK"));
 const p=mock();p.updateRoutes([{...realRoute,enabled:false}]);p.run({routes:[{...realRoute,enabled:false}],pendingBinding:[]});
 await p.click();assert.ok(p.emitted.some(x=>x.type==="COACH_AUTO_ENABLE"&&x.workspaceId==="wsp-current"));
 assert.equal(p.emitted.some(x=>x.type==="COACH_AUTO_ONE_CLICK"),false);
});
test("worker supports one-click reauthorization of a single legacy route without silent bypass",()=>{
 assert.match(worker,/grantVerified:typeof route\?\.nonce/);
 assert.match(worker,/const currentRoutes=Object\.entries\(existing\)/);
 assert.match(worker,/currentRoutes\.length>1/);
 assert.match(worker,/COACH_AUTO_ONE_CLICK/);
 assert.match(worker,/COACH_AUTO_DSH_ONE_CLICK/);
});
test("status refresh is read-only, scope errors are distinct and retry recovers the selector",async()=>{
 const m=mock(),get=id=>m.elements.get(id);
 m.configure({scope:{ok:false,error:"scope_denied"}});await m.refresh();
 assert.match(get("auto-scope-status").textContent,/scope_denied/);
 assert.equal(get("auto-codex-workspace-bind").disabled,true);
 assert.equal(get("auto-codex-workspace").disabled,true);
 m.configure({scope:{ok:true,workspaceIds:["wsp-current"]}});await m.refresh();
 assert.equal(get("auto-codex-workspace").disabled,false);
 assert.equal(get("auto-codex-workspace-bind").disabled,true,"never auto-select even a single workspace");
 get("auto-codex-workspace").value="wsp-current";await m.refresh();
 assert.equal(get("auto-codex-workspace-bind").disabled,false);
 assert.ok(m.emitted.every(x=>["COACH_AUTO_STATUS","COACH_AUTO_NOTIFICATION_SCOPE"].includes(x.type)));
});
test("existing or pending routes never re-enable local grant after scope loads",async()=>{
 for(const config of [{routes:[realRoute]},{multiRoutes:[{...realRoute,routeId:"rt-exact"}]},
   {pendingRouteBinding:[{url,routeId:"rt-pending"}]}]){
   const m=mock();if(config.routes)m.updateRoutes(config.routes);m.configure(config);
   m.elements.get("auto-codex-workspace").value="wsp-current";await m.refresh();
   assert.equal(m.elements.get("auto-codex-workspace-bind").disabled,true);
 }
});
test("management requires explicit selection and uses exact route identity, not legacy text input",async()=>{
 const m=mock(),get=id=>m.elements.get(id);
 m.updateRoutes([realRoute]);m.configure({multiRoutes:[{...realRoute,routeId:"rt-exact",dshSessionId:"session-A"}]});
 await m.refresh();
 assert.equal(get("auto-route-select").value,"");
 assert.equal(get("auto-unbind").disabled,true);
 await m.action("auto-pause");
 assert.equal(m.emitted.some(x=>x.type==="COACH_AUTO_PAUSE"),false);
 get("auto-workspace").value="unrelated-legacy-input";
 get("auto-route-select").value="route:rt-exact";
 get("auto-route-select").handlers.change();
 assert.equal(get("auto-pause").disabled,false);
 assert.equal(get("auto-restore-notification").disabled,true);
 await m.action("auto-pause");
 const exact=m.emitted.find(x=>x.type==="COACH_AUTO_PAUSE");
 assert.equal(exact.routeId,"rt-exact");assert.equal(exact.workspaceId,undefined);
 get("auto-route-select").value="workspace:wsp-current";
 await m.action("auto-unbind");
 assert.equal(m.emitted.find(x=>x.type==="COACH_AUTO_UNBIND").workspaceId,"wsp-current");
});
test("precise DSH connections and pending requests are visible, never offered legacy cancellation",()=>{
 const m=mock(),get=id=>m.elements.get(id);
 m.run({multiRoutes:[{...realRoute,routeId:"rt-exact",dshSessionId:"session-A"}]});
 assert.equal(get("auto-one-click").disabled,true);
 assert.match(get("auto-current-chat-note").textContent,/session-A/);
 m.run({pendingRouteBinding:[{url,routeId:"rt-pending"}]});
 assert.equal(get("auto-one-click").disabled,true);
 assert.equal(get("auto-cancel-pending").hidden,true);
});
test("delivery pump and revocation require confirmation; refresh does not pump",async()=>{
 const m=mock();m.configure({confirm:false});m.updateRoutes([realRoute]);await m.refresh();
 m.elements.get("auto-route-select").value="workspace:wsp-current";
 await m.action("auto-check");await m.action("auto-unbind");
 assert.equal(m.emitted.some(x=>["COACH_AUTO_PUMP","COACH_AUTO_UNBIND"].includes(x.type)),false);
 await m.action("auto-refresh");
 assert.equal(m.emitted.some(x=>x.type==="COACH_AUTO_PUMP"),false);
});
test("background failure disables stale route controls; non-chat tab cannot grant",async()=>{
 const m=mock(),get=id=>m.elements.get(id);m.updateRoutes([realRoute]);await m.refresh();
 get("auto-route-select").value="workspace:wsp-current";
 m.configure({statusError:true});await m.refresh();
 assert.equal(get("auto-unbind").disabled,true);
 await m.action("auto-pause");
 assert.equal(m.emitted.some(x=>x.type==="COACH_AUTO_PAUSE"),false);
 m.configure({statusError:false,chat:"https://example.com"});
 get("auto-codex-workspace").value="wsp-current";await m.refresh();
 assert.equal(get("auto-codex-workspace-bind").disabled,true);
});
test("local notification grant uses the explicit scope selection and never calls DSH binding",async()=>{
 const m=mock();m.elements.get("auto-codex-workspace").value="wsp-current";
 await m.refresh();await m.action("auto-codex-workspace-bind");
 const grants=m.emitted.filter(x=>x.type==="COACH_AUTO_CODEX_WORKSPACE_BIND");
 assert.equal(grants.length,1);assert.equal(grants[0].workspaceId,"wsp-current");
 assert.equal(m.emitted.some(x=>x.type==="COACH_AUTO_ONE_CLICK"),false);
});
test("exact paused connection resumes by routeId and only local grants offer tab restoration",async()=>{
 const m=mock();m.configure({multiRoutes:[{...realRoute,enabled:false,routeId:"rt-exact"}]});
 m.run({multiRoutes:[{...realRoute,enabled:false,routeId:"rt-exact"}]});
 await m.click();
 assert.equal(m.emitted.find(x=>x.type==="COACH_AUTO_ENABLE").routeId,"rt-exact");
 const p=mock(),get=id=>p.elements.get(id);
 p.updateRoutes([{...realRoute,grantSource:"paired_chrome_extension"}]);await p.refresh();
 get("auto-route-select").value="workspace:wsp-current";get("auto-route-select").handlers.change();
 assert.equal(get("auto-restore-notification").disabled,false);
 p.updateRoutes([realRoute]);await p.refresh();
 assert.equal(get("auto-restore-notification").disabled,true);
});
