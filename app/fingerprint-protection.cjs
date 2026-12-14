'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fingerprintSettings}=require('./fingerprint.cjs');

const ID='238b0d77-36bc-498f-a5cd-c14c8a8e81f2';
const KEY='MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp/QPiF3j4GPj4JrSFL8qCrkSctL2UNyPWZUxD9Hb7QnzncOIVUiZZgk5OVZU3HzuRTlr6ydlNNciLkDMBvQSeiEBz+BXs3znzwRcudANucJmywZptX2mAte01PV4LdULmiZfhWss6JhYttYS/ZliMTQAtPVRhqbkpQEhQzYoQ0h6zbkuP8sl96LpWFlxQPwfU53XKRnS7OssecuXSqPqqVHJi/2P4nGg0OionR2jUrkHmwrDE06Ohoqt4kvpFV7Ez24cbA0nRbIn21CtUynkmQ5u2wkpUBzjTc3qneYLAk7aD3saGkbYy0T8DYu8YGG5bYPU8UkrT7Urscp5G/xzzQIDAQAB';
const CHROME_ID='jginodcfdcndpjkihigmnbbdjhgmoegd',VERSION='1.2.0';
const NAME='SATLOOT 指纹保护',APPLIED='.satloot-fingerprint-applied.json';
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function directory(folder){
  const root=path.resolve(folder),parent=path.join(root,'extensions'),target=path.join(parent,ID);
  for(const item of [root,parent,target])if(fs.existsSync(item)&&fs.lstatSync(item).isSymbolicLink())throw Error('指纹保护组件不能使用链接目录');
  return target;
}
function atomicWrite(file,value){
  if(fs.existsSync(file)&&fs.readFileSync(file,'utf8')===value)return;
  const pending=file+'.'+crypto.randomUUID()+'.pending';
  try{fs.writeFileSync(pending,value,{flag:'wx',mode:0o600});fs.renameSync(pending,file);}
  finally{if(fs.existsSync(pending))fs.unlinkSync(pending);}
}
function applied(directory){
  try{const state=JSON.parse(fs.readFileSync(path.join(directory,APPLIED),'utf8'));return state.format===1?state:null;}
  catch(error){if(error.code==='ENOENT')return null;throw Error('指纹保护状态暂时无法读取');}
}
function currentBuild(directory){
  const manifestText=fs.readFileSync(path.join(directory,'manifest.json'),'utf8'),manifest=JSON.parse(manifestText);
  const file=manifest.content_scripts?.[0]?.js?.[0];
  if(manifest.key!==KEY||!/^(?:canvas|privacy)-[a-f0-9]{64}\.js$/.test(file||''))throw Error('指纹保护组件身份不正确');
  const script=fs.readFileSync(path.join(directory,file),'utf8');
  if(file!==file.split('-')[0]+'-'+sha(script)+'.js')throw Error('指纹保护组件内容不完整');
  return {version:manifest.version,digest:sha(manifestText+'\0'+script)};
}
function record(directory,enabled){
  const build=currentBuild(directory),last=applied(directory);
  return {id:ID,chromeId:CHROME_ID,name:NAME,provider:'satloot-fingerprint',version:build.version,entry:'',enabled,internalFingerprint:true,
    contentDigest:build.digest,needsReload:!last||last.digest!==build.digest||last.enabled!==enabled};
}
function prepareFingerprintProtection(folder,profile){
  const target=directory(folder),settings=fingerprintSettings(profile?.fingerprint);
  const enabled=profile?.fingerprint?.mode==='protected'&&Object.values(settings.features).some(Boolean);
  if(!enabled)return fs.existsSync(target)?[record(target,false)]:[];
  const seed=profile.fingerprint.seed;
  if(!/^[a-f0-9]{64}$/.test(seed||''))throw Error('指纹保护种子格式不正确');
  const config=JSON.stringify({seed,version:VERSION});
  const modules=Object.entries(settings.features).filter(([,enabled])=>enabled).map(([feature])=>
    fs.readFileSync(path.join(__dirname,'fingerprint-'+feature+'.js'),'utf8').replace('__SATLOOT_FINGERPRINT_CONFIG__',config)
  ).join('\n;\n');
  const originHelper=fs.readFileSync(path.join(__dirname,'fingerprint-origin.js'),'utf8');
  const script="(()=>{\n'use strict';\nconst __satlootFingerprintOrigin=("+originHelper+")("+JSON.stringify(settings.exceptions)+");\nif(!__satlootFingerprintOrigin)return;\n"+modules+'\n})();\n';
  const file='privacy-'+sha(script)+'.js';
  const manifest={manifest_version:3,name:NAME,version:VERSION,key:KEY,
    description:'按环境与网站保护画布、常用 WebGL 图像和短离线音频读出；兼容例外保持原生，浏览器身份和钱包页面不变。',
    content_scripts:[{matches:['http://*/*','https://*/*'],
      exclude_matches:settings.exceptions.map(host=>'*://'+(/^\d+(?:\.\d+){3}$/.test(host)?host:'*.'+host)+'/*'),
      js:[file],run_at:'document_start',world:'MAIN',all_frames:true,match_about_blank:true,match_origin_as_fallback:true}]};
  fs.mkdirSync(target,{recursive:true});
  // Write the content-addressed script first, then atomically publish its
  // manifest. A failed update leaves the previous manifest usable.
  atomicWrite(path.join(target,file),script);
  atomicWrite(path.join(target,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  return [record(target,true)];
}
function markFingerprintProtectionApplied(folder,extension){
  if(extension?.internalFingerprint!==true||extension.id!==ID||extension.chromeId!==CHROME_ID||typeof extension.enabled!=='boolean')throw Error('指纹保护加载记录不正确');
  const target=directory(folder),build=currentBuild(target);
  if(build.digest!==extension.contentDigest||build.version!==extension.version)throw Error('指纹保护组件已变化，请重新准备');
  // Commit only after Chrome confirmed install/enable/reload. Preparing files
  // alone must not hide a failed installation from the next startup.
  atomicWrite(path.join(target,APPLIED),JSON.stringify({format:1,digest:build.digest,version:build.version,enabled:extension.enabled})+'\n');
}
module.exports={prepareFingerprintProtection,markFingerprintProtectionApplied};
