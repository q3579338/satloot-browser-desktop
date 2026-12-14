'use strict';
const crypto=require('node:crypto');
const {canonicalTimezone,savedTimezone,previewTimezoneChange}=require('./timezone-policy.cjs');
const {resolveProxyTimezone}=require('./proxy-timezone.cjs');
const {resolveSystemProxy}=require('./profile-timezone.cjs');
const {startRoute}=require('./proxy.cjs');
function createLaunchTimezoneGate({vault,resolve=resolveProxyTimezone,routeStart=startRoute,systemResolver=resolveSystemProxy,onChange=()=>{},now=Date.now}){
 const pending=new Map(),approved=new Map();
 const current=id=>vault.get(id);
 const revision=profile=>crypto.createHash('sha256').update(JSON.stringify({id:profile.id,timezone:savedTimezone(profile),updatedAt:profile.updatedAt,proxy:profile.proxy,route:profile.route,proxyId:profile.proxyId,proxyMode:profile.proxyMode})).digest('hex');
 function review(id){const row=pending.get(id);if(!row)return null;if(row.expiresAt<=now()){pending.delete(id);return null;}const {revision:_,...publicRow}=row;return publicRow;}
 async function beforeOpen(id){
  const profile=current(id);if(profile.fingerprint?.mode!=='kernel')return {required:false};
  require('./profile-template-policy.cjs').assertClaudeProfile(profile,{launch:true});
  const key=revision(profile),permit=approved.get(id);approved.delete(id);
  if(permit?.revision===key&&permit.expiresAt>now()){pending.delete(id);onChange();return {required:true,userConfirmed:true};}
  let route,detected;
  try{
   let selected=profile.route;
   if(profile.proxyId&&!selected){const node=(vault.data.proxies||[]).find(row=>row.id===profile.proxyId);if(!node)throw Error('所选代理不存在');selected={uri:vault.unseal(node.secret)};}
   let proxy;
   if(selected){route=await routeStart(selected,{controlledDns:true});proxy=route.proxy;}
   else if(profile.proxy?.server){route=await routeStart(require('./proxy-endpoint.cjs').proxyShareRoute(profile.proxy),{controlledDns:true});proxy=route.proxy;}
   else proxy=profile.proxy?.server?profile.proxy:profile.proxyMode==='direct'?{}:{native:true,source:'system'};
   detected=await resolve({proxy,previousTimezone:null,resolveSystemProxy:systemResolver,controlledDns:true});
  }catch{detected={status:'pending',reason:'LOOKUP_FAILED'};}
  finally{await route?.close();}
  // The user may edit a stopped profile while an asynchronous lookup runs.
  if(revision(current(id))!==key)throw Error('环境或代理设置已变化，请重新打开以核对时区');
  const from=savedTimezone(profile);let to=null;
  if(detected.status==='confirmed')try{to=canonicalTimezone(detected.timezone);}catch{}
  if(to===from){pending.delete(id);onChange();return {required:true,confirmed:true,timezone:to,checkedAt:new Date(now()).toISOString()};}
  const row={token:crypto.randomUUID(),revision:key,reason:to?'changed':'unconfirmed',from,detectedTimezone:to,checkedAt:new Date(now()).toISOString(),expiresAt:now()+300000,proxyLabel:profile.routeName||'当前所选代理'};
  pending.set(id,row);onChange();
  throw Object.assign(Error(to?'代理出口时区与此环境不同，请核对并确认后再打开':'无法核实代理出口时区，请核对代理信息并确认后再打开'),{code:'TIMEZONE_PROXY_CONFIRMATION_REQUIRED'});
 }
 function confirm({id,token,timezone}){
  const row=pending.get(id),profile=current(id);
  if(!row||row.token!==token||row.expiresAt<=now()||row.revision!==revision(profile))throw Error('时区确认已失效，请重新核对代理后打开');
  const to=canonicalTimezone(timezone);
  if(row.detectedTimezone&&to!==row.detectedTimezone)throw Error('请确认本次实际检测到的代理时区');
  if(to!==savedTimezone(profile)){const check=previewTimezoneChange(vault,{id,timezone:to});vault.save({...profile,timezone:to,timezoneConfirmationToken:check.token});}
  pending.delete(id);approved.set(id,{revision:revision(current(id)),expiresAt:now()+60000});onChange();
  return {ok:true,timezone:to};
 }
 return {beforeOpen,confirm,review};
}
module.exports={createLaunchTimezoneGate};
