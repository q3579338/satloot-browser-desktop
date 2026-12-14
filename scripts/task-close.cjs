'use strict';
// First-class, task-scoped cleanup for a client whose live MCP schema is older
// than the installed program. Uses exactly the current WorkspaceTaskTools API;
// never accepts an environment/project, CDP endpoint, URL or arbitrary method.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
async function main(){
 const raw=fs.readFileSync(0,'utf8');if(raw.length>12000)throw Error('清理请求过长');const input=JSON.parse(raw);
 const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
 if(!input||Object.keys(input).some(k=>!['handoffId','taskId','pageIds'].includes(k))||!uuid(input.handoffId)||!uuid(input.taskId)||!Array.isArray(input.pageIds)||input.pageIds.length<1||input.pageIds.length>10||new Set(input.pageIds).size!==input.pageIds.length||input.pageIds.some(id=>!uuid(id)))throw Error('清理参数不正确');
 const {WorkspaceTaskTools}=await import('../app/workspace-task-tools.mjs');
 const wrapper=new WorkspaceTaskTools(path.join(__dirname,'browserctl.cjs')),owner='task-cleanup-'+crypto.createHash('sha256').update(input.handoffId+'|'+input.taskId).digest('hex').slice(0,36),call=(tool,args)=>wrapper.handle('workspace_task_browser',{handoffId:input.handoffId,tool,arguments:args},owner),results=[];
 let admitted=false;
 try{
  await wrapper.handle('workspace_task',{handoffId:input.handoffId},owner);
  const resumed=await call('resume_task',{taskId:input.taskId});
  if(resumed.ok===false||resumed.queued||resumed.requiresBind)return {ok:false,code:resumed.code||'TASK_UNAVAILABLE',reason:resumed.error||'原任务当前不可用于清理',results};
  admitted=true;
  for(const pageId of input.pageIds){
   const observed=await call('read_page',{taskId:input.taskId,pageId,mode:'elements',maxText:200});
   if(observed.ok===false){results.push({pageId,closed:false,code:observed.code,reason:observed.error});if(observed.code==='HUMAN_CONTROL')break;continue;}
   const result=await call('close_tab',{taskId:input.taskId,pageId,observationId:observed.observationId,reason:'cleanup'});
   results.push({pageId,closed:result.closed===true,code:result.code||null,reason:result.reason||null});
   if(result.code==='HUMAN_CONTROL')break;
  }
  return {ok:true,results,closed:results.filter(r=>r.closed).length};
 }finally{if(admitted)await call('release',{taskId:input.taskId}).catch(()=>{});}
}
main().then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(JSON.stringify({ok:false,code:error.code||'CLEANUP_FAILED',reason:error.message}));process.exitCode=1;});
