const fs=require('node:fs'),path=require('node:path');
// Read only extension metadata. Chrome owns its protected preferences and all
// wallet storage. Never write a protected preference or change an extension ID.
function extensionPreferences(profilePath){
 const settings={};
 for(const file of ['Preferences','Secure Preferences'])try{
  Object.assign(settings,JSON.parse(fs.readFileSync(path.join(profilePath,'Default',file),'utf8')).extensions?.settings||{});
 }catch(error){if(error.code!=='ENOENT')throw Error('Chrome 扩展设置暂时无法读取，请正常关闭此环境后重试');}
 return settings;
}
function installedState(settings,extension,directory){
 const entry=settings[extension.chromeId];
 // CDP installs are explicitly removed by Chrome at its next startup. They
 // must go through the normal persistent installer before manual browsing.
 if(!entry?.path||(Number(entry.creation_flags||0)&32768)!==0)return null;
 const actual=path.resolve(directory,'..','..','browser','chromium','Default',entry.path);
 if(path.resolve(actual).toLowerCase()!==path.resolve(directory).toLowerCase())return null;
 try{
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
  if(!manifest.name||!manifest.version||![2,3].includes(manifest.manifest_version))return null;
 }catch{return null;}
 const reasons=entry.disable_reasons;
 const disabled=Array.isArray(reasons)?reasons.length>0:Number(reasons||0)!==0;
 const blocked=entry.blacklist===true||entry.blocklist===true||Number(entry.blacklist_state||entry.blocklist_state||0)!==0;
 // Current Chrome omits the legacy state field; disable_reasons is then the
 // authoritative flag. Still reject explicit unknown/disabled legacy states.
 return {enabled:(entry.state==null||entry.state===1)&&!disabled&&!blocked};
}
function configuredState(folder,extensions){
 const settings=extensionPreferences(path.join(folder,'browser','chromium'));
 return extensions.map(extension=>({extension,current:installedState(settings,extension,path.join(folder,'extensions',extension.id))}));
}
module.exports={extensionPreferences,installedState,configuredState};
