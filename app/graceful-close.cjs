// Wait for a successful normal exit. A crash, timeout or broken IPC is never
// permission to move the profile or force-kill a process holding wallet data.
function waitForGracefulClose(child,{timeoutMs=20000}={}){
 return new Promise((resolve,reject)=>{
  let done=false;
  function finish(error){if(done)return;done=true;clearTimeout(timer);child.removeListener('exit',exited);child.removeListener('error',failed);error?reject(error):resolve();}
  function exited(code,signal){finish(code===0&&!signal?null:Error('环境异常退出，未确认数据保存完成。已停止后续操作，请重新打开并正常关闭后重试'));}
  function failed(){finish(Error('环境的关闭连接已断开，已停止后续操作。请检查环境是否已正常退出'));}
  const timer=setTimeout(()=>finish(Error('环境尚未完成保存关闭，已停止后续操作；请稍后重试，没有强制结束进程')),timeoutMs);
  child.once('exit',exited);child.once('error',failed);
  try{child.send({type:'close'},error=>{if(error)failed();});}catch{failed();}
 });
}
module.exports={waitForGracefulClose};
