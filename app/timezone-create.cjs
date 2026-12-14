'use strict';
const {normalizeProfile}=require('./core.cjs');
const {resolveProxyTimezone}=require('./proxy-timezone.cjs');
const {resolveSystemProxy}=require('./profile-timezone.cjs');
const {startRoute}=require('./proxy.cjs');
async function prepareNewProfileTimezone({vault,input,resolve=resolveProxyTimezone,systemResolver=resolveSystemProxy,routeStart=startRoute}){
 if(input.id)throw Error('已有环境的时区只能经确认后修改');
 const checked=normalizeProfile(input);
 if(input.timezoneMode==='fixed')return {...input,fingerprint:checked.fingerprint,timezone:checked.timezone,timezoneMode:'fixed',timezoneOrigin:'manual'};
 let route,proxy;
 try{
  let selected=input.route;
  if(checked.proxyId){const entry=(vault.data.proxies||[]).find(row=>row.id===checked.proxyId);if(!entry)throw Error('所选线路不存在');selected={uri:vault.unseal(entry.secret)};}
  const controlledDns=checked.fingerprint.mode==='kernel';
  if(selected){route=await routeStart(selected,{controlledDns});proxy=route.proxy;}
  else if(controlledDns&&checked.proxy.server){route=await routeStart(require('./proxy-endpoint.cjs').proxyShareRoute(checked.proxy),{controlledDns:true});proxy=route.proxy;}
  else if(checked.proxy.server.startsWith('socks5:')){route=await routeStart({uri:checked.proxy.server});proxy=route.proxy;}
  else proxy=checked.proxy.server?checked.proxy:checked.proxyMode==='direct'?{}:{native:true,source:'system'};
  const detected=await resolve({proxy,previousTimezone:null,resolveSystemProxy:systemResolver,controlledDns});
  if(detected.status!=='confirmed'){
   // Save a stopped native draft; the launch gate still requires the user's
   // explicit confirmation and never opens it with an unverified guess.
   if(checked.fingerprint.mode==='kernel')return {...input,fingerprint:checked.fingerprint,timezone:checked.timezone,timezoneMode:'fixed',timezoneOrigin:'manual'};
   throw Error('未能通过所选代理识别时区，环境尚未创建。请检查代理后重试，或在环境参数中选择“手动指定”后创建。');
  }
  return {...input,fingerprint:checked.fingerprint,timezone:detected.timezone,timezoneMode:'fixed',timezoneOrigin:'proxy-at-creation'};
 }finally{await route?.close();}
}
module.exports={prepareNewProfileTimezone};
