'use strict';
const crypto=require('node:crypto');
const fail=(message,code='INVALID_ARGUMENT')=>Object.assign(Error(message),{code});
const SAFE_ERRORS={PROMPT_EXPIRED:'此输入请求已失效，请重新打开输入框核对绑定。当前输入没有发送或保存。',CREDENTIAL_SCOPE:'输入请求、环境、网站或账号已变化，未保存。请重新核对绑定。',CREDENTIAL_INPUT_REQUIRED:'请在本机密码框输入有效的网站密码。',CREDENTIAL_ENCRYPTION_FAILED:'本机加密组件未能完成保存，原记录未修改。当前输入仍保留在本机框中。',CREDENTIAL_STORAGE_FAILED:'加密记录未能写入本机，原记录未修改。请检查本机存储后重试；当前输入仍保留。',INVALID_ARGUMENT:'环境、HTTPS 网站来源或账号格式不正确，未保存。',PROMPT_BUSY:'待处理输入请求较多，请先完成或关闭已有输入框。'};
function safeError(error){const code=Object.hasOwn(SAFE_ERRORS,error?.code)?error.code:'CREDENTIAL_OPERATION_FAILED';return{ok:false,code,error:SAFE_ERRORS[code]||'本机操作没有完成。当前输入仍保留，请稍后重试。'};}
function fields(input,allowed){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw fail('网站密码请求字段不正确');}
function binding(input){
 let url;try{url=new URL(input.origin);}catch{throw fail('请输入完整 HTTPS 网站地址');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.origin==='null')throw fail('只保存 HTTPS 网站来源，例如 https://example.com，不含路径、查询或登录信息');
 if(typeof input.account!=='string'||!input.account.trim()||input.account.length>320||/[\x00-\x1f\x7f]/.test(input.account))throw fail('请输入此网站的账号或邮箱');
 if(typeof input.profileId!=='string'||!input.profileId)throw fail('请选择浏览器环境');
 return{profileId:input.profileId,origin:url.origin,account:input.account.trim()};
}
// Shares the existing secret.save storage format: values live only inside the
// local seal() envelope. Binding metadata and ciphertext commit together.
function encryptedSecrets(vault,seal,unseal,profileId,name,value){
 vault.get(profileId);
 if(!/^[a-zA-Z0-9_-]{1,80}$/.test(name)||typeof value!=='string'||!value||value.length>10000)throw fail('凭据名称或内容不正确');
 const values=vault.data.automationSecrets?.[profileId]?unseal(vault.data.automationSecrets[profileId]):{};
 values[name]=value;return{...(vault.data.automationSecrets||{}),[profileId]:seal(values)};
}
function migratedBindings(entries,secrets,profileId){
 if(entries===undefined)return [];
 if(!Array.isArray(entries)||entries.length>200)throw fail('网站密码绑定格式不正确');
 const seen=new Set();return entries.map(entry=>{fields(entry,['profileId','origin','account','secretName','savedAt']);const clean=binding(entry);
  if(!/^site-web-[a-f0-9]{32}$/.test(entry.secretName)||seen.has(entry.secretName)||typeof secrets?.[entry.secretName]!=='string'||!secrets[entry.secretName]||typeof entry.savedAt!=='string'||!Number.isFinite(Date.parse(entry.savedAt)))throw fail('网站密码与绑定引用不匹配','CREDENTIAL_SCOPE');
  seen.add(entry.secretName);return{...clean,profileId,secretName:entry.secretName,savedAt:entry.savedAt};});
}
function createSitePasswordVault({vault,seal,unseal,available,notify,fillBound,changed=()=>{}}){
 const requests=new Map();
 const metadata=entry=>({profileId:entry.profileId,origin:entry.origin,account:entry.account,secretName:entry.secretName,savedAt:entry.savedAt,localFill:true,automaticFill:false});
 function request(input,{allowExpired=false}={}){fields(input,['profileId','requestId']);const r=requests.get(input.requestId);if(!r||r.profileId!==input.profileId)throw fail('密码输入请求已失效','PROMPT_EXPIRED');if(!allowExpired&&Date.now()-r.created>30*60*1000)throw fail('密码输入请求需要重新核对绑定','PROMPT_EXPIRED');return r;}
 function list(input){fields(input,['profileId']);vault.get(input.profileId);return{ok:true,credentials:(vault.data.sitePasswordBindings?.[input.profileId]||[]).map(metadata)};}
 function prompt(input){
  fields(input,['profileId','origin','account']);const target=binding(input);vault.get(target.profileId);
  if(!available())return{ok:false,code:'MANAGER_NOT_VISIBLE',error:'请先自行打开 SATLOOT 管理器；不会恢复最小化窗口或抢焦点'};
  for(const r of requests.values())if(r.profileId===target.profileId&&r.origin===target.origin&&r.account===target.account&&['pending','displayed','deferred'].includes(r.status))return{ok:true,requestId:r.requestId,status:r.status,...target};
  // A displayed local form may stay open longer than thirty minutes. Keep its
  // immutable binding ticket; evict only terminal requests, never an open form.
  for(const [id,r]of requests)if(['dismissed','saved'].includes(r.status)&&Date.now()-r.created>=30*60*1000)requests.delete(id);
  if(requests.size>=50)throw fail('待处理输入请求较多，请先完成或关闭已有输入框','PROMPT_BUSY');
  const r={...target,requestId:crypto.randomUUID(),created:Date.now(),status:'pending'};requests.set(r.requestId,r);
  notify({requestId:r.requestId,...target});return{ok:true,requestId:r.requestId,status:r.status,...target};
 }
 function status(input){const r=request(input,{allowExpired:true});const saved=(vault.data.sitePasswordBindings?.[r.profileId]||[]).find(x=>x.origin===r.origin&&x.account===r.account);return{ok:true,requestId:r.requestId,status:r.status,profileId:r.profileId,origin:r.origin,account:r.account,expired:Date.now()-r.created>30*60*1000,...(r.status==='saved'&&saved?{credential:metadata(saved)}:{})};}
 function promptState(input){fields(input,['profileId','requestId','status']);if(!['displayed','deferred','dismissed'].includes(input.status))throw fail('输入框状态不正确');const r=request({profileId:input.profileId,requestId:input.requestId},{allowExpired:true});if(['saved','dismissed'].includes(r.status))throw fail('输入请求已完成或关闭，请重新打开','CREDENTIAL_SCOPE');r.status=input.status;if(input.status==='displayed')r.created=Date.now();return{ok:true,requestId:r.requestId,status:r.status,profileId:r.profileId,origin:r.origin,account:r.account,expired:false};}
 function save(input){
  fields(input,['profileId','origin','account','password','requestId']);const target=binding(input);vault.get(target.profileId);
  const r=input.requestId?request({profileId:target.profileId,requestId:input.requestId},{allowExpired:true}):null;
  if(r&&(r.origin!==target.origin||r.account!==target.account||r.status==='dismissed'||r.status==='saved'))throw fail('网站、账号或输入请求已变化，请重新打开输入框','CREDENTIAL_SCOPE');
  const entries=vault.data.sitePasswordBindings?.[target.profileId]||[],old=entries.find(x=>x.origin===target.origin&&x.account===target.account);
  const secretName=old?.secretName||'site-web-'+crypto.randomBytes(16).toString('hex');
  if(!/^site-web-[a-f0-9]{32}$/.test(secretName))throw fail('网站密码绑定损坏，请重新创建','CREDENTIAL_SCOPE');
  if(typeof input.password!=='string'||!input.password||input.password.length>10000)throw fail('请在本机输入有效的网站密码','CREDENTIAL_INPUT_REQUIRED');
  let automationSecrets;try{automationSecrets=encryptedSecrets(vault,seal,unseal,target.profileId,secretName,input.password);}catch{throw fail('本机加密组件未能完成保存，原记录未修改','CREDENTIAL_ENCRYPTION_FAILED');}
  const entry={...target,secretName,savedAt:new Date().toISOString()};
  const next={...vault.data,automationSecrets,sitePasswordBindings:{...(vault.data.sitePasswordBindings||{}),[target.profileId]:[...entries.filter(x=>x.secretName!==secretName),entry]}};
  try{vault.commit(next);}catch{throw fail('加密记录未能写入本机，原记录未修改','CREDENTIAL_STORAGE_FAILED');}
  if(r)r.status='saved';changed();return{ok:true,credential:metadata(entry)};
 }
 async function fill(input){
  fields(input,['profileId','secretName']);vault.get(input.profileId);
  const entry=(vault.data.sitePasswordBindings?.[input.profileId]||[]).find(x=>x.secretName===input.secretName);
  if(!entry||entry.profileId!==input.profileId||!/^site-web-[a-f0-9]{32}$/.test(entry.secretName))throw fail('未找到此环境的网站密码绑定','CREDENTIAL_SCOPE');
  binding(entry);let value;try{value=unseal(vault.data.automationSecrets?.[input.profileId])[entry.secretName];}catch{throw fail('本机密码尚不可用','CREDENTIAL_REQUIRED');}
  if(typeof value!=='string'||!value||typeof fillBound!=='function')throw fail('本机密码尚不可用','CREDENTIAL_REQUIRED');
  try{const result=await fillBound({profileId:entry.profileId,origin:entry.origin,account:entry.account},value);if(result?.ok!==true||result.filled!==true||result.submitted!==false)throw Error('not filled');return{ok:true,filled:true,hasValue:result.hasValue===true,submitted:false,origin:entry.origin,account:entry.account};}catch{throw fail('当前登录页、账号或输入框不匹配，未提交。请保留现有输入并重新核对','CREDENTIAL_SCOPE');}
 }
 return{list,prompt,status,promptState,save,fill};
}
module.exports={binding,encryptedSecrets,migratedBindings,createSitePasswordVault,safeError};
