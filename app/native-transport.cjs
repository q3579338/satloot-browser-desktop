const net=require('node:net');
const crypto=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');

function channelError(code,cause){
 const text=code==='NATIVE_RESPONSE_TIMEOUT'?'浏览器显示连接响应超时，请重新连接显示。':'浏览器显示连接已断开，请重新连接显示；仍失败时，请正常关闭后重新打开此环境。';
 return Object.assign(new Error(text,{cause}),{code});
}

// One local connection per browser, one outstanding request at a time. Only a
// failed connection attempt is retried: a sent action is never replayed.
function createNativeTransport({name,token,connect=address=>net.connect(address),connectTimeout=1200,responseTimeout=6000}){
 let socket=null,pending=null,body='',tail=Promise.resolve(),closed=false;
 const address='\\\\.\\pipe\\'+name;
 function abandon(current,error){
  if(socket!==current)return;
  socket=null;body='';current.destroy();
  if(pending){const active=pending;pending=null;clearTimeout(active.timer);active.reject(error);}
 }
 function wire(current){
  socket=current;body='';const decoder=new StringDecoder('utf8');
  current.on('error',e=>abandon(current,channelError('NATIVE_CHANNEL_UNAVAILABLE',e)));
  current.on('end',()=>abandon(current,channelError('NATIVE_CHANNEL_UNAVAILABLE')));
  current.on('close',()=>abandon(current,channelError('NATIVE_CHANNEL_UNAVAILABLE')));
  current.on('data',bytes=>{
   if(socket!==current)return;
   body+=decoder.write(bytes);
   if(body.length>16384)return abandon(current,channelError('NATIVE_INVALID_RESPONSE'));
   const end=body.indexOf('\n');if(end<0)return;
   try{
    const reply=JSON.parse(body.slice(0,end));body=body.slice(end+1);
    if(!pending||reply.id!==pending.id||!reply.result||typeof reply.result.ok!=='boolean'||body.trim())throw Error('Unexpected native response');
    const active=pending;pending=null;clearTimeout(active.timer);current.unref?.();
    reply.result.ok?active.resolve(reply.result):active.reject(new Error(reply.result.error||'浏览器显示操作未完成'));
   }catch(e){abandon(current,channelError('NATIVE_INVALID_RESPONSE',e));}
  });
 }
 async function establish(){
  if(closed)throw channelError('NATIVE_CHANNEL_CLOSED');
  if(socket&&!socket.destroyed)return socket;
  const deadline=Date.now()+connectTimeout;let attempts=0;
  while(!closed){
   attempts++;
   try{
    return await new Promise((resolve,reject)=>{
     const current=connect(address);
     const timeout=setTimeout(()=>failed(Object.assign(Error('Connect timeout'),{code:'ETIMEDOUT'})),Math.max(1,deadline-Date.now()));
     function failed(error){clearTimeout(timeout);current.removeListener('connect',connected);current.removeListener('error',failed);current.destroy();reject(error);}
     function connected(){clearTimeout(timeout);current.removeListener('error',failed);if(closed){current.destroy();return reject(channelError('NATIVE_CHANNEL_CLOSED'));}wire(current);resolve(current);}
     current.once('error',failed);current.once('connect',connected);
    });
   }catch(e){
    if(closed||Date.now()>=deadline||attempts>=12||!['ENOENT','EBUSY','ECONNREFUSED'].includes(e.code))throw channelError('NATIVE_CHANNEL_UNAVAILABLE',e);
    await new Promise(resolve=>setTimeout(resolve,Math.min(100,Math.max(1,deadline-Date.now()))));
   }
  }
  throw channelError('NATIVE_CHANNEL_CLOSED');
 }
 function request(action,input={}){
  const work=tail.then(async()=>{
   const current=await establish();
   return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();current.ref?.();
    pending={id,resolve,reject,timer:setTimeout(()=>abandon(current,channelError('NATIVE_RESPONSE_TIMEOUT')),responseTimeout)};
    try{current.write(JSON.stringify({...input,id,token,action})+'\n',e=>{if(e)abandon(current,channelError('NATIVE_CHANNEL_UNAVAILABLE',e));});}
    catch(e){abandon(current,channelError('NATIVE_CHANNEL_UNAVAILABLE',e));}
   });
  });
  tail=work.catch(()=>{});return work;
 }
 return {request,close(){closed=true;if(socket)abandon(socket,channelError('NATIVE_CHANNEL_CLOSED'));}};
}
module.exports={createNativeTransport};
