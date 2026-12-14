const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
function inside(root,relative){
  if(typeof relative!=='string'||path.isAbsolute(relative)||relative.split(/[\\/]/).some(x=>x==='..'))throw Error('浏览器程序路径不正确');
  const file=path.resolve(root,relative),rel=path.relative(root,file);
  if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('浏览器程序路径越界');
  return file;
}
function digest(file){const h=crypto.createHash('sha256'),b=Buffer.alloc(1024*1024),fd=fs.openSync(file,'r');try{let n;while((n=fs.readSync(fd,b,0,b.length,null)))h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
const nativeVerificationCache=new Map();
function verifyNativeFiles(runtime,manifest,folder){
  if(manifest.sourceCommit!==runtime.sourceCommit||manifest.state!=='compiled-and-runtime-verified'||!Array.isArray(manifest.files)||manifest.files.length<2||manifest.files.length>10000)throw Error('原生内核构建与验证记录不一致');
  if(runtime.capabilities?.includes('proxy-dns-guard-v1')){
    const actual=manifest.proxyDnsGuard,expected=runtime.proxyDnsGuard;
    if(!actual||!expected||!manifest.capabilities?.includes('proxy-dns-guard-v1')||
       ['capability','patchSHA256','wireFormat','runtimeReportSHA256'].some(key=>actual[key]!==expected[key])||
       manifest.files.find(row=>row.file==='build-evidence/proxy-dns-runtime.json')?.sha256!==expected.runtimeReportSHA256)
      throw Error('受控 DNS 内核与验收记录不一致，已停止启动');
  }
  if(runtime.capabilities?.includes('virtual-hardware-v1')){
    const actual=manifest.virtualHardware,expected=runtime.virtualHardware;
    if(!actual||!expected||!manifest.capabilities?.includes('virtual-hardware-v1')||
       ['capability','catalogSHA256','runtimeReportSHA256'].some(key=>actual[key]!==expected[key])||
       JSON.stringify(actual.gpuPresetIds)!==JSON.stringify(expected.gpuPresetIds)||
       manifest.files.find(row=>row.file==='build-evidence/virtual-hardware-catalog.json')?.sha256!==expected.catalogSHA256||
       manifest.files.find(row=>row.file==='build-evidence/virtual-hardware-runtime.json')?.sha256!==expected.runtimeReportSHA256)
      throw Error('虚拟硬件内核与目录或验收记录不一致，已停止启动');
  }
  const names=new Set(),entries=[];
  for(const entry of manifest.files){
    if(!entry||typeof entry.file!=='string'||!Number.isSafeInteger(entry.size)||entry.size<0||!/^[a-f0-9]{64}$/.test(entry.sha256||''))throw Error('原生内核资源清单格式不正确');
    const name=entry.file.replaceAll('\\','/').toLowerCase();
    if(names.has(name))throw Error('原生内核资源清单含重复路径');
    names.add(name);
    const file=inside(folder,entry.file);
    let stat;try{stat=fs.lstatSync(file);}catch{throw Error('原生内核程序资源缺失，请重新安装完整程序包');}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==entry.size)throw Error('原生内核程序资源已变化；已停止启动');
    entries.push({file,entry,stamp:[file,stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':')});
  }
  if(!names.has('chrome.exe')||![...names].some(name=>name.endsWith('.dll')))throw Error('原生内核组件清单不完整');
  // Hash only program resources on the first check or after a metadata change.
  // Repeated manager state reads never scan or hash browser profiles.
  const key=path.resolve(runtime.manifestPath).toLowerCase();
  const stamp=runtime.manifestSha256+'\n'+entries.map(row=>row.stamp).join('\n');
  if(nativeVerificationCache.get(key)!==stamp){
    for(const {file,entry} of entries)if(digest(file)!==entry.sha256)throw Error('原生内核程序已变化；已停止启动，避免使用损坏资源');
    require('./native-program-access.cjs').ensureNativeProgramAccess(runtime);
    nativeVerificationCache.set(key,stamp);
  }
  return runtime;
}
function browserRuntime(root=path.resolve(__dirname,'..'),profile=null){
  const vendor=path.join(root,'vendor');
  if(profile?.fingerprint?.mode==='privacy')throw Error('Brave 模式已移除；原环境数据保留，不能改用 Chrome 打开');
  if(!profile||profile?.fingerprint?.mode==='kernel'){
    const config=require('./native-kernel-catalog.cjs').nativeKernelConfig(root);
    return {...config,executablePath:inside(vendor,config.executable),manifestPath:inside(vendor,config.manifest)};
  }
  throw Error('公开版不附带 Google Chrome，原环境保留，请在原客户端打开。');
}
function browserRuntimeForProfile(profile,root=path.resolve(__dirname,'..')){return browserRuntime(root,profile);}
function runtimeEnvironment(runtime){if(!['google-chrome','satloot-chromium'].includes(runtime.edition))throw Error('不支持的浏览器内核');return {SATLOOT_BROWSER_ENGINE:runtime.edition};}
function verifyRuntime(runtime){
  if(!['google-chrome','satloot-chromium'].includes(runtime.edition))throw Error('旧浏览器内核已移除');
  if(!fs.existsSync(runtime.executablePath)||digest(runtime.manifestPath)!==runtime.manifestSha256)throw Error('固定版本浏览器文件不完整，请重新安装完整程序包');
  const manifest=JSON.parse(fs.readFileSync(runtime.manifestPath,'utf8'));
  if(manifest.edition!==runtime.edition||manifest.version!==runtime.version)throw Error('浏览器版本与清单不一致');
  const folder=path.dirname(runtime.manifestPath);
  if(runtime.edition==='satloot-chromium')return verifyNativeFiles(runtime,manifest,folder);
  for(const name of ['chrome.exe',runtime.version+'/chrome.dll']){
    const entry=manifest.files.find(f=>f.file===name),file=inside(folder,name);
    if(!entry||!fs.existsSync(file)||digest(file)!==entry.sha256)throw Error('浏览器程序已变化；已停止启动，避免静默切换版本');
  }
  return runtime;
}
module.exports={browserRuntime,browserRuntimeForProfile,verifyRuntime,runtimeEnvironment};
