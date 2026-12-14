// Internal Chrome settings only. No website script, wallet storage or uninstall
// operation is exposed. Used during isolated setup and by an AI runtime's owner.
const CONTROL_URL='chrome://extensions/?satloot-internal=1';
async function setChromeExtensionEnabled(context,id,enabled){
 if(!/^[a-p]{32}$/.test(id)||typeof enabled!=='boolean')throw Error('扩展状态参数不正确');
 const client=await context.browser().newBrowserCDPSession();let targetId,sessionId;
 const pending=new Map();let sequence=0;
 client.on('Target.receivedMessageFromTarget',event=>{
  if(event.sessionId!==sessionId)return;
  let reply;try{reply=JSON.parse(event.message);}catch{return;}
  const work=pending.get(reply.id);if(!work)return;pending.delete(reply.id);clearTimeout(work.timer);
  reply.error?work.reject(Error(reply.error.message)):work.resolve(reply.result);
 });
 const send=(method,params)=>new Promise((resolve,reject)=>{
  const requestId=++sequence,timer=setTimeout(()=>{pending.delete(requestId);reject(Error('Chrome 尚未确认扩展更改，请在原生扩展页确认'));},8000);
  pending.set(requestId,{resolve,reject,timer});
  client.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:requestId,method,params})}).catch(error=>{clearTimeout(timer);pending.delete(requestId);reject(error);});
 });
 try{
  ({targetId}=await client.send('Target.createTarget',{url:CONTROL_URL,background:true,hidden:true}));
  ({sessionId}=await client.send('Target.attachToTarget',{targetId,flatten:false}));
  const deadline=Date.now()+8000;
  while(true){
   const check=await send('Runtime.evaluate',{expression:"location.protocol==='chrome:'&&location.host==='extensions'&&typeof chrome.management?.setEnabled==='function'",returnByValue:true});
   if(check.result?.value===true)break;
   if(Date.now()>deadline)throw Error('Chrome 扩展管理页面尚未就绪');
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  const expression=`new Promise((resolve,reject)=>{if(location.protocol!=='chrome:'||location.host!=='extensions')return reject(Error('Invalid internal target'));chrome.management.setEnabled(${JSON.stringify(id)},${enabled},()=>{if(chrome.runtime.lastError)return reject(Error(chrome.runtime.lastError.message));chrome.management.get(${JSON.stringify(id)},item=>{if(chrome.runtime.lastError)return reject(Error(chrome.runtime.lastError.message));resolve({id:item.id,enabled:item.enabled});});});})`;
  const reply=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
  if(reply.exceptionDetails||reply.result?.value?.id!==id||reply.result.value.enabled!==enabled)throw Error('Chrome 没有确认扩展更改；原钱包数据保留');
  return reply.result.value;
 }finally{
  for(const work of pending.values()){clearTimeout(work.timer);work.reject(Error('扩展管理连接已结束'));}pending.clear();
  if(targetId)await client.send('Target.closeTarget',{targetId}).catch(()=>{});
  await client.detach().catch(()=>{});
 }
}
module.exports={setChromeExtensionEnabled,CONTROL_URL};
