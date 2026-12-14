// Page commands share a live runtime; lifecycle changes take an exclusive gate.
// Admissions are FIFO: once close/switch/serialize is waiting, later commands
// cannot overtake it. The browser layer separately serializes each page.
const {requestContextOf}=require('./request-context.cjs');
function createRuntimeHandoff({get,start,close,occupied=()=>false,onTransition=()=>{}}){
 const gates=new Map(),transitions=new Map(),downgraded=Symbol('runtime-read-lease');
 const failure=(code,message)=>Object.assign(Error(message),{code});
 function assertCurrent(id,record,role){
  if(!record||get(id)!==record||(role!==undefined&&record.role!==role))
   throw failure('RUNTIME_CHANGED','环境已关闭或切换，请重新读取当前状态后再执行');
 }
 async function readyCurrent(id,record,role,requestContext){
  requestContext?.throwIfCancelled('runtime-ready');
  assertCurrent(id,record,role);await record.ready;
  requestContext?.throwIfCancelled('runtime-ready-complete');assertCurrent(id,record,role);return record;
 }
 async function ensure(id,role,{allowHandoff=true,requestContext}={}){
  requestContext?.throwIfCancelled('runtime-ensure');
  const previous=get(id);
  if(previous?.role===role)return readyCurrent(id,previous,role,requestContext);
  if(previous&&!allowHandoff)throw failure('BACKGROUND_HANDOFF_REQUIRED','当前为手动环境；只读调用不能重启接管，请先在 SATLOOT 点击交给 Codex');
  if(previous&&await occupied(id,previous,{requestContext}))throw failure('ENVIRONMENT_IN_USE','这个环境还有任务、下载或弹窗未结束，请先完成或释放后再交回');
  requestContext?.throwIfCancelled('runtime-occupied-checked');
  // An exit/replacement while checking occupancy must not close a newer runtime.
  if(get(id)!==previous)throw failure('RUNTIME_CHANGED','环境已关闭或切换，请重新读取当前状态后再执行');
  transitions.set(id,role);
  try{
   onTransition(id,role);
   if(previous){requestContext?.markDispatched('runtime-close');await close(id,{skipBackup:true,requestContext});}
   requestContext?.throwIfCancelled('runtime-before-start');
   if(get(id))throw failure('PROFILE_STILL_RUNNING','旧环境尚未关闭，已停止切换以保护数据');
   requestContext?.markDispatched('runtime-start');await start(id,role,{requestContext});
   requestContext?.throwIfCancelled('runtime-start-complete');const current=get(id);
   if(!current)throw failure('RUNTIME_CHANGED','环境未能启动或已经关闭');
   return await readyCurrent(id,current,role,requestContext);
  }finally{transitions.delete(id);onTransition(id,null);}
 }
 function gateFor(id){
  if(!gates.has(id))gates.set(id,{pending:[],readers:0,writer:false});
  return gates.get(id);
 }
 function cleanup(id,gate){
  if(!gate.writer&&!gate.readers&&!gate.pending.length&&gates.get(id)===gate)gates.delete(id);
 }
 async function invoke(id,entry,record){
  const role=entry.kind==='read'||entry.kind==='control'?entry.expectedRole:entry.role;
  entry.requestContext?.throwIfCancelled('runtime-command-admission');
  await readyCurrent(id,record,role,entry.requestContext);
  assertCurrent(id,record,role);
  entry.requestContext?.throwIfCancelled('runtime-before-command');
  const result=entry.kind==='ensure'?record:await entry.fn(record);
  entry.requestContext?.throwIfCancelled('runtime-command-complete');
  assertCurrent(id,record,role);
  return result;
 }
 function shared(id,gate,entry,record){
  entry.started=true;
  gate.readers++;
  Promise.resolve().then(()=>invoke(id,entry,record)).then(
   value=>{gate.readers--;entry.resolve(value);drain(id,gate);},
   error=>{gate.readers--;entry.reject(error);drain(id,gate);},
  );
 }
 function exclusive(id,gate,entry){
  entry.started=true;
  gate.writer=true;
  Promise.resolve().then(async()=>{
   entry.requestContext?.throwIfCancelled('runtime-exclusive-admission');
   if(entry.kind==='serialize'){entry.requestContext?.markDispatched('runtime-serialized-command');const value=await entry.fn();entry.requestContext?.throwIfCancelled('runtime-serialized-complete');return {value};}
   if(entry.kind==='close'){entry.requestContext?.markDispatched('runtime-close');const value=await close(id,entry.options);entry.requestContext?.throwIfCancelled('runtime-close-complete');return {value};}
   const record=await ensure(id,entry.role,entry.options);
   if(entry.kind==='run'&&!entry.options?.exclusive){
    // Startup/role preparation was exclusive. Pin this command before
    // releasing that gate so a queued close can never slip between them.
    shared(id,gate,entry,record);gate.writer=false;drain(id,gate);
    return downgraded;
   }
   return {value:await invoke(id,entry,record)};
  }).then(result=>{
   if(result===downgraded)return;
   gate.writer=false;
   entry.resolve(result.value);
   drain(id,gate);
  },error=>{gate.writer=false;entry.reject(error);drain(id,gate);});
 }
 function drain(id,gate){
  if(gate.writer)return;
  while(gate.pending.length){
   const entry=gate.pending[0];let record;
   try{
    entry.requestContext?.throwIfCancelled('runtime-queue-admission');
    record=get(id);
    if(entry.pinsExisting)assertCurrent(id,entry.expectedRuntime,entry.expectedRole);
   }catch(error){if(gate.pending[0]===entry)gate.pending.shift();entry.reject(error);continue;}
   const canShare=entry.kind==='read'||((entry.kind==='run'||entry.kind==='ensure')&&!entry.options?.exclusive&&record?.role===entry.role);
   if(canShare){gate.pending.shift();shared(id,gate,entry,record);continue;}
   if(gate.readers)break;
   gate.pending.shift();exclusive(id,gate,entry);break;
  }
  cleanup(id,gate);
 }
 function schedule(id,kind,entry={}){
  return new Promise((resolve,reject)=>{
   const requestContext=requestContextOf(entry.options);
   requestContext?.throwIfCancelled('runtime-queue');
   const record=get(id),pinsExisting=kind==='read'||kind==='control'||(kind==='run'&&record?.role===entry.role);
   if(kind==='control'){
    assertCurrent(id,record,record?.role);
    if(gates.get(id)?.writer||transitions.has(id))throw failure('RUNTIME_TRANSITION','环境正在切换或关闭，请等待完成后再操作');
   }
   const gate=gateFor(id);
   let settled=false,unsubscribe=()=>{};
   const settle=(fn,value)=>{if(settled)return;settled=true;unsubscribe();fn(value);};
   const queued={...entry,kind,requestContext,started:false,resolve:value=>settle(resolve,value),reject:error=>settle(reject,error),pinsExisting,expectedRuntime:record,expectedRole:record?.role};
   if(kind!=='control')gate.pending.push(queued);
   unsubscribe=requestContext?.onCancel(error=>{
    // Cancelling an active entry rejects its caller promptly, but the real
    // async work keeps its lease until it settles. Never release on a race.
    if(!queued.started){const index=gate.pending.indexOf(queued);if(index>=0)gate.pending.splice(index,1);}
    queued.reject(error);
    // Cancellation can be raised by the admission check inside drain(). Do
    // not recursively remove/admit another entry on that same stack.
    queueMicrotask(()=>drain(id,gate));
   })||(()=>{});
   if(kind==='control')shared(id,gate,queued,record);else drain(id,gate);
  });
 }
 return {
  transition:id=>transitions.get(id)||null,
  ensure:(id,role,options)=>schedule(id,'ensure',{role,options}),
  run:(id,role,fn,options)=>schedule(id,'run',{role,fn,options}),
  // Metadata can share the existing runtime but cannot start or switch it.
  read:(id,fn,options)=>schedule(id,'read',{fn,options}),
  // Release/approval must be able to drain an existing page-task queue while
  // a lifecycle writer waits for that queue. They do not start a runtime and
  // cannot overtake a writer that has actually begun. Callers must expose
  // this only for those bounded control messages, never ordinary page work.
  control:(id,fn,options)=>schedule(id,'control',{fn,options}),
  serialize:(id,fn,options)=>schedule(id,'serialize',{fn,options}),
  close:(id,options)=>schedule(id,'close',{options}),
 };
}
module.exports={createRuntimeHandoff};
