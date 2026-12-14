const crypto=require('node:crypto');
const {createViewStream}=require('./view-stream.cjs');
const {createExtensionPanel}=require('./extension-panel.cjs');
const {readPointer}=require('./view-pointer.cjs');
const {extensionPage,walletNotification,isBackgroundExtensionUrl,environmentPages}=require('./extension-pages.cjs');
// The manager receives pixels and metadata only. All input goes through the
// selected page's private Chromium pipe; there is no desktop input API here.
function createInternalView({context,getActive,setActive,navigate,newtab,profile,isAutomating,canFollowPage=()=>true,onMessage}){
 const ids=new WeakMap(),pages=new Map(),epochs=new WeakMap(),bound=new WeakSet(),dialogs=new Map(),returnPages=new WeakMap();let enabled=false,privateMode=false,resumeView=false,queue=Promise.resolve(),pending=0;
 const pageId=p=>{if(!ids.has(p)){const id=p.__satlootPageId||crypto.randomUUID();p.__satlootPageId=id;ids.set(p,id);pages.set(id,p);}return ids.get(p);};
 const epoch=p=>{if(!epochs.has(p))epochs.set(p,crypto.randomUUID());return epochs.get(p);};
 function state(){const p=getActive();return {activePageId:p&&!p.isClosed()?pageId(p):null,pages:environmentPages(context,profile).filter(p=>!p.isClosed()).map(p=>({id:pageId(p),epoch:epoch(p),url:p.url().startsWith('file:')?'satloot://newtab':p.url(),title:p.__satlootTitle||'新标签页',surface:panel.owns(p)?'extension':'page'})),extensionPanel:{...panel.state(),dialog:panel.page()?dialogs.get(pageId(panel.page()))||null:null},dialog:p?dialogs.get(pageId(p))||null:null,embedded:true,runtime:{mode:require('./browser-mode.cjs').browserMode(profile.browserMode),headless:profile.browserMode==='standard',isolatedDesktop:profile.browserMode!=='standard'}};}
 function notify(){onMessage({type:'view-state',state:state()});}
 function changed(p){epochs.set(p,crypto.randomUUID());panel.changed(p);if(getActive()===p&&enabled)start().catch(()=>{});notify();}
 function bind(p){if(bound.has(p))return;bound.add(p);pageId(p);epoch(p);
  p.on('framenavigated',f=>{if(f===p.mainFrame()){changed(p);}});
  const updateTitle=()=>p.title().then(t=>{if(!p.isClosed()){p.__satlootTitle=t.slice(0,140);notify();}}).catch(()=>{});
  p.on('domcontentloaded',updateTitle);updateTitle();
  p.on('close',()=>{panel.closed(p);pages.delete(pageId(p));dialogs.delete(pageId(p));if(getActive()===p){const previous=returnPages.get(p),next=previous&&!previous.isClosed()?previous:environmentPages(context,profile).find(q=>q!==p&&!q.isClosed()&&!panel.owns(q));if(next){setActive(next);if(enabled)start().catch(()=>{});}else{stop().catch(()=>{});}}notify();});
  p.on('dialog',d=>{dialogs.set(pageId(p),{id:crypto.randomUUID(),pageId:pageId(p),type:d.type(),message:d.message().slice(0,3000),defaultValue:''});p.__satlootDialog=d;notify();});
 }
 const stream=createViewStream({context,getActive,enabled:()=>enabled&&!privateMode,epoch,pageId,profile,onFrame:frame=>onMessage({...frame,surface:'page'})});
 const start=()=>stream.start(),stop=()=>stream.stop();
 const panel=createExtensionPanel({context,profile,pageId,epoch,invalidate:p=>epochs.set(p,crypto.randomUUID()),bind,getMainPage:getActive,enabled:()=>enabled&&!privateMode,canInteract:canFollowPage,notify,onMessage});
 environmentPages(context,profile).forEach(p=>{bind(p);panel.observe(p);});
 function validTarget(input,{image=false}={}){const p=input.surface==='extension'?panel.page():getActive();if(!p||p.isClosed()||input.surface==='extension'&&!panel.matches(p)||pageId(p)!==input.pageId)throw Error('标签页已经切换，请等新画面再操作');if(image&&(!enabled||!(input.surface==='extension'?panel:stream).acceptsFrame(input)||input.epoch!==epoch(p)||Date.now()-Number(input.frameAt)>10000||Number(input.frameAt)>Date.now()+1000))throw Error('画面已经更新，请等新画面再操作');return p;}
 async function command(action,input={}){
  if(action==='state')return state();
  if(action==='paint')return input.surface==='extension'?panel.command('paint'):stream.paint();
  if(action==='wallet'){await panel.command('open',input);return state();}
  if(action==='wallet.hide'){await panel.command('hide');return state();}
  if(action==='subscribe'){if(privateMode){if(input.enabled===false)resumeView=false;throw Error('正在本机加密导出钱包，网页画面已暂停');}enabled=input.enabled===true;if(enabled){const p=getActive();if(p&&!p.viewportSize())await p.setViewportSize({width:profile.width,height:profile.height});await start();await panel.start();}else{await stop();await panel.stop();}return state();}
  if(action==='viewport'){const p=validTarget(input);const width=Math.round(Number(input.width)),height=Math.round(Number(input.height));if(width<280||width>2400||height<200||height>1600)throw Error('浏览区域尺寸不正确');const current=p.viewportSize();if(!current||current.width!==width||current.height!==height){await p.setViewportSize({width,height});changed(p);}return {ok:true};}
  if(action==='dialog'){const p=pages.get(input.pageId);if(input.surface==='extension'&&!canFollowPage())throw Error('AI 正在使用此环境，钱包的手动操作已暂停');const dialog=p&&dialogs.get(pageId(p));if(!p||p.isClosed()||!dialog||dialog.id!==input.dialogId||dialog.pageId!==input.pageId||!p.__satlootDialog)throw Error('网页弹窗已结束');const d=p.__satlootDialog;dialogs.delete(pageId(p));p.__satlootDialog=null;if(input.accept===true)await d.accept(String(input.text||'').slice(0,2000));else await d.dismiss();notify();return {ok:true};}
  if(!['select','new','link'].includes(action)&&isAutomating(getActive()))throw Error('任务正在使用当前标签，请先释放该任务');
  if(action==='select'){const p=pages.get(input.pageId);if(!p||p.isClosed())throw Error('标签页已关闭');const ext=extensionPage(p.url(),profile);if(ext){await panel.command('open',{extensionId:ext.extension.id});return state();}setActive(p);epochs.set(p,crypto.randomUUID());if(enabled)await start();notify();return state();}
  if(action==='new'){const p=await context.newPage();setActive(p);bind(p);await p.goto(newtab,{waitUntil:'domcontentloaded'});if(enabled)await start();notify();return state();}
  if(action==='link'){const url=String(input.url||''),ext=extensionPage(url,profile);if(ext){await panel.command('open',{extensionId:ext.extension.id});return state();}const existing=environmentPages(context,profile).find(p=>p.url()===url);if(existing)setActive(existing);else{const p=await context.newPage();setActive(p);bind(p);await navigate(url);}if(enabled)await start();notify();return state();}
  const p=validTarget(input);
  if(action==='navigate'){await navigate(String(input.url||'').slice(0,8000));notify();return state();}
  if(action==='reload'){await p.reload({waitUntil:'domcontentloaded'});return state();}
  if(action==='back'){await p.goBack({waitUntil:'domcontentloaded'});return state();}
  if(action==='forward'){await p.goForward({waitUntil:'domcontentloaded'});return state();}
  if(action==='close'){if(environmentPages(context,profile).filter(q=>!panel.owns(q)).length===1){await p.goto(newtab,{waitUntil:'domcontentloaded'});changed(p);}else await p.close();return state();}
  throw Error('不支持的页内操作');
 }
 async function applyInput(input){const p=validTarget(input,{image:true});if(isAutomating(p)||extensionPage(p.url(),profile)&&!canFollowPage())throw Error('任务正在使用当前环境，钱包和该标签的手动输入已暂停');if(dialogs.has(pageId(p)))throw Error('请先处理当前网页弹窗');const kind=input.kind,size=p.viewportSize()||{width:profile.width,height:profile.height};const x=Number(input.x),y=Number(input.y);if(['move','down','up','wheel'].includes(kind)&&(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=size.width||y>=size.height))throw Error('操作坐标不在当前网页内');
  const button=['left','middle','right'].includes(input.button)?input.button:'left';
  if(kind==='move')await p.mouse.move(x,y);
  else if(kind==='down'){await p.mouse.move(x,y);await p.mouse.down({button,clickCount:input.clickCount===2?2:1});}
  else if(kind==='up'){await p.mouse.move(x,y);await p.mouse.up({button,clickCount:input.clickCount===2?2:1});}
  else if(kind==='wheel'){await p.mouse.move(x,y);const dx=Math.max(-2000,Math.min(2000,Number(input.deltaX)||0)),dy=Math.max(-2000,Math.min(2000,Number(input.deltaY)||0));await p.mouse.wheel(dx,dy);}
  else if(kind==='text'){if(typeof input.text!=='string'||input.text.length>100000)throw Error('输入内容过长');await p.keyboard.insertText(input.text);}
  else if(kind==='key'){const keys=new Set(['Enter','Tab','Backspace','Delete','Escape','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown']);let key=String(input.key);if(!keys.has(key)&&!/^[a-zA-Z]$/.test(key))throw Error('不支持的页内按键');const mods=(input.modifiers||[]).filter(m=>['Control','Shift','Alt','Meta'].includes(m));if(!Array.isArray(input.modifiers)||mods.length!==input.modifiers.length||mods.length>4)throw Error('按键修饰不正确');await p.keyboard.press([...mods,key].join('+'));}
  else throw Error('不支持的页内输入');return {ok:true,...(kind==='move'?{pointer:await readPointer(p,x,y)}:{})};
 }
 function input(value){if(pending>=80)return Promise.reject(Error('操作过快，请稍候'));pending++;const task=queue.then(()=>applyInput(value));queue=task.catch(()=>{}).finally(()=>pending--);return task;}
 function pageAdded(p,{opener=null}={}){if(isBackgroundExtensionUrl(p.url(),profile))return;bind(p);if(opener&&!walletNotification(p.url(),profile)&&canFollowPage()&&!p.isClosed()){const previous=getActive();if(previous&&previous!==p)returnPages.set(p,previous);setActive(p);}panel.observe(p);if(enabled&&getActive()===p)start().catch(()=>{});notify();}
 async function privacy(value){if(value){resumeView=enabled;privateMode=true;enabled=false;await stop();await panel.stop();onMessage({type:'view-privacy',private:true});}else{privateMode=false;onMessage({type:'view-privacy',private:false});enabled=resumeView;resumeView=false;if(enabled){await start();await panel.start();}}}
 function activeChanged(p){epochs.set(p,crypto.randomUUID());if(enabled)start().catch(()=>{});notify();}
 return {command,input,state,pageAdded,close:async()=>{await stop();await panel.stop();},id:pageId,epoch,getPage:id=>{const p=pages.get(id);return p&&!isBackgroundExtensionUrl(p.url(),profile)?p:undefined;},dialog:p=>dialogs.get(pageId(p)),invalidate:p=>epochs.set(p,crypto.randomUUID()),privacy,activeChanged};
}
module.exports={createInternalView};
