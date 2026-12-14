'use strict';
const https=require('node:https');
function request(method,route,token,body){
 return new Promise((resolve,reject)=>{
  const bytes=body?Buffer.from(JSON.stringify(body)):null;
  const req=https.request({hostname:'www.workbuddy.cn',port:443,path:'/openapi/v2/'+route,method,
   headers:{Authorization:'Bearer '+token,Accept:'application/json',...(bytes?{'Content-Type':'application/json','Content-Length':bytes.length}:{})}},res=>{
   const chunks=[];let length=0;
   res.on('data',chunk=>{length+=chunk.length;if(length>1024*1024){res.destroy();reject(Error('WorkBuddy 返回内容过大'));}else chunks.push(chunk);});
   res.on('error',()=>reject(Error('WorkBuddy 返回中断，请核对任务状态')));
   res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString('utf8'))});}catch{reject(Error('WorkBuddy 返回格式异常，请核对任务状态'));}});
  });
  req.setTimeout(15000,()=>req.destroy(Error('WorkBuddy 请求超时，请核对任务状态')));
  req.on('error',()=>reject(Error('WorkBuddy 连接未完成，请核对任务状态')));
  req.end(bytes);
 });
}
const unsent=message=>Object.assign(Error(message),{notSent:true});
function createWorkBuddyDispatch({vault,seal,unseal,send=request}){
 return {
  status(){return {configured:!!vault.data.workbuddyDispatchAuth,authorizationRequired:true,cloudRelay:true};},
  configure({accessToken}={}){
   if(typeof accessToken!=='string'||accessToken.length<16||accessToken.length>16384||/[\s\u0000-\u001f]/.test(accessToken))throw Error('请填写有效的 WorkBuddy 开放平台访问令牌');
   const previous=vault.data.workbuddyDispatchAuth;
   vault.data.workbuddyDispatchAuth=seal({accessToken,savedAt:new Date().toISOString()});
   try{vault.persist();}catch(e){if(previous===undefined)delete vault.data.workbuddyDispatchAuth;else vault.data.workbuddyDispatchAuth=previous;throw Error('派发授权未能保存');}
   return {ok:true,configured:true};
  },
  async dispatch({handoffId}){
   let token;
   try{token=unseal(vault.data.workbuddyDispatchAuth).accessToken;}catch{throw unsent('请先在 WorkBuddy 连接设置中保存派发授权；工具连接不能代替派发授权');}
   if(typeof token!=='string'||/[\r\n]/.test(token))throw unsent('WorkBuddy 派发授权不可用，请重新配置');
   let online;
   try{online=await send('GET','localassistant',token);}catch{throw unsent('无法确认本机 WorkBuddy 助理在线，任务尚未发送');}
   if(online.status!==200||online.body?.code!==0)throw unsent('WorkBuddy 派发授权未通过，请核对权限或令牌是否过期');
   if(online.body.data?.online!==true)throw unsent('本机 WorkBuddy 助理未在线，任务尚未发送');
   const content=`执行 SATLOOT 交接，handoffId=${handoffId}。先用 workspace_task 读取任务快照和历史。浏览器只能用 workspace_task_browser(handoffId,tool,arguments)，不得改用桌面输入或其他环境。按任务的验收条件工作，保留实际依据；阶段进度与结果用 workspace_task_report 回传（review / needs_user / failed），不要把待核验标成已完成。结束先通过包装 release，再报告结果。遇到问题在 WorkBuddy 当前对话沟通。`;
   const response=await send('POST','localassistant/message',token,{content,msg_type:'text'});
   if(response.status!==200||response.body?.code!==0)throw Error('未收到 WorkBuddy 的发送确认，请核对本机助理，勿直接重复派发');
   const messageId=response.body.data?.message_id;
   if(typeof messageId!=='string'||!messageId||messageId.length>200)throw Error('WorkBuddy 回执缺少消息编号，请核对本机助理');
   return {messageId,accepted:true};
  }
 };
}
module.exports={createWorkBuddyDispatch};
