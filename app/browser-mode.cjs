const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function browserMode(value){
  if(value==null||value==='')return 'enhanced';
  if(!['enhanced','standard'].includes(value))throw Error('浏览器运行模式不正确');
  return value;
}
function desktopHost(){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('强化模式目前支持 Windows 64 位；未切换到前台运行');
  const folder=path.join(__dirname,'native'),file=path.join(folder,'desktop-host.exe');
  let manifest;try{manifest=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'),'utf8'));}catch{throw Error('独立后台组件缺失，请安装完整程序包');}
  const hash=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if(manifest.format!==1||manifest.file!=='desktop-host.exe'||manifest.sha256!==hash)throw Error('独立后台组件校验失败，已停止启动');
  return file;
}
function launchMode(profile,{snapshotOnly=false}={}){
  const mode=browserMode(profile.browserMode);
  return {mode,headless:mode==='standard'||snapshotOnly,executablePath:mode==='enhanced'&&!snapshotOnly?desktopHost():null};
}
module.exports={browserMode,desktopHost,launchMode};
