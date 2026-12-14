// Local owner tasks have their own namespace; profiles and project bindings
// are never rewritten just to let the owner's Codex use an environment.
function ownerProject(profileId) {
  if (typeof profileId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(profileId))
    throw Error('本机环境编号不正确');
  return 'local:' + profileId;
}
function controlScope(scope = 'workspace') {
  if (!['workspace', 'owner'].includes(scope)) throw Error('控制通道范围不正确');
  return scope;
}
const crypto=require('node:crypto'),net=require('node:net'),fs=require('node:fs'),path=require('node:path');
const lifetimeError=(code='OWNER_CONNECTION_CLOSED')=>Object.assign(Error(code==='OWNER_LIFETIME_UNAVAILABLE'?'管理器尚未支持连接寿命保护，请完成更新并重新连接工具':'原工具连接已结束，请从新连接恢复同一任务并重新读取；未重放上次操作'),{code,beforeSend:true});
function lifetimeOwner(base,handoffId){return handoffId?'session-handoff-'+crypto.createHash('sha256').update(base+'|'+handoffId).digest('hex').slice(0,48):base;}
function createOwnerLifetimes({onClose=async()=>{}}={}){
 const sessions=new Map(),known=new WeakSet(),cleanupReports=[];
 const live=s=>!!s&&known.has(s)&&!s.closed&&sessions.get(s.id)===s;
 function open(scope){
  const s={id:crypto.randomUUID(),owner:'session-'+crypto.randomUUID(),scope:controlScope(scope),closed:false,bindings:new Map(),requests:new Set(),cleanup:null};
  Object.defineProperty(s,'capability',{value:crypto.randomBytes(32).toString('hex')});known.add(s);sessions.set(s.id,s);return s;
 }
 function authenticate(value,scope){
  const s=value&&typeof value==='object'&&!Array.isArray(value)&&sessions.get(value.id);
  const secret=typeof value?.capability==='string'?value.capability:'';
  if(!live(s)||s.scope!==scope||!/^[a-f0-9]{64}$/.test(secret)||!crypto.timingSafeEqual(Buffer.from(secret),Buffer.from(s.capability)))throw lifetimeError();
  return s;
 }
 function assertOwner(s,owner,handoffId){
  if(!s){if(/^session-/.test(owner||''))throw lifetimeError();return;}
  if(!live(s)||owner!==lifetimeOwner(s.owner,handoffId))throw lifetimeError();
 }
 function bind(s,binding){if(!s)return;if(!live(s))throw lifetimeError();s.bindings.set(JSON.stringify([binding.profileId,binding.projectId,binding.owner]),binding);}
 function track(s,context,fn){
  if(!s)return fn();if(!live(s))throw lifetimeError();const entry={context,promise:null};s.requests.add(entry);
  entry.promise=Promise.resolve().then(()=>{if(!live(s))throw lifetimeError();return fn();}).finally(()=>s.requests.delete(entry));return entry.promise;
 }
 async function drain(s){while(s.requests.size)await Promise.allSettled([...s.requests].map(e=>e.promise));}
 function close(s){
  if(!s||!known.has(s))return Promise.resolve();if(s.cleanup)return s.cleanup;
  s.closed=true;sessions.delete(s.id); // Revocation is synchronous, before any await.
  for(const entry of s.requests)entry.context.cancel('owner-session-closed');
  const report={status:'draining',recordedAt:new Date().toISOString(),bindings:[...s.bindings.values()].map(b=>({profileId:b.profileId,projectId:b.projectId}))};
  cleanupReports.push(report);if(cleanupReports.length>20)cleanupReports.shift();
  s.cleanup=Promise.resolve().then(()=>onClose(s,()=>drain(s))).then(result=>{
    report.status=result?.ok===false?'incomplete':'detached';
    if(result?.ok===false){report.code='OWNER_DETACH_INCOMPLETE';report.failures=result.failures;}
    return result||{ok:true};
  },()=>{report.status='incomplete';report.code='OWNER_DETACH_INCOMPLETE';return {ok:false,code:report.code};});return s.cleanup;
 }
 return{open,authenticate,assertOwner,bind,track,close,live,diagnostics:()=>structuredClone(cleanupReports),ack:s=>({ok:true,ownerLifetimeProtocol:1,owner:s.owner,ownerSession:{id:s.id,capability:s.capability}})};
}
function createOwnerLifetimeClient({root,prepare=async()=>{}}){
 const sessions=new Map(),connecting=new Map();let closed=false;
 async function connect(scope,{allowStart=false}={}){
  const file=path.join(root,scope==='owner'?'.owner-control-endpoint.json':'.control-endpoint.json');
  async function attempt(){
   let endpoint;try{endpoint=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Object.assign(lifetimeError(),{unavailable:true});}
   if(endpoint.ownerLifetimeProtocol!==1)throw lifetimeError('OWNER_LIFETIME_UNAVAILABLE');
   if(endpoint.scope!==scope||!/^[a-f0-9]{64}$/.test(endpoint.token||'')||(process.platform==='win32'&&!/^\\\\\.\\pipe\\satloot-[a-f0-9]{40}$/.test(endpoint.pipe||'')))throw lifetimeError();
   return new Promise((resolve,reject)=>{
    const socket=net.createConnection(endpoint.pipe);let text='',accepted=false,settled=false;
    const timer=setTimeout(()=>{socket.destroy();if(!settled){settled=true;reject(lifetimeError());}},5000);timer.unref?.();
    const lost=()=>{clearTimeout(timer);if(accepted)accepted.closed=true;if(!settled){settled=true;reject(Object.assign(lifetimeError(),{unavailable:true}));}};
    socket.on('error',lost);socket.on('end',lost);socket.on('close',lost);
    socket.on('connect',()=>socket.write(JSON.stringify({token:endpoint.token,kind:'owner-lifetime'})+'\n'));
    socket.on('data',bytes=>{if(settled)return;text+=bytes;if(text.length>4096){socket.destroy();return lost();}const n=text.indexOf('\n');if(n<0)return;
     try{const value=JSON.parse(text.slice(0,n));if(value.ok!==true||value.ownerLifetimeProtocol!==1||!/^session-[a-f0-9-]{36}$/.test(value.owner)||!value.ownerSession?.id||!/^[a-f0-9]{64}$/.test(value.ownerSession.capability))throw Error();
      clearTimeout(timer);accepted={socket,owner:value.owner,credentials:value.ownerSession,closed:false};settled=true;resolve(accepted);
     }catch{socket.destroy();if(!settled){settled=true;reject(lifetimeError());}}
    });
   });
  }
  try{return await attempt();}catch(error){if(!allowStart||!error.unavailable)throw error;await prepare(scope);return attempt();}
 }
 return{
  async binding({scope='owner',handoffId,recovery=false,allowStart=false,passive=false}={}){
   controlScope(scope);if(closed)throw lifetimeError();let entry=sessions.get(scope);
   if(entry?.closed&&!recovery)throw lifetimeError();
   if(!entry||entry.closed){
    try{if(!connecting.has(scope))connecting.set(scope,connect(scope,{allowStart}).finally(()=>connecting.delete(scope)));entry=await connecting.get(scope);if(closed){entry.socket.destroy();throw lifetimeError();}sessions.set(scope,entry);}catch(error){if(passive&&error.unavailable)return null;throw error;}
   }
   return{owner:lifetimeOwner(entry.owner,handoffId),ownerSession:entry.credentials};
  },
  close(){closed=true;for(const entry of sessions.values()){entry.closed=true;entry.socket.end();entry.socket.destroy();}},
 };
}
module.exports = { ownerProject, controlScope,createOwnerLifetimes,createOwnerLifetimeClient,lifetimeOwner };
