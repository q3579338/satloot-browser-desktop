'use strict';
// Local task UI navigation only: reuse the bound environment, never dispatch,
// resume a task, switch its runtime role or accept an arbitrary target profile.
function createHandoffEnvironmentOpener({get,open,show,select}){
 return async input=>{
  if(!input||Object.keys(input).some(k=>k!=='handoffId'))throw Error('请从交接记录打开关联环境');
  const detail=await get({handoffId:input.handoffId}),profileId=detail?.handoff?.profileId;
  if(!profileId)throw Error('这次任务没有可打开的环境');
  await open(profileId);await show();await select(profileId);
  return {ok:true,profileId,taskDispatched:false};
 };
}
module.exports={createHandoffEnvironmentOpener};
