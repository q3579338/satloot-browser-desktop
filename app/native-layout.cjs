const crypto=require('node:crypto');

// Each renderer attachment gets a generation. Late resize/unmount calls from
// environment A can never hide or reposition the newly selected environment B.
function createNativeLayout({setLayout,getStatus=async()=>({}),getClientSize,canDisplay=()=>true}){
 let current=null,desired=null,tail=Promise.resolve();
 const enqueue=fn=>{const work=tail.then(fn);tail=work.catch(()=>{});return work;};
 const check=input=>{if(!current||input.id!==current.id||input.generation!==current.generation)throw Object.assign(Error('环境已经切换，请重新连接原生窗口'),{code:'NATIVE_ATTACHMENT_STALE'});};
 const hide=async()=>{if(current)await setLayout(current.id,{visible:false});};
 return {
  // Reserve the selection before startup is awaited. An earlier slow profile
  // must never hide a newer selection after its ready promise finally resolves.
  attach:(id,{ready=()=>{},requestId=null}={})=>{
   const selection={id,requestId,generation:crypto.randomUUID(),revision:0};desired=selection;
   return Promise.resolve().then(ready).then(()=>enqueue(async()=>{
    if(desired!==selection)return {stale:true,generation:selection.generation};
    if(current?.id!==id)await hide();
    if(desired!==selection)return {stale:true,generation:selection.generation};
    current=selection;return {generation:current.generation};
   }));
  },
  layout:input=>enqueue(async()=>{
   check(input);if(!Number.isSafeInteger(input.revision)||input.revision<=current.revision)throw Error('窗口尺寸请求已经过期');
   const raw=input.bounds,size=getClientSize();
   if(!raw||!['x','y','width','height'].every(k=>Number.isFinite(raw[k])))throw Error('窗口位置不正确');
   if(raw.width<0||raw.height<0||raw.x<-10000||raw.y<-10000)throw Error('窗口范围不正确');
   const x=Math.max(0,Math.min(size.width,Math.round(raw.x))),y=Math.max(0,Math.min(size.height,Math.round(raw.y)));
   const width=Math.max(0,Math.min(size.width-x,Math.round(raw.x+raw.width)-x)),height=Math.max(0,Math.min(size.height-y,Math.round(raw.y+raw.height)-y));
   const visible=input.visible===true&&canDisplay()&&width>=280&&height>=160;
   const result=await setLayout(current.id,{visible,bounds:{x,y,width,height}});current.revision=input.revision;
   return {visible,...result};
  }),
  status:input=>enqueue(async()=>{check(input);return getStatus(current.id);}),
  detach:input=>{
   if(desired?.id===input.id&&(input.generation===desired.generation||(input.requestId&&input.requestId===desired.requestId)))desired=null;
   return enqueue(async()=>{if(!current||current.id!==input.id||current.generation!==input.generation)return {released:false};await hide();current=null;return {released:true};});
  },
  hide:()=>enqueue(hide),
  close:()=>{desired=null;return enqueue(async()=>{await hide();current=null;});}
 };
}
module.exports={createNativeLayout};
