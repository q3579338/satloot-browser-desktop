'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {checkId}=require('./core.cjs');
const {requestExtensionState}=require('./extension-state.cjs');
const names=['manifest.json','core.js','worker.js','content.js','settings.html','settings.js','README.md'];
function validateJob(job,scope){
 if(scope!=='owner')throw Object.assign(Error('仅本机所有者可管理 X 面板'),{code:'OWNER_REQUIRED'});
 if(!job||Object.keys(job).some(k=>!['id','action','profileId','method','mode','createdAt','requestId','deadlineAt'].includes(k))||!['install','status'].includes(job.method))throw Object.assign(Error('X 面板管理参数不正确'),{code:'INVALID_ARGUMENT'});
 checkId(job.profileId);
 if(job.method==='install'&&job.mode!=='workspaceWrite')throw Object.assign(Error('只读请求不能安装 X 面板'),{code:'READ_ONLY'});
 return {id:job.profileId,method:job.method};
}
function bundle(appRoot){
 const file=path.join(appRoot,'app','x-panel-bundle.json'),value=JSON.parse(fs.readFileSync(file,'utf8'));
 if(value.format!==1||value.component!=='satloot-x-panel'||JSON.stringify(Object.keys(value.files).sort())!==JSON.stringify(names.slice().sort()))throw Error('X 面板程序包不完整');
 for(const name of names){const entry=value.files[name];if(typeof entry?.text!=='string'||crypto.createHash('sha256').update(entry.text).digest('hex')!==entry.sha256)throw Error('X 面板文件校验失败');}
 const manifest=JSON.parse(value.files['manifest.json'].text);
 if(manifest.manifest_version!==3||manifest.name!=='SATLOOT X 工作台'||!manifest.key||JSON.stringify(manifest.host_permissions)!==JSON.stringify(['https://x.com/*']))throw Error('X 面板身份或权限不匹配');
 const chromeId=crypto.createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex').slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
 return {value,manifest,chromeId};
}
function status({vault,profileId,appRoot}){
 const {chromeId,manifest}=bundle(appRoot),p=vault.get(profileId),extension=p.extensions.find(e=>e.component==='satloot-x-panel'&&e.chromeId===chromeId);
 if(!extension)return {ok:true,profileId,registered:false,installed:false,pending:false,version:manifest.version,chromeId};
 const rows=require('./extension-preferences.cjs').configuredState(vault.folder(profileId),[extension]);
 return {ok:true,profileId,registered:true,installed:!!rows[0].current,enabled:rows[0].current?.enabled===true,pending:!!extension.stateRequest,version:extension.version,chromeId,extensionId:extension.id};
}
function install({vault,profileId,appRoot,installExtension}){
 const p=vault.get(profileId);if(p.template==='claude')throw Error('CLAUDE 专用环境不安装 X 面板');
 const {value,manifest,chromeId}=bundle(appRoot),existing=p.extensions.find(e=>e.component==='satloot-x-panel');
 if(existing){
  if(existing.chromeId!==chromeId||existing.version!==manifest.version)throw Error('已有 X 面板版本或身份不同，请先核对后再更新');
  const current=status({vault,profileId,appRoot});
  if(current.installed&&current.enabled||current.pending)return {...current,alreadyPrepared:true};
  vault.updateExtensions(profileId,p.extensions.map(e=>e.id===existing.id?requestExtensionState(e,true,{install:true}):e));
  return {...current,pending:true};
 }
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'satloot-x-panel-program-'));
 try{
  for(const name of names)fs.writeFileSync(path.join(temporary,name),value.files[name].text,{flag:'wx'});
  const result=installExtension(profileId,temporary),next=vault.get(profileId),extension=next.extensions.find(e=>e.id===result.extensionId);
  if(!extension||extension.chromeId!==chromeId)throw Error('X 面板安装登记未能核实');
  Object.assign(extension,requestExtensionState(extension,true,{install:true}),{component:'satloot-x-panel',entry:'settings.html'});
  vault.updateExtensions(profileId,next.extensions);
  return {ok:true,profileId,registered:true,installed:false,pending:true,extensionId:extension.id,chromeId,version:extension.version};
 }finally{
  // Only this call's generated program staging directory; never a user profile.
  if(path.dirname(temporary)!==os.tmpdir()||!path.basename(temporary).startsWith('satloot-x-panel-program-'))throw Error('临时程序目录校验失败');
  fs.rmSync(temporary,{recursive:true,force:true});
 }
}
module.exports={validateJob,bundle,status,install};
