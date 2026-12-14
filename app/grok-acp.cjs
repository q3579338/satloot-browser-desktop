'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const net=require('node:net');
const {EventEmitter}=require('node:events');
const {StringDecoder}=require('node:string_decoder');
function executable(){const file=path.join(os.homedir(),'.grok','bin',process.platform==='win32'?'grok.exe':'grok');return fs.existsSync(file)?file:null;}
function launchEnvironment(){
 // Use the currently enabled Windows HTTPS loopback proxy for this child only.
 if(process.platform==='win32')try{
  const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',"$p=Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings'; @{enabled=$p.ProxyEnable;server=$p.ProxyServer;pac=[bool]$p.AutoConfigURL}|ConvertTo-Json -Compress"],{encoding:'utf8',windowsHide:true,timeout:3000,stdio:['ignore','pipe','ignore']});
  const config=JSON.parse(output);if(config.enabled===1&&!config.pac){const entry=config.server.split(';').find(x=>x.startsWith('https='))||(!config.server.includes('=')?config.server:'');const address=entry.replace(/^https=/,'');if(/^(127\.0\.0\.1|localhost):\d{1,5}$/.test(address)){const url='http://'+address;return{HTTP_PROXY:url,HTTPS_PROXY:url,ALL_PROXY:url,NO_PROXY:'localhost,127.0.0.1,::1,.local'};}}
 }catch{}

 // Reuse only the explicit loopback proxy declared by the user's known Grok shim.
 // Keep it set when unavailable: never silently fall back to direct connectivity.
 try{const text=fs.readFileSync(path.join(os.homedir(),'bin','grok.cmd'),'utf8');const match=text.match(/set "HTTPS_PROXY=(http:\/\/127\.0\.0\.1:\d{1,5})"/i);if(match)return {HTTP_PROXY:match[1],HTTPS_PROXY:match[1],ALL_PROXY:match[1],NO_PROXY:'localhost,127.0.0.1,::1,.local'};}catch{}
 return {};
}
class GrokAcp extends EventEmitter{
 constructor({file=executable(),cwd,env={},spawnProcess=spawn,environment=launchEnvironment}={}){
  super();if(!file)throw Error('没有找到本机 Grok Build，请先安装并登录');
  this.environment={...process.env,...environment(),...env};
  this.pending=new Map();this.sequence=0;this.buffer='';this.closed=false;
  this.child=spawnProcess(file,['agent','--no-leader','stdio'],{cwd,env:this.environment,stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false});
  const decoder=new StringDecoder('utf8');
  this.child.stdout.on('data',bytes=>{this.buffer+=decoder.write(bytes);if(Buffer.byteLength(this.buffer)>2*1024*1024)return this.fail(Error('Grok 通信内容过大'));let end;while((end=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1);if(!line.trim())continue;try{this.receive(JSON.parse(line));}catch{this.fail(Error('Grok 通信格式异常'));}}});
  this.child.stderr.on('data',()=>{}); // Never persist process diagnostics that might contain credentials.
  this.child.on('error',()=>this.fail(Error('Grok Build 无法启动')));
  this.child.on('exit',code=>{if(!this.closed)this.fail(Error('Grok Build 提前退出（'+code+'）'));this.emit('exit',code);});
 }
 fail(error){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.emit('failure',error);}
 receive(message){
  if(message.method){
   if(message.id!==undefined){
    // Only this task's three scoped SATLOOT MCP tools may be approved by this host.
    if(message.method==='session/request_permission'){
     const call=message.params?.toolCall||{},title=String(call.title||''),raw=call.rawInput||{};
     const name=String(raw.toolName||raw.tool_name||raw.name||call._meta?.toolName||title);
     const permitted=/^(?:MCP tool: )?satloot_task(?:__|[.: /-])(?:workspace_task_browser|workspace_task_report|workspace_task)$/.test(name);
     const option=permitted?(message.params?.options||[]).find(x=>x.kind==='allow_once'):null;
     this.write({jsonrpc:'2.0',id:message.id,result:{outcome:option?{outcome:'selected',optionId:option.optionId}:{outcome:'cancelled'}}});
     this.emit('permission',{allowed:!!option,title:title.slice(0,160)});
    }else this.write({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'SATLOOT host does not expose filesystem or terminal operations'}});
   }else this.emit('notification',message);
   return;
  }
  const pending=this.pending.get(message.id);if(!pending)return;this.pending.delete(message.id);clearTimeout(pending.timer);
  if(message.error)pending.reject(Object.assign(Error('Grok 请求未完成：'+String(message.error.message||'未知错误').slice(0,300)),{code:message.error.code}));else pending.resolve(message.result||{});
 }
 write(value){if(!this.closed&&this.child.stdin.writable)this.child.stdin.write(JSON.stringify(value)+'\n');}
 request(method,params,timeout=30000){return new Promise((resolve,reject)=>{const id=++this.sequence,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Grok 请求超时：'+method));},timeout);this.pending.set(id,{resolve,reject,timer});this.write({jsonrpc:'2.0',id,method,params});});}
 async checkNetwork(){const proxy=this.environment.HTTPS_PROXY||this.environment.https_proxy;if(!proxy)return;let url;try{url=new URL(proxy);}catch{return;}if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))return;await new Promise((resolve,reject)=>{const socket=net.createConnection({host:url.hostname.replace(/[\[\]]/g,''),port:Number(url.port)||80});const fail=()=>{socket.destroy();reject(Error('Grok 使用的本机代理端口未开启，任务已停止，不会回退直连'));};socket.setTimeout(1500,fail);socket.once('error',fail);socket.once('connect',()=>{socket.destroy();resolve();});});}
 async initialize(){const result=await this.request('initialize',{protocolVersion:1,clientInfo:{name:'SATLOOT',version:require('../package.json').version},clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});this.authMethods=result.authMethods||[];return result;}
 async authenticate(){const methods=new Set((this.authMethods||[]).map(x=>x.id));const methodId=methods.has('cached_token')?'cached_token':process.env.XAI_API_KEY&&methods.has('xai.api_key')?'xai.api_key':null;if(!methodId)throw Error('请先在本机 Grok Build 完成登录');return this.request('authenticate',{methodId,_meta:{headless:true}});}
 close(){if(this.closed)return;this.closed=true;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('Grok 会话已关闭'));}this.pending.clear();this.child.stdin.end();const timer=setTimeout(()=>{try{this.child.kill();}catch{}},3000);timer.unref();this.child.once('exit',()=>clearTimeout(timer));}
}
module.exports={GrokAcp,executable,launchEnvironment};
