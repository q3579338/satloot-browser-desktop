const fs=require('node:fs'),path=require('node:path');
function compareVersion(a,b){const left=a.split('.').map(Number),right=b.split('.').map(Number);for(let i=0;i<Math.max(left.length,right.length);i++){const difference=(left[i]||0)-(right[i]||0);if(difference)return Math.sign(difference);}return 0;}
function runtimeMarker(runtime){return {version:runtime.version,edition:runtime.edition,format:1};}
// A profile is permanently assigned to one engine. A newer Chrome profile is
// never opened by another browser, even when a caller bypasses the editor.
function prepareKernelProfile(profilePath,runtime){
 if(!['google-chrome','satloot-chromium'].includes(runtime.edition)||!/^(\d+\.){3}\d+$/.test(runtime.version))throw Error('环境内核配置不正确；仅支持 Google Chrome 或已验证的 SATLOOT 原生内核');
 if(runtime.edition==='satloot-chromium'&&(runtime.state!=='compiled-and-runtime-verified'||runtime.sourceCommit!==require('./native-fingerprint-policy.cjs').SOURCE_COMMIT))throw Error('原生指纹内核尚未验证，未创建或修改环境');
 const marker=path.join(profilePath,'.satloot-runtime.json');
 if(fs.existsSync(marker)){
  const saved=JSON.parse(fs.readFileSync(marker,'utf8'));
  if(saved.format!==1||!/^(\d+\.){3}\d+$/.test(saved.version))throw Error('环境内核标记不正确');
  if(saved.edition!==runtime.edition)throw Error('此环境已有另一内核的数据；该内核已移除，原数据保留');
  if(compareVersion(saved.version,runtime.version)>0)throw Error('不能用旧内核打开此环境，原数据保留');
  if(saved.version!==runtime.version){
   const pending=marker+'.pending';fs.writeFileSync(pending,JSON.stringify(runtimeMarker(runtime)));fs.renameSync(pending,marker);
  }
 }else{
  // A native candidate never adopts an unmarked Chrome directory. Explicitly
  // creating a new empty environment is the only allowed first-use path.
  if(runtime.edition==='satloot-chromium'&&fs.existsSync(profilePath)&&fs.readdirSync(profilePath).length)throw Error('原生指纹内核只能使用新建空环境，不能接管现有 Chrome 数据');
  fs.mkdirSync(profilePath,{recursive:true});
  fs.writeFileSync(marker,JSON.stringify(runtimeMarker(runtime)),{flag:'wx'});
 }
}
function kernelArguments(profile,runtime){
 if(runtime.edition==='satloot-chromium')return require('./native-fingerprint-policy.cjs').nativeFingerprintArguments(profile,runtime);
 if(runtime.edition!=='google-chrome')throw Error('旧内核已移除');
 if(profile?.fingerprint?.mode==='kernel')throw Error('原生指纹环境不能改用普通 Chrome 打开');
 return [];
}
function profileEngineEnvironment(profilePath){
 let edition='google-chrome';
 const file=path.join(profilePath,'.satloot-runtime.json');
 if(fs.existsSync(file))edition=JSON.parse(fs.readFileSync(file,'utf8')).edition;
 if(!['google-chrome','satloot-chromium'].includes(edition))throw Error('旧内核已移除；原环境数据保留');
 return {SATLOOT_BROWSER_ENGINE:edition};
}
module.exports={prepareKernelProfile,kernelArguments,profileEngineEnvironment};
