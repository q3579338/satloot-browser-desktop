// Archiving is reversible file retention. A running environment must save and
// exit normally, under the same gate used by starts and automation commands.
function createProfileArchive({vault,runtimes,get,occupied,close,isBusy=()=>false,onArchived=()=>{}}){
 return ({id})=>runtimes.serialize(id,async()=>{
  vault.get(id);
  if(isBusy(id))throw Error('环境正在保存、备份或恢复，请稍后再归档');
  const previous=get(id);
  if(previous){
   await previous.ready;
   if(await occupied(id,previous))throw Error('环境还有任务、下载或待确认弹窗。请先完成或释放，再保存并归档');
   await close(id);
  }
  if(get(id)||isBusy(id))throw Error('环境还没有完成保存关闭，暂未归档，请稍后重试');
  vault.archive(id);onArchived(id);
  return {ok:true,archived:true,savedAndClosed:!!previous,dataRetained:true};
 });
}
module.exports={createProfileArchive};
