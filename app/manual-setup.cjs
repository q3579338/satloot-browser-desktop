const fs=require('node:fs'),path=require('node:path');
const {configuredState}=require('./extension-preferences.cjs');
const {loadProfileExtensions}=require('./browser-extensions.cjs');
const {browserRuntimeForProfile,verifyRuntime,runtimeEnvironment}=require('./browser-runtime.cjs');
const {prepareKernelProfile,kernelArguments}=require('./browser-kernel.cjs');
const {prepareFingerprintProtection}=require('./fingerprint-protection.cjs');
// Installation/migration happens on the existing private desktop and ends
// before manual Chrome starts. Ordinary manual starts have no CDP connection.
async function prepareManualProfile({profile,folder,seal,unseal,onMessage=()=>{},verifiedRuntime=null}){
 const profilePath=path.join(folder,'browser','chromium'),runtime=verifiedRuntime||verifyRuntime(browserRuntimeForProfile(profile));prepareKernelProfile(profilePath,runtime);
 const {syncProfileExtensions,extensionRequest}=require('./extension-state.cjs');
 syncProfileExtensions({folder,profile,onMessage});
 const extensions=[...profile.extensions,...prepareFingerprintProtection(folder,profile)];
 const cookies=['.pending-cookies.enc','.portable-cookies.enc'].filter(file=>fs.existsSync(path.join(folder,file)));
 const changes=configuredState(folder,extensions).some(({extension,current})=>{
  if(!extension.internalFingerprint)return !!extensionRequest(extension);
  if(extension.internalFingerprint&&!extension.enabled&&!current)return false;
  return !current||current.enabled!==extension.enabled||extension.needsReload;
 });
 if(!changes&&!cookies.length)return;
 onMessage({type:'startup-progress',label:changes?'正在首次准备此环境的扩展':'正在迁入已保存的登录数据'});
 onMessage({type:'notice',text:'正在本机准备扩展或迁移数据，完成后打开环境'});
 const {chromium}=require('playwright-core');
 const offline=await require('./setup-network.cjs').startSetupNetworkBlock();
 let context;
 try{context=await chromium.launchPersistentContext(profilePath,{
  executablePath:require('./browser-mode.cjs').desktopHost(),headless:false,chromiumSandbox:true,viewport:null,
  proxy:offline.proxy,
  ignoreDefaultArgs:['--disable-extensions',...(runtime.edition==='satloot-chromium'?['--enable-unsafe-swiftshader']:[])],args:['--enable-unsafe-extension-debugging','--disable-default-apps','--mute-audio','--restore-last-session',...kernelArguments(profile,runtime),...require('./native-ui-policy.cjs').nativeUiArguments(runtime,{automation:true}),...require('./profile-template-policy.cjs').templateBrowserArguments(profile),...require('./network-policy.cjs').browserNetworkArguments(profile,{runtime,selectedProxy:offline.proxy,requireProxy:true,strict:true})],env:{...process.env,...runtimeEnvironment(runtime)},
  timeout:30000
 });}catch(error){await offline.close();throw error;}
 let completed=false;
 try{
  await loadProfileExtensions(context,folder,extensions,{includeDisabled:true,onProgress:label=>onMessage({type:'startup-progress',label})});
  for(const file of cookies){
   const saved=unseal(fs.readFileSync(path.join(folder,file),'utf8')).filter(c=>!c.expirationDate||c.expirationDate>Date.now()/1000);
   if(saved.length)await context.addCookies(saved.map(require('./chromium-browser.cjs').chromiumCookie));
  }
  completed=true;
 }finally{onMessage({type:'startup-progress',label:'正在保存扩展准备结果'});try{await context.close();syncProfileExtensions({folder,profile,onMessage});}finally{await offline.close();}}
 if(completed)for(const file of cookies)fs.unlinkSync(path.join(folder,file));
}
module.exports={prepareManualProfile};
