'use strict';
const crypto=require('node:crypto');
const {createNativeTransport}=require('./native-transport.cjs');
function createDesktopClient(label){
 const name='satloot-desktop-'+crypto.randomBytes(16).toString('hex'),token=crypto.randomBytes(32).toString('hex');
 const transport=createNativeTransport({name,token,responseTimeout:8000});
 return {env:{SATLOOT_DESKTOP_PIPE:name,SATLOOT_DESKTOP_TOKEN:token,SATLOOT_PROFILE_LABEL:String(label||'SATLOOT').slice(0,100)},request:(action,{deadlineAt=Infinity}={})=>transport.request(action,{expiresAt:Math.min(Date.now()+7000,deadlineAt)}),close:transport.close};
}
// This controller is reachable only through the local manager. The browser and
// AI task lease survive human entry. No key, pointer, password or frame input
// is forwarded; the human uses the original Chrome window on its own desktop.
function createNativeTakeover({desktop,pause,resume,pages=()=>[],invalidate=()=>{},select=async()=>{},changed=()=>{},interval=1000}){
 let phase='idle',since=null,lastError=null,recovery=null,baseline=[],poll=null,reading=false,finishing=null,queue=Promise.resolve(),closed=false;
 const state=()=>({active:phase==='active',phase,since,kind:'native-desktop',lastError,recovery});
 const publish=()=>changed(state());
 const serial=work=>{const result=queue.then(work);queue=result.catch(()=>{});return result;};
 const finish=()=>finishing||=(async()=>{
  clearInterval(poll);poll=null;phase='recovering';publish();
  const actual=pages();recovery={at:new Date().toISOString(),needsRead:true,replayed:false,closedPages:baseline.filter(old=>!actual.some(p=>p.id===old.id)).map(p=>p.id),changedPages:actual.filter(p=>baseline.some(old=>old.id===p.id&&old.url!==p.url)).map(p=>p.id)};
  invalidate();await resume(recovery);phase='idle';lastError=null;publish();return {ok:true,...state(),needsRead:true};
 })().finally(()=>{finishing=null;});
 async function observe(){if(closed||reading||!['active','uncertain'].includes(phase))return;reading=true;try{const current=await desktop.request('status');if(!current.active)await finish();else if(phase==='uncertain'){phase='active';lastError=null;publish();}}catch{phase='uncertain';lastError='原生接手通道暂时未响应；AI 继续暂停，返回后重新连接即可。';publish();}finally{reading=false;}}
 function watch(){clearInterval(poll);poll=setInterval(observe,interval);poll.unref?.();}
 function begin(input={}){return serial(async()=>{
  if(phase==='active')return {ok:true,...state()};
  if(closed||phase==='recovering')throw Error('环境正在恢复或已关闭，请稍后再接手');
  phase='pausing';lastError=null;publish();
  try{await pause();}catch(error){phase='uncertain';lastError='暂停结果尚未核实，未进入原生窗口；请重新连接后重试。';publish();throw error;}
  baseline=pages().map(({id,url})=>({id,url}));
  try{
   // Establish the authenticated host and return bar before exposing it. Status
   // and prepare are non-activating; only this user-triggered enter activates.
   const ready=await desktop.request('prepare');if(!ready.returnBarReady)throw Error('原生返回按钮未准备好，未进入隔离后台');
   if(input.pageId)await select(input.pageId);
   if(Number.isFinite(input.requestDeadlineAt)&&Date.now()+1500>=input.requestDeadlineAt)throw Error('本次接手准备已超时，未切换桌面，请重新点击');
   const result=await desktop.request('enter',{deadlineAt:input.requestDeadlineAt});if(!result.active)throw Error('未进入原生隔离后台');
   phase='active';since=result.since||new Date().toISOString();recovery=null;publish();watch();return {ok:true,...state(),pagesPreserved:true};
  }catch(error){
   // A response timeout does not prove entry failed. Query once, never resend
   // enter. A ready return bar always remains with an exposed desktop.
   try{const result=await desktop.request('status');if(result.active){phase='active';since=result.since;publish();watch();return {ok:true,...state()};}await finish();}catch{phase='uncertain';lastError='接手结果需要核对，AI 保持暂停；请用原生返回按钮返回。';publish();watch();}
   throw error;
  }
 });}
 function end(){return serial(async()=>{if(phase==='idle')return {ok:true,...state()};const result=await desktop.request('leave');if(result.active)throw Error('请先从隔离后台的原生返回按钮返回');return finish();});}
 return {begin,end,state,paused:()=>phase!=='idle',observe,close:async()=>{closed=true;clearInterval(poll);if(phase!=='idle')await desktop.request('leave').catch(()=>{});desktop.close();}};
}
module.exports={createDesktopClient,createNativeTakeover};
