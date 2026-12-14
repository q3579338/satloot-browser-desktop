// Extension changes are serialized with all other work in this environment.
// Live manual environments use Chrome's native extension controls.
function createExtensionSettings({vault,runtimes,get,isBusy=()=>false,emit=()=>{}}){
  return async function toggle({id,extensionId,enabled}){
    if(typeof enabled!=='boolean')throw Error('扩展启用状态不正确');
    return runtimes.serialize(id,async()=>{
      if(isBusy(id))throw Error('环境正在保存、备份或恢复，请稍后再更改扩展');
      const profile=vault.get(id),ext=profile.extensions.find(e=>e.id===extensionId);
      if(!ext)throw Error('扩展不存在');
      if(ext.enabled===enabled)return {ok:true,enabled,restarted:false};
      const previous=get(id);
      if(previous){
        await previous.ready;
        throw Error('运行中的环境请使用 Chrome 自带的扩展开关，无需重启。请打开“管理扩展”。');
      }
      vault.updateExtensions(id,profile.extensions.map(e=>e.id===extensionId?require('./extension-state.cjs').requestExtensionState(e,enabled):e));
      emit();return {ok:true,enabled,restarted:false};
    });
  };
}
module.exports={createExtensionSettings};
