const MODES=new Set(['manager','main','all','selected']);
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function profileId(value,{optional=false}={}){
 if(optional&&(value==null||value===''))return '';
 if(typeof value!=='string'||!ID.test(value))throw Error('启动设置中的环境编号不正确');
 return value;
}
// Pure normalization. Choosing a main environment without specifying a mode
// means "start the main environment"; an absent configuration means manager.
function normalize(input={}){
 if(input==null)input={};
 if(typeof input!=='object'||Array.isArray(input))throw Error('启动设置格式不正确');
 const mainProfileId=profileId(input.mainProfileId,{optional:true});
 const mode=input.mode===undefined?(mainProfileId?'main':'manager'):input.mode;
 if(!MODES.has(mode))throw Error('请选择有效的启动方式');
 const source=input.profileIds===undefined?[]:input.profileIds;
 if(!Array.isArray(source))throw Error('请选择需要启动的环境');
 return {mode,mainProfileId,profileIds:[...new Set(source.map(id=>profileId(id)))]};
}
function active(profiles){
 const seen=new Set();
 return (Array.isArray(profiles)?profiles:[]).filter(p=>{
  if(!p||typeof p.id!=='string'||!ID.test(p.id)||seen.has(p.id)||p.archived||p.archivedAt||p.deleted||p.deletedAt||['archived','deleted'].includes(p.status))return false;
  seen.add(p.id);return true;
 });
}
function safeSettings(input){try{return normalize(input);}catch{return normalize();}}
// Planning never opens a browser or changes the saved settings. All follows
// library order; selected retains the user's saved selection order.
function plan(profiles,settings){
 const saved=safeSettings(settings),available=active(profiles),ids=new Set(available.map(p=>p.id));
 let profileIds=[];
 if(saved.mode==='all')profileIds=available.map(p=>p.id);
 if(saved.mode==='main'&&ids.has(saved.mainProfileId))profileIds=[saved.mainProfileId];
 if(saved.mode==='selected')profileIds=saved.profileIds.filter(id=>ids.has(id));
 return {profileIds,selectedId:profileIds.includes(saved.mainProfileId)?saved.mainProfileId:(profileIds[0]||null)};
}
function read(vault){
 const saved=safeSettings(vault?.data?.startupPreferences),ids=new Set(active(vault?.data?.profiles).map(p=>p.id));
 return {...saved,mainProfileId:ids.has(saved.mainProfileId)?saved.mainProfileId:'',profileIds:saved.profileIds.filter(id=>ids.has(id))};
}
function save(vault,input){
 if(!vault?.data||typeof vault.persist!=='function')throw Error('环境库尚未就绪');
 const next=normalize(input),ids=new Set(active(vault.data.profiles).map(p=>p.id));
 if(next.mainProfileId&&!ids.has(next.mainProfileId))throw Error('所选主环境已被移除，请重新选择');
 if(next.profileIds.some(id=>!ids.has(id)))throw Error('勾选的环境中有已移除的项目，请重新选择');
 if(next.mode==='main'&&!next.mainProfileId)throw Error('请选择主环境');
 if(next.mode==='selected'&&!next.profileIds.length)throw Error('请勾选至少一个环境');
 const had=Object.hasOwn(vault.data,'startupPreferences'),previous=vault.data.startupPreferences;
 vault.data.startupPreferences=next;
 try{vault.persist();}catch(error){if(had)vault.data.startupPreferences=previous;else delete vault.data.startupPreferences;throw error;}
 return read(vault);
}
module.exports={normalize,plan,read,save};
