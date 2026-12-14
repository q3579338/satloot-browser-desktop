'use strict';

// Preserve machine-readable failures across transport/process boundaries.
// Do not serialize stacks or arbitrary Error properties (which can hold input).
function errorResult(error, requestContext, {fallbackCode='ACTION_FAILED'}={}) {
 const state=requestContext?.snapshot?.();
 const details=error?.details&&typeof error.details==='object'&&!Array.isArray(error.details)?error.details:{};
 return {
  ok:false,
  code:typeof error?.code==='string'?error.code:fallbackCode,
  error:typeof error?.message==='string'?error.message:'本机操作未能完成',
  details:{...details,...(state?{requestId:state.requestId,deadlineAt:state.deadlineAt,stage:state.stage,dispatched:state.dispatched,outcome:state.cancelled?(state.dispatched?'unknown':'not-dispatched'):details.outcome,retryable:false}:{})},
  ...(state?{requestId:state.requestId,deadlineAt:state.deadlineAt}:{}),
 };
}
function errorFromResult(value) {
 const error=Object.assign(Error(typeof value?.error==='string'?value.error:'本机操作未能完成'),{
  code:typeof value?.code==='string'?value.code:'ACTION_FAILED',
  details:value?.details&&typeof value.details==='object'?value.details:{},
 });
 if(typeof value?.requestId==='string')error.requestId=value.requestId;
 if(Number.isFinite(value?.deadlineAt))error.deadlineAt=value.deadlineAt;
 return error;
}
module.exports={errorResult,errorFromResult};
