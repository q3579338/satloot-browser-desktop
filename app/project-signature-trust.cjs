'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const invalid=(code,message)=>Object.assign(Error(message),{code});
const projectId=value=>{
 if(typeof value!=='string'||!value||value.length>100||/[\u0000-\u001f]/.test(value)||['__proto__','constructor','prototype'].includes(value))throw invalid('INVALID_PROJECT','项目编号不正确');
 return value;
};

// A separate owner-controlled, authenticated local document. No profile,
// password, cookie or wallet data is read or rewritten by this module.
function createProjectSignatureTrust({root,seal,unseal}){
 const file=path.join(root,'project-signature-trust.sle'),lock=file+'.lock';
 const empty=()=>({version:1,projects:{},history:[]});
 function load(){
  if(!fs.existsSync(file))return empty();
  const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1048576)throw invalid('TRUST_STATE_UNAVAILABLE','项目签名设置暂不可核实');
  const wrapped=JSON.parse(fs.readFileSync(file,'utf8'));
  if(wrapped.format!=='satloot-project-signature-trust'||wrapped.version!==1)throw invalid('TRUST_STATE_UNAVAILABLE','项目签名设置格式未识别');
  const data=unseal(wrapped.payload);
  if(data?.version!==1||!data.projects||typeof data.projects!=='object'||Array.isArray(data.projects)||!Array.isArray(data.history))throw invalid('TRUST_STATE_UNAVAILABLE','项目签名设置内容未识别');
  return data;
 }
 function current(data,id){
  const row=Object.hasOwn(data.projects,id)?data.projects[id]:null;
  if(!row)return {projectId:id,trusted:false,revision:null,updatedAt:null};
  if(typeof row.trusted!=='boolean'||typeof row.revision!=='string'||typeof row.updatedAt!=='string')throw invalid('TRUST_STATE_UNAVAILABLE','此项目的签名设置暂不可核实');
  return {projectId:id,trusted:row.trusted,revision:row.revision,updatedAt:row.updatedAt};
 }
 function get(id){return current(load(),projectId(id));}
 function save(data){
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  try{fs.writeFileSync(temp,JSON.stringify({format:'satloot-project-signature-trust',version:1,payload:seal(data)}),{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
  finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
 }
 async function exclusive(fn){
  const end=Date.now()+12000;let fd;
  while(fd===undefined){
   try{fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid}));}
   catch(e){if(e.code!=='EEXIST')throw e;
    // Recover only our named lock after its owning process has actually exited.
    try{const owner=JSON.parse(fs.readFileSync(lock,'utf8'));if(Number.isInteger(owner.pid)&&owner.pid>0){try{process.kill(owner.pid,0);}catch(dead){if(dead.code==='ESRCH')fs.unlinkSync(lock);}}}catch{}
    if(Date.now()>=end)throw invalid('TRUST_STATE_BUSY','签名设置正在使用，请稍后重试');
    await new Promise(resolve=>setTimeout(resolve,25));
   }
  }
  try{return await fn();}finally{fs.closeSync(fd);fs.unlinkSync(lock);}
 }
 function history(data,event){data.history.push({at:new Date().toISOString(),...event});data.history=data.history.slice(-300);}
 async function set({projectId:id,trusted,source='local-manager'}){
  id=projectId(id);if(typeof trusted!=='boolean')throw invalid('INVALID_ARGUMENT','请选择是否信任签名');
  if(!['local-manager','explicit-owner-command'].includes(source))throw invalid('OWNER_REQUIRED','仅限本机所有者修改签名信任');
  return exclusive(()=>{const data=load(),old=current(data,id);if(old.trusted===trusted)return old;
   const row={trusted,revision:crypto.randomUUID(),updatedAt:new Date().toISOString()};
   Object.defineProperty(data.projects,id,{value:row,enumerable:true,writable:true,configurable:true});
   history(data,{kind:'setting',projectId:id,trusted,source,revision:row.revision});save(data);return current(data,id);
  });
 }
 async function authorize(id,revision,summary,perform){
  id=projectId(id);
  // Settings and the final dispatch share this lock. Revocation is committed
  // before a later action can start, including actions in another process.
  return exclusive(async()=>{
   const data=load(),row=current(data,id);
   if(!row.trusted||!revision||row.revision!==revision)throw invalid('PROJECT_TRUST_CHANGED','项目签名信任已撤销或变化，请重新读取；未确认');
   const event={kind:'signature',projectId:id,revision:row.revision,requestId:String(summary.requestId||'').slice(0,100),origin:String(summary.origin||'').slice(0,300),chainId:String(summary.chainId||'').slice(0,80),from:String(summary.from||'').slice(0,42),requestKind:summary.kind};
   history(data,{...event,status:'dispatching'});save(data);
   let result;try{result=await perform();}catch(error){history(data,{...event,status:'unconfirmed',code:String(error.code||'FAILED').slice(0,80)});save(data);throw error;}
   history(data,{...event,status:result?.applied===true?'applied':'unconfirmed'});save(data);return result;
  });
 }
 return {get,set,authorize};
}
module.exports={createProjectSignatureTrust};
