'use strict';
const {randomUUID}=require('node:crypto');
const methods=Object.freeze({start_task:'开始浏览器任务',resume_task:'恢复原任务',inspect:'读取页面',navigate:'打开任务页面',bind_tab:'绑定任务页面',act:'执行页面操作',batch:'执行一组页面操作',wait_for:'等待页面条件',dialog:'处理页面提示',upload:'处理任务文件',close_tab:'整理临时标签',release:'释放浏览器任务'});
const allowed=new Set(['handoffId','profileId','projectId','method','phase','requestId','runtimeTaskId','code','ok','queued']);
function createHandoffActivity(){
 const epoch=randomUUID(),pending=new Map();
 return {
  next(previous,event,now=new Date().toISOString()){
   if(!event||Object.keys(event).some(k=>!allowed.has(k))||!methods[event.method]||!['started','finished'].includes(event.phase)||typeof event.requestId!=='string'||!/^[-\w.:]{1,128}$/.test(event.requestId))throw Error('任务进度事件不正确');
   const key=event.handoffId,active=pending.get(key)||new Map();pending.set(key,active);
   if(event.phase==='started')active.set(event.requestId,{method:event.method,at:now});else active.delete(event.requestId);
   const code=typeof event.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(event.code)?event.code:null;
   const failed=event.phase==='finished'&&event.ok===false;
   const state=active.size?'working':failed?(code==='HUMAN_CONTROL'||code==='APPROVAL_REQUIRED'?'needs_user':'attention'):event.queued===true?'queued':event.method==='release'?'released':'ready';
   const label=state==='working'?'正在'+methods[[...active.values()].at(-1).method]:state==='queued'?'任务正在排队，尚未开始页面操作':state==='needs_user'?'等待你处理当前页面':state==='attention'?'本次操作需要核对':state==='released'?'本轮浏览器操作已释放':'已'+methods[event.method]+'，等待下一步';
   const item={at:now,method:event.method,phase:event.phase,code,ok:event.phase==='finished'?event.ok!==false:null};
   const taskId=typeof event.runtimeTaskId==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(event.runtimeTaskId)?event.runtimeTaskId:previous?.runtimeTaskId||null;
   const runStartedAt=event.phase==='started'&&['start_task','resume_task'].includes(event.method)?now:previous?.runStartedAt||now;
   return {epoch,state,label,at:now,runStartedAt,activeCount:active.size,runtimeTaskId:taskId,code,events:[...(previous?.events||[]),item].slice(-24)};
  },
  view(value){if(!value)return null;const result=structuredClone(value);if(result.epoch!==epoch&&['working','ready','queued'].includes(result.state)){result.state='interrupted';result.label='上轮操作已中断，尚未恢复';result.activeCount=0;}delete result.epoch;return result;},
 };
}
module.exports={createHandoffActivity,activityMethods:methods};
