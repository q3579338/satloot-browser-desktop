// Some desktop hosts omit ELECTRON_RUN_AS_NODE when starting a new tool
// connection. Dispatch stdio entries before any manager/profile initialization.
let toolEntry,toolEntryError;
try{toolEntry=require('./tool-launch.cjs').toolLaunch(process.argv,require('node:path').resolve(__dirname,'..'));}catch(error){toolEntryError=error;}
if(toolEntryError){process.stderr.write(toolEntryError.message+'\n');require('electron').app.exit(1);}
else if(toolEntry){
 // Electron's GUI runtime does not reliably expose stdio. Re-exec only the
 // validated CLI with Node mode, retaining the host's original pipe handles.
 const toolChild=require('node:child_process').spawn(process.execPath,[toolEntry.file,...toolEntry.args],{
  windowsHide:true,stdio:'inherit',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
 });
 toolChild.once('error',()=>require('electron').app.exit(1));
 toolChild.once('exit',code=>require('electron').app.exit(Number.isInteger(code)?code:1));
}else{
const {app,BrowserWindow,ipcMain,dialog,shell,Menu}=require('electron');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn,execFileSync}=require('node:child_process');
const {workspaceUrl,Vault,id,now,plain,checkId,atomicJson,encryptPackage,decryptPackage,collectFiles,restoreFiles,MAX_PACKAGE}=require('./core.cjs');
const {CloudClient}=require('./cloud.cjs');
const {normalizeRecipe,redact}=require('./automation.cjs');
const {createLocalCrypto}=require('./local-crypto.cjs');
const {parseBatch,parseShareURI}=require('./proxy.cjs');
const {createAutoBackup}=require('./auto-backup.cjs');
const {encryptDocument,decryptDocument}=require('./encrypted-document.cjs');
const {createBatch}=require('./batch.cjs');
const {createProfileClone}=require('./profile-clone.cjs');
let profileClone;const profileCopyProgress=new Map();
const startupSettings=require('./startup-settings.cjs'),startupActions=require('./startup-actions.cjs');
const {showQuietly,showRequested,activationRequested}=require('./quiet-startup.cjs');
const {errorResult}=require('./error-protocol.cjs');
const childChannel=require('./child-channel.cjs');
let automationDispatch;let workbuddyDispatch,grokDispatch,projectSignatureTrust;
const walletIdentity=require('./wallet-identity.cjs');let walletIdentityService;
const {ensureDefaultWallets:fillDefaultWallets,initializeWalletDefaults}=require('./wallet-defaults.cjs');
const arg=name=>{const i=process.argv.indexOf(name);return i<0?null:process.argv[i+1];};
const appRoot=path.resolve(__dirname,'..');
const runtimeInfo=require('./browser-runtime.cjs').browserRuntime(appRoot),browserEngine=runtimeInfo.version;
const nativeKernelMonitor=require('./native-kernel-monitor.cjs').createNativeKernelMonitor(appRoot,emit);
app.once('will-quit',()=>nativeKernelMonitor.close());
const qa=false;
let dataRoot=qa?path.resolve(process.env.SATLOOT_BROWSER_TEST_ROOT||''):path.join(app.isPackaged?path.dirname(process.execPath):appRoot,'data');
if(qa&&(!dataRoot.startsWith(path.join(appRoot,'evidence','test-data')+path.sep)||!fs.existsSync(path.join(dataRoot,'.satloot-test'))))throw Error('隔离测试目录校验失败');
fs.mkdirSync(dataRoot,{recursive:true});
const profileId=arg('--profile');if(profileId)checkId(profileId);
app.setName('SATLOOT Browser');
const userData=profileId?path.join(dataRoot,'profiles',profileId,'browser'):path.join(dataRoot,'manager');fs.mkdirSync(userData,{recursive:true});app.setPath('userData',userData);app.setPath('sessionData',userData);
const background=qa||process.argv.includes('--background')||process.argv.includes('--snapshot');
if(background){app.commandLine.appendSwitch('mute-audio');app.commandLine.appendSwitch('noerrdialogs');app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');}
if(qa)app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-features','HardwareMediaKeyHandling');
if(profileId){let record;try{record=JSON.parse(fs.readFileSync(path.join(dataRoot,'library.json'),'utf8')).profiles.find(p=>p.id===profileId);}catch{}if(record?.webrtc!=='default')app.commandLine.appendSwitch('webrtc-ip-handling-policy','disable_non_proxied_udp');app.commandLine.appendSwitch('lang',record?.locale||'zh-CN');}
// Chromium may reorder the second-instance argv; relay the original array.
const lock=app.requestSingleInstanceLock({satlootArguments:process.argv.slice()});if(!lock){app.exit(0);}else app.whenReady().then(boot).catch(e=>{if(profileId&&process.send){process.send({type:'startup-error',text:e.message,code:e.code||'STARTUP_FAILED'},()=>app.exit(1));return;}process.stderr.write('SATLOOT startup failed'+(qa?': '+e.stack:'')+'\n');try{atomicJson(path.join(dataRoot,'startup-error.json'),{at:now(),error:e.message});}catch{}app.exit(1);});
let launchTimezoneGate,manager,vault,browser,localCrypto,autoBackup,batch,agentHost,controlServer,ownerControlServer,runtimes,nativeLayout,workspaceClient,workspaceHandoff,siteLoginManager,sitePasswordVault,subscriptionPreviews,closing=false;const children=new Map(),busy=new Set(),runtimeErrors=new Map();let viewedProfile=null,desiredViewedProfile=null;
const currentEnvironment=require("./current-environment.cjs").createCurrentEnvironment({profiles:()=>vault?.list()||[],children,transitioning:id=>busy.has(id)||!!runtimes?.transition(id),onStarted:event=>{emit();if(manager&&!manager.isDestroyed())manager.webContents.send("satloot:task-started",event);}});
function seal(value){return localCrypto.seal(value);}
function unseal(value){return localCrypto.unseal(value);}
function protectFolder(){if(process.platform!=='win32')return {ok:false,reason:'仅验证 Windows 权限'};try{const out=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true});const sid=out.match(/S-1-5-[\d-]+/)[0];execFileSync('icacls.exe',[dataRoot,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});return {ok:true,scope:'current-user-and-system'};}catch{return {ok:false,reason:'Windows 数据目录权限设置失败，请检查目录权限'};}}
let folderSecurity, archiveLibrary, startupAttempted=false;const nativeExtensionCatalogs=new Map();
function nativeExtensionCatalog(profileId){const profile=vault.get(checkId(profileId));const result=require('./native-extension-catalog.cjs').refreshNativeExtensions({folder:vault.folder(profileId),profileId,extensions:[...profile.extensions,...(nativeExtensionCatalogs.get(profileId)||[])]});nativeExtensionCatalogs.set(profileId,result.nativeExtensions);return {nativeExtensions:result.nativeExtensions,complete:result.complete,warnings:result.warnings};}
function launchConfiguredStartup(argv){
 if(startupAttempted||!startupActions.shouldAutoStart({qa,background:argv.includes('--background')||argv.includes('--snapshot'),argv}))return;
 startupAttempted=true;
 startupActions.runStartup({profiles:vault.list(),current:startupSettings.read(vault),open:openProfile,select:id=>manager.webContents.send('satloot:open',id),onError:(id,error)=>audit('notice',id,'自动打开环境未完成：'+error.message),isClosing:()=>closing||manager.isDestroyed()}).catch(error=>audit('notice',null,error.message));
}
function emit(scope='state'){if(manager&&!manager.isDestroyed())manager.webContents.send('satloot:update',{scope:scope==='workspace'?'workspace':'state'});}
function state(){return {profileCopies:Object.fromEntries(profileCopyProgress),controlContext:currentEnvironment.snapshot(),version:app.getVersion(),engine:browserEngine,nativeKernel:nativeKernelMonitor.read(),profiles:vault.list().map(p=>({...p,projectLabels:require('./project-aliases.cjs').projectLabels(workspaceClient?.cached().snapshot,p),linkedProjectIds:require('./project-aliases.cjs').linkedProjectIds(workspaceClient?.cached().snapshot,p),mainWallet:walletIdentity.identityFromData(vault.data,p.id),status:busy.has(p.id)?'busy':children.has(p.id)?'running':'stopped',runtimeRole:children.get(p.id)?.role||null,startupStatus:children.get(p.id)?.startupStatus||null,runtimeError:runtimeErrors.get(p.id)||null,launchReview:launchTimezoneGate?.review(p.id)||null,transition:runtimes?.transition(p.id)||null,humanControl:children.get(p.id)?.humanControl||null,automationStatus:require('./automation-dispatch.cjs').automationStatus(children.get(p.id)),uploadRequests:children.get(p.id)?.uploadRequests||[],view:children.get(p.id)?.viewState||null,recipes:(vault.data.recipes?.[p.id]||[]).map(r=>({...r})),sitePasswords:(vault.data.sitePasswordBindings?.[p.id]||[]).map(({profileId,origin,account,secretName,savedAt})=>({profileId,origin,account,secretName,savedAt,localFill:true,automaticFill:false})),secretNames:Object.keys(vault.data.automationSecrets?.[p.id]?unseal(vault.data.automationSecrets[p.id]):{})})),archiveCount:require('./archive-library.cjs').listArchives(vault).length,proxies:(vault.data.proxies||[]).map(({secret,...publicNode})=>publicNode),backups:vault.data.backups,cloud:vault.data.cloud?{url:vault.data.cloud.url,configured:true}:null,dataRoot,folderSecurity,codexConfigured:require('./codex-connection.cjs').status(dataRoot).configured,onboardingDone:vault.data.onboardingDone===true,autoBackup:autoBackup?.status(),batch:batch?.state(),deviceId:vault.data.deviceId,license:require('./license.cjs').entitlement(require('./license-config.json'),vault.data.licenseCode,vault.data.deviceId),events:vault.data.events||[],projectCatalog:require('./project-catalog.cjs').projectCatalog(vault,workspaceClient?.cached().snapshot||{}),workspaceConnection:workspaceClient?.status(),startupPreferences:startupSettings.read(vault),workspace:workspaceUrl(vault.data.workspaceUrl||'https://freenode.satloot.com/workspace/')};}
function audit(type,profileId,text){vault.data.events=[{id:id(),type,profileId,text:plain(text,500),at:now()},...(vault.data.events||[])].slice(0,120);vault.persist();emit();}
async function boot(){
 if(!profileId){folderSecurity=protectFolder();if(process.platform==='win32'&&!folderSecurity.ok)throw Error(folderSecurity.reason);}
 localCrypto=createLocalCrypto(dataRoot);app.once('will-quit',()=>localCrypto.destroy());
 projectSignatureTrust=require('./project-signature-trust.cjs').createProjectSignatureTrust({root:dataRoot,seal,unseal});
 vault=new Vault(dataRoot,seal,unseal);if(!profileId)launchTimezoneGate=require('./launch-timezone-gate.cjs').createLaunchTimezoneGate({vault,onChange:emit});
 if(!profileId)walletIdentityService=walletIdentity.createWalletIdentity({vault,getRuntime:id=>children.get(id),isTransitioning:id=>!!runtimes?.transition(id),readAccounts:id=>viewRequest(id,'wallet.identity.read'),changed:emit});
 if(!profileId){grokDispatch=require('./grok-dispatch.cjs').createGrokDispatch({appRoot,dataRoot,nodeExecutable:process.execPath});app.once('will-quit',()=>grokDispatch.close());workbuddyDispatch=require('./workbuddy-dispatch.cjs').createWorkBuddyDispatch({vault,seal,unseal});workspaceClient=new (require('./workspace-client.cjs').WorkspaceClient)({vault,seal,unseal});const workspaceRoot=path.join(dataRoot,'codex-workspace');fs.mkdirSync(workspaceRoot,{recursive:true});const handoffOptions={vault,seal,unseal,workspaceClient,workspaceRoot,changed:()=>emit('workspace'),dispatchWorkBuddy:input=>workbuddyDispatch.dispatch(input),dispatchGrok:input=>grokDispatch.dispatch(input),openExternal:async url=>{if(qa)throw Error('隔离检查不打开外部应用');await shell.openExternal(url);}};try{workspaceHandoff=require('./workspace-handoff.cjs').createWorkspaceHandoff({...handoffOptions,bridgePaths:{executable:process.execPath,cli:path.join(appRoot,'scripts/browserctl.cjs'),tools:path.join(appRoot,'app/agent-tools.mjs')}});}catch(error){if(error.code!=='HANDOFF_BRIDGE')throw error;workspaceHandoff=require('./workspace-handoff.cjs').createWorkspaceHandoff(handoffOptions);}subscriptionPreviews=require('./proxy-subscription.cjs').createSubscriptionPreviews();app.once('will-quit',()=>subscriptionPreviews.clear());}
 archiveLibrary=require('./archive-library.cjs').createArchiveLibrary({vault,isBusy:id=>children.has(id)||busy.has(id)||!!runtimes?.transition(id),changed:emit});
 if(!profileId){if(!vault.data.deviceId){vault.data.deviceId=id();vault.persist();}initializeWalletDefaults({vault,installWallet});autoBackup=createAutoBackup({vault,seal,unseal,children,busy,backup,emit,isClosing:()=>closing});batch=createBatch({vault,children,automate,emit,isClosing:()=>closing});}
 if(profileId){
  const profile=vault.get(profileId);profile.workspaceUrl=workspaceUrl(vault.data.workspaceUrl||'https://freenode.satloot.com/workspace/');const {createProfileBrowser}=require('./chromium-browser.cjs');browser=await createProfileBrowser({app,profile,folder:vault.folder(profileId),seal,unseal,signatureTrust:projectSignatureTrust,background,internalView:process.argv.includes('--internal'),snapshotOnly:process.argv.includes('--snapshot'),runtimeRole:process.argv.includes('--native-manual')?'manual':'ai',onMessage:m=>process.send?.(m)});
  if(process.argv.includes('--snapshot')){if(process.send)await new Promise((resolve,reject)=>process.send({type:'snapshot',cookies:browser.cookies},e=>e?reject(e):resolve()));app.quit();return;}
  process.once('disconnect',()=>browser.close().finally(()=>app.quit()));
  process.send?.({type:'ready'});process.on('message',async message=>{
   try{if(message.type==='close'){await browser.close();app.quit();}else if(message.type==='stop')await browser.stop();else if(message.type==='cancel-command')browser.agent?.cancelRequest(message.requestId);else if(message.type==='cancel-automation')browser.cancelRecipe?.(message.jobId,{reason:message.reason});else if(message.type==='site-logins'){browser.siteLogins?.configure(message.entries);}else if(message.type==='automation'){if(message.deadlineAt&&Date.now()>=message.deadlineAt)throw Object.assign(Error('流程请求已过期，未执行'),{code:'REQUEST_TIMEOUT'});await browser.run(message.recipe,message.secrets,{jobId:message.jobId,projectId:message.projectId,deadlineAt:message.deadlineAt});}else if(message.type==='wallet-export'){try{const result=await browser.exportRecovery(message);process.send?.({type:'view-response',requestId:message.requestId,result});}catch{process.send?.({type:'view-response',requestId:message.requestId,error:'本机私钥加密导出未完成'});}}else if(message.type==='agent-command'){try{if(process.argv.includes('--native-manual')&&!message.local&&!['tasks','metrics','release'].includes(message.action))throw Error('自动化只能在隔离后台执行');const result=message.local?await (message.action==='approve'?browser.agent.approve(message.input.id):browser.agent.localRelease(message.input.taskId)):await browser.agent.command(message.action,message.input,message.owner,message.secrets,{projectId:message.projectId,mode:message.mode,deadlineAt:message.deadlineAt,requestId:message.requestId});process.send?.({type:'view-response',requestId:message.requestId,result});}catch(e){process.send?.({type:'view-response',requestId:message.requestId,...errorResult(Object.assign(Error(redact(e.message,message.secrets)),{code:e.code,details:e.details}))});}}else if(message.type==='view-command'){try{if(message.deadlineAt&&Date.now()>=message.deadlineAt)throw Object.assign(Error('页内操作已过期，未执行'),{code:'REQUEST_TIMEOUT'});const result=message.action==='input'?await browser.view.input(message.input):await browser.view.command(message.action,{...message.input,requestDeadlineAt:message.deadlineAt});process.send?.({type:'view-response',requestId:message.requestId,result});}catch(e){process.send?.({type:'view-response',requestId:message.requestId,...errorResult(e)});}}}
   catch(e){process.send?.({type:'automation-error',jobId:message.jobId,text:redact(e.message,message.secrets||{}),code:e.code||'ACTION_FAILED'});}
  });
 return;
 }
 manager=new BrowserWindow({width:1380,height:920,minWidth:760,minHeight:600,show:false,focusable:false,skipTaskbar:background,backgroundColor:'#f6f7fb',autoHideMenuBar:true,title:'SATLOOT Browser · 环境管理',webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false,offscreen:qa}});
 manager.webContents.setWindowOpenHandler(()=>({action:'deny'}));manager.webContents.on('will-navigate',event=>event.preventDefault());
 automationDispatch=require('./automation-dispatch.cjs').createAutomationDispatch({get:id=>children.get(id),changed:emit});
 runtimes=require('./runtime-handoff.cjs').createRuntimeHandoff({get:id=>children.get(id),start:startProfile,close:closeProfile,occupied:async(id,rec,{requestContext}={})=>!!rec.recoveryStatus||automationDispatch.has(id)||[...rec.requests.values()].some(r=>!['native.layout','native.inactive','native.status','state','subscribe','handoff.check'].includes(r.kind))||(await viewRequest(id,'handoff.check',{},null,{requestContext})).occupied,onTransition:()=>emit()});
 nativeLayout=require('./native-layout.cjs').createNativeLayout({getClientSize:()=>{const [width,height]=manager.getContentSize();return {width,height};},canDisplay:()=>!manager.isDestroyed()&&manager.isVisible()&&!manager.isMinimized(),setLayout:async(id,layout)=>{const rec=children.get(id);if(!rec)return {visible:false};const visible=layout.visible&&!rec.privacyMode&&!rec.recoveryStatus&&(rec.role==='manual'||rec.viewState?.runtime?.sharedView===true||rec.humanControl?.active===true);return viewRequest(id,'native.layout',{...layout,visible});},getStatus:async id=>children.has(id)?viewRequest(id,'native.status'):{visible:false}});
 // A native child can own focus while Electron emits blur. Hiding it there
 // made manual Chrome appear frozen/blank. Minimize, route changes and AI
 // handoff have their own explicit hide paths.
 manager.on('minimize',()=>nativeLayout.hide().catch(()=>{}));
 ipcMain.handle('satloot:manager',async(event,{action,input={}})=>{
  if(event.sender!==manager.webContents||event.senderFrame!==manager.webContents.mainFrame)throw Error('网页无权访问环境管理');
  if(action==='workspace.signatureTrust.get'||action==='workspace.signatureTrust.set'){
   if(!input||Object.keys(input).some(k=>!['projectId','trusted'].includes(k))||typeof input.projectId!=='string')throw Error('签名设置参数不正确');
   if(!require('./project-catalog.cjs').projectCatalog(vault,workspaceClient.cached().snapshot).some(p=>p.id===input.projectId))throw Error('此项目尚未登记到本机');
   const result=action.endsWith('.set')?await projectSignatureTrust.set({...input,source:'local-manager'}):projectSignatureTrust.get(input.projectId);emit();return result;
  }
  return dispatch(action,input);
 });
 agentHost=require('./agent-host.cjs').createAgentHost({vault,children,currentEnvironment,unseal,onActivity:event=>workspaceHandoff?.activity(event),viewRequest,openProfile:(id,options)=>runtimes.ensure(id,'ai',options),openManualProfile:(id,options)=>runtimes.ensure(id,'manual',options),withRuntime:(id,fn,options)=>runtimes.run(id,'ai',fn,options),withMetadata:(id,fn,options)=>options?.control?runtimes.control(id,fn,options):runtimes.read(id,fn,options),dispatch,automate,cancelAutomation:(id,selector)=>automationDispatch.cancelMatching(id,selector),detachAutomation:id=>automationDispatch.detachSession(id),projectBound,entitlement:()=>require('./license.cjs').entitlement(require('./license-config.json'),vault.data.licenseCode,vault.data.deviceId)});
 controlServer=await require('./agent-rpc.cjs').listen({root:dataRoot,lifetimes:agentHost.lifetimes,handle:(job,transport)=>agentHost.execute(job,transport)});
 ownerControlServer=await require('./agent-rpc.cjs').listen({root:dataRoot,scope:'owner',lifetimes:agentHost.lifetimes,handle:(job,transport)=>agentHost.execute(job,transport)});app.once('will-quit',()=>{controlServer?.close();ownerControlServer?.close();});
 await manager.loadFile(path.join(appRoot,'dist','index.html'));
 // Background execution applies to browser tasks, never hides the user's
 // management window. Show without activation unless explicitly requested.
 if(!qa){if(process.argv.includes('--start-minimized'))await showQuietly(manager);else showRequested(manager,{activate:activationRequested(process.argv)});}
 else manager.setFocusable(true);
 if(process.argv.includes('--diagnose-manager')){
  setTimeout(async()=>{
   if(manager.isDestroyed())return;
   try{
    const ui=await manager.webContents.executeJavaScript('({ready:document.readyState,visible:document.visibilityState,rootChildren:document.querySelector("#root")?.children.length||0,buttons:document.querySelectorAll("button").length})');
    process.stdout.write(JSON.stringify({kind:'satloot-manager-health',version:app.getVersion(),visible:manager.isVisible(),minimized:manager.isMinimized(),focusable:manager.isFocusable(),focused:manager.isFocused(),rendererCrashed:manager.webContents.isCrashed(),ui})+'\n');
   }catch{process.stdout.write(JSON.stringify({kind:'satloot-manager-health',error:'UI_DIAGNOSTIC_UNAVAILABLE'})+'\n');}
  },800);
 }
 app.on('second-instance',(_,rawArgv,_workingDirectory,additionalData)=>{
  const argv=Array.isArray(additionalData?.satlootArguments)&&additionalData.satlootArguments.every(value=>typeof value==='string')?additionalData.satlootArguments:rawArgv;
  const j=argv[argv.indexOf('--request')+1];
  if(argv.includes('--request'))handleJob(j).catch(()=>{});
  else if(argv.includes('--open-environment'))openFromArguments(argv).catch(e=>audit('notice',null,e.message));
  else{
   if(!manager.isVisible())launchConfiguredStartup(argv);
   if(argv.includes('--workspace'))manager.webContents.send('satloot:workspace');
   if(!argv.includes('--background')){try{showRequested(manager,{activate:activationRequested(argv)});}catch(e){audit('notice',null,e.message);}}
  }
 });
 const jobs=path.join(dataRoot,'jobs');fs.mkdirSync(jobs,{recursive:true});for(const item of fs.readdirSync(jobs).filter(n=>/^[a-f0-9-]{36}\.running\.json$/.test(n))){const jobId=item.slice(0,-13);atomicJson(path.join(jobs,jobId+'.result.json'),{ok:false,error:'上次浏览器退出时流程仍在执行，请核对实际状态后再安排，不自动重试',at:now()});fs.renameSync(path.join(jobs,item),path.join(jobs,item+'.interrupted'));}
 const jobTimer=setInterval(()=>{for(const item of fs.readdirSync(jobs).filter(n=>/^[a-f0-9-]{36}\.request\.json$/.test(n)).slice(0,100))handleJob(item.slice(0,-13)).catch(()=>{});},600);jobTimer.unref();
 const request=arg('--request');if(request)handleJob(request).catch(()=>{});

 manager.on('close',event=>{if(!closing&&children.size){event.preventDefault();shutdown().catch(()=>{});}});
 app.on('window-all-closed',()=>{if(!children.size)app.quit();});
 if(process.argv.includes('--open-environment'))openFromArguments(process.argv).catch(e=>audit('notice',null,e.message));
 if(process.argv.includes('--workspace'))manager.webContents.send('satloot:workspace');
 launchConfiguredStartup(process.argv);
}
async function openFromArguments(argv){
 const get=name=>{const i=argv.indexOf(name);return i<0?null:argv[i+1];};
 const id=checkId(get('--open-environment')),url=get('--open-url');
 if(url){const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('网页地址不正确');}
 if(children.get(id)?.role==='ai')throw Error('请先结束这个环境的 Codex 任务，再交回手动');
 await openProfile(id);
 if(url)await viewRequest(id,'link',{url});
 showRequested(manager);
 manager.webContents.send('satloot:open',id);
}
async function shutdown(){closing=true;batch?.stop();try{for(const cid of children.keys())automationDispatch?.cancel(cid);for(const cid of [...children.keys()])await runtimes.close(cid);if(manager&&!manager.isDestroyed())manager.destroy();app.quit();}catch(e){closing=false;audit('notice',null,'环境尚未保存关闭：'+e.message);throw e;}}
async function exclusive(profileId,fn){if(busy.has(profileId))throw Error('此环境正在保存或迁移，请稍后重试');busy.add(profileId);emit();try{return await fn();}finally{busy.delete(profileId);emit();}}
function spawnChild(profileId,extra=[],environment={}){const child=spawn(process.execPath,[appRoot,'--profile',profileId,...extra],{cwd:appRoot,windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],env:{...process.env,...environment,ELECTRON_RUN_AS_NODE:undefined}});let stderr='';child.stderr.on('data',c=>{stderr=(stderr+c.toString()).slice(-2000);});return child;}
async function openProfile(profileId){return runtimes.serialize(profileId,async()=>{const rec=children.get(profileId);if(rec){await rec.ready;return {ok:true,role:rec.role};}return startProfile(profileId,'manual');});}
async function startProfile(profileId,role='ai'){checkId(profileId);if(busy.has(profileId))throw Error('环境正在备份或恢复');if(children.has(profileId)){await children.get(profileId).ready;return {alreadyRunning:true};}vault.get(profileId);await launchTimezoneGate.beforeOpen(profileId);runtimeErrors.delete(profileId);const env={SATLOOT_NATIVE_UI_PARENT:manager.getNativeWindowHandle().readBigUInt64LE().toString(),SATLOOT_NATIVE_UI_PID:String(process.pid)};const child=spawnChild(profileId,['--internal','--background',...(role==='manual'?['--native-manual']:[])],env);const record={child,role,startupStatus:{label:'正在启动浏览器环境'},automation:null,viewState:null,requests:new Map()};children.set(profileId,record);emit();
 child.on('exit',code=>{if(children.get(profileId)!==record)return;if(code===0){try{const p=vault.get(profileId),rows=require('./extension-preferences.cjs').configuredState(vault.folder(profileId),p.extensions),extensionState=require('./extension-state.cjs'),next=extensionState.mergeExtensionObservations(p.extensions,extensionState.extensionObservations(rows));if(JSON.stringify(next)!==JSON.stringify(p.extensions))vault.updateExtensions(profileId,next);}catch{audit('notice',profileId,'Chrome 已关闭，扩展状态尚未同步，请重新打开扩展页核对');}}for(const req of record.requests.values()){clearTimeout(req.timer);req.reject(Error('环境已关闭'));}record.requests.clear();if(viewedProfile===profileId)viewedProfile=null;if(desiredViewedProfile===profileId)desiredViewedProfile=null;automationDispatch?.exited(profileId,record);children.delete(profileId);if(code!==0){const text=record.lastError||'浏览器异常退出（'+code+'），请重新打开；环境数据保留';runtimeErrors.set(profileId,text);audit('runtime-error',profileId,text);}else{runtimeErrors.delete(profileId);audit('closed',profileId,'环境已关闭，数据保存在本机');}});
 child.on('message',m=>{if(children.get(profileId)!==record)return;if(m.type==='startup-error'||m.type==='runtime-error'){record.lastError=plain(m.text||'浏览器启动或运行失败',500);return;}if(m.type==='startup-progress'){record.startupStatus={label:String(m.label||'正在启动浏览器环境')};emit();return;}if(m.type==='ready'){record.startupStatus=null;configureSiteLogins(profileId);emit();}if(m.type==='extension-state'){const p=vault.get(profileId);const next=require('./extension-state.cjs').mergeExtensionObservations(p.extensions,m.extensions||[]);if(JSON.stringify(next)!==JSON.stringify(p.extensions))vault.updateExtensions(profileId,next);emit();return;}if(m.type==='view-response'){childChannel.receiveChild(record,m);return;}if(m.type==='recovery-progress'){record.recoveryLastStage=m.label;if(record.recoveryStatus)record.recoveryStatus.label=m.label;emit();return;}if(m.type==='view-privacy'){record.privacyMode=m.private;emit();return;}if(m.type==='view-frame'){if(record.privacyMode){record.blockedPrivateFrames=(record.blockedPrivateFrames||0)+1;return;}if(viewedProfile===profileId&&manager&&!manager.isDestroyed())manager.webContents.send('satloot:view',{...m,profileId});return;}if(m.type==='upload-requests'){record.uploadRequests=m.requests;emit();return;}if(m.type==='view-state'){record.viewState=m.state;emit();return;}if(m.type==='human-control'){record.humanControl=m.state;emit();return;}if(m.type==='agent-status'){record.agentStatus=m.status;emit();return;}if(['automation-progress','automation-result','automation-error'].includes(m.type)){if(record.recoveryStatus)return;automationDispatch?.receive(profileId,m);if(m.type==='automation-error')audit('automation-error',profileId,m.text);if(m.type==='automation-result')audit('automation',profileId,'流程已完成');return;}if(m.type==='notice')audit('notice',profileId,m.text);});
 await (record.ready=new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('环境启动超时，请检查代理或扩展')),90000);const receive=m=>{if(m.type==='startup-error'){clearTimeout(timeout);child.off('message',receive);reject(Object.assign(Error(m.text),{code:m.code}));return;}if(m.type==='ready'){clearTimeout(timeout);child.off('message',receive);resolve();}};child.on('message',receive);child.once('error',e=>{clearTimeout(timeout);reject(e);});child.once('exit',code=>{clearTimeout(timeout);reject(Error('环境未能启动（'+code+'）'));});}));audit('opened',profileId,'环境已启动');return {ok:true};
}
async function viewRequest(profileId,action,input={},agentOptions=null,transport={}){const rec=children.get(checkId(profileId));if(!rec)throw Error('请先打开这个环境');return childChannel.requestChild(rec,{action,input,agentOptions,...transport});}
async function closeProfile(profileId,{skipBackup=false}={}){const record=children.get(profileId);if(!record)return;await require('./graceful-close.cjs').waitForGracefulClose(record.child);if(!skipBackup)await autoBackup?.enqueue(profileId,{force:true});}
function stopped(profileId){if(children.has(profileId))throw Error('请先关闭环境，确保网站和扩展数据完整保存');if(busy.has(profileId))throw Error('环境正在处理其他操作');}
async function snapshot(profileId){const child=spawnChild(profileId,['--snapshot','--background']);let cookies;await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('读取环境 Cookie 超时')),30000);child.on('message',m=>{if(m.type==='snapshot')cookies=m.cookies;});child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);code===0&&cookies?resolve():reject(Error('Cookie 快照未能完成'));});});return cookies;}
async function backup(profileId,password,includeSecrets=false){stopped(profileId);return exclusive(profileId,async()=>{const profile=vault.get(profileId);const cookies=await snapshot(profileId);const files=collectFiles(vault.folder(profileId));const payload={format:'satloot-browser',version:1,createdAt:now(),engine:browserEngine,profile,files,cookies,aiState:require('./agent-state.cjs').exportAgentState(vault.folder(profileId),unseal),recipes:vault.data.recipes?.[profileId]||[],automationSecrets:includeSecrets&&vault.data.automationSecrets?.[profileId]?unseal(vault.data.automationSecrets[profileId]):{},sitePasswordBindings:includeSecrets?(vault.data.sitePasswordBindings?.[profileId]||[]):[]};const bytes=encryptPackage(payload,password);const backupId=id(),file=path.join(dataRoot,'backups',backupId+'.slb');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});const entry={id:backupId,profileId,name:profile.name,createdAt:payload.createdAt,size:bytes.length,includesSecrets:includeSecrets,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};vault.data.backups.unshift(entry);vault.persist();audit('backup',profileId,'已创建加密迁移包');return entry;});}
async function restore(bytes,password){const payload=decryptPackage(bytes,password);const websiteBindings=require('./site-password-vault.cjs').migratedBindings(payload.sitePasswordBindings,payload.automationSecrets,'pending-import');const original=vault.addImported({...payload.profile,name:payload.profile.name+' · 已迁入'});const folder=vault.folder(original.id);try{restoreFiles(folder,payload.files);require('./agent-state.cjs').importAgentState(folder,payload.aiState,seal);const localState=path.join(folder,'browser','chromium','Local State');if(fs.existsSync(localState)){const state=JSON.parse(fs.readFileSync(localState,'utf8'));delete state.os_crypt;fs.writeFileSync(localState,JSON.stringify(state));}fs.writeFileSync(path.join(folder,'.pending-cookies.enc'),seal(payload.cookies),{mode:0o600});const recipes=(payload.recipes||[]).map(r=>normalizeRecipe({...r,id:id(),enabled:false,allowWorkspace:false,ownerApproved:false}));vault.data.recipes??={};vault.data.recipes[original.id]=recipes;if(payload.automationSecrets&&Object.keys(payload.automationSecrets).length){vault.data.automationSecrets??={};vault.data.automationSecrets[original.id]=seal(payload.automationSecrets);}if(websiteBindings.length)vault.data.sitePasswordBindings={...(vault.data.sitePasswordBindings||{}),[original.id]:websiteBindings.map(entry=>({...entry,profileId:original.id}))};vault.persist();audit('restore',original.id,'迁入新环境；扩展和自动化等待你确认启用');return {id:original.id,name:original.name};}catch(e){vault.data.profiles=vault.data.profiles.filter(p=>p.id!==original.id);vault.persist();throw e;}}
function cloud(){if(!vault.data.cloud)throw Error('请先配置云端服务器');return new CloudClient({url:vault.data.cloud.url,token:unseal(vault.data.cloud.token)},qa);}
async function automate(profileId,recipeId,options={}){return runtimes.run(profileId,'ai',()=>runAutomation(profileId,recipeId,options),options);}
async function runAutomation(profileId,recipeId,options={}){const recipe=(vault.data.recipes?.[profileId]||[]).find(x=>x.id===recipeId);if(!recipe?.enabled)throw Error('流程不存在或未启用');const secrets=vault.data.automationSecrets?.[profileId]?unseal(vault.data.automationSecrets[profileId]):{};return automationDispatch.run(profileId,recipe,secrets,options);}
async function dispatch(action,input){
 const entitlement=require('./license.cjs').entitlement(require('./license-config.json'),vault.data.licenseCode,vault.data.deviceId);if(entitlement.requiresActivation&&!entitlement.valid&&!/^(state|license\.activate|folder\.open|backup\.|recovery\.|cloud\.|profile\.close|secret\.)/.test(action))throw Error('此发行版需要授权码；备份和数据导出仍然可用');
 if(action==='license.activate'){if(entitlement.requiresActivation&&!require('./license.cjs').verifyLicense(input.code,{publicKey:require('./license-config.json').publicKey,deviceId:vault.data.deviceId}).valid)throw Error('授权码无效、已到期或不适用于这台设备');vault.data.licenseCode=String(input.code||'');vault.persist();emit();return {ok:true};}
 if(action==='state')return state();
 if(action==='xPanel.status')return require('./bundled-x-panel.cjs').status({vault,profileId:checkId(input.id),appRoot});
 if(action==='xPanel.install'){
  checkId(input.id);return runtimes.serialize(input.id,async()=>{
   input.requestContext?.throwIfCancelled('x-panel-before-install');
   stopped(input.id);const result=require('./bundled-x-panel.cjs').install({vault,profileId:input.id,appRoot,installExtension});
   emit();return result;
  },{requestContext:input.requestContext});
 }
 if(action==='environment.select'){const result=currentEnvironment.select(checkId(input.id));emit();return result;}
 if(/^wallet\.identity\.(get|save|clear|read)$/.test(action))return walletIdentityService[action.split('.').at(-1)](input);
 if(action==='profile.move'){const result=require('./profile-order.cjs').moveProfile(vault,input);if(result.changed)emit();return result;}
 if(action==='startup.get')return startupSettings.read(vault);
 if(action==='startup.save'){const result=startupSettings.save(vault,input);emit();return result;}
 if(action==='startup.menu'){
  const template=startupActions.menuTemplate({profiles:vault.list(),current:startupSettings.read(vault),profileId:checkId(input.profileId),save:value=>{try{startupSettings.save(vault,value);emit();}catch(error){audit('notice',input.profileId,error.message);}},openSettings:()=>manager.webContents.send('satloot:startup-settings'),move:input=>{try{if(require('./profile-order.cjs').moveProfile(vault,input).changed)emit();}catch(error){audit('notice',input.id,error.message);}}});
  if(!qa){const [width,height]=manager.getContentSize(),x=Math.max(0,Math.min(width,Math.round(Number(input.x)||0))),y=Math.max(0,Math.min(height,Math.round(Number(input.y)||0)));Menu.buildFromTemplate(template).popup({window:manager,x,y});}
  return {ok:true,items:template.map(({label,type,checked,enabled})=>({label,type,checked,enabled}))};
 }
 if(action==='workspace.handoff.environment')return require('./handoff-environment.cjs').createHandoffEnvironmentOpener({get:input=>workspaceHandoff.get(input),open:openProfile,show:()=>showRequested(manager),select:id=>manager.webContents.send('satloot:open',id)})(input);
 if(/^workspace\.handoff\.(listProgress|recordProgress|openProgressConversation)$/.test(action)){try{const method=action.split('.').at(-1),result=await workspaceHandoff[method](input);if(method==='recordProgress')emit('workspace');return result;}catch(error){return errorResult(error);}}
 if(/^workspace\.handoff\.(prepare|open|list|get|report|continueCodex|historyDetail|conversations|setConversation|route|inventory)$/.test(action)){const method=action.split('.').at(-1);const result=await workspaceHandoff[method](input);if(!['get','list','conversations','inventory'].includes(method))emit('workspace');return result;}
 if(['workspace.local','workspace.connect','workspace.sync','workspace.disconnect','workspace.mutate','workspace.bind'].includes(action)){
  try{
   if(action==='workspace.local')return workspaceHandoff.projectProgress(workspaceClient.cached());
   let result;
   if(action==='workspace.connect')result=await workspaceClient.connect(input);
   if(action==='workspace.sync')result=await workspaceClient.sync();
   if(action==='workspace.disconnect')result=await workspaceClient.disconnect();
   if(action==='workspace.mutate')result=await workspaceClient.request(input.action,input.body);
   if(action==='workspace.bind')result=require('./project-catalog.cjs').bindProject(vault,workspaceClient.cached().snapshot,input);
   emit('workspace');return result?.snapshot?workspaceHandoff.projectProgress(result):result;
  }catch(error){emit('workspace');return {ok:false,error:error.message,status:error.status||0,code:error.code||''};}
 }
 if(action==='archive.list')return archiveLibrary.list();
 if(action==='archive.prepareDelete')return archiveLibrary.prepare(input.ids);
 if(action==='archive.delete')return archiveLibrary.remove(input.token);
 if(action==='archive.restore')return archiveLibrary.restore(input.id);
 if(action==='archive.folder'){const folder=archiveLibrary.folder(input.id);fs.mkdirSync(folder,{recursive:true});if(!qa){const error=await shell.openPath(folder);if(error)throw Error('归档目录无法打开');}return {ok:true,path:folder};}
 if(action==='ai.status')return {profiles:vault.list().map(p=>agentHost.inventory(p.id))};
 if(action==='browser.preview'){checkId(input.id);if(children.get(input.id)?.role!=='ai')throw Error('请在后台环境查看预览；不会自动切换浏览器');if(children.get(input.id)?.privacyMode)throw Error('敏感操作期间不显示画面');return runtimes.read(input.id,()=>viewRequest(input.id,'background.preview',{pageId:input.pageId,controlId:input.controlId}));}
 if(/^browser\.human\.(begin|end)$/.test(action)){
  checkId(input.id);const record=children.get(input.id);if(record?.role!=='ai')throw Error('请在已有后台环境接手，不会自动启动或切换环境');
  if(record.privacyMode||record.recoveryStatus)throw Error('敏感导出期间不能接手，请等待完成');
  const method=action.split('.').at(-1),invoke=()=>viewRequest(input.id,'human.'+method,input);
  return runtimes.control(input.id,invoke);
 }
 if(action==='ai.approve'||action==='ai.release'){checkId(input.profileId);return runtimes.control(input.profileId,()=>viewRequest(input.profileId,action==='ai.approve'?'approve':'release',{id:input.approvalId,taskId:input.taskId},{local:true}));}
 if(action==='runtime.ai'||action==='runtime.manual'){checkId(input.id);await runtimes.ensure(input.id,action==='runtime.ai'?'ai':'manual');return {ok:true};}
 if(action==='native.attach'){checkId(input.id);return nativeLayout.attach(input.id,{requestId:input.requestId,ready:async()=>{const record=children.get(input.id);await record?.ready;if(!record||children.get(input.id)!==record||!(record.role==='manual'||record.viewState?.runtime?.sharedView===true||record.humanControl?.active===true)||runtimes.transition(input.id))throw Error('请先点击接手操作，环境正在后台或切换中');}});}
 if(action==='native.layout')return nativeLayout.layout(input);
 if(action==='native.status')return nativeLayout.status(input);
 if(action==='native.detach')return nativeLayout.detach(input);
 if(action==='ai.inbox'){const folder=path.join(vault.folder(checkId(input.profileId)),'Transfers','Inbox');fs.mkdirSync(folder,{recursive:true});if(!qa)await shell.openPath(folder);return {path:folder};}
 if(action==='grok.status')return grokDispatch.status();
 if(action==='grok.cancel'){const detail=workspaceHandoff.historyDetail({handoffId:input.handoffId});if(detail.handoff.client!=='grok')throw Error('此记录不是 Grok 任务');const result=await grokDispatch.cancel(input.handoffId);workspaceHandoff.report({handoffId:input.handoffId,status:'needs_user',result:'用户已请求停止 Grok 任务；在途操作可能已执行，请核对实际页面后继续。'});emit();return result;}
 if(action==='execution.rules')return require('./execution-rules.cjs').snapshot();
 if(action==='workbuddy.dispatchStatus')return workbuddyDispatch.status();
 if(action==='workbuddy.dispatchConfigure'){const result=workbuddyDispatch.configure(input);emit();return result;}
 if(action==='workbuddy.status')return require('./codex-connection.cjs').status(dataRoot,'workbuddy');
 if(action==='workbuddy.connect'){const result=require('./workbuddy-connection.cjs').configure({appRoot,executable:process.execPath,dataRoot,electron:true});emit();return result;}
 if(action==='codex.status')return require('./codex-connection.cjs').status(dataRoot);
 if(action==='codex.connect'){const {promisify}=require('node:util'),{execFile}=require('node:child_process');const r=await promisify(execFile)(process.execPath,[path.join(appRoot,'scripts','connect-codex.cjs')],{windowsHide:true,timeout:25000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});const result=JSON.parse(r.stdout);if(!result.ok)throw Error(result.error);emit();return result;}
 if(action==='onboarding.done'){vault.data.onboardingDone=true;vault.persist();emit();return {ok:true};}
 if(action==='backup.bundle.restore')return restoreBundle(input);
 if(action==='batch.start')return batch.start(input);
 if(action==='batch.stop')return batch.stop();
 if(action==='browser.subscribe'){checkId(input.id);if(!input.enabled)return {ok:true};if(!children.has(input.id))await openProfile(input.id);return runtimes.serialize(input.id,async()=>{await children.get(input.id)?.ready;return viewRequest(input.id,'state');});}
 if(action==='files.folder'){const folder=path.join(vault.folder(checkId(input.id)),'Transfers','Inbox');vault.get(input.id);fs.mkdirSync(folder,{recursive:true});const error=await shell.openPath(folder);if(error)throw Error('上传区暂时无法打开');return {ok:true};}
 if(action==='files.cancel')return runtimes.serialize(input.id,()=>viewRequest(input.id,'files.select',{requestId:input.requestId,cancel:true}));
 if(action==='files.choose')return runtimes.serialize(input.id,async()=>{
  checkId(input.id);vault.get(input.id);const rec=children.get(input.id);
  if(input.requestId){if(rec?.role!=='manual')throw Error('这个文件选择已结束，请回到手动网页重新点击上传');const pending=await viewRequest(input.id,'files.pending');if(!pending.requests.some(r=>r.id===input.requestId))throw Error('网页已变化，请重新点击网页上传按钮');}
  const picked=await dialog.showOpenDialog(manager,{title:input.requestId?'选择要交给当前网页的文件':'添加到此环境的上传区',properties:['openFile',...(input.multiple===false?[]:['multiSelections'])]});
  if(picked.canceled||!picked.filePaths.length)return {ok:true,canceled:true};
  const result=require('./local-upload.cjs').importSelectedFiles({folder:vault.folder(input.id),dataRoot,paths:picked.filePaths});
  if(input.requestId){if(children.get(input.id)!==rec)throw Error('环境已变化，文件已留在上传区，请重新选择网页上传');return viewRequest(input.id,'files.select',{requestId:input.requestId,names:result.files.map(f=>f.name)});}
  return result;
 });
 if(action==='browser.command'){if(!['state','link','dialog'].includes(input.command))throw Error('请使用 Chrome 原生工具栏');return runtimes.serialize(input.id,async()=>{const rec=children.get(input.id);if(input.command!=='state'&&rec?.role!=='manual')throw Error('请等 Codex 任务结束，再交回手动操作');return viewRequest(input.id,input.command,input.value||{});});}
 if(action==='browser.task-group-control'){checkId(input.id);if(typeof input.taskId!=='string'||!['pause','resume','select'].includes(input.action))throw Error('任务组操作不正确');return runtimes.control(input.id,()=>{const rec=children.get(input.id);if(!rec||rec.role!=='ai')throw Error('此环境尚无可控制的 AI 任务组');return viewRequest(input.id,'task-group-control',{taskId:input.taskId,action:input.action});});}
 if(action==='proxy.subscription.preview')return subscriptionPreviews.preview(input);
 if(action==='proxy.import'){const parsed=parseBatch(input.previewId?subscriptionPreviews.consume(input.previewId):input.text);vault.data.proxies??=[];const known=new Set(vault.data.proxies.map(n=>unseal(n.secret)));let added=0,ids=[];for(const node of parsed.nodes){if(known.has(node.uri)){const old=vault.data.proxies.find(n=>unseal(n.secret)===node.uri);if(old)ids.push(old.id);continue;}const nodeId=id();ids.push(nodeId);vault.data.proxies.push({id:nodeId,name:node.name,type:node.type,encryptedTransport:node.encryptedTransport,createdAt:now(),secret:seal(node.uri)});known.add(node.uri);added++;}vault.persist();audit('proxy',null,'已导入 '+added+' 条线路，认证信息本机加密');return {added,ids,duplicates:parsed.nodes.length-added,errors:parsed.errors};}
 if(action==='proxy.select')return runtimes.serialize(input.id,async()=>{const p=vault.get(input.id),record=children.get(p.id);if(record&&(record.recoveryStatus||record.automation?.status==='running'||(await viewRequest(p.id,'handoff.check')).occupied))throw Error('环境有任务或弹窗未结束，请先完成后切换线路');if(input.proxyId&&!(vault.data.proxies||[]).some(n=>n.id===input.proxyId))throw Error('线路不存在');const role=record?.role;if(record)await closeProfile(p.id);vault.save({...p,proxyId:input.proxyId||'',proxy:input.proxyId?{server:''}:p.proxy});if(role)await startProfile(p.id,role);emit();return {ok:true};});
 if(action==='profile.timezone.preview')return runtimes.serialize(input.id,async()=>{stopped(input.id);return require('./timezone-policy.cjs').previewTimezoneChange(vault,input);});
 if(action==='profile.save'){
  const save=async()=>{if(!input.id&&input.fingerprint?.mode!=='kernel')throw Error('请为新环境选择 SATLOOT Chromium。');if(input.id)stopped(input.id);if(!input.id&&input.fingerprint?.mode==='kernel'){const status=await nativeKernelMonitor.verify();if(!status.available)throw Error(status.reason);if(!status.capabilities?.includes('virtual-hardware-v1'))throw Error('虚拟硬件内核正在准备，请完成更新后创建');}const prepared=input.id?input:await require('./timezone-create.cjs').prepareNewProfileTimezone({vault,input});if(input.id)stopped(input.id);const p=vault.save(prepared);if(!input.id&&p.defaultWallets!==false)ensureDefaultWallets(p.id);audit('saved',p.id,'环境配置已保存');return {id:p.id};};
  return input.id?runtimes.serialize(input.id,save):save();
 }
 if(action==='fingerprint.generate')return {fingerprint:require('./virtual-hardware.cjs').generateVirtualFingerprint(input.fingerprint||{})};
 if(action==='profile.timezone.confirmOpen')return runtimes.serialize(input.id,async()=>{stopped(input.id);launchTimezoneGate.confirm(input);return startProfile(input.id,'manual');});
 if(action==='profile.open')return openProfile(input.id);
 if(action==='profile.close'){automationDispatch.cancel(input.id);await runtimes.close(input.id);return {ok:true};}
 if(action==='profile.clone'){
  profileClone??=createProfileClone({vault,runtimes,get:id=>children.get(id),close:closeProfile,exclusive,seal,unseal,isBusy:id=>busy.has(id),
   occupied:async(id,rec)=>!!rec.recoveryStatus||automationDispatch.has(id)||[...rec.requests.values()].some(r=>!['native.layout','native.inactive','native.status','state','subscribe','handoff.check'].includes(r.kind))||(await viewRequest(id,'handoff.check')).occupied,
   onProgress:(id,progress)=>{if(progress)profileCopyProgress.set(id,progress);else profileCopyProgress.delete(id);emit();},changed:emit});
  return profileClone(input);
 }
 if(action==='profile.archive')return require('./profile-archive.cjs').createProfileArchive({vault,runtimes,get:id=>children.get(id),occupied:async(id,rec)=>!!rec.recoveryStatus||rec.automation?.status==='running'||rec.agentStatus?.status==='running'||(await viewRequest(id,'handoff.check')).occupied,close:closeProfile,isBusy:id=>busy.has(id),onArchived:id=>audit('archive',id,'环境已保存并归档，钱包与网站数据仍保留在本机')})(input);
 if(action==='profile.duplicate'){const source=vault.get(input.id);delete source.id;if(source.fingerprint?.mode==='privacy')throw Error('旧内核已移除，请新建 Chrome 环境');if(source.fingerprint?.mode==='kernel'){const status=await nativeKernelMonitor.verify();if(!status.available)throw Error(status.reason);if(!status.capabilities?.includes('virtual-hardware-v1'))throw Error('虚拟硬件内核正在准备，请完成更新后创建');}source.fingerprint={...source.fingerprint,mode:['protected','kernel'].includes(source.fingerprint?.mode)?source.fingerprint.mode:'native'};delete source.fingerprint.seed;if(source.fingerprint.mode==='kernel')source.fingerprint=require('./virtual-hardware.cjs').generateVirtualFingerprint(source.fingerprint);source.name+=' · 新环境';source.extensions=[];const p=vault.save(source);if(p.defaultWallets!==false)ensureDefaultWallets(p.id);audit('duplicate',p.id,'已复制配置，新环境没有原环境的 Cookie 或网站数据');return {id:p.id};}
 if(action==='extensions.install'){stopped(input.id);const r=await dialog.showOpenDialog(manager,{title:'选择已解压的扩展目录',properties:['openDirectory']});if(r.canceled)return null;return installExtension(input.id,r.filePaths[0]);}
 if(action==='binance.install')throw Error('公开版不附带此扩展。');
 if(action==='metamask.install'){stopped(input.id);const p=vault.get(input.id);if(p.extensions.some(e=>e.provider==='metamask'))throw Error('这个环境已经安装小狐狸');installExtension(input.id,path.join(appRoot,'vendor','metamask'));const next=vault.get(input.id);const ext=next.extensions.at(-1);ext.provider='metamask';ext.name='MetaMask 小狐狸';vault.updateExtensions(input.id,next.extensions);emit();return {ok:true};}
 if(action==='unisat.install'){stopped(input.id);const p=vault.get(input.id);if(p.extensions.some(e=>e.provider==='unisat'))throw Error('这个环境已经安装 UniSat');installExtension(input.id,path.join(appRoot,'vendor','unisat'));const next=vault.get(input.id);const ext=next.extensions.at(-1);ext.provider='unisat';ext.name='UniSat 比特币钱包';vault.updateExtensions(input.id,next.extensions);emit();return {ok:true};}
 if(action==='unisat.configure')return configureWallet(input,'unisat');
 if(action==='metamask.configure')return configureWallet(input,'metamask');
 if(action==='extensions.catalog'){
  const profile=vault.get(checkId(input.id)),rec=children.get(input.id),result=nativeExtensionCatalog(input.id);
  let managedExtensions=profile.extensions.filter(extension=>extension.storage!=='chrome-native'),source='last-observed';
  try{
   if(rec&&rec.role!=='manual'){
    await rec.ready;const snapshot=await viewRequest(input.id,'extensions.snapshot');
    if(!Array.isArray(snapshot.managedExtensions))throw Error('扩展状态未完整返回');
    managedExtensions=snapshot.managedExtensions;source=snapshot.source;
   }else if(!rec){
    const state=require('./extension-state.cjs'),rows=require('./extension-preferences.cjs').configuredState(vault.folder(profile.id),managedExtensions);
    managedExtensions=state.mergeExtensionObservations(managedExtensions,state.extensionObservations(rows));source='closed-browser-metadata';
   }
  }catch{result.complete=false;result.warnings.push({code:'managed-state-unavailable'});}
  return {...result,managedExtensions,managedSource:source};
 }
 if(action==='extensions.manage'){checkId(input.id);return runtimes.serialize(input.id,async()=>{const rec=children.get(input.id);if(!rec||!(rec.role==='manual'||rec.viewState?.runtime?.sharedView===true))throw Error('请先打开此环境并等待浏览器显示就绪');if(input.chromeId&&!nativeExtensionCatalog(input.id).nativeExtensions.some(e=>e.chromeId===input.chromeId&&e.available))throw Error('原生扩展已变化，请刷新列表');await rec.ready;return viewRequest(input.id,'extensions.manage',{extensionId:input.extensionId,chromeId:input.chromeId});});}
 if(action==='extensions.toggle')return require('./extension-settings.cjs').createExtensionSettings({vault,runtimes,get:id=>children.get(id),occupied:async(id,rec)=>!!rec.recoveryStatus||rec.automation?.status==='running'||(await viewRequest(id,'handoff.check')).occupied,close:closeProfile,start:startProfile,isBusy:id=>busy.has(id),emit})(input);
 if(action==='recovery.export')return recoveryExport(input);
 if(action==='recovery.open')return recoveryOpen(input);
 if(action==='backup.auto.save')return autoBackup.save(input);
 if(action==='backup.bundle')return backupBundle(input);
 if(action==='backup.create')return backup(input.id,input.password,!!input.includeSecrets);
 if(action==='backup.export'){const b=vault.data.backups.find(x=>x.id===input.id);if(!b)throw Error('备份不存在');const r=await dialog.showSaveDialog(manager,{title:'导出加密迁移包',defaultPath:b.name.replace(/[<>:"/\\|?*]/g,'_')+'.slb',filters:[{name:'SATLOOT 加密备份',extensions:['slb']}]});if(r.canceled)return null;fs.copyFileSync(path.join(dataRoot,'backups',b.id+'.slb'),r.filePath);return {ok:true};}
 if(action==='backup.import'){const r=await dialog.showOpenDialog(manager,{title:'选择加密迁移包',properties:['openFile'],filters:[{name:'SATLOOT 加密备份',extensions:['slb']}]});if(r.canceled)return null;if(fs.statSync(r.filePaths[0]).size>MAX_PACKAGE)throw Error('备份文件过大');return restore(fs.readFileSync(r.filePaths[0]),input.password);}
 if(action==='cloud.save'){const c=new CloudClient({url:input.url,token:input.token|| (vault.data.cloud?unseal(vault.data.cloud.token):'')},qa);await c.health();vault.data.cloud={url:c.base,token:seal(c.token)};vault.persist();emit();return {ok:true};}
 if(action==='cloud.list')return cloud().list();
 if(action==='cloud.upload'){const b=vault.data.backups.find(x=>x.id===input.id);if(!b)throw Error('备份不存在');const result=await cloud().upload(b.id,fs.readFileSync(path.join(dataRoot,'backups',b.id+'.slb')));audit('cloud',b.profileId,'加密备份已上传');return result;}
 if(action==='cloud.restore'){const bytes=await cloud().download(input.id);return restore(bytes,input.password);}
 if(['sitePassword.prompt','sitePassword.status','sitePassword.list','sitePassword.promptState','sitePassword.save','sitePassword.fill'].includes(action)){sitePasswordVault ||= require('./site-password-vault.cjs').createSitePasswordVault({vault,seal,unseal,available:()=>!!manager&&!manager.isDestroyed()&&manager.isVisible()&&!manager.isMinimized(),notify:request=>manager.webContents.send('satloot:site-password-prompt',request),fillBound:fillBoundSitePassword,changed:emit});try{return await sitePasswordVault[action.split('.').at(-1)](input);}catch(error){return require('./site-password-vault.cjs').safeError(error);}}
 if(action==='siteLogin.preview'||action==='siteLogin.capture'){siteLoginManager ||= require('./quip-account-login.cjs').createSiteLoginManager({vault,seal,unseal,getRecord:id=>children.get(id),read:(id,fn)=>runtimes.read(id,fn),view:viewRequest,changed:emit,configure:configureSiteLogins});return siteLoginManager[action.split('.').at(-1)](input);}
 if(action==='recipe.save'){vault.get(input.profileId);const recipe=normalizeRecipe({...input,ownerApproved:input._fromAgent!==true});vault.data.recipes??={};const list=vault.data.recipes[input.profileId]??=[];const i=list.findIndex(r=>r.id===recipe.id);if(i<0)list.push(recipe);else list[i]=recipe;vault.persist();configureSiteLogins(input.profileId);emit();return {id:recipe.id};}
 if(action==='recipe.run')return automate(input.profileId,input.recipeId);
 if(action==='recipe.stop')return automationDispatch.cancel(input.profileId,input.jobId||input.taskId);
 if(action==='secret.save'){if(/^site-web-/i.test(input.name||''))throw Error('网站密码请使用“保存网站密码”，并绑定 HTTPS 网站和账号');const automationSecrets=require('./site-password-vault.cjs').encryptedSecrets(vault,seal,unseal,input.profileId,input.name,input.value);vault.commit({...vault.data,automationSecrets});configureSiteLogins(input.profileId);audit('secret',input.profileId,'加密凭据已保存（内容不记录）');return {ok:true};}
 if(action==='secret.delete'){vault.get(input.profileId);const s=unseal(vault.data.automationSecrets?.[input.profileId]||seal({}));delete s[input.name];const bindings={...(vault.data.sitePasswordBindings||{})};bindings[input.profileId]=(bindings[input.profileId]||[]).filter(x=>x.secretName!==input.name);vault.commit({...vault.data,automationSecrets:{...(vault.data.automationSecrets||{}),[input.profileId]:seal(s)},sitePasswordBindings:bindings});configureSiteLogins(input.profileId);emit();return {ok:true};}
 if(action==='workspace.save'){vault.data.workspaceUrl=workspaceUrl(input.url);vault.persist();emit();return {ok:true};}
 if(action==='workspace.open'){manager.webContents.send('satloot:workspace');return {ok:true,local:true};}
 if(action==='folder.open'){if(!qa)await shell.openPath(dataRoot);return {ok:true};}
 throw Error('不支持的操作');
}
async function fillBoundSitePassword(binding,value){
 const record=children.get(binding.profileId);if(!record||record.role!=='ai'||!record.child.connected)throw Error('请先打开此环境的 AI 登录页；不会自动接管或重启');
 if(busy.has(binding.profileId)||automationDispatch.has(binding.profileId)||record.agentStatus?.status==='running'||record.automation?.status==='running'||record.recoveryStatus)throw Error('环境正在执行任务，请先结束再填写');
 const pageId=record.viewState?.activePageId;if(!pageId)throw Error('当前登录页不可用');
 return runtimes.read(binding.profileId,async()=>{if((await viewRequest(binding.profileId,'handoff.check')).occupied)throw Error('当前环境仍被任务占用');if(children.get(binding.profileId)!==record||record.viewState?.activePageId!==pageId)throw Error('当前网页已变化');const result=await viewRequest(binding.profileId,'sitePassword.fill',{pageId,binding,value});if(children.get(binding.profileId)!==record||record.viewState?.activePageId!==pageId)throw Error('当前网页已变化，请核对实际填写状态');return result;});
}
function configureSiteLogins(profileId){const record=children.get(profileId);if(!record||record.role!=='ai'||!record.child.connected)return;const recipes=(vault.data.recipes?.[profileId]||[]).filter(r=>r.kind==='quip-account-unlock'&&r.enabled&&r.autoFill&&r.ownerApproved);let entries=[];if(recipes.length){const values=vault.data.automationSecrets?.[profileId]?unseal(vault.data.automationSecrets[profileId]):{};entries=recipes.filter(r=>typeof values[r.binding?.secretName]==='string').map(recipe=>({recipe,value:values[recipe.binding.secretName]}));}record.child.send({type:'site-logins',entries},()=>{});}
function installExtension(profileId,source){if(vault.get(profileId).template==='claude')throw Error('CLAUDE 专用环境不安装扩展，请使用普通环境管理钱包');const manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));if(!manifest.name||![2,3].includes(manifest.manifest_version))throw Error('扩展清单不正确');const extId=id(),target=path.join(vault.folder(profileId),'extensions',extId);const files=collectFiles(source);restoreFiles(target,files);if(!manifest.key){const keys=crypto.generateKeyPairSync('rsa',{modulusLength:2048});manifest.key=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify(manifest,null,2));}const hash=crypto.createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32);const chromeId=[...hash].map(n=>String.fromCharCode(97+parseInt(n,16))).join('');const p=vault.get(profileId);p.extensions.push(require('./extension-state.cjs').requestExtensionState({id:extId,chromeId,name:plain(manifest.name,120),version:plain(manifest.version,30),entry:plain(manifest.action?.default_popup||manifest.browser_action?.default_popup||manifest.side_panel?.default_path,200)},false,{install:true}));vault.updateExtensions(profileId,p.extensions);audit('extension',profileId,'扩展已安装，请确认后启用');return {ok:true,extensionId:extId,chromeId};}
function installWallet(profileId,provider,enabled){if(vault.get(profileId).template==='claude')throw Error('CLAUDE 专用环境不安装钱包');const names={metamask:'MetaMask 小狐狸',binance:'Binance 币安钱包',unisat:'UniSat 比特币钱包'};let p=vault.get(profileId),ext=p.extensions.find(e=>e.provider===provider);if(!ext){installExtension(profileId,path.join(appRoot,'vendor',provider));p=vault.get(profileId);ext=p.extensions.at(-1);ext.provider=provider;ext.name=names[provider];}Object.assign(ext,require('./extension-state.cjs').requestExtensionState(ext,enabled,{install:true}));vault.updateExtensions(profileId,p.extensions);}
async function configureWallet(input,provider){return runtimes.serialize(input.profileId,()=>configureWalletRaw(input,provider));}
async function configureWalletRaw(input,provider){const p=vault.get(input.profileId),ext=require('./credential-wallet.cjs').resolveCredentialWallet({folder:vault.folder(p.id),profile:p,provider,allowDisabledManaged:true});const rec=children.get(p.id);if(rec?.automation?.status==='running'||rec?.agentStatus?.status==='running'||rec?.recoveryStatus)throw Error('请先结束当前自动化任务');const name=provider==='metamask'?'wallet-password':'unisat-password';if(input.password)await dispatch('secret.save',{profileId:p.id,name,value:input.password});else if(!vault.data.automationSecrets?.[p.id]||!unseal(vault.data.automationSecrets[p.id])[name])throw Error('请在本机保存钱包解锁密码');const reopen=rec&&ext.storage!=='chrome-native'&&!ext.enabled;if(reopen){if((await viewRequest(p.id,'handoff.check')).occupied)throw Error('环境有下载或弹窗未结束');await closeProfile(p.id);}if(ext.storage!=='chrome-native'&&!ext.enabled){vault.updateExtensions(p.id,p.extensions.map(e=>e.id===ext.id?require('./extension-state.cjs').requestExtensionState(e,true):e));}const origin='chrome-extension://'+ext.chromeId,previous=(vault.data.recipes?.[p.id]||[]).find(r=>r.kind===provider+'-unlock'),result=await dispatch('recipe.save',{id:previous?.id,profileId:p.id,kind:provider+'-unlock',name:provider==='metamask'?'小狐狸自动解锁':'UniSat 自动解锁',origins:[origin],enabled:true,allowWorkspace:input.allowWorkspace===true,steps:[{action:'navigate',value:origin+(provider==='metamask'?'/home.html':'/index.html')},{action:'secret',selector:'input[type="password"]',value:name},{action:'click',selector:provider==='metamask'?'[data-testid="unlock-submit"]':'[data-testid="unlock-button"]'}]});if(reopen)await startProfile(p.id,rec.role);return result;}
function ensureDefaultWallets(profileId){return fillDefaultWallets({vault,profileId,installWallet});}
async function backupBundle(input){if(typeof input.password!=='string'||input.password.length<12)throw Error('请先设置至少 12 位的备份解密密码');if([...children.values()].some(r=>r.automation?.status==='running'||r.agentStatus?.status==='running'))throw Error('请等待当前自动化结束，或停止后再汇总备份');const bundleId=id(),folder=path.join(dataRoot,'bundles',bundleId);fs.mkdirSync(folder,{recursive:true});const summary=[];for(const p of vault.list()){try{const b=await runtimes.serialize(p.id,async()=>{const rec=children.get(p.id);if(rec&&(rec.recoveryStatus||(await viewRequest(p.id,'handoff.check')).occupied))throw Error('环境仍在使用');await closeProfile(p.id,{skipBackup:true});return backup(p.id,input.password,input.includeSecrets===true);});fs.copyFileSync(path.join(dataRoot,'backups',b.id+'.slb'),path.join(folder,b.id+'.slb'));summary.push({id:b.id,profileId:p.id,name:p.name,projectIds:p.projectIds||[p.projectId],createdAt:b.createdAt,size:b.size,sha256:b.sha256,ok:true});}catch{summary.push({profileId:p.id,name:p.name,ok:false,error:'环境备份未完成，请单独重试并检查大小与磁盘空间'});}}fs.writeFileSync(path.join(folder,'summary.sle'),encryptDocument({format:'satloot-encrypted-summary',version:1,createdAt:now(),environments:summary},input.password),{mode:0o600,flag:'wx'});let exported=false;if(input.export&&!qa){const result=await dialog.showOpenDialog(manager,{title:'选择汇总加密备份的保存位置',properties:['openDirectory','createDirectory']});if(!result.canceled){const target=path.join(result.filePaths[0],'SATLOOT-Encrypted-'+bundleId);fs.cpSync(folder,target,{recursive:true,errorOnExist:true,force:false});exported=true;}}audit('backup-bundle',null,'环境汇总备份：'+summary.filter(v=>v.ok).length+' 个成功，'+summary.filter(v=>!v.ok).length+' 个待重试');return {ok:summary.every(v=>v.ok),bundleId,count:summary.length,failed:summary.filter(v=>!v.ok).length,exported};}
function projectBound(profile,projectId){return !!projectId&&require('./project-aliases.cjs').linkedProjectIds(workspaceClient?.cached().snapshot,profile).includes(require('./project-aliases.cjs').canonicalProjectId(workspaceClient?.cached().snapshot,projectId));}
async function restoreBundle(input){let folder;if(qa)folder=path.join(dataRoot,'bundles',checkId(input.id));else{const r=await dialog.showOpenDialog(manager,{title:'选择加密环境汇总文件夹',properties:['openDirectory']});if(r.canceled)return {cancelled:true};folder=r.filePaths[0];}const indexFile=path.join(folder,'summary.sle');if(fs.statSync(indexFile).size>9*1024*1024)throw Error('汇总清单过大');const summary=decryptDocument(fs.readFileSync(indexFile),input.password);if(summary.format!=='satloot-encrypted-summary'||summary.version!==1||!Array.isArray(summary.environments)||summary.environments.length>1000)throw Error('汇总清单格式不正确');const entries=summary.environments.filter(e=>e.ok);for(const e of entries){const file=path.join(folder,checkId(e.id)+'.slb'),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_PACKAGE)throw Error('汇总中有不安全或过大的迁移文件');const hash=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');if(hash!==e.sha256)throw Error('汇总中有迁移文件未通过完整性检查，尚未导入');}const results=[];for(const e of entries){try{const p=await restore(fs.readFileSync(path.join(folder,e.id+'.slb')),input.password);results.push({ok:true,...p});}catch{results.push({ok:false,error:'此环境未迁入，原环境未修改'});}}return {ok:true,restored:results.filter(r=>r.ok).length,failed:results.filter(r=>!r.ok).length};}
async function recoveryExport(input){const password=input.useAutoPassword&&vault.data.autoBackup?.password?unseal(vault.data.autoBackup.password):input.password;if(typeof password!=='string'||password.length<12||password.length>1024)throw Error('请在本机设置至少 12 位的导出解密密码');if([...children.values()].some(r=>r.automation?.status==='running'||r.agentStatus?.status==='running'))throw Error('请先结束当前自动化任务，再导出私钥');const exportId=id(),folder=path.join(dataRoot,'exports',exportId);fs.mkdirSync(folder,{recursive:true});const records=[];for(const p of vault.list()){if(closing)break;const secret=vault.data.automationSecrets?.[p.id]?unseal(vault.data.automationSecrets[p.id]):{};if(!p.extensions.some(e=>e.provider==='metamask'&&e.enabled)||!secret['wallet-password']){records.push({profileId:p.id,name:p.name,ok:false,error:'尚未启用小狐狸或未保存本机解锁密码'});continue;}try{await runtimes.run(p.id,'ai',async rec=>{if((await viewRequest(p.id,'handoff.check')).occupied)throw Error('环境仍有操作未结束');rec.recoveryStatus={status:'running',label:'正在本机加密导出私钥'};emit();try{const target=path.join(folder,p.id+'.sle');const result=await new Promise((resolve,reject)=>{const requestId=id(),timer=setTimeout(()=>{rec.requests.delete(requestId);reject(Error('本机导出等待超时'));},120000);rec.requests.set(requestId,{resolve,reject,timer});rec.child.send({type:'wallet-export',requestId,password,secrets:secret,target});});records.push({profileId:p.id,name:p.name,ok:true,exported:result.exported,skipped:result.skipped,ciphertext:fs.readFileSync(target).toString('base64')});}finally{rec.recoveryStatus=null;emit();}},{exclusive:true});}catch{records.push({profileId:p.id,name:p.name,ok:false,error:'本机导出未完成，请检查密码、账户类型和钱包版本'});}}

 const bytes=encryptDocument({format:'satloot-wallet-key-bundle',version:1,createdAt:now(),records},password),finalFile=path.join(folder,'wallet-keys.sle');fs.writeFileSync(finalFile,bytes,{mode:0o600,flag:'wx'});let exportedFile=false;if(!qa){const r=await dialog.showSaveDialog(manager,{title:'保存全部环境的小狐狸加密私钥',defaultPath:'SATLOOT-wallet-keys-'+exportId+'.sle',filters:[{name:'SATLOOT 加密私钥',extensions:['sle']}]});if(!r.canceled){fs.writeFileSync(r.filePath,bytes,{mode:0o600});exportedFile=true;}}const count=records.reduce((n,r)=>n+(r.exported||0),0),skipped=records.reduce((n,r)=>n+(r.ok?r.skipped:1),0);audit('recovery',null,'小狐狸 EVM 私钥已加密保存：'+count+' 个；'+skipped+' 项待处理。未记录私钥内容。');return {ok:true,id:exportId,count,skipped,exportedFile};}
async function recoveryOpen(input){let file;if(qa){file=path.join(dataRoot,'exports',checkId(input.id),'wallet-keys.sle');}else{const r=await dialog.showOpenDialog(manager,{title:'打开加密私钥汇总',properties:['openFile'],filters:[{name:'SATLOOT 加密私钥',extensions:['sle']}]});if(r.canceled)return {cancelled:true};file=r.filePaths[0];}if(fs.statSync(file).size>9*1024*1024)throw Error('加密私钥文件过大');const outer=decryptDocument(fs.readFileSync(file),input.password);if(outer.format!=='satloot-wallet-key-bundle'||outer.version!==1||!Array.isArray(outer.records)||outer.records.length>1000)throw Error('不是支持的加密私钥汇总');const profiles=outer.records.map(r=>r.ok?decryptDocument(Buffer.from(r.ciphertext,'base64'),input.password):{profileName:r.name,accounts:[],error:r.error});return {profiles};}
async function handleJob(jobId){
 checkId(jobId);const file=path.join(dataRoot,'jobs',jobId+'.request.json'),runningFile=path.join(dataRoot,'jobs',jobId+'.running.json'),out=path.join(dataRoot,'jobs',jobId+'.result.json');
 if(!fs.existsSync(file)||fs.existsSync(out))return;try{fs.renameSync(file,runningFile);}catch{return;}
 let result;try{if(fs.statSync(runningFile).size>64000)throw Error('本机请求过大');result=await agentHost.execute(JSON.parse(fs.readFileSync(runningFile,'utf8')));}catch{result={ok:false,code:'CONNECTION_FAILED',error:'本机请求未完成'};}
 atomicJson(out,{...result,at:now()});fs.unlinkSync(runningFile);
}

process.on('uncaughtException',e=>{if(!background)dialog.showErrorBox('SATLOOT 出错',e.message);});
module.exports={};
}
