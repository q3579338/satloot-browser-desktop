'use strict';
// Aliases are project metadata from the connected workbench, not profile edits.
function canonicalProjectId(snapshot,id){
 const projects=snapshot?.projects||[],seen=new Set(),original=id;
 while(id&&!seen.has(id)){seen.add(id);const row=projects.find(p=>p.id===id);if(!row?.mergedInto)return id;if(!projects.some(p=>p.id===row.mergedInto))return original;id=row.mergedInto;}
 return original;
}
function sameProject(snapshot,a,b){return !!a&&!!b&&canonicalProjectId(snapshot,a)===canonicalProjectId(snapshot,b);}
function linkedProjectIds(snapshot,profile){return [...new Set((profile.projectIds||[profile.projectId]).filter(Boolean).map(id=>canonicalProjectId(snapshot,id)))];}
function projectLabels(snapshot,profile){return linkedProjectIds(snapshot,profile).map(id=>({id,name:snapshot?.projects?.find(p=>p.id===id)?.name||((profile.projectIds||[]).length<=1?profile.projectName:'')||id}));}
module.exports={canonicalProjectId,sameProject,linkedProjectIds,projectLabels};
