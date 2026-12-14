const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
// Windows DPAPI wraps one per-installation key. Each browser process has its own
// Chromium user-data directory, so Electron safeStorage keys cannot be shared.
function dpapi(bytes,operation){
 if(process.platform!=='win32')throw Error('本版敏感数据存储仅支持已验证的 Windows DPAPI');
 const script="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $entropy=[Text.Encoding]::UTF8.GetBytes('satloot-browser/master/v1'); $result=[Security.Cryptography.ProtectedData]::"+operation+"($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result));";
 const output=execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{input:bytes.toString('base64'),encoding:'utf8',windowsHide:true,timeout:15000,stdio:['pipe','pipe','ignore']});return Buffer.from(output.trim(),'base64');
}
function createLocalCrypto(root){
 const file=path.join(root,'.master-key.dpapi');let master;
 if(fs.existsSync(file))master=dpapi(fs.readFileSync(file),'Unprotect');
 else{master=crypto.randomBytes(32);const wrapped=dpapi(master,'Protect');fs.writeFileSync(file,wrapped,{mode:0o600,flag:'wx'});}
 if(master.length!==32)throw Error('本机密钥不正确，已停止读取凭据');
 function seal(value){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',master,iv),raw=Buffer.from(JSON.stringify(value));try{const data=Buffer.concat([c.update(raw),c.final()]);return 'v1.'+Buffer.concat([iv,c.getAuthTag(),data]).toString('base64');}finally{raw.fill(0);}}
 function unseal(value){if(typeof value!=='string'||!value.startsWith('v1.'))throw Error('本机加密记录版本不正确');const bytes=Buffer.from(value.slice(3),'base64');if(bytes.length<28||bytes.length>256*1024*1024)throw Error('加密记录大小不正确');let raw;try{const d=crypto.createDecipheriv('aes-256-gcm',master,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(12,28));raw=Buffer.concat([d.update(bytes.subarray(28)),d.final()]);return JSON.parse(raw.toString('utf8'));}catch{throw Error('本机加密记录无法打开，请使用加密迁移包恢复；原数据未修改');}finally{raw?.fill(0);}}
 return {seal,unseal,destroy:()=>master.fill(0)};
}
module.exports={createLocalCrypto};
