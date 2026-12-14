const fs=require('node:fs');
const path=require('node:path');
const {extensionRequest}=require('./extension-state.cjs');
// Install through Chrome's normal directory picker on the private desktop.
// Its CDP loadUnpacked API creates a temporary install removed at next start.
async function loadProfileExtensions(context,folder,extensions,{includeDisabled=false,onProgress=()=>{}}={}){
  if(!extensions.length)return [];
  const browser=context.browser();
  if(!browser)throw Error('当前浏览器没有提供扩展管理通道');
  const session=await browser.newBrowserCDPSession(),loaded=[];
  const explicitlyEnabledIds=new Set(extensions.filter(extension=>extensionRequest(extension)?.enabled===true||extension.internalFingerprint&&extension.enabled).map(extension=>extension.chromeId));
  let disabledBefore=[],installAttempted=false,primaryError=null;
  const restorationErrors=[];
  try{
    const existing=(await session.send('Extensions.getExtensions')).extensions;
    // CDP lists installed unpacked extensions, including disabled records.
    // Enabling developer mode during installation can reactivate imported ones.
    // A managed wallet requested to stay disabled still needs restoration if
    // installing a later component reactivates it. Only explicit enables win.
    disabledBefore=existing.filter(extension=>extension.enabled===false&&!explicitlyEnabledIds.has(extension.id)).map(extension=>extension.id);
    for(const extension of extensions){
      const request=extensionRequest(extension),internal=extension.internalFingerprint===true;
      const current=existing.find(e=>e.id===extension.chromeId);
      // Missing entries include extensions the user removed in Chrome. A saved
      // enabled flag, AI takeover or component refresh must never reinstall them.
      if(!current&&!internal&&!request?.install)continue;
      if(!internal&&!request){
        if(current.enabled&&path.resolve(current.path).toLowerCase()===path.resolve(folder,'extensions',extension.id).toLowerCase())loaded.push({id:extension.chromeId,provider:extension.provider||'custom'});
        continue;
      }
      if(!/^[a-f0-9-]{36}$/.test(extension.id)||!/^[a-p]{32}$/.test(extension.chromeId||''))throw Error('扩展身份不完整；已停止启动以保留原钱包身份');
      const directory=path.join(folder,'extensions',extension.id);
      const manifest=path.join(directory,'manifest.json');
      if(!fs.existsSync(manifest)||fs.lstatSync(directory).isSymbolicLink())throw Error('已启用的扩展文件不存在或路径不正确');
      if(!current&&extension.internalFingerprint===true&&!extension.enabled)continue;
      if(current&&path.resolve(current.path).toLowerCase()!==path.resolve(directory).toLowerCase())throw Error('扩展安装路径已变化；未覆盖浏览器现有扩展');
      if(!current){
        onProgress('正在安装 '+(extension.name||'浏览器扩展'));
        installAttempted=true;
        await require('./extension-installer.cjs').installPersistentExtension(context,folder,extension);
        const installed=(await session.send('Extensions.getExtensions')).extensions.find(e=>e.id===extension.chromeId);
        if(!installed||path.resolve(installed.path).toLowerCase()!==path.resolve(directory).toLowerCase())throw Error('扩展身份与原环境不一致；未继续打开钱包');
      }
      const desired=internal?extension.enabled:request.enabled;
      if(!desired&&!disabledBefore.includes(extension.chromeId))disabledBefore.push(extension.chromeId);
      // Reload only this first-party module when its code or seed changed.
      const reload=extension.internalFingerprint===true&&extension.needsReload&&current?.enabled;
      if(reload)await require('./extension-control.cjs').setChromeExtensionEnabled(context,extension.chromeId,false);
      // Query again after an install: developer-mode changes can make the
      // initial snapshot stale even for an extension handled later in this loop.
      const actual=installAttempted?(await session.send('Extensions.getExtensions')).extensions.find(e=>e.id===extension.chromeId):current;
      if(reload||!actual||actual.enabled!==desired)await require('./extension-control.cjs').setChromeExtensionEnabled(context,extension.chromeId,desired);
      if(extension.internalFingerprint===true){
        const confirmed=(await session.send('Extensions.getExtensions')).extensions.find(e=>e.id===extension.chromeId);
        if(!confirmed||confirmed.enabled!==extension.enabled)throw Error('指纹保护模块状态未确认');
        require('./fingerprint-protection.cjs').markFingerprintProtectionApplied(folder,extension);
      }
      if(desired)loaded.push({id:extension.chromeId,provider:extension.provider||'custom'});
    }
  }catch(error){
    primaryError=error;
  }finally{
    if(installAttempted&&disabledBefore.length){
      try{
        const current=(await session.send('Extensions.getExtensions')).extensions;
        for(const id of disabledBefore){
          if(!current.some(extension=>extension.id===id&&extension.enabled===true))continue;
          try{await require('./extension-control.cjs').setChromeExtensionEnabled(context,id,false);}
          catch(error){restorationErrors.push({id,message:error.message});}
        }
      }catch(error){restorationErrors.push({id:null,message:error.message});}
    }
    await session.detach().catch(()=>{});
  }
  if(primaryError||restorationErrors.length){
    const error=primaryError||new Error('原先关闭的扩展未能全部恢复，请检查扩展状态');
    const failure=new Error('正常 Chrome 加载扩展失败：'+error.message,{cause:error});
    failure.code='EXTENSION_LOAD_FAILED';
    if(restorationErrors.length)failure.restorationErrors=restorationErrors;
    throw failure;
  }
  return loaded;
}
// Read current managed registrations without opening an extensions page,
// toggling developer mode, installing anything or touching wallet storage.
async function managedExtensionSnapshot(context,folder,extensions){
 const session=await context.browser().newBrowserCDPSession();
 try{
  const result=await session.send('Extensions.getExtensions');
  if(!Array.isArray(result.extensions))throw Error('扩展状态未完整返回');
  const current=result.extensions;
  if(current.some(item=>typeof item.id!=='string'||typeof item.enabled!=='boolean'||typeof item.path!=='string'))throw Error('扩展状态字段不完整');
  const rows=extensions.filter(extension=>extension.storage!=='chrome-native').map(extension=>{
   const found=current.find(item=>item.id===extension.chromeId);
   // A same-ID registration at another path is not evidence of deletion.
   if(found&&path.resolve(found.path).toLowerCase()!==path.resolve(folder,'extensions',extension.id).toLowerCase())throw Error('扩展安装位置已变化，请在浏览器中核对');
   return {extension,current:found||null};
  });
  const state=require('./extension-state.cjs');
  return {managedExtensions:state.mergeExtensionObservations(extensions,state.extensionObservations(rows)).filter(extension=>extension.storage!=='chrome-native'),source:'live-browser'};
 }finally{await session.detach().catch(()=>{});}
}
module.exports={loadProfileExtensions,managedExtensionSnapshot};
