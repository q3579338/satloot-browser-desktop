const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {nativeHost,createNativeClient}=require('./native-runtime.cjs');
const {browserRuntimeForProfile,verifyRuntime,runtimeEnvironment}=require('./browser-runtime.cjs');
const {prepareKernelProfile,kernelArguments}=require('./browser-kernel.cjs');
const {prepareManualProfile}=require('./manual-setup.cjs');
const {createAgentState,failure}=require('./agent-state.cjs');
const {configuredState}=require('./extension-preferences.cjs');
const {fingerprintProtection}=require('./fingerprint.cjs');
const {manualTimezone}=require('./profile-timezone.cjs');

// Manual Chrome has no automation transport or emulated browser identity.
// Optional page protection is a normal persistent extension, prepared separately.
// The local pipe handles only its own window and URL requests.
async function createManualBrowser({app,profile,folder,seal,unseal,onMessage=()=>{}}){
 require('./profile-template-policy.cjs').assertClaudeProfile(profile,{launch:true});
 onMessage({type:'startup-progress',label:'正在检查浏览器组件'});
 const runtime=verifyRuntime(browserRuntimeForProfile(profile));
 prepareKernelProfile(path.join(folder,'browser','chromium'),runtime);
 await prepareManualProfile({profile,folder,seal,unseal,onMessage,verifiedRuntime:runtime});
 const profilePath=path.join(folder,'browser','chromium'),native=createNativeClient();
 const args=['--user-data-dir='+profilePath,'--window-size='+profile.width+','+profile.height,
  '--lang='+profile.locale,'--no-first-run','--no-default-browser-check','--noerrdialogs',
  '--disable-default-apps','--disable-background-mode','--mute-audio',...kernelArguments(profile,runtime)];
 args.push(...require('./native-ui-policy.cjs').nativeUiArguments(runtime));
 args.push(...require('./profile-template-policy.cjs').templateBrowserArguments(profile));
 let route=null,child=null,closing=false,ended=false,started=false,exitResult=null;
 // Authenticated upstream proxies are terminated by the local route process;
 // Chrome only sees that environment's loopback listener, never saved passwords.
 const controlledDns=runtime.edition==='satloot-chromium';
 let chosenRoute=profile.route||(controlledDns&&profile.proxy?.server?require('./proxy-endpoint.cjs').proxyShareRoute(profile.proxy):null);
 if(!chosenRoute&&profile.proxy?.server&&(profile.proxy.username||profile.proxy.password)){
  const endpoint=new URL(profile.proxy.server);endpoint.username=profile.proxy.username||'';endpoint.password=profile.proxy.password||'';
  chosenRoute={uri:endpoint.href};
 }
 if(chosenRoute){route=await require('./proxy.cjs').startRoute(chosenRoute,{authenticated:false,controlledDns});args.push('--proxy-server='+route.proxy.server,'--proxy-bypass-list=<-loopback>');}
 else if(profile.proxy?.server)args.push('--proxy-server='+profile.proxy.server,'--proxy-bypass-list=<-loopback>');
 else if(profile.proxyMode==='direct')args.push('--no-proxy-server');
 try{args.push(...require('./network-policy.cjs').browserNetworkArguments(profile,{runtime,selectedProxy:route?.proxy||profile.proxy,requireProxy:profile.template==='claude',strict:profile.template==='claude'||profile.fingerprint?.mode==='kernel'&&!!(route?.proxy?.server||profile.proxy?.server)}));}catch(error){await route?.close();throw error;}
 const sessions=path.join(profilePath,'Default','Sessions');
 const restore=fs.existsSync(sessions)&&fs.readdirSync(sessions).some(file=>file.startsWith('Session_'));
 args.push(restore?'--restore-last-session':profile.home||'chrome://newtab/');
 if(restore&&profile.template==='claude')args.push(require('./profile-template-policy.cjs').CLAUDE_HOME);
 const state=createAgentState({folder,seal,unseal,profile});
 let resolveExit;const exited=new Promise(resolve=>{resolveExit=resolve;});
 const exitError=result=>Object.assign(Error(runtime.name+' '+(started?'异常退出':'启动失败')+'（'+(Number.isInteger(result?.code)?'0x'+(result.code>>>0).toString(16).toUpperCase():result?.signal||'启动错误')+'），请重新打开；环境数据保留'),{code:'NATIVE_BROWSER_EXIT'});
 const description=()=>({presentation:'native',manualUncontrolled:true,activePageId:null,pages:[],extensionPanel:null,embedded:true,runtime:{headless:false,nativeWindow:true,isolatedDesktop:false,automationConnected:false,engine:runtime.edition,browserVersion:runtime.version,nativePrivacy:runtime.edition==='satloot-chromium',protection:fingerprintProtection(profile.fingerprint),timezone:manualTimezone(profile)}});
 const emit=()=>onMessage({type:'view-state',state:description()});
 function syncExtensionState(){
  require('./extension-state.cjs').syncProfileExtensions({folder,profile,onMessage});
 }
 try{
  onMessage({type:'startup-progress',label:'正在打开原生 '+runtime.name});
  child=spawn(nativeHost(),args,{windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...native.env,...runtimeEnvironment(runtime),SATLOOT_NATIVE_UNCONTROLLED:'1'}});
  child.stderr.on('data',()=>{}); // Native diagnostics never include URLs or keys.
  child.once('error',error=>{ended=true;exitResult={error};resolveExit(exitResult);});
  child.once('exit',(code,signal)=>{
   ended=true;exitResult={code,signal};resolveExit(exitResult);native.close();route?.close();
   if(!closing&&started){if(code!==0||signal){onMessage({type:'runtime-error',text:exitError(exitResult).message,code:'NATIVE_BROWSER_EXIT'});app.exit(1);}else{try{syncExtensionState();}catch{}onMessage({type:'closed'});app.quit();}}
  });
  await Promise.race([native.ready({requireWindow:true,isStopped:()=>ended}),exited.then(result=>{throw exitError(result);})]);
  if(ended)throw exitError(exitResult);
  started=true;
  // No wait for DNS, website navigation, DOMContentLoaded or wallet onboarding.
  // Chrome owns its tabs and session recovery; never replay the old AI tab list.
  fs.writeFileSync(path.join(folder,'.native-session.json'),JSON.stringify({version:1,chromeSession:true}));
  emit();
 }catch(error){
  if(child&&!ended){closing=true;await native.request('close').catch(()=>{});}
  else {native.close();route?.close();}
  if(error.code==='NATIVE_BROWSER_EXIT')throw error;
  throw Error(runtime.name+' 启动未完成，请正常关闭此环境后重试；原环境数据保留',{cause:error});
 }
 if(route)route.child.once('exit',()=>{if(!closing&&!ended)onMessage({type:'notice',text:'所选线路已断开，浏览器没有改走直连'});});
 async function close(){
  if(ended){if(exitResult?.code!==0)throw Error(runtime.name+' 未正常退出，已停止后续操作');return;}
  closing=true;
  try{
   // Chrome may finish a normal exit before the pipe response is delivered.
   // The actual process exit, not the last layout reply, decides close success.
   await native.request('close').catch(()=>{});
   let timer;const result=await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(runtime.name+' 尚未保存关闭，请完成原生浏览器的确认提示后重试')),16000);})]).finally(()=>clearTimeout(timer));
   if(result.code!==0||result.signal||result.error)throw Error(runtime.name+' 未正常退出，已停止后续操作');
   syncExtensionState();native.close();route?.close();onMessage({type:'closed'});
  }catch(error){closing=false;throw error;}
 }
 async function command(action,input={}){
  if(action==='state'||action==='subscribe')return description();
  if(action==='native.layout')return native.layout(input);
  if(action==='native.status')return native.request('status');
  if(action==='native.inactive')return native.request('inactive');
  if(action==='handoff.check'){
   const status=await native.request('status'),downloads=path.join(folder,'Downloads');
   const downloading=fs.existsSync(downloads)&&fs.readdirSync(downloads).some(file=>file.endsWith('.crdownload'));
   return {occupied:downloading||status.modalOpen===true,downloads:downloading?1:0};
  }
  if(action==='files.pending')return {requests:[]};
  if(action==='extensions.manage'){
   const extension=input.extensionId&&profile.extensions.find(e=>e.id===input.extensionId);
   if(input.extensionId&&!extension)throw Error('此环境没有这个扩展');
   let chromeId=extension?.chromeId||'';
   if(input.chromeId){const catalog=require('./native-extension-catalog.cjs').refreshNativeExtensions({folder,profileId:profile.id,extensions:profile.extensions});if(!catalog.nativeExtensions.some(e=>e.chromeId===input.chromeId&&e.available))throw Error('此环境没有这个原生扩展');chromeId=input.chromeId;}
   await native.request('open',{url:'chrome://extensions/'+(chromeId?'?id='+chromeId:'')});
   return {ok:true,nativeManagement:true};
  }
  if(action==='link'){
   const url=new URL(input.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('网页地址不正确');
   await native.request('open',{url:url.href});return description();
  }
  throw Error('手动模式请使用 '+runtime.name+' 原生界面；需要自动操作时先点击“交给 Codex”');
 }
 const agent={
  command:async(action,input={},owner,_secrets={},meta={})=>{
   if(action==='tasks'||action==='release'){
    if(!/^[\w-]{1,100}$/.test(owner||''))throw failure('INVALID_ARGUMENT','执行会话不正确');
    if(typeof meta.projectId!=='string'||!meta.projectId)throw failure('PROJECT_SCOPE','请指定任务所属项目');
    state.expire();
    if(action==='tasks')return {ok:true,profileId:profile.id,tasks:state.list(meta.projectId),connection:{browserConnected:true}};
    const tasks=input.taskId?[state.task(input.taskId,meta.projectId)]:state.data.tasks.filter(t=>t.owner===owner&&t.projectId===meta.projectId);
    for(const task of tasks)state.release(task,owner);
    return {ok:true,released:tasks.length,pagesPreserved:true};
   }
   if(action==='metrics')return state.data.metrics;
   throw Error('请先将此环境交给 Codex，再读取或操作网页');
  },
  localRelease:taskId=>{const task=state.data.tasks.find(t=>t.id===taskId);return task?state.release(task,task.owner):{ok:true};},
  approve:()=>{throw Error('请先将环境交给 Codex');}
 };
 return {view:{command,input:()=>{throw Error('请直接操作 Chrome');}},agent,close,stop:()=>{},state:()=>({name:profile.name}),extensions:()=>profile.extensions.filter(e=>e.enabled),run:()=>{throw Error('请先将环境交给 Codex');},exportRecovery:()=>{throw Error('私钥导出必须先切换到隔离后台');}};
}
module.exports={createManualBrowser};
