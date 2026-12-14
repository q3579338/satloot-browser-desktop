'use strict';
const {runtimeProxyEndpoint}=require('./network-policy.cjs');

// Convert explicit UI proxy fields without dropping credentials. The original
// hostname stays in the core's outbound; only the browser receives a literal
// loopback endpoint. Never persist this conversion back into an environment.
function proxyShareRoute(proxy){
 const selected=runtimeProxyEndpoint(proxy);
 if(!selected)throw Error('需要明确选择代理，已阻止自动直连');
 const endpoint=new URL(selected.endpoint.href);
 endpoint.username=proxy.username||'';
 endpoint.password=proxy.password||'';
 return {uri:endpoint.href};
}

async function startNativeProxy(profile,{authenticated=true,start=require('./proxy.cjs').startRoute}={}){
 if(profile.fingerprint?.mode!=='kernel')return null;
 const route=profile.route||(profile.proxy?.server?proxyShareRoute(profile.proxy):null);
 return route?start(route,{authenticated,controlledDns:true}):null;
}
module.exports={proxyShareRoute,startNativeProxy};
