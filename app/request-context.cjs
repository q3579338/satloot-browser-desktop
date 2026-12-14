'use strict';
const crypto=require('node:crypto');
const contexts=new WeakSet();
const DEFAULT_TIMEOUT_MS=65000,MAX_TIMEOUT_MS=200000;

// This is a local capability, never accepted from job JSON or serialized over
// IPC. Only metadata() crosses a process boundary; each process owns cancellation.
function createRequestContext({requestId,deadlineAt,timeout=DEFAULT_TIMEOUT_MS,signal}={}) {
 requestId=requestId??crypto.randomUUID();
 if(typeof requestId!=='string'||!/^[-\w.:]{1,128}$/.test(requestId))throw Object.assign(Error('本机请求编号不正确'),{code:'INVALID_ARGUMENT'});
 if(!Number.isFinite(timeout)||timeout<=0||timeout>MAX_TIMEOUT_MS)throw Object.assign(Error('本机请求期限不正确'),{code:'INVALID_ARGUMENT'});
 const now=Date.now();
 if(deadlineAt===undefined)deadlineAt=now+timeout;
 if(!Number.isSafeInteger(deadlineAt)||deadlineAt<=0)throw Object.assign(Error('本机请求期限不正确'),{code:'INVALID_ARGUMENT'});
 deadlineAt=Math.min(deadlineAt,now+MAX_TIMEOUT_MS);
 let cancelled=false,reason=null,dispatched=false,stage='received',dispatchStage=null,disposed=false,timer;
 const listeners=new Set();
 function cancellationError(){
  const expired=reason==='deadline';
  return Object.assign(Error(dispatched
   ?(expired?'请求已超时；操作可能已经发出，结果未知，请核对后再安排':'连接或请求已取消；操作可能已经发出，结果未知，请核对后再安排')
   :(expired?'请求已超时，未继续发送操作':'请求已取消，未继续发送操作')),
   {code:expired?'REQUEST_TIMEOUT':'REQUEST_CANCELLED',requestId,deadlineAt,beforeSend:!dispatched,
    details:{requestId,deadlineAt,stage,dispatchStage,dispatched,reason,outcome:dispatched?'unknown':'not-dispatched',retryable:false}});
 }
 function cancel(cause='cancelled'){
  if(cancelled)return;
  cancelled=true;reason=cause;clearTimeout(timer);
  const error=cancellationError();
  for(const listener of [...listeners]){try{listener(error);}catch{}}
 }
 function throwIfCancelled(nextStage){
  if(nextStage)stage=nextStage;
  if(!cancelled&&Date.now()>=deadlineAt)cancel('deadline');
  if(!cancelled&&disposed)cancel('request-completed');
  if(cancelled)throw cancellationError();
 }
 function onCancel(listener){
  if(typeof listener!=='function')throw TypeError('Cancellation listener required');
  if(cancelled){listener(cancellationError());return ()=>{};}
  if(disposed)return ()=>{};
  listeners.add(listener);return ()=>listeners.delete(listener);
 }
 const externalCancel=()=>cancel('transport-cancelled');
 if(signal?.addEventListener){signal.addEventListener('abort',externalCancel,{once:true});if(signal.aborted)externalCancel();}
 if(!cancelled){timer=setTimeout(()=>cancel('deadline'),Math.max(0,deadlineAt-now));timer.unref?.();}
 const context={requestId,deadlineAt,throwIfCancelled,cancel,onCancel,
  markDispatched(nextStage='dispatched'){throwIfCancelled(nextStage);dispatched=true;dispatchStage=nextStage;},
  metadata:()=>({requestId,deadlineAt}),
  snapshot:()=>({requestId,deadlineAt,cancelled,reason,dispatched,stage,dispatchStage}),
  dispose(){disposed=true;clearTimeout(timer);listeners.clear();signal?.removeEventListener?.('abort',externalCancel);},
 };
 contexts.add(context);return Object.freeze(context);
}
function isRequestContext(value){return !!value&&contexts.has(value);}
function requestContextOf(options){
 const context=options?.requestContext;
 if(context!==undefined&&context!==null&&!isRequestContext(context))throw Object.assign(Error('本机请求上下文不正确'),{code:'INVALID_ARGUMENT'});
 return context||null;
}
module.exports={createRequestContext,isRequestContext,requestContextOf,DEFAULT_TIMEOUT_MS,MAX_TIMEOUT_MS};
