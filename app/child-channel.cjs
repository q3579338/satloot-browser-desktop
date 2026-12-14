'use strict';
const {createRequestContext,requestContextOf}=require('./request-context.cjs');
const {errorFromResult}=require('./error-protocol.cjs');

// One transport lifecycle. A cancelled caller must not release the runtime
// while its real child operation is still settling. The runtime gate presents
// cancellation to the caller; this promise follows the child completion.
function requestChild(record,{action,input={},agentOptions=null,requestContext}) {
  if(!record?.child?.connected)return Promise.reject(Object.assign(Error('环境操作通道未连接'),{code:'RUNTIME_UNAVAILABLE'}));
  const inherited=requestContextOf({requestContext})||requestContextOf(agentOptions),context=inherited||createRequestContext({timeout:35000});
  const {requestId,deadlineAt}=context.metadata();
  if(record.requests.has(requestId)){
    if(!inherited)context.dispose();
    return Promise.reject(Object.assign(Error('相同请求正在执行，请先核对结果'),{code:'REQUEST_IN_PROGRESS'}));
  }
  return new Promise((resolve,reject)=>{
    let finished=false,unsubscribe=()=>{};
    const settle=(error,value)=>{
      if(finished)return;finished=true;unsubscribe();record.requests.delete(requestId);
      try{if(!error)context.throwIfCancelled('child-response');}catch(e){error=e;}
      if(!inherited)context.dispose();
      error?reject(error):resolve(value);
    };
    try{
      context.throwIfCancelled('child-before-send');
      record.requests.set(requestId,{kind:agentOptions?'agent':action,resolve:value=>settle(null,value),reject:e=>settle(e),timer:null});
      unsubscribe=context.onCancel(()=>{if(record.child.connected)record.child.send({type:'cancel-command',requestId},()=>{});});
      // Context functions are capabilities in this process, not IPC payload.
      const {requestContext:ignored,...metadata}=agentOptions||{};
      context.markDispatched('child-send');
      record.child.send({type:agentOptions?'agent-command':'view-command',...metadata,requestId,deadlineAt,action,input},error=>{if(error)settle(Object.assign(Error('环境操作通道已断开'),{code:'CHANNEL_DISCONNECTED'}));});
    }catch(error){settle(error);}
  });
}
function receiveChild(record,message){
  const request=record.requests.get(message.requestId);
  if(!request)return false;
  clearTimeout(request.timer);record.requests.delete(message.requestId);
  message.error?request.reject(errorFromResult(message)):request.resolve(message.result);
  return true;
}
module.exports={requestChild,receiveChild};
