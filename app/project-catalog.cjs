const {checkId,plain}=require('./core.cjs');
const {canonicalProjectId,linkedProjectIds}=require('./project-aliases.cjs');

function projectCatalog(vault,snapshot={}){
 const rows=new Map();
 for(const project of snapshot.projects||[]){
  if(typeof project.id==='string'&&project.id&&typeof project.name==='string'&&!project.mergedInto)rows.set(project.id,{id:project.id,name:project.name,fromWorkspace:true,...(project.mergedProjectIds?.length?{aliases:project.mergedProjectIds}:{})});
 }
 for(const profile of vault.data.profiles){
  const ids=linkedProjectIds(snapshot,profile);
  for(const id of ids)if(!rows.has(id))rows.set(id,{id,name:ids.length===1&&profile.projectName?profile.projectName:id,fromWorkspace:false});
 }
 return [...rows.values()];
}

function bindProject(vault,snapshot,{profileId,projectId,remove=false}){
 projectId=canonicalProjectId(snapshot,projectId);
 checkId(profileId);
 const stored=vault.data.profiles.find(p=>p.id===profileId);
 if(!stored)throw Error('环境不存在');
 const project=(snapshot.projects||[]).find(p=>p.id===projectId);
 if(!project)throw Error('项目尚未同步到本机，请先刷新工作台');
 const current=linkedProjectIds(snapshot,stored);
 const ids=remove?current.filter(id=>id!==projectId):[...new Set([...current,projectId])];
 if(ids.length>30)throw Error('每个环境最多关联 30 个项目');
 const names=new Map(projectCatalog(vault,snapshot).map(p=>[p.id,p.name]));
 // Change association metadata only: live profiles, encrypted credentials and
 // browser configuration never pass through profile normalization here.
 stored.projectIds=ids;stored.projectId=ids[0]||'';
 stored.projectName=plain(ids.map(id=>names.get(id)||id).join(' · '),100);
 vault.persist();
 return {ok:true,profileId,projectIds:ids};
}

module.exports={projectCatalog,bindProject};
