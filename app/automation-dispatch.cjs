'use strict';
const crypto=require('node:crypto');
const {requestContextOf}=require('./request-context.cjs');
const {errorFromResult}=require('./error-protocol.cjs');

function automationStatus(record){
 if(!record)return null;if(record.recoveryStatus)return record.recoveryStatus;
 const recipe=record.automation,agent=record.agentStatus,tasks=agent?.tasks||[];
 if(recipe&&(['queued','active','running','waiting_confirmation','cancelling'].includes(recipe.status)||!tasks.length))return {...recipe,tasks,pendingApprovals:agent?.pendingApprovals||[]};
 return agent||recipe||null;
}

// Every recipe has its own completion slot. The child owns the environment's
// single task FIFO shared with interactive Codex tasks; IPC never overwrites a
// previous recipe's resolver or restarts the environment to run a second job.
function createAutomationDispatch({get,changed=()=>{}}){
 const jobs=new Map();
 const activeFor=profileId=>[...jobs.values()].filter(j=>j.profileId===profileId);
 function publish(profileId){
  const rec=get(profileId);if(!rec)return;
  const live=activeFor(profileId),first=live.find(j=>['active','running','waiting_confirmation'].includes(j.status.status))||live[0];
  if(first){rec.activeRecipeId=first.recipeId;rec.automation={...first.status,jobId:first.id};}
  else rec.activeRecipeId=null;
  changed();
 }
 function run(profileId,recipe,secrets,options={}){
  const rec=get(profileId),context=requestContextOf(options),jobId=crypto.randomUUID();
  if(!rec?.child.connected)return Promise.reject(Object.assign(Error('环境操作通道未连接'),{code:'RUNTIME_UNAVAILABLE'}));
  context?.throwIfCancelled('recipe-before-send');
  return new Promise((resolve,reject)=>{
   const job={id:jobId,profileId,record:rec,projectId:options.projectId||null,recipeId:recipe.id,sessionId:options.sessionId,owner:options.owner,clientJobId:options.clientJobId,status:{status:'queued',label:'流程已加入环境队列',index:0,total:recipe.steps.length},resolve,reject,unsubscribe:null};
   jobs.set(jobId,job);publish(profileId);
   job.unsubscribe=context?.onCancel(()=>cancel(profileId,jobId,{reason:context.snapshot().reason}));
   job.context=context;
   try{context?.markDispatched('recipe-send');rec.child.send({type:'automation',jobId,projectId:options.projectId,recipe,secrets,...context?.metadata()},error=>{if(error)finish(job,Object.assign(Error('流程通道已断开'),{code:'CHANNEL_DISCONNECTED'}));});}
   catch(error){finish(job,error);}
  });
 }
 function finish(job,error,result){
  if(!jobs.has(job.id))return;
  jobs.delete(job.id);job.unsubscribe?.();
  try{if(!error)job.context?.throwIfCancelled('recipe-complete');}catch(e){error=e;}
  if(get(job.profileId)===job.record)job.record.automation=error?{status:'error',text:error.message,jobId:job.id}:{status:'done',result,jobId:job.id};
  publish(job.profileId);error?job.reject(error):job.resolve(result);
 }
 function receive(profileId,message){
  const job=jobs.get(message.jobId);
  if(!job||job.profileId!==profileId||get(profileId)!==job.record)return false;
  if(message.type==='automation-progress'){job.status={...job.status,...message,status:message.status||'running'};publish(profileId);}
  if(message.type==='automation-result')finish(job,null,message.result);
  if(message.type==='automation-error')finish(job,errorFromResult({error:message.text,code:message.code,details:message.details}));
  return true;
 }
 function cancel(profileId,jobId,{reason='user'}={}){
  const pending=activeFor(profileId).filter(j=>!jobId||j.id===jobId||j.status.taskId===jobId);
  for(const job of pending){if(reason==='user')job.status={...job.status,status:'cancelling',label:'正在停止流程，等待当前操作结束'};if(job.record.child.connected)job.record.child.send({type:'cancel-automation',jobId:job.id,reason},()=>{});}
  publish(profileId);return {ok:true,cancelled:pending.length};
 }
 function exited(profileId,record){for(const job of activeFor(profileId))if(job.record===record)finish(job,Object.assign(Error('环境已关闭，流程已停止'),{code:'RUNTIME_CLOSED'}));}
 function cancelMatching(profileId,{recipeId,projectId,sessionId,owner,clientJobId}){
  if(!recipeId||!projectId)return {ok:true,cancelled:0};
  const matches=activeFor(profileId).filter(j=>j.recipeId===recipeId&&j.projectId===projectId&&j.sessionId===sessionId&&j.owner===owner&&(!sessionId||!!clientJobId)&&(!clientJobId||j.clientJobId===clientJobId));
  for(const job of matches)cancel(profileId,job.id);
  return {ok:true,cancelled:matches.length};
 }
 function detachSession(sessionId){for(const job of jobs.values())if(job.sessionId===sessionId)cancel(job.profileId,job.id,{reason:'owner-session-closed'});}
 return {run,receive,cancel,cancelMatching,detachSession,exited,has:profileId=>activeFor(profileId).length>0};
}
module.exports={createAutomationDispatch,automationStatus};
