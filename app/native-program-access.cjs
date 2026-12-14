'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
// The same program-file capabilities used by Chromium's Windows installer.
// These grant only read/execute to the browser's restricted child processes.
const capabilities=[
 'S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646',
 'S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798'
];
const checked=new Set();
function ensureNativeProgramAccess(runtime){
 if(runtime.edition!=='satloot-chromium'||process.platform!=='win32')return {changed:false,applicable:false};
 const directory=path.resolve(path.dirname(runtime.executablePath));
 if(path.basename(directory)!=='satloot-chromium'||path.basename(path.dirname(directory))!=='vendor'||path.basename(runtime.executablePath)!=='chrome.exe')throw Error('原生内核程序目录不正确');
 if(checked.has(directory))return {changed:false,cached:true};
 // Refuse redirection into a profile or any directory outside this package.
 for(let current=directory;;current=path.dirname(current)){
  if(fs.lstatSync(current).isSymbolicLink())throw Error('原生内核程序目录不能使用目录链接');
  if(path.dirname(current)===current)break;
 }
 if(fs.readdirSync(directory,{withFileTypes:true}).some(entry=>entry.isSymbolicLink()))throw Error('原生内核程序目录包含链接');
 const script=`$ErrorActionPreference='Stop'
$programDirectory=$env:SATLOOT_NATIVE_PROGRAM_DIRECTORY
$capabilities=@(${capabilities.map(sid=>"'"+sid+"'").join(',')})
$rights=[System.Security.AccessControl.FileSystemRights]::ReadAndExecute
$acl=Get-Acl -LiteralPath $programDirectory
$changed=$false
foreach($sid in $capabilities){
 $identity=[System.Security.Principal.SecurityIdentifier]::new($sid)
 $present=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | Where-Object {$_.IdentityReference.Value -eq $sid -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band $rights) -eq $rights -and ($_.InheritanceFlags -band 3) -eq 3 -and $_.PropagationFlags -eq 'None'}).Count -gt 0
 if(-not $present){$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($identity,$rights,3,0,'Allow'));$changed=$true}
}
if($changed){Set-Acl -LiteralPath $programDirectory -AclObject $acl}
$executableAcl=Get-Acl -LiteralPath (Join-Path $programDirectory 'chrome.exe')
foreach($sid in $capabilities){
 $present=@($executableAcl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | Where-Object {$_.IdentityReference.Value -eq $sid -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band $rights) -eq $rights}).Count -gt 0
 if(-not $present){throw 'Native program-file access did not inherit to chrome.exe'}
}
@{ok=$true;changed=$changed}|ConvertTo-Json -Compress`;
 const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const result=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,encoding:'utf8',timeout:20000,env:{...process.env,PSModulePath:path.join(path.dirname(shell),'Modules'),SATLOOT_NATIVE_PROGRAM_DIRECTORY:directory}});
 let report;try{report=JSON.parse(result.stdout);}catch{}
 if(result.error||result.status!==0||report?.ok!==true)throw Object.assign(Error('原生内核程序读取权限未能配置，请修复程序安装目录后重试；环境数据保留',{cause:result.error||Error(result.stderr||result.stdout)}),{code:'NATIVE_PROGRAM_ACCESS'});
 checked.add(directory);return report;
}
module.exports={ensureNativeProgramAccess};
