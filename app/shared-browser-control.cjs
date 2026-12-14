'use strict';
// Only activity counters/times cross this boundary, never keys or field values.
// The native browser stays visible; human and AI share its existing process.
function createSharedBrowserControl({native,pause,resume,pages=()=>[],invalidate=()=>{},hold=async()=>false,resolveScope,changed=()=>{},interval=180,idleMs=4000,scopeTimeoutMs=250,clock=Date.now}){
 if(!native)return {state:()=>({shared:false,active:false,phase:'idle',scoped:false,pageIds:[],resumedPageIds:[]}),paused:()=>false,guard:async()=>{},observe:async()=>{},begin:async()=>{throw Error('旧浏览器实例请正常重开一次');},end:async(options={})=>({ok:true,resumedPageIds:normalizeScope(options)||[],needsRead:true,replayed:false,alreadyResumed:true}),close:async()=>{}};
 let phase='idle',since=null,lastError=null,recovery=null,baseline=[],sequence=0,lastActivity=0,manual=false,closed=false,polling=false,finishing=null;
 let session=0,activityVersion=0,globalScope=false,globalApplied=false,pauseFailure=null;
 const scopedPages=new Set(),appliedPages=new Set(),resumedPages=new Set(),scopeJobs=new Set(),pauseJobs=new Set();
 const scopeLimit=Number.isFinite(scopeTimeoutMs)?Math.max(1,Math.min(1000,scopeTimeoutMs)):250;
 const scopeOptions=()=>globalScope?undefined:{pageIds:[...scopedPages].filter(id=>!resumedPages.has(id))};
 const isScoped=()=>phase!=='idle'&&!globalScope&&scopeJobs.size===0&&scopedPages.size>0;
 const state=()=>({shared:true,kind:'shared-window',active:phase!=='idle',phase,since,lastError,recovery,automatic:!manual,scoped:isScoped(),pageIds:isScoped()?scopeOptions().pageIds:[],resumedPageIds:[...resumedPages]});
 const publish=()=>changed(state());
 const paused=pageId=>phase!=='idle'&&(!pageId||scopeJobs.size>0||!resumedPages.has(pageId)&&(globalScope||!scopedPages.size||scopedPages.has(pageId)));
 function settlePhase(){
  if(closed||phase==='idle'||phase==='recovering'||phase==='uncertain')return;
  const next=scopeJobs.size||pauseJobs.size?'pausing':'active';
  if(phase!==next){phase=next;publish();}
 }
 function applyPause({force=false}={}){
  const attemptedGlobal=globalScope;
  const options=scopeOptions();
  if(globalScope){if(globalApplied&&!force)return;globalApplied=true;appliedPages.clear();}
  else{
   if(!scopedPages.size||globalApplied)return;
   if(!force&&options.pageIds.every(id=>appliedPages.has(id)))return;
   for(const id of options.pageIds)appliedPages.add(id);
  }
  const ownSession=session;
  // pause() sets its task fence synchronously, then may wait for an existing
  // writer to drain. A guard must never await this drain from that same writer.
  let result;
  try{result=options?pause(options):pause();}
  catch(error){result=Promise.reject(error);}
  const job=Promise.resolve(result).then(()=>{
   if(!closed&&ownSession===session&&attemptedGlobal)pauseFailure=null;
  },error=>{
   if(closed||ownSession!==session)return;
   if(!attemptedGlobal&&globalApplied)return; // The wider attempt now owns recovery.
   pauseFailure=error;phase='uncertain';lastError=error.message;publish();
   if(!attemptedGlobal){globalScope=true;publish();applyPause();}
  }).finally(()=>{pauseJobs.delete(job);if(ownSession===session)settlePhase();});
  pauseJobs.add(job);settlePhase();
 }
 function normalizeScope(value){
  if(!value||!Array.isArray(value.pageIds)||!value.pageIds.length||value.pageIds.some(id=>typeof id!=='string'||!id))return null;
  return [...new Set(value.pageIds)];
 }
 function resolveActivity(status,{force=false}={}){
  const ownSession=session,ownVersion=activityVersion,ownSequence=sequence;
  let complete,timer;
  const job={promise:null,cancel:()=>complete(null)};
  // Until every observation is resolved, the controller's synchronous fence
  // covers the environment. A result spanning another activity counter cannot
  // prove which page had focus and must preserve the global fence.
  scopeJobs.add(job);publish();
  job.promise=new Promise(resolve=>{
   let done=false;
   complete=value=>{if(done)return;done=true;clearTimeout(timer);resolve(value);};
   timer=setTimeout(()=>complete(null),scopeLimit);
   Promise.resolve().then(()=>resolveScope(status)).then(complete,()=>complete(null));
  }).then(value=>{
   scopeJobs.delete(job);
   if(closed||ownSession!==session)return;
   const ids=ownVersion===activityVersion&&ownSequence===sequence?normalizeScope(value):null;
   if(!ids)globalScope=true;
   else if(!globalScope)for(const id of ids)scopedPages.add(id);
   applyPause({force});settlePhase();publish();
  });
 }
 function interrupt(status,{explicit=false}={}){
  const recovering=phase==='recovering',hadResumedPages=resumedPages.size>0;
  // A new native input invalidates every targeted exception synchronously.
  resumedPages.clear();
  lastActivity=clock();manual=manual||explicit;activityVersion++;
  if(status&&Number.isSafeInteger(status.activitySequence))sequence=status.activitySequence;
  if(phase==='idle'){
   session++;phase='pausing';since=new Date(clock()).toISOString();lastError=null;pauseFailure=null;
   baseline=pages().map(({id,url})=>({id,url}));globalScope=false;globalApplied=false;scopedPages.clear();appliedPages.clear();
  }else if(recovering)phase='pausing';
  if(explicit||!status||typeof resolveScope!=='function'){
   globalScope=true;publish();applyPause({force:recovering||hadResumedPages||!!pauseFailure});
  }else if(globalScope){publish();applyPause({force:recovering||hadResumedPages});}
  else resolveActivity(status,{force:recovering||hadResumedPages});
  settlePhase();
 }
 const freshStatus=async()=>{
  const status=await native.request('status');
  if(!status?.guardReady||status.sharedView!==true)throw Error('同窗操作保护尚未就绪');
  if(Number.isSafeInteger(status.activitySequence)&&status.activitySequence!==sequence)interrupt(status);
  return status;
 };
 async function settleWork(){
  while(scopeJobs.size||pauseJobs.size){
   await Promise.all([...scopeJobs].map(job=>job.promise).concat([...pauseJobs]));
  }
  if(pauseFailure)throw pauseFailure;
 }
 function remainPaused(){
  if(phase!=='uncertain')phase=scopeJobs.size||pauseJobs.size?'pausing':'active';
  publish();return {ok:true,...state(),deferred:true,resumedPageIds:[],needsRead:true,replayed:false};
 }
 function channelFailure(message,error){
  interrupt();phase='uncertain';lastError=message||error?.message||'操作检测未就绪，AI 保持暂停';publish();
 }
 function clearTakeover(){
  phase='idle';session++;manual=false;since=null;lastError=null;pauseFailure=null;
  globalScope=false;globalApplied=false;scopedPages.clear();appliedPages.clear();resumedPages.clear();
 }
 async function finish(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Object.assign(Error('恢复范围不正确'),{code:'INVALID_ARGUMENT'});
  const {automatic=false}=input,targeted=Object.hasOwn(input,'pageIds'),requested=targeted?normalizeScope(input):null;
  if(targeted&&!requested)throw Object.assign(Error('请提供要恢复的页面组'),{code:'INVALID_ARGUMENT'});
  if(closed)throw Object.assign(Error('浏览器已关闭'),{code:'BROWSER_UNAVAILABLE'});
  // Two conversations may request different groups concurrently. A later
  // request must run with its own scope, never inherit the first one's result.
  if(finishing){if(automatic)return finishing;await finishing;return finish(input);}
  const startedVersion=activityVersion;
  finishing=(async()=>{
   const current=await freshStatus();
   const expected=automatic?startedVersion:activityVersion;
   if(automatic&&(activityVersion!==expected||clock()-lastActivity<idleMs))return remainPaused();
   await settleWork();
   if(activityVersion!==expected)return remainPaused();
   if(automatic&&await hold(current))return remainPaused();
   if(activityVersion!==expected)return remainPaused();
   const selected=targeted?requested.filter(id=>paused(id)):null;
   if(phase==='idle'||targeted&&!selected.length){
    input.beforeResume?.();
    // Explicit manager handback may follow a browser restart. The controller
    // is idle but suspended tasks can still retain their persisted human fence.
    if(!automatic&&!targeted){await invalidate();await resume({needsRead:true,replayed:false});await freshStatus();if(activityVersion!==expected){applyPause({force:true});return remainPaused();}}
    return {ok:true,...state(),resumedPageIds:requested||[],needsRead:true,replayed:false,pagesPreserved:true,alreadyResumed:true};
   }
   const options=targeted?{pageIds:selected,...(input.taskId?{taskId:input.taskId}:{})}:scopeOptions(),affected=id=>!options||options.pageIds.includes(id);
   phase='recovering';publish();
   const actual=pages();
   recovery={at:new Date(clock()).toISOString(),needsRead:true,replayed:false,scoped:!!options,pageIds:options?.pageIds||[],
    closedPages:baseline.filter(p=>affected(p.id)&&!actual.some(n=>n.id===p.id)).map(p=>p.id),
    changedPages:actual.filter(p=>affected(p.id)&&baseline.some(n=>n.id===p.id&&n.url!==p.url)).map(p=>p.id)};
   if(options)await invalidate(options);else await invalidate();
   await freshStatus();if(activityVersion!==expected)return remainPaused();
   input.beforeResume?.();
   if(options)await resume(recovery,options);else await resume(recovery);
   // A user can move again while resume() is awaiting a native or task drain.
   // Recheck after that boundary and reapply the merged fence before returning.
   await freshStatus();
   if(activityVersion!==expected){applyPause({force:true});return remainPaused();}
   input.beforeResume?.();
   const resumedPageIds=requested||options?.pageIds||actual.map(page=>page.id);
   if(targeted){
    for(const id of selected)resumedPages.add(id);
    // A global pause still protects every other page, including future pages.
    // Finite scoped takeovers can end once their complete range was resumed.
    if(!globalScope&&scopeOptions().pageIds.length===0)clearTakeover();
    else phase='active';
   }else clearTakeover();
   publish();
   return {ok:true,...state(),resumedPageIds,needsRead:true,replayed:false,pagesPreserved:true};
  })().catch(error=>{if(!closed)channelFailure(error.message,error);throw error;}).finally(()=>{finishing=null;});
  return finishing;
 }
 async function observe(){
  if(closed||polling)return;polling=true;
  try{
   const status=await freshStatus();
   // Scope probes are bounded; observation may wait for them, never for a page
   // writer's pause drain unless it is actually time to finish the takeover.
   await Promise.all([...scopeJobs].map(job=>job.promise));
   if(phase==='active'&&!manual&&clock()-lastActivity>=idleMs)await finish({automatic:true});
   return status;
  }catch(error){if(!closed)channelFailure('操作检测暂时未响应，AI 已暂停；网页仍可操作。',error);}
  finally{polling=false;}
 }
 async function guard(pageId,options={}){
  if(closed)throw Object.assign(Error('浏览器已关闭'),{code:'BROWSER_UNAVAILABLE'});
  try{await freshStatus();}
  catch(error){channelFailure('操作检测未就绪，AI 保持暂停',error);throw Object.assign(Error(lastError,{cause:error}),{code:'HUMAN_CONTROL'});}
  // A not-yet-created independent page has no id. Only a fully resolved
  // scoped takeover can permit preparation; global/uncertain input stays fenced.
  // The caller must guard the real new page again before navigating or acting.
  const preparingIndependentPage=!pageId&&options?.newPage===true&&isScoped()&&phase==='active'&&!pauseFailure;
  if(paused(pageId)&&!preparingIndependentPage)throw Object.assign(Error('你正在操作此页面组，AI 已暂停；输入结束后会重新读取页面，也可点“继续 AI”'),{code:'HUMAN_CONTROL'});
 }
 const timer=setInterval(observe,interval);timer.unref?.();
 return {state,paused,observe,guard,
  begin:async()=>{await freshStatus();interrupt(null,{explicit:true});await settleWork();return {ok:true,...state(),pagesPreserved:true};},
  end:options=>finish(options),
  close:async()=>{closed=true;clearInterval(timer);for(const job of scopeJobs)job.cancel();await Promise.all([...pauseJobs]);}
 };
}
module.exports={createSharedBrowserControl};
