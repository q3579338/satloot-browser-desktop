'use strict';
const crypto=require('node:crypto');
const {failure}=require('./agent-state.cjs');
function closeEligibility(probe,{created=false,duplicate=false,explicit=false}={}){
 if(!probe||probe.failure)return {code:'CLOSE_STATE_UNAVAILABLE',reason:'页面状态暂不可核实'};
 if(probe.controls||probe.beforeUnload||probe.opener||probe.media)return {code:'PAGE_IN_USE',reason:'页面有输入、媒体、离开确认或未结束的窗口关联'};
 let u;try{u=new URL(probe.url);}catch{return {code:'UNSUPPORTED_TAB',reason:'标签地址不可核实'};}
 if(u.protocol==='chrome-extension:')return {code:'WALLET_OR_EXTENSION',reason:'保留钱包及扩展页面'};
 if(created&&probe.blank&&u.href==='about:blank')return {eligible:true,kind:'blank'};
 if(!['http:','https:'].includes(u.protocol)||u.search||u.hash||u.username||u.password||/auth|login|signin|sign-in|callback|connect|wallet|session|logout/i.test(u.host+u.pathname))return {code:'AUTH_OR_SPECIAL_TAB',reason:'保留登录、回调及特殊页面'};
 if(created&&probe.blank)return {eligible:true,kind:'blank'};
 if(probe.bareError)return {eligible:true,kind:'completed-error'};
 if(!created)return {code:'USER_OR_EXISTING_TAB',reason:'原有页面没有本任务创建记录，保留'};
 if(duplicate)return {eligible:true,kind:'duplicate'};
 if(explicit)return {eligible:true,kind:'completed-intermediate'};
 return {code:'USEFUL_TAB',reason:'保留有内容且未明确完成的页面'};
}
function createTabCleanup({context,view,state,getActive,probe,beforeWrite,walletPending=async()=>false}){
 const digest=p=>crypto.createHash('sha256').update(p.url+'\n'+p.title+'\n'+p.text).digest('hex');
 async function close({task,page,owner,observation,explicit=false,assertActive=()=>{}}){
  state.requireOwner(task,owner);assertActive();const pageId=view.id(page);
  if(!(task.pageIds||[]).includes(pageId))throw failure('TAB_NOT_BOUND','标签不属于当前任务');
  if(state.data.tasks.some(t=>t.id!==task.id&&state.alive(t)&&(t.pageIds||[]).includes(pageId)))throw failure('TAB_BUSY','另一个任务仍在使用此标签');
  if(pageId===task.entryPageId||page===getActive())return {closed:false,pageId,code:'PRIMARY_TAB',reason:'保留主要页面或当前操作页面'};
  if(view.dialog?.(page)||page.__satlootDialog||state.data.transfers?.some(t=>t.pageId===pageId&&!['completed','failed','cancelled'].includes(t.status)))return {closed:false,pageId,code:'TAB_BUSY',reason:'标签仍有弹窗或文件传输'};
  for(const other of context.pages())if(other!==page&&!other.isClosed()&&typeof other.opener==='function'&&await other.opener()===page)return {closed:false,pageId,code:'OPENER_IN_USE',reason:'子窗口仍在使用此页面，保留回调关系'};
  if(await walletPending(task))return {closed:false,pageId,code:'WALLET_PENDING',reason:'钱包仍有待处理或未能核实的请求，暂缓关闭标签'};
  const first=await probe(page);let duplicate=false;
  const created=(task.createdPageIds||[]).includes(pageId);
  // Playwright may emulate page visibility for background targets. The current
  // native registry page and the shared human-input guard above/below decide
  // whether a tab is in use; visibilityState is not an ownership signal.
  if(created&&!first.controls&&!first.opener&&!first.beforeUnload){
   for(const other of context.pages())if(other!==page&&!other.isClosed()&&other.url()===page.url()){
    const otherProbe=await probe(other);if(!otherProbe.controls&&!otherProbe.beforeUnload&&!otherProbe.opener&&digest(first)===digest(otherProbe)){duplicate=true;break;}
   }
  }
  const eligibility=closeEligibility(first,{created,duplicate,explicit});
  if(!eligibility.eligible)return {closed:false,pageId,...eligibility};
  if(observation&&(first.documentId!==observation.documentId||first.revision!==observation.revision))throw failure('STALE_OBSERVATION','页面已变化，请重读后再关闭');
  await beforeWrite(page);assertActive();state.requireOwner(task,owner);
  if(await walletPending(task))return {closed:false,pageId,code:'WALLET_PENDING',reason:'关闭前出现钱包待处理请求，保留标签'};
  const current=await probe(page);if(digest(current)!==digest(first)||JSON.stringify({...current,text:null})!==JSON.stringify({...first,text:null}))throw failure('STALE_OBSERVATION','关闭前页面已变化，未关闭');
  // Respect native beforeunload. A dialog or an unconfirmed close is never
  // reported as closed and is never automatically accepted or retried.
  await page.close({runBeforeUnload:true});
  if(!page.isClosed())await Promise.race([new Promise(resolve=>page.once('close',resolve)),new Promise(resolve=>setTimeout(resolve,200))]);
  if(!page.isClosed())return {closed:false,pageId,code:'CLOSE_NOT_CONFIRMED',reason:'页面关闭尚未确认，可能需要处理离开提示；不会重复关闭'};
  state.unbindPage(task,owner,pageId);return {closed:true,pageId,kind:eligibility.kind};
 }
 return {close,cleanup:async(task,owner,assertActive)=>{
  const results=[];for(const id of (task.createdPageIds||[]).slice(0,20)){const page=view.getPage(id);if(!page)continue;try{results.push(await close({task,page,owner,assertActive}));}catch(e){results.push({closed:false,pageId:id,code:e.code||'CLOSE_FAILED',reason:e.message});break;}}
  return {closed:results.filter(r=>r.closed).length,results};
 }};
}
module.exports={createTabCleanup,closeEligibility};
