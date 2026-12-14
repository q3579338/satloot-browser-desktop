const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function folderSelector(){
 const folder=path.join(__dirname,'native'),file=path.join(folder,'extension-folder.exe');
 const manifest=JSON.parse(fs.readFileSync(path.join(folder,'extension-folder.json'),'utf8'));
 if(manifest.format!==1||manifest.file!=='extension-folder.exe'||manifest.sha256!==crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'))throw Error('扩展安装组件校验失败');
 return file;
}
async function installPersistentExtension(context,folder,extension){
 const profilePath=path.join(folder,'browser/chromium'),directory=path.join(folder,'extensions',extension.id);
 const selector=folderSelector();
 const page=await context.newPage();let selection;
 try{
  await page.goto('chrome://extensions/');
  await page.waitForFunction(()=>typeof chrome.developerPrivate?.updateProfileConfiguration==='function',{},{timeout:8000});
  await page.evaluate(()=>new Promise((resolve,reject)=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true},()=>chrome.runtime.lastError?reject(Error(chrome.runtime.lastError.message)):resolve())));
  // Chrome's normal installer persists an unpacked extension. The CDP
  // Extensions.loadUnpacked operation deliberately removes it at next start.
  selection=page.evaluate(()=>new Promise(resolve=>chrome.developerPrivate.loadUnpacked({},()=>resolve({error:chrome.runtime.lastError?.message||null})))).then(result=>result,error=>({error:error.message}));
  await wait(300);
  const selected=await promisify(execFile)(selector,[profilePath,directory],{windowsHide:true,encoding:'utf8',timeout:16000,maxBuffer:16384,env:{...process.env,...require('./browser-kernel.cjs').profileEngineEnvironment(profilePath)}});
  if(JSON.parse(selected.stdout).selected!==true)throw Error('Chrome 未确认扩展目录');
  let timer;const result=await Promise.race([selection,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Chrome 尚未完成扩展安装')),12000);})]).finally(()=>clearTimeout(timer));
  if(result.error)throw Error(result.error);
 }finally{await page.close().catch(()=>{});}
}
module.exports={folderSelector,installPersistentExtension};
