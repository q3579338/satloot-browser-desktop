const crypto=require('node:crypto');
const {domainToASCII}=require('node:url');
const defaults=require('./fingerprint-defaults.json');
function fingerprintSettings(input){
 const given=input?.features;
 if(given!=null&&(typeof given!=='object'||Array.isArray(given)))throw Error('指纹保护项目不正确');
 const features={};
 for(const [name,fallback] of Object.entries(defaults.features)){
  if(given?.[name]!=null&&typeof given[name]!=='boolean')throw Error('指纹保护项目必须为开启或关闭');
  features[name]=given?.[name]??fallback;
 }
 const raw=input?.exceptions??defaults.exceptions;
 const list=typeof raw==='string'?raw.split(/[\s,，;；]+/).filter(Boolean):raw;
 if(!Array.isArray(list)||list.length>50)throw Error('登录兼容例外最多填写 50 个域名');
 const exceptions=[];
 for(const value of list){
  if(typeof value!=='string'||!value.trim()||/[\s/:*?@#\\]/.test(value.trim()))throw Error('兼容例外请只填域名，例如 accounts.google.com，不含网址路径或通配符');
  const host=domainToASCII(value.trim().toLowerCase().replace(/\.$/,''));
  if(!host||host.length>253||host.split('.').some(label=>!(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/).test(label)))throw Error('兼容例外域名格式不正确');
  if(!exceptions.includes(host))exceptions.push(host);
 }
 return {features,exceptions};
}
function fingerprintProtection(input){
 if(input?.mode==='kernel'){
  const enabled=fingerprintSettings(input).features,native=require('./native-fingerprint-policy.cjs').nativeFingerprintSettings(input.native);
  return [enabled.canvas&&'native-canvas-readout',enabled.webgl&&'native-webgl-readout',enabled.audio&&'native-short-offline-audio',native.virtualHardware?'native-virtual-hardware':native.gpuIdentity&&'native-gpu-identity',native.fontPack&&'native-font-pack',native.screen&&'native-screen-size',(native.cpuCap!==null||native.memoryCapGiB!==null)&&'native-device-caps','native-fixed-timezone'].filter(Boolean).join(',');
 }
 if(input?.mode!=='protected')return 'none';
 const enabled=fingerprintSettings(input).features;
 return [enabled.canvas&&'canvas-2d-readout',enabled.webgl&&'webgl-rgba8-readout',enabled.audio&&'short-offline-audio'].filter(Boolean).join(',')||'none';
}
function defaultUserAgent(version){if(!/^\d+\.\d+\.\d+\.\d+$/.test(version))throw Error('内核版本格式不正确');return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split('.')[0]}.0.0.0 Safari/537.36`;}
function fingerprintConfig(input,profileId){
 const seed=input?.seed||crypto.createHash('sha256').update('satloot-fingerprint-v1:'+profileId).digest('hex');
 if(!/^[a-f0-9]{64}$/.test(seed))throw Error('指纹种子格式不正确');
 const mode=['balanced','privacy','protected','kernel'].includes(input?.mode)?input.mode:'native';
 return {version:mode==='kernel'?(input?.native?.virtualHardware?4:3):2,mode,seed,...fingerprintSettings(input),...(mode==='kernel'?{native:require('./native-fingerprint-policy.cjs').nativeFingerprintSettings(input?.native)}:{})};
}
// Genuine Chrome uses a persistent first-party extension in both launch paths.
// The separate native kernel gets policies at process launch, without a second
// page script or a browser identity override through CDP.
async function installFingerprint(context,profile){
 const config=fingerprintConfig(profile.fingerprint,profile.id);
 if(config.mode==='privacy')throw Error('Brave 模式已移除；原环境数据保留，不能改用 Chrome 打开');
 if(config.mode==='kernel')return {...config,requestedMode:'kernel',engine:'satloot-chromium',nativePrivacy:true,protection:fingerprintProtection(config),legacyEnhancementPaused:false};
 return {...config,requestedMode:config.mode,mode:config.mode==='protected'?'protected':'native',engine:'google-chrome',nativePrivacy:false,protection:fingerprintProtection(config),legacyEnhancementPaused:config.mode==='balanced'};
}
module.exports={fingerprintConfig,fingerprintSettings,fingerprintProtection,installFingerprint,defaultUserAgent};
