const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),source=path.join(root,'native/ExtensionFolder.cs'),dest=path.join(root,'app/native');
const compiler=path.join(process.env.WINDIR||'C:/Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const framework=path.join(process.env.WINDIR||'C:/Windows','Microsoft.NET/Framework64/v4.0.30319/WPF');
const file='extension-folder.exe',executable=path.join(dest,file);
execFileSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+','/reference:System.Web.Extensions.dll',...['UIAutomationClient.dll','UIAutomationTypes.dll','WindowsBase.dll'].map(f=>'/reference:'+path.join(framework,f)),'/out:'+executable,source],{windowsHide:true,stdio:'pipe'});
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const manifest={format:1,platform:'win32-x64',sourceSha256:sha(source),sha256:sha(executable),file};
fs.writeFileSync(path.join(dest,'extension-folder.json'),JSON.stringify(manifest,null,2));console.log(JSON.stringify(manifest));
