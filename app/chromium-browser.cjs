const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
// Enable Playwright's extension-view targets in this environment helper only.
// MetaMask's real Chrome side panel is initially reported as an "other" target.
process.env.PW_CHROMIUM_ATTACH_TO_OTHER='1';
const {chromium}=require('playwright-core');
const {runRecipe,redact}=require('./automation.cjs');
const {startRoute}=require('./proxy.cjs');
const {createNativePageRegistry}=require('./native-page-registry.cjs');
const {createNativeTabGroups}=require('./native-tab-groups.cjs');
const {nativeHost,createNativeClient}=require('./native-runtime.cjs');
const {systemProxy}=require('./system-proxy.cjs');
const {createAgentBrowser}=require('./agent-browser.cjs');
const {createAgentState}=require('./agent-state.cjs');
const {installFingerprint,defaultUserAgent}=require('./fingerprint.cjs');
const {walletSecretOrigins}=require('./credential-origins.cjs');
const {createCredentialProfile,credentialWallets}=require('./credential-wallet.cjs');
const {withWalletUnlockTab}=require('./wallet-unlock-tab.cjs');
const {browserRuntimeForProfile,verifyRuntime,runtimeEnvironment}=require('./browser-runtime.cjs');
const {prepareKernelProfile,kernelArguments}=require('./browser-kernel.cjs');
const {loadProfileExtensions}=require('./browser-extensions.cjs');
const {prepareFingerprintProtection}=require('./fingerprint-protection.cjs');
const {createQueuedRecipeRunner}=require('./task-queue.cjs');
const {extensionPage,restoreExtensionUrl,isBackgroundExtensionUrl,environmentPages}=require('./extension-pages.cjs');
function canonicalCookie(c){return {name:c.name,value:c.value,domain:c.domain,path:c.path,secure:c.secure,httpOnly:c.httpOnly,hostOnly:!c.domain.startsWith('.'),sameSite:({Strict:'strict',Lax:'lax',None:'no_restriction'})[c.sameSite]||'unspecified',...(c.expires>0?{expirationDate:c.expires}:{})};}
function chromiumCookie(c){return {name:c.name,value:c.value,domain:c.domain,path:c.path||'/',secure:!!c.secure,httpOnly:!!c.httpOnly,sameSite:({strict:'Strict',lax:'Lax',no_restriction:'None',unspecified:'Lax'})[c.sameSite]||'Lax',expires:c.expirationDate||-1};}
async function createProfileBrowser({app,profile,folder,seal,unseal,background=false,internalView=false,snapshotOnly=false,runtimeRole='ai',evaluateWalletPolicy=null,signatureTrust=null,onMessage=()=>{}}){
 if(!snapshotOnly)require('./profile-template-policy.cjs').assertClaudeProfile(profile,{launch:true});
 if(runtimeRole==='manual'&&!snapshotOnly)return require('./manual-browser.cjs').createManualBrowser({app,profile,folder,seal,unseal,onMessage});
 if(!snapshotOnly)profile=createCredentialProfile({folder,profile});
 const runtime=verifyRuntime(browserRuntimeForProfile(profile)),executable=runtime.executablePath;
 prepareKernelProfile(path.join(folder,'browser','chromium'),runtime);
 // Prepare persistent extension state before Chrome restores any task page.
 // Otherwise document_start could run the previous mode on restored documents.
 if(!snapshotOnly)await require('./manual-setup.cjs').prepareManualProfile({profile,folder,seal,unseal,onMessage,verifiedRuntime:runtime});
 const manual=runtimeRole==='manual'&&!snapshotOnly;
 const windowHosted=!snapshotOnly&&!!process.env.SATLOOT_NATIVE_UI_PARENT;
 const native=windowHosted?createNativeClient({shared:true}):null;
 const mode=native?{mode:'native-window',headless:false,executablePath:nativeHost()}:require('./browser-mode.cjs').launchMode({...profile,browserMode:'enhanced'},{snapshotOnly});
 const runtimeExtensions=snapshotOnly?[]:[...profile.extensions,...prepareFingerprintProtection(folder,profile)];
 const args=[`--window-size=${profile.width},${profile.height}`,'--no-first-run','--no-default-browser-check','--noerrdialogs','--disable-default-apps',...kernelArguments(profile,runtime)];
 args.push(...require('./native-ui-policy.cjs').nativeUiArguments(runtime,{automation:!manual}));
 // Keep Chrome's genuine identity coherent; legacy page overrides are paused.
 const userAgent='';
 if(!snapshotOnly)args.push('--enable-unsafe-extension-debugging');
 const chromeOwnsSession=fs.existsSync(path.join(folder,'.native-session.json'));if(chromeOwnsSession&&!snapshotOnly)args.push('--restore-last-session');
 if(!snapshotOnly)args.push(...require('./profile-template-policy.cjs').templateBrowserArguments(profile));
 if(profile.proxy.server)args.push('--proxy-bypass-list=<-loopback>');
 if(background||internalView)args.push('--mute-audio');
 let route=null;if(!snapshotOnly){route=runtime.edition==='satloot-chromium'?await require('./proxy-endpoint.cjs').startNativeProxy(profile):profile.route?await startRoute(profile.route):null;if(route)args.push('--proxy-bypass-list=<-loopback>','--dns-prefetch-disable');}
 const inherited=!route&&!profile.proxy.server&&profile.proxyMode!=='direct'&&!snapshotOnly?systemProxy():{};if(inherited.pac)args.push('--proxy-pac-url='+inherited.pac);if(profile.proxyMode==='direct'&&!route&&!profile.proxy.server)args.push('--no-proxy-server');const selectedProxy=route?.proxy||(profile.proxy.server?profile.proxy:inherited.proxy)||{};const profilePath=path.join(folder,'browser','chromium');fs.mkdirSync(profilePath,{recursive:true});
 try{args.push(...require('./network-policy.cjs').browserNetworkArguments(profile,{runtime,selectedProxy,requireProxy:!snapshotOnly&&profile.template==='claude',strict:!snapshotOnly&&(profile.template==='claude'||profile.fingerprint?.mode==='kernel'&&!!(route?.proxy?.server||profile.proxy?.server))}));}catch(error){await route?.close();throw error;}
 if(native){args.push('--remote-debugging-pipe','--user-data-dir='+profilePath,'--no-startup-window','--lang='+profile.locale,'--disable-background-mode');if(selectedProxy.server)args.push('--proxy-server='+selectedProxy.server,'--proxy-bypass-list=<-loopback>');}
 if(native&&process.env.SATLOOT_BROWSER_QA==='1')fs.writeFileSync(path.join(profilePath,'.satloot-test'),'isolated QA only');
 const timezoneState=snapshotOnly?null:await require('./profile-timezone.cjs').backgroundTimezone({profile,folder,proxy:selectedProxy.server?selectedProxy:inherited});
 const ignoreDefaultArgs=native?true:['--disable-extensions',...(runtime.edition==='satloot-chromium'?['--enable-unsafe-swiftshader']:[])];
 let context;try{context=await chromium.launchPersistentContext(path.join(folder,'browser','chromium'),{executablePath:mode.executablePath||executable,headless:mode.headless,chromiumSandbox:true,viewport:null,locale:profile.locale,timezoneId:runtime.edition==='satloot-chromium'?undefined:timezoneState?.timezone||profile.timezone,ignoreHTTPSErrors:false,bypassCSP:false,acceptDownloads:true,downloadsPath:path.join(folder,'Downloads'),ignoreDefaultArgs,args,env:{...process.env,...(native?.env||{}),...runtimeEnvironment(runtime)},...(userAgent?{userAgent}:{}),...(!snapshotOnly&&selectedProxy.server?{proxy:{server:selectedProxy.server,username:selectedProxy.username||undefined,password:selectedProxy.password||undefined}}:{})});}catch(e){route?.close();const error=new Error(mode.mode==='enhanced'&&!snapshotOnly?'强化模式启动失败：独立后台或浏览器连接未就绪，未切换到前台或自动直连':'浏览器环境启动失败，请检查线路或本机内核；未自动直连',{cause:e});error.code=mode.mode==='enhanced'?'ISOLATION_UNAVAILABLE':'BROWSER_UNAVAILABLE';throw error;}
 try{if(native)await native.ready();await loadProfileExtensions(context,folder,runtimeExtensions);}catch(error){await context.close().catch(()=>{});route?.close();throw error;}
 context.setDefaultTimeout(15000);context.setDefaultNavigationTimeout(25000);
 if(!snapshotOnly)await installFingerprint(context,profile);
 if(process.env.SATLOOT_BROWSER_QA==='1')await context.route('https://**/*',route=>{if(process.env.SATLOOT_BROWSER_QA_NETWORK!=='wallet-readonly')return route.abort();const request=route.request(),body=request.postData()||'';if(/eth_sendRawTransaction|eth_sendTransaction|sendrawtransaction|broadcast|push[-_]?tx/i.test(request.url()+' '+body))return route.abort();return route.continue();});
 const pending=path.join(folder,'.pending-cookies.enc');if(fs.existsSync(pending)){const cookies=unseal(fs.readFileSync(pending,'utf8')).filter(c=>!c.expirationDate||c.expirationDate>Date.now()/1000);if(cookies.length)await context.addCookies(cookies.map(chromiumCookie));fs.unlinkSync(pending);}
 const portableCookies=path.join(folder,'.portable-cookies.enc');if(fs.existsSync(portableCookies)){const saved=unseal(fs.readFileSync(portableCookies,'utf8')).filter(c=>!c.expirationDate||c.expirationDate>Date.now()/1000);if(saved.length)await context.addCookies(saved.map(chromiumCookie));if(!snapshotOnly)fs.unlinkSync(portableCookies);}
 if(snapshotOnly){const cookies=(await context.cookies()).map(canonicalCookie);await context.close();return {cookies,close:async()=>{}};}
 const transfers=new Set();function trackDownloads(page){page.on('download',d=>{transfers.add(d);d.failure().finally(()=>transfers.delete(d));});}context.pages().forEach(trackDownloads);context.on('page',trackDownloads);
 const agentState=createAgentState({folder,seal,unseal,profile}),savedTabs=chromeOwnsSession?[]:agentState.data.tabs.filter(tab=>!isBackgroundExtensionUrl(tab.url,profile));
 let active=environmentPages(context,profile)[0]||await context.newPage(),controller=null,closing=false,privateView=false,view=null,agent=null,humanControl=null,manualUploads=null,restoring=true,recipeRunner=null,tabGroups=null;
 function syncTabs(){if(!view||restoring||closing)return;agentState.syncTabs(environmentPages(context,profile).filter(p=>!p.isClosed()).map(p=>({id:view.id(p),url:p.url(),title:p.__satlootTitle||''})));tabGroups?.request();}
 function bindPersistence(page){page.on('framenavigated',f=>{if(f===page.mainFrame())syncTabs();});page.on('domcontentloaded',syncTabs);page.on('close',syncTabs);}
 environmentPages(context,profile).forEach(bindPersistence);
 context.on('page',async page=>{if(isBackgroundExtensionUrl(page.url(),profile))return;bindPersistence(page);view?.pageAdded(page);const opener=await page.opener().catch(()=>null);if(opener)view?.pageAdded(page,{opener});syncTabs();});
 context.on('close',()=>{native?.close();route?.close();onMessage({type:'closed'});if(!closing)app.quit();});
 if(route)route.child.once('exit',()=>{if(!closing){onMessage({type:'notice',text:'所选线路已断开，网页会报连接失败；没有切换直连'});}});
 const allowed=url=>{try{const u=new URL(url);return ['https:','http:'].includes(u.protocol)||u.protocol==='chrome-extension:'&&[...profile.extensions,...credentialWallets(profile)].some(e=>e.enabled&&e.chromeId===u.host);}catch{return false;}};
 async function navigate(url,page=controller?.page||active){if(!allowed(url))throw Error('只能打开网页或这个环境已启用的扩展');if(!page||page.isClosed())throw Object.assign(Error('目标页面已关闭，请重新读取后绑定页面'),{code:'TAB_CLOSED'});if(humanControl)await humanControl.guard(view?.id(page));await page.goto(url,{waitUntil:'domcontentloaded'});}
 const newtabFile=path.join(folder,'.satloot-newtab.html'),escape=value=>String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');fs.writeFileSync(newtabFile,fs.readFileSync(path.join(__dirname,'newtab.html'),'utf8').replace('__SATLOOT_WORKSPACE__',escape(profile.workspaceUrl||'https://freenode.satloot.com/workspace/')));const newtab=pathToFileURL(newtabFile).href;
 const restored=await require('./profile-tabs.cjs').restoreProfileTabs({context,profile,savedTabs,newtab,allowed,taskPageIds:new Set(agentState.data.tasks.filter(t=>t.status!=='released').map(t=>t.pageId)),onNotice:text=>onMessage({type:'notice',text})});
 active=restored.active;
 if(timezoneState)timezoneState.applied=true;
 view=createNativePageRegistry({context,runtimeInfo:{sharedView:!!native,nativeWindow:!!native,isolatedDesktop:!native,backgroundIsolation:native?'guarded-window':'private-desktop',timezone:timezoneState,protection:require('./fingerprint.cjs').fingerprintProtection(profile.fingerprint)},getActive:()=>active,setActive:p=>{active=p;},profile,isAutomating:p=>!humanControl?.paused(p&&view?.id(p))&&((!!controller&&(!p||controller.page===p))||!!agent?.leased(p)),onMessage,presentation:manual?'native':'background',setPrivacy:async value=>{privateView=!!value;if(value&&native)await native.hide();}});
 let siteLoginWatcher=null;
 const registryCommand=view.command;
 view.command=async(action,input={})=>{
  if(action==='extensions.snapshot')return require('./browser-extensions.cjs').managedExtensionSnapshot(context,folder,profile.extensions);
  if(action==='extensions.manage'){
   if(!native)throw Error('请等待浏览器显示就绪');
   let chromeId=input.chromeId;
   if(input.extensionId){const ext=profile.extensions.find(e=>e.id===input.extensionId);if(!ext)throw Error('扩展已变化，请刷新列表');chromeId=ext.chromeId;}
   if(chromeId&&!/^[a-p]{32}$/.test(chromeId))throw Error('扩展编号不正确');
   await humanControl?.begin();
   const page=await context.newPage();view.pageAdded(page);active=page;
   await page.goto('chrome://extensions/'+(chromeId?'?id='+chromeId:''),{waitUntil:'domcontentloaded',timeout:10000});
   view.activeChanged(page);return {ok:true,paused:true,opened:true,pageId:view.id(page)};
  }
  if(action==='sitePassword.fill'){const page=view.getPage(input.pageId);if(!page||page!==active||humanControl.paused())throw Error('当前登录页不可用或已由用户接管');const origin=new URL(page.url()).origin;if(origin!==input.binding?.origin)throw Error('当前登录页来源不匹配');const result=await evaluateDOM(`(${require('./site-password-form.cjs').fillSitePassword.toString()})(${JSON.stringify(input.binding)},${JSON.stringify(input.value)})`,page);if(page!==active||view.getPage(input.pageId)!==page||new URL(page.url()).origin!==origin)throw Error('网页已变化，请核对实际填写状态');return result;}
  if(action==='siteLogin.probe'||action==='siteLogin.capture'){const page=view.getPage(input.pageId);if(!page)throw Error('原账户页面已关闭');const module=require('./quip-account-login.cjs');const candidate=await evaluateDOM(module.probeExpression(action==='siteLogin.capture'),page);if(action==='siteLogin.capture'&&!module.sameBinding(module.bindingOf(candidate),module.bindingOf(input.binding)))throw Error('当前账户已变化，未保存');return candidate;}
  if(action==='wallet.identity.read'){if(manual||snapshotOnly)throw Error('公开地址读取需要现有后台网页');return require('./wallet-identity.cjs').readExistingPageAccounts({pages:context.pages(),getActive:()=>active,evaluate:async(page,expression)=>{const client=await context.newCDPSession(page);try{const response=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:false,timeout:3000});if(response.exceptionDetails)throw Error('公开地址读取未完成');return response.result.value;}finally{await client.detach().catch(()=>{});}}});}
  if(action==='handoff.check')return {occupied:!!controller||!!agent?.leased()||transfers.size>0||!!manualUploads?.rows().length||context.pages().some(p=>p.__satlootDialog),downloads:transfers.size};
  if(action==='background.preview')return require('./background-preview.cjs').backgroundPreview({page:view.getPage(input.pageId),evaluateDOM});
  if(action==='human.begin')return humanControl.begin(input);
  if(action==='human.end')return humanControl.end(input);
  if(action==='task-group-control')return agent.taskGroupControl(input);
  if(action==='human.preview'||action==='human.input')throw Error('请在管理窗口点击接手操作，直接使用原生浏览器');
  if(action==='native.status')return native?{...await native.request('status'),private:privateView}:{visible:false};
  if(action==='native.inactive')return native?native.request('inactive'):{visible:false};
  if(action==='native.layout'){if(!native)throw Error('浏览器显示组件尚未就绪');return {...await native.layout({...input,visible:input.visible===true&&!privateView}),private:privateView};}
  if(action==='files.pending')return {requests:manualUploads?.rows()||[]};
  if(action==='files.select'){if(!manualUploads)throw Error('请先交回手动操作');return manualUploads.select(input);}
  return registryCommand(action,input);
 };
  evaluateWalletPolicy ||= require('./wallet-approval.cjs').createWalletApproval({context,profile,pageForId:id=>view.getPage(id),signatureTrust});
  tabGroups=createNativeTabGroups({context,view,getTasks:()=>agentState.data.tasks.filter(t=>agentState.queue.holding(t)),onNotice:text=>onMessage({type:'notice',text})});
  agent=createAgentBrowser({context,view,beforeWrite:(p,options)=>humanControl?.guard(p&&view.id(p),options),resumeHumanControl:({taskId,pageIds,assertCurrent})=>humanControl.end({taskId,pageIds,beforeResume:assertCurrent}),selectPage:p=>p.bringToFront(),evaluateDOM,evaluateWalletPolicy,selectSavedPassword:native?({page,guard,deadlineAt})=>require('./native-password-suggestions.cjs').selectNativeSavedSuggestion({page,guard,deadlineAt,evaluateDOM,nativeStatus:()=>native.request('status'),runtimePath:executable}):null,setInputFiles,onFileChooser:(p,c)=>manualUploads?.opened(p,c),onChooserChanged:()=>manualUploads?.changed(),getActive:()=>active,profile,folder,seal,unseal,state:agentState,isRunning:()=>!!controller,onStatus:s=>{onMessage({type:'agent-status',status:s});tabGroups.request();}});
 if(manual)manualUploads=require('./local-upload.cjs').createManualUploads({view,files:agent.files,isBusy:p=>!!controller||agent.leased(p),onChange:requests=>onMessage({type:'upload-requests',requests})});
 restoring=false;syncTabs();
 async function close(){if(closing)return;if(native)await native.hide().catch(()=>{});syncTabs();closing=true;controller?.abort();
  // Native Chrome already owns this profile's cookies and restored session.
  // Exporting a migration snapshot on every AI return caused another complete
  // setup launch before manual Chrome could open. Legacy/import paths retain it.
  if(!chromeOwnsSession){const cookies=(await context.cookies()).map(canonicalCookie);fs.writeFileSync(path.join(folder,'.portable-cookies.enc'),seal(cookies),{mode:0o600});}
  siteLoginWatcher?.close();await humanControl?.close();await recipeRunner?.close();await agent?.close();await tabGroups?.close();await view?.close();await context.close();onMessage({type:'closed'});
 }
 async function unlockMetaMask(recipe,secrets,signal,{navigateHome=true,page=active,onProgress=event=>onMessage({type:'automation-progress',...event})}={}){
  const extension=credentialWallets(profile).find(e=>e.provider==='metamask');if(!extension)throw Error('请先安装并启用这个环境的小狐狸');const origin='chrome-extension://'+extension.chromeId;if(recipe.origins.length!==1||recipe.origins[0]!==origin)throw Error('小狐狸流程来源与已安装扩展不匹配');
  if(navigateHome){await navigate(origin+'/home.html');page=active;}
  return require('./metamask-unlock.cjs').unlockMetaMask({recipe,secrets,signal,browser:adapter(recipe,page),onProgress});
 }
 const sessions=new WeakMap();
 async function worldFor(page){let client=sessions.get(page);if(!client){client=await context.newCDPSession(page);sessions.set(page,client);await client.send('Page.enable');client.on('Page.windowOpen',()=>{view?.invalidate(page);});}const tree=await client.send('Page.getFrameTree');const world=await client.send('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'satloot-automation-v1',grantUniveralAccess:false});return {client,contextId:world.executionContextId};}
 async function evaluateDOM(source,page=active){const {client,contextId}=await worldFor(page);const result=await client.send('Runtime.evaluate',{expression:source,contextId,returnByValue:true,awaitPromise:true,userGesture:true});if(result.exceptionDetails)throw Error('页面操作未能完成，请重新查看页面');return result.result.value;}
 async function setInputFiles(page,old,target,files){await humanControl.guard(view.id(page));const {client,contextId}=await worldFor(page);const expression=`(()=>{if((${require('./credential-origins.cjs').isRecoveryPage.toString()})())return null;const s=window.__satlootAgentV2;if(!s||s.id!==${JSON.stringify(old.observationId)}||s.doc!==${JSON.stringify(old.documentId)}||s.revision!==${old.revision}||s.url!==location.href)return null;const target=${JSON.stringify(target)};const matches=target.ref?[s.refs.get(target.ref)?.e]:[...document.querySelectorAll(target.selector||'input[type=file]')];const e=matches.length===1?matches[0]:null;return e?.type==='file'&&e.isConnected?e:null;})()`;const remote=await client.send('Runtime.evaluate',{expression,contextId,returnByValue:false});if(!remote.result.objectId||remote.result.subtype==='null')throw Error('文件控件已变化，需要重新读取页面');try{await client.send('DOM.setFileInputFiles',{objectId:remote.result.objectId,files});}finally{await client.send('Runtime.releaseObject',{objectId:remote.result.objectId}).catch(()=>{});}}
  function adapter(recipe,targetPage=controller?.page||active){
   const ownController=controller,task=agentState.data.tasks.find(t=>t.id===ownController?.taskId),signal=ownController?.signal,deadlineAt=ownController?.deadlineAt||Date.now()+180000;
   const assertActive=()=>{if(signal?.aborted||Date.now()>=deadlineAt)throw Object.assign(Error('流程已取消或超过期限'),{code:'REQUEST_CANCELLED'});if(!targetPage||targetPage.isClosed())throw Object.assign(Error('流程绑定页面已关闭'),{code:'TAB_CLOSED'});if(ownController?.taskId){if(!task||!agentState.alive(task))throw Object.assign(Error('流程已失去任务执行权'),{code:'TASK_CHANGED'});agentState.requireOwner(task,task.owner);}};
   return {currentUrl:()=>targetPage.url(),navigate:async url=>{assertActive();return navigate(url,targetPage);},secretOrigins:name=>walletSecretOrigins(profile,name),evaluateWalletPolicy:async({action,approval,observation}={})=>{
    const page=targetPage;
    assertActive();const policy=await evaluateWalletPolicy({task:agentState.publicTask(task),page,observation,action:{...action,deadlineAt},approval});
    if(typeof policy?.perform!=='function')return policy;
    const perform=policy.perform;return {...policy,perform:async()=>{assertActive();await humanControl.guard(view.id(targetPage));assertActive();return perform({deadlineAt,signal,assertActive});}};
  },evaluate:async source=>{assertActive();await humanControl.guard(view.id(targetPage));assertActive();return evaluateDOM(`(()=>{const allowed=${JSON.stringify(recipe.origins)};const o=location.protocol==='chrome-extension:'?location.protocol+'//'+location.host:location.origin;if(!allowed.includes(o))throw Error('当前来源无权接收自动化操作');return ${source}})()`,targetPage);}};}
 async function unlockUniSat(recipe,secrets,signal,{navigateHome=true,onProgress=event=>onMessage({type:'automation-progress',...event})}={}){const ext=credentialWallets(profile).find(e=>e.provider==='unisat');if(!ext)throw Error('请先安装并启用这个环境的 UniSat');const origin='chrome-extension://'+ext.chromeId;if(recipe.origins.length!==1||recipe.origins[0]!==origin)throw Error('UniSat 流程来源与扩展不匹配');onProgress({index:1,total:3,label:'打开 UniSat'});if(navigateHome)await navigate(origin+'/index.html');const home=async()=>await (controller?.page||active).getByText(/^(Receive|接收|收款)$/).first().isVisible().catch(()=>false)&&await (controller?.page||active).getByText(/^(Send|发送|转账)$/).first().isVisible().catch(()=>false);const deadline=Date.now()+20000;let password=false;while(Date.now()<deadline){if(signal.aborted)throw Error('流程已停止');if(await home())return {ok:true,steps:0,output:[{label:'UniSat',text:'钱包已经解锁'}],completedAt:new Date().toISOString()};password=await (controller?.page||active).locator('input[type="password"]').first().isVisible().catch(()=>false);if(password)break;if(await (controller?.page||active).getByText(/^(Create (?:a )?new wallet|创建新钱包)$/).first().isVisible().catch(()=>false))throw Error('UniSat 尚未设置，请先在钱包内完成首次设置');await new Promise(r=>setTimeout(r,200));}if(!password)throw Error('未能识别 UniSat 解锁页面，请检查首次设置或版本兼容');if(!secrets['unisat-password'])throw Error('缺少本机 unisat-password 加密凭据');await runRecipe({recipe:{...recipe,kind:'steps',steps:[{action:'secret',selector:'input[type="password"]',value:'unisat-password'}]},getSecrets:()=>secrets,signal,browser:adapter(recipe)});onProgress({index:2,total:3,label:'自动解锁 UniSat'});await adapter(recipe).evaluate("(()=>{const button=[...document.querySelectorAll('[data-testid=unlock-button],button,[role=button]')].find(e=>/^(Unlock|解锁|解鎖)$/i.test(e.textContent.trim()));if(!button)throw Error('未识别到 UniSat 解锁按钮');button.click();return true})()");const end=Date.now()+20000;while(Date.now()<end){if(signal.aborted)throw Error('流程已停止');if(await home())return {ok:true,steps:3,output:[{label:'UniSat',text:'比特币钱包已自动解锁'}],completedAt:new Date().toISOString()};await new Promise(r=>setTimeout(r,200));}throw Error('UniSat 尚未确认解锁成功，请检查密码或钱包提示');}
 async function runWalletUnlock(recipe,secrets,signal,job){
  const provider=recipe.kind==='metamask-unlock'?'metamask':'unisat',extension=credentialWallets(profile).find(e=>e.provider===provider);
  return withWalletUnlockTab({context,getActive:()=>controller?.page||active,setActive:page=>{if(controller)controller.page=page;if(page){view.pageAdded(page);const task=agentState.data.tasks.find(t=>t.id===job.taskId);if(task)agentState.bindObservedPage(task,task.owner,view.id(page));}},canUsePage:page=>{const owner=agentState.pageOwner(view.id(page));return !owner||owner.id===job.taskId;},extension,origins:recipe.origins},page=>provider==='metamask'?unlockMetaMask(recipe,secrets,signal,{navigateHome:false,page,onProgress:event=>onMessage({type:'automation-progress',...job,...event})}):unlockUniSat(recipe,secrets,signal,{navigateHome:false,onProgress:event=>onMessage({type:'automation-progress',...job,...event})}));
 }
 recipeRunner=createQueuedRecipeRunner({state:agentState,projectId:profile.projectId||'local',onProgress:s=>{onMessage({type:'automation-progress',...s});tabGroups?.request();},execute:async(recipe,secrets,signal,job)=>{
  const task=agentState.data.tasks.find(t=>t.id===job.taskId),page=task?.pageId&&view.getPage(task.pageId);
  if(!page)throw Object.assign(Error('流程绑定的页面已关闭，请重新选择后执行'),{code:'TAB_CLOSED'});
  active=page;
  controller={taskId:task.id,page,abort:()=>recipeRunner.cancel(job.jobId),signal,deadlineAt:Number(job.deadlineAt)||Date.now()+180000};
  try{if(recipe.kind==='quip-account-unlock')return await require('./quip-account-login.cjs').unlockQuipAccount({recipe,browser:adapter(recipe,page),secrets,signal,onProgress:s=>onMessage({type:'automation-progress',...job,...s})});return ['metamask-unlock','unisat-unlock'].includes(recipe.kind)?await runWalletUnlock(recipe,secrets,signal,job):await runRecipe({recipe,browser:adapter(recipe),getSecrets:()=>secrets,signal,onStep:s=>onMessage({type:'automation-progress',...job,...s})});}
  catch(e){throw Object.assign(Error(redact(e.message,secrets)),{code:e.code||'ACTION_FAILED',walletPolicy:e.walletPolicy});}
  finally{controller=null;}
 }});
 humanControl=require('./shared-browser-control.cjs').createSharedBrowserControl({native,
  pages:()=>view.state().pages,
  resolveScope:async status=>{
   if(status.modalOpen)return null;
   const focused=[];
   for(const page of environmentPages(context,profile)){
    if(page.isClosed())continue;
    const yes=await evaluateDOM('document.hasFocus()',page).catch(()=>false);
    if(yes)focused.push(page);
   }
   const current=await native.request('status');
   if(!current.guardReady||current.sharedView!==true||current.modalOpen||current.activitySequence!==status.activitySequence)return null;
   if(focused.length!==1||focused[0].url().startsWith('chrome-extension:'))return null;
   const page=focused[0];active=page;const task=agentState.pageOwner(view.id(page));
   return {pageIds:task?.pageIds?.length?[...task.pageIds]:[view.id(page)]};
  },
  invalidate:({pageIds}={})=>{for(const p of context.pages())if(!p.isClosed()&&(!Array.isArray(pageIds)||pageIds.includes(view.id(p))))view.invalidate(p);},
  pause:async({pageIds}={})=>{const drained=agent.pauseForHuman({preserveTasks:true,pageIds});if(controller&&(!Array.isArray(pageIds)||pageIds.includes(view.id(controller.page))))controller.abort();await drained;},
  resume:async(recovery,scope)=>agent.resumeFromHuman(recovery,scope),
  hold:async status=>{if(status.modalOpen||agentState.data.tasks.some(t=>t.humanPaused&&t.status==='waiting_confirmation'))return true;for(const p of environmentPages(context,profile)){if(p.isClosed())continue;const info=await evaluateDOM(`(()=>({focused:document.hasFocus(),editing:!!document.activeElement?.matches('input,textarea,[contenteditable=true],[role=textbox]')}))()`,p).catch(()=>null);if(info?.focused){active=p;if(info.editing)return true;}}return false;},
  changed:state=>{onMessage({type:'human-control',state});if(!state.active)siteLoginWatcher?.retryReady();}});
 async function run(recipe,secrets,options={}){if(manual)throw Error('自动化必须先切换到隔离后台');const page=options.pageId?view.getPage(options.pageId):active;if(!page||page.isClosed())throw Object.assign(Error('流程绑定页面已关闭'),{code:'TAB_CLOSED'});const pageId=view.id(page);if(humanControl.paused(pageId))throw Object.assign(Error('用户正在接手页面，流程未启动'),{code:'HUMAN_CONTROL'});const result=await recipeRunner.run(recipe,secrets,{...options,pageId});onMessage({type:'automation-result',jobId:result.jobId,result});return result;}
 async function exportRecovery({password,secrets,target}){if(manual)throw Error('私钥导出必须先切换到隔离后台');if(humanControl.paused())throw Error('用户正在接手页面');if(controller||agent?.leased())throw Error('请先结束当前自动化任务');const ext=profile.extensions.find(e=>e.provider==='metamask'&&e.enabled);if(!ext)throw Error('此环境的小狐狸没有启用');if(!secrets['wallet-password'])throw Error('尚未在本机保存小狐狸解锁密码');controller=new AbortController();await view.privacy(true);const origin='chrome-extension://'+ext.chromeId,recipe={name:'本机钱包导出',kind:'steps',enabled:true,origins:[origin],steps:[{action:'wait',selector:'body'}]};try{const {exportMetaMask,writeRecovery}=require('./wallet-recovery.cjs');const accounts=await exportMetaMask({page:active,evaluateDOM,navigate,signal:controller.signal,onStep:label=>onMessage({type:'recovery-progress',label}),unlock:()=>unlockMetaMask(recipe,secrets,controller.signal),fillPassword:()=>runRecipe({recipe:{...recipe,steps:[{action:'secret',selector:'[data-testid="multichain-private-key-password-input"]',value:'wallet-password'},{action:'click',selector:'[data-testid="confirm-button"]'}]},getSecrets:()=>secrets,signal:controller.signal,recoveryExport:true,browser:adapter(recipe)})});return await writeRecovery({target,password,profile,accounts});}catch{throw Error('小狐狸私钥导出未完成，请检查本机解锁密码、账户类型或版本兼容');}finally{await navigate(origin+'/home.html').catch(()=>{});controller=null;await view.privacy(false);}}
 siteLoginWatcher=require('./quip-login-watcher.cjs').createQuipLoginWatcher({context,worldFor,evaluateDOM,getActive:()=>active,isPaused:()=>humanControl.paused(),run,onNotice:text=>onMessage({type:'notice',text})});
 return {siteLogins:siteLoginWatcher,context,view,agent,exportRecovery,activePage:()=>active,evaluateDOM,navigate,run,close,cancelRecipe:(id,options)=>recipeRunner.cancel(id,options),recipeQueue:()=>recipeRunner.list(),stop:async()=>{controller?.abort();await recipeRunner.close();return agent.stop();},state:()=>({name:profile.name,url:active?.url()}),extensions:()=>profile.extensions.filter(e=>e.enabled)};
}
module.exports={createProfileBrowser,canonicalCookie,chromiumCookie};
