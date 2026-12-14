'use strict';
const {bindingOf,sameBinding,probeExpression}=require('./quip-account-login.cjs');
function createQuipLoginWatcher({context,worldFor,evaluateDOM,getActive,isPaused,run,onNotice=()=>{}}){
 let entries=[],closed=false,attempts=new WeakMap();const bound=new Map(),installing=new WeakSet();
 async function consider(page){
  if(closed||page.isClosed()||page!==getActive()||isPaused()||!entries.length)return;
  let info;try{info=await evaluateDOM(probeExpression(false),page);}catch{return;}
  if(!info?.supported||!info.needsPassword)return;
  let binding;try{binding=bindingOf(info);}catch{return;}
  const entry=entries.find(e=>sameBinding(e.recipe.binding,binding));if(!entry)return;
  let seen=attempts.get(page);if(!seen){seen=new Set();attempts.set(page,seen);}const key=entry.recipe.id;
  if(seen.has(key)||isPaused())return;seen.add(key);
  try{await run(entry.recipe,{[entry.recipe.binding.secretName]:entry.value},{pageId:page.__satlootPageId});onNotice('当前 QUIP 账户已使用本机保存的自动填写流程。');}
  catch(error){if(error.code==='HUMAN_CONTROL')seen.delete(key);else onNotice('QUIP 自动填写未继续，请在本机查看当前页面；没有自动重复提交。');}
 }
 async function install(page){
  if(closed||page.isClosed()||installing.has(page)||!entries.length)return;
  let origin;try{origin=new URL(page.url()).origin;}catch{return;}
  if(!entries.some(e=>e.recipe.binding.origin===origin))return;
  installing.add(page);
  try{
   const {client,contextId}=await worldFor(page),name='__satlootQuipLoginSignal';
   const record=bound.get(page);if(!record||closed)return;
   if(record.client!==client){record.callback=event=>{if(event.name===name&&event.payload==='ready')consider(page).catch(()=>{});};client.on('Runtime.bindingCalled',record.callback);record.client=client;}
   await client.send('Runtime.addBinding',{name,executionContextId:contextId});
   await client.send('Runtime.evaluate',{contextId,returnByValue:true,expression:`(()=>{if(window.__satlootQuipLoginObserver)return;let pending=false;const pulse=()=>{if(pending)return;pending=true;setTimeout(()=>{pending=false;window.${name}('ready');},160);};window.__satlootQuipLoginObserver=new MutationObserver(pulse);window.__satlootQuipLoginObserver.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['type','disabled','hidden']});pulse();})()`});
   await consider(page);
  }catch{}finally{installing.delete(page);}
 }
 function bind(page){if(bound.has(page))return;const loaded=()=>install(page),navigated=frame=>{if(frame===page.mainFrame())attempts.delete(page);},close=()=>unbind(page);bound.set(page,{loaded,navigated,close,client:null,callback:null});page.on('domcontentloaded',loaded);page.on('framenavigated',navigated);page.on('close',close);install(page);}
 function unbind(page){const r=bound.get(page);if(!r)return;page.off('domcontentloaded',r.loaded);page.off('framenavigated',r.navigated);page.off('close',r.close);if(r.client&&r.callback)r.client.off('Runtime.bindingCalled',r.callback);bound.delete(page);}
 const added=page=>bind(page);context.on('page',added);context.pages().forEach(bind);
 return {configure(values){entries=(values||[]).filter(e=>{try{return e.recipe?.kind==='quip-account-unlock'&&e.recipe.enabled&&e.recipe.autoFill&&e.recipe.ownerApproved===true&&bindingOf(e.recipe.binding)&&typeof e.value==='string'&&e.value;}catch{return false;}});attempts=new WeakMap();context.pages().forEach(page=>{bind(page);install(page);});return {ok:true,count:entries.length};},retryReady(){for(const page of context.pages())consider(page).catch(()=>{});},close(){closed=true;entries=[];context.off('page',added);for(const page of [...bound.keys()])unbind(page);}};
}
module.exports={createQuipLoginWatcher};
