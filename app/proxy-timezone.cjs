const http=require('node:http'),https=require('node:https'),tls=require('node:tls'),net=require('node:net');
const DEFAULT_ENDPOINT='https://ipwho.is/?fields=success,timezone.id';
function validTimezone(value){if(typeof value!=='string'||value.length>100||!value.includes('/')&&value!=='UTC')return false;try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}}
// CONNECT resolves the destination at the selected proxy, never with a direct
// request. Keep TLS verification enabled and deliberately refuse redirects.
function requestThroughProxy({proxy,endpoint,timeoutMs,controlledDns=false}){return new Promise((resolve,reject)=>{
 let connect,socket,request,done=false;const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);request?.destroy();socket?.destroy();connect?.destroy();error?reject(error):resolve(value);};
 const timer=setTimeout(()=>finish(new Error('TIMEOUT')),timeoutMs);
 try{const target=new URL(endpoint),p=new URL(proxy.server);if(target.protocol!=='https:'||target.username||target.password||!['http:','https:'].includes(p.protocol)||controlledDns&&!net.isIP(p.hostname.replace(/^\[|\]$/g,'')))throw Error('UNSUPPORTED_PROXY');
 const headers={Host:target.host};const username=proxy.username||decodeURIComponent(p.username),password=proxy.password||decodeURIComponent(p.password);if(username||password)headers['Proxy-Authorization']='Basic '+Buffer.from(username+':'+password).toString('base64');
 connect=(p.protocol==='https:'?https:http).request({hostname:p.hostname,port:p.port||(p.protocol==='https:'?443:80),method:'CONNECT',path:target.hostname+':'+(target.port||443),headers,agent:false});
 connect.on('error',()=>finish(Error('PROXY_CONNECTION_FAILED')));connect.on('response',()=>finish(Error('PROXY_CONNECT_REJECTED')));
 connect.on('connect',(response,raw,head)=>{socket=raw;if(response.statusCode!==200){finish(Error('PROXY_CONNECT_REJECTED'));return;}if(head.length)raw.unshift(head);const secure=tls.connect({socket:raw,servername:target.hostname,rejectUnauthorized:true});socket=secure;secure.on('error',()=>finish(Error('TLS_OR_NETWORK_FAILED')));secure.once('secureConnect',()=>{
 const agent=new https.Agent({keepAlive:false});agent.createConnection=()=>secure;
 request=https.get(target,{agent,headers:{Accept:'application/json'}},response=>{if(response.statusCode!==200){finish(Error('SERVICE_HTTP_ERROR'));return;}let body='',bytes=0;response.on('data',chunk=>{bytes+=chunk.length;if(bytes>32768){finish(Error('RESPONSE_TOO_LARGE'));return;}body+=chunk.toString('utf8');});response.on('error',()=>finish(Error('RESPONSE_FAILED')));response.on('end',()=>{try{finish(null,JSON.parse(body));}catch{finish(Error('INVALID_RESPONSE'));}});});request.on('error',()=>finish(Error('TLS_OR_NETWORK_FAILED')));
 });});connect.end();
 }catch{finish(Error('UNSUPPORTED_PROXY'));}
 });}
function parseSystemProxy(value){
 const first=String(value||'').split(';')[0].trim();
 if(!first||/^DIRECT$/i.test(first))throw Error('NO_EXPLICIT_PROXY');
 const match=/^(PROXY|HTTPS|HTTP)\s+([^\s]+)$/i.exec(first);if(!match)throw Error('UNSUPPORTED_PROXY');
 const authority=match[2];if(/[\/@?#\\\r\n]/.test(authority))throw Error('UNSAFE_PROXY');
 let u;try{u=new URL((match[1].toUpperCase()==='HTTPS'?'https:':'http:')+'//'+authority);}catch{throw Error('UNSAFE_PROXY');}
 // URL normalizes explicit default ports (:80/:443) to an empty .port.
 if(!u.hostname||!/:\d+$/.test(authority)||u.username||u.password)throw Error('UNSAFE_PROXY');
 return {server:u.origin};
}
function createProxyTimezoneResolver({request=requestThroughProxy,now=()=>new Date(),resolveSystemProxy:defaultResolver,routeStart=(...args)=>require('./proxy.cjs').startRoute(...args)}={}){return async function resolveProxyTimezone({proxy,previousTimezone,timeoutMs=2500,endpoint=DEFAULT_ENDPOINT,resolveSystemProxy=defaultResolver,controlledDns=false}={}){
 const checkedAt=now().toISOString(),base={status:'pending',timezone:previousTimezone||null,checkedAt,source:'proxy-egress-https',reason:null};
 let u;try{u=new URL(endpoint);}catch{return {...base,reason:'INVALID_CONFIGURATION'};}
 if(u.protocol!=='https:'||u.username||u.password)return {...base,reason:'UNSUPPORTED_PROXY'};
 const budget=Math.max(100,Math.min(5000,Number(timeoutMs)||2500)),started=Date.now();let timer,finished=false,temporaryRoute;
 const operation=async()=>{
 if(!proxy?.server){
  if(!(proxy?.native||proxy?.source==='system'))throw Error('EXPLICIT_PROXY_REQUIRED');
  if(typeof resolveSystemProxy!=='function')throw Error('SYSTEM_PROXY_UNRESOLVED');
  proxy=parseSystemProxy(await resolveSystemProxy(endpoint));
 }
 let p;try{p=new URL(proxy.server);}catch{throw Error('INVALID_CONFIGURATION');}
 if(!['http:','https:'].includes(p.protocol))throw Error('UNSUPPORTED_PROXY');
 if(controlledDns&&!net.isIP(p.hostname.replace(/^\[|\]$/g,''))){
  const prepared=await routeStart(require('./proxy-endpoint.cjs').proxyShareRoute(proxy),{controlledDns:true});
  if(finished){await prepared.close();throw Error('TIMEOUT');}
  temporaryRoute=prepared;proxy=prepared.proxy;
 }
 const remaining=budget-(Date.now()-started);if(finished||remaining<=0)throw Error('TIMEOUT');
 const value=await request({proxy,endpoint,timeoutMs:remaining,controlledDns});
 const timezone=typeof value?.timezone==='string'?value.timezone:value?.timezone?.id;
 if(value?.success===false||!validTimezone(timezone))throw Error('INVALID_TIMEZONE');
 return {...base,status:'confirmed',timezone,reason:null};
 };
 try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TIMEOUT')),budget);})]);}
 catch(error){const allowed=['TIMEOUT','PROXY_CONNECTION_FAILED','PROXY_CONNECT_REJECTED','TLS_OR_NETWORK_FAILED','SERVICE_HTTP_ERROR','RESPONSE_TOO_LARGE','INVALID_RESPONSE','RESPONSE_FAILED','UNSUPPORTED_PROXY','INVALID_TIMEZONE','EXPLICIT_PROXY_REQUIRED','SYSTEM_PROXY_UNRESOLVED','NO_EXPLICIT_PROXY','UNSAFE_PROXY','INVALID_CONFIGURATION'];return {...base,reason:allowed.includes(error?.message)?error.message:'LOOKUP_FAILED'};}finally{finished=true;clearTimeout(timer);await temporaryRoute?.close();}
 };}
module.exports={resolveProxyTimezone:createProxyTimezoneResolver(),createProxyTimezoneResolver,validTimezone,parseSystemProxy};
