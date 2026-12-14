const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),source=path.join(root,'native','QuietStartup.cs'),dest=path.join(root,'app','native','quiet-startup.exe');
const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
execFileSync(csc,['/nologo','/target:winexe','/platform:x64','/optimize+','/out:'+dest,source],{windowsHide:true,stdio:'pipe'});
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const manifest={format:1,sourceSha256:sha(source),sha256:sha(dest)};
fs.writeFileSync(path.join(root,'app','native','quiet-startup.json'),JSON.stringify(manifest,null,2));
console.log(JSON.stringify(manifest));
