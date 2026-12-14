// Browser metadata for a real native Chrome window. No image stream, viewport
// emulation, synthetic pointer layer or wallet UI is created by this registry.
const crypto=require('node:crypto');
const {environmentPages,isBackgroundExtensionUrl,extensionPage}=require('./extension-pages.cjs');
const {safeUrl}=require('./agent-state.cjs');

function createNativePageRegistry({context,profile,getActive,setActive,onMessage=()=>{},setPrivacy=async()=>{},isAutomating=()=>false,presentation='native',runtimeInfo={}}){
 const ids=new WeakMap(),epochs=new WeakMap(),pages=new Map(),bound=new WeakSet(),dialogs=new Map(),listeners=new Map();
 let closed=false;
 const id=p=>{if(!ids.has(p)){const value=p.__satlootPageId||crypto.randomUUID();p.__satlootPageId=value;ids.set(p,value);pages.set(value,p);}return ids.get(p);};
 const epoch=p=>{if(!epochs.has(p))epochs.set(p,crypto.randomUUID());return epochs.get(p);};
 const getPage=value=>{const p=pages.get(value);return p&&!p.isClosed()&&!isBackgroundExtensionUrl(p.url(),profile)?p:undefined;};
 const state=()=>({presentation,activePageId:getActive()&&!getActive().isClosed()?id(getActive()):null,pages:environmentPages(context,profile).map(p=>({id:id(p),epoch:epoch(p),url:p.url().startsWith('file:')?'satloot://newtab':safeUrl(p.url()),title:p.__satlootTitle||'新标签页',surface:extensionPage(p.url(),profile)?'extension':'page'})),extensionPanel:null,embedded:presentation==='native',runtime:{headless:false,nativeWindow:presentation==='native',isolatedDesktop:presentation==='background',...runtimeInfo}});
 const notify=()=>{if(!closed)onMessage({type:'view-state',state:state()});};
 const invalidate=p=>{epochs.set(p,crypto.randomUUID());notify();};
 function pageAdded(p){
  if(closed||bound.has(p)||isBackgroundExtensionUrl(p.url(),profile))return;
  bound.add(p);id(p);epoch(p);
  const handlers=[];const listen=(event,handler)=>{p.on(event,handler);handlers.push([event,handler]);};
  let dialogSession=null,unbound=false;
  const unbind=()=>{unbound=true;for(const [event,handler] of handlers)p.off(event,handler);dialogSession?.detach().catch(()=>{});listeners.delete(p);};
  listeners.set(p,unbind);
  listen('framenavigated',f=>{if(f===p.mainFrame())invalidate(p);});
  const title=()=>p.title().then(value=>{p.__satlootTitle=String(value).slice(0,140);notify();}).catch(()=>{});
  listen('domcontentloaded',title);title();
  listen('close',()=>{pages.delete(id(p));dialogs.delete(id(p));unbind();if(getActive()===p)setActive(environmentPages(context,profile)[0]||null);notify();});
  listen('dialog',dialog=>{
   // Tracking a dialog does not approve or dismiss it. AI uses the existing
   // explicit dialog/authorization boundary; manual interaction stays native.
   p.__satlootDialog=dialog;
   dialogs.set(id(p),{id:crypto.randomUUID(),pageId:id(p),type:dialog.type(),message:dialog.message().slice(0,3000),defaultValue:''});notify();
  });
  // The owner may dismiss/accept the real Chrome dialog without an AI call.
  // Clear its lease blocker from Chrome's actual closed event, not a timer.
  if(context.newCDPSession)context.newCDPSession(p).then(async client=>{
   if(unbound||closed){await client.detach();return;}dialogSession=client;
   client.on('Page.javascriptDialogClosed',()=>{dialogs.delete(id(p));p.__satlootDialog=null;notify();});
   await client.send('Page.enable');
  }).catch(()=>{});
  notify();
 }
 async function command(action,input={}){
  if(action==='state'||action==='subscribe')return state();
  if(action==='paint'||action==='viewport'||action==='input')throw Object.assign(Error('原生 Chrome 使用自身界面；请通过页面工具操作，无需画面转发'),{code:'NATIVE_VIEW_ONLY'});
  if(action==='dialog'){
   const p=getPage(input.pageId),record=p&&dialogs.get(id(p));
   if(!p||!record||record.id!==input.dialogId||!p.__satlootDialog)throw Error('网页弹窗已结束，请重新读取页面');
   const dialog=p.__satlootDialog;
   if(input.accept===true)await dialog.accept(String(input.text||'').slice(0,2000));else await dialog.dismiss();
   dialogs.delete(id(p));p.__satlootDialog=null;notify();return {ok:true};
  }
  // The native Chrome address bar, tabs and extension buttons handle manual
  // actions. Keeping this boundary small avoids rebuilding a second browser UI.
  if(action==='link'){
   if(isAutomating())throw Error('此环境有任务正在使用，请先释放任务再打开新页面');
   const url=new URL(input.url);if(!['https:','http:'].includes(url.protocol))throw Error('只允许网页链接');
   const p=await context.newPage();pageAdded(p);setActive(p);notify();
   try{await p.goto(url.href,{waitUntil:'domcontentloaded'});}catch(e){
    // Keep the real tab available to the owner. A navigation timeout must not
    // become a frozen container or trigger a repeated reload cycle.
    notify();throw Error(e.name==='TimeoutError'?'网页加载超时，标签仍然保留。可以在 Chrome 地址栏重试，或检查当前线路。':'网页暂时无法打开，标签仍然保留，请检查网址或当前线路。');
   }
   notify();return state();
  }
  throw Error('请使用 Chrome 原生工具栏，或通过 Codex 页面工具操作');
 }
 environmentPages(context,profile).forEach(pageAdded);
 return {id,epoch,getPage,state,pageAdded,command,dialog:p=>dialogs.get(id(p)),invalidate,
  activeChanged:p=>{setActive(p);invalidate(p);},
  privacy:async value=>{await setPrivacy(value);onMessage({type:'view-privacy',private:!!value});},
  input:async()=>{throw Error('原生界面不接收画面坐标转发');},
  close:async()=>{closed=true;for(const unbind of [...listeners.values()])unbind();dialogs.clear();pages.clear();}};
}
module.exports={createNativePageRegistry};
