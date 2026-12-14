'use strict';
// Local manager only: pause page writers, expose the existing native window,
// then hide it before admitting AI again. No desktop switch or browser restart.
function createWindowTakeover({native,pause,resume,pages=()=>[],invalidate=()=>{},select=async()=>{},changed=()=>{}}){
 let phase='idle',since=null,lastError=null,recovery=null,baseline=[],closed=false,queue=Promise.resolve();
 const state=()=>({active:phase==='active',phase,since,kind:'native-window',lastError,recovery});
 const publish=()=>changed(state());
 const serial=fn=>{const work=queue.then(fn);queue=work.catch(()=>{});return work;};
 const hide=async()=>{const result=await native.hide();if(result?.visible!==false||result.recoveryRequired)throw Error('原生窗口隐藏状态未确认，AI 保持暂停');};
 async function finish(){
  phase='recovering';publish();
  await hide();
  const actual=pages();
  recovery={at:new Date().toISOString(),needsRead:true,replayed:false,closedPages:baseline.filter(old=>!actual.some(p=>p.id===old.id)).map(p=>p.id),changedPages:actual.filter(p=>baseline.some(old=>old.id===p.id&&old.url!==p.url)).map(p=>p.id)};
  await invalidate();await resume(recovery);phase='idle';since=null;lastError=null;publish();return {ok:true,...state(),needsRead:true,pagesPreserved:true};
 }
 function begin(input={}){return serial(async()=>{
  if(closed)throw Error('环境已关闭，请重新打开');
  if(phase==='active')return {ok:true,...state(),pagesPreserved:true};
  if(phase!=='idle')throw Error('请先点击“交给 AI 继续”恢复连接，再接手操作');
  if(!native)throw Error('当前旧实例需要正常重开一次，才能使用窗口接手');
  phase='pausing';lastError=null;publish();
  let drained=false;
  try{
   await pause();drained=true;
   baseline=pages().map(({id,url})=>({id,url}));
   await hide();
   const status=await native.ready({requireWindow:true});
   if(!status.guardReady||!status.browserWindowReady)throw Error('浏览器原生窗口尚未准备好');
   if(Number.isFinite(input.requestDeadlineAt)&&Date.now()>=input.requestDeadlineAt)throw Error('接手请求已超时，请重新点击');
   if(input.pageId)await select(input.pageId);
   if(Number.isFinite(input.requestDeadlineAt)&&Date.now()>=input.requestDeadlineAt)throw Error('接手请求已超时，请重新点击');
   phase='active';since=new Date().toISOString();recovery=null;publish();
   // The authenticated renderer supplies bounded layout after this state.
   // Merely beginning takeover never activates or exposes any window.
   return {ok:true,...state(),pagesPreserved:true};
  }catch(error){
   if(drained){try{await finish();}catch{phase='uncertain';lastError='显示状态需要核对，AI 保持暂停。请点击“交给 AI 继续”重新连接。';publish();}}
   else{phase='uncertain';lastError='暂停状态尚未核实，未显示浏览器。请重试恢复连接。';publish();}
   throw error;
  }
 });}
 function end(){return serial(async()=>{if(phase==='idle')return {ok:true,...state()};try{return await finish();}catch(error){phase='uncertain';lastError=error.message;publish();throw error;}});}
 return {begin,end,state,paused:()=>phase!=='idle',close:()=>serial(async()=>{closed=true;if(native)await hide();phase='closed';})};
}
module.exports={createWindowTakeover};
