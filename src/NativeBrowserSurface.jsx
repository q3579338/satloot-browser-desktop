import React,{useEffect,useRef,useState} from 'react';
import {displayError} from './display-error.js';

// This is the docking anchor for Chrome's original top-level HWND, never an
// image or a remote screen. Only the invisible layout anchor is a child HWND.
// Actual rendering, hit testing, text selection and menus belong to Chrome.
export default function NativeBrowserSurface({profileId,engineName='Chrome',suspended=false}){
 const area=useRef(null),suspendedRef=useRef(suspended),visibilityEpoch=useRef(0),scheduleRef=useRef(null),[status,setStatus]=useState('connecting'),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 if(suspendedRef.current!==suspended)visibilityEpoch.current++;
 suspendedRef.current=suspended;
 useEffect(()=>{
  if(!profileId||!area.current)return;
  const requestId=globalThis.crypto.randomUUID();
  let disposed=false,generation=null,resizeTimer=null,revision=0,missingSince=null,inFlight=false,healthInFlight=false,again=false,applied=null;
  // Cover the complete attach + first layout, including a hung layout reply.
  const connectionTimer=setTimeout(()=>{if(!disposed){setStatus('error');setError('连接显示用时较长。环境首次准备扩展时需要等待；可以重新连接显示，原浏览数据会保留。');}},20000);
  setStatus('connecting');setError('');
  const update=async()=>{
   if(disposed||!generation)return;
   if(inFlight){again=true;return;}
   const rect=area.current.getBoundingClientRect();
   const visible=!suspendedRef.current&&!document.hidden,bounds={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
   const signature=JSON.stringify({visible,bounds});if(signature===applied)return;
   inFlight=true;
   try{
    const result=await window.satloot.call('native.layout',{id:profileId,generation,revision:++revision,
     visible,bounds});
    if(!disposed){
     if(!result||result.stale||typeof result.visible!=='boolean')throw Error('显示连接已失效，请重新连接显示');
     if(result.browserWindowReady===false){
      missingSince??=Date.now();
      if(Date.now()-missingSince<8000){setStatus('connecting');clearTimeout(resizeTimer);resizeTimer=setTimeout(update,300);}
      else{setStatus('error');setError('Chrome 的原生窗口没有就绪。请重连显示；仍无响应时，回到环境库正常关闭后重新打开。');}
     }else{clearTimeout(connectionTimer);missingSince=null;applied=result.visible===visible?signature:null;setStatus(result.private?'private':result.visible?'ready':'hidden');setError('');}
    }
   }catch(e){if(!disposed){clearTimeout(connectionTimer);applied=null;setStatus('error');setError(displayError(e));}}
   finally{inFlight=false;if(again&&!disposed){again=false;schedule();}}
  };
  const schedule=()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(update,40);};
  // Resume/minimize may hide Chrome at the native layer even if the rectangle
  // is unchanged. Reconcile visibility once, without reattaching the browser.
  const reconcile=()=>{visibilityEpoch.current++;applied=null;schedule();};scheduleRef.current=schedule;
  const observer=new ResizeObserver(schedule);observer.observe(area.current);
  // Only observe the displayed environment. A native display failure must
  // expose recovery instead of leaving a permanently blank browser rectangle.
  const healthTimer=setInterval(async()=>{
   if(disposed||!generation||inFlight||healthInFlight||suspendedRef.current||document.hidden)return;
   healthInFlight=true;
   const observedRevision=revision,observedEpoch=visibilityEpoch.current;
   const current=()=>!disposed&&!suspendedRef.current&&!document.hidden&&revision===observedRevision&&visibilityEpoch.current===observedEpoch;
   try{const result=await window.satloot.call('native.status',{id:profileId,generation});if(current()&&!result?.private&&result?.visible===false){applied=null;schedule();}if(current()&&result?.recoveryRequired){applied=null;setStatus('error');setError('浏览器显示已暂停，请重新连接显示。环境数据已保留。');}}
   catch(e){if(current()){applied=null;setStatus('error');setError(displayError(e));}}
   finally{healthInFlight=false;}
  },3000);
  window.addEventListener('resize',schedule);window.addEventListener('focus',reconcile);window.addEventListener('scroll',schedule,true);document.addEventListener('visibilitychange',reconcile);
  window.satloot.call('native.attach',{id:profileId,requestId}).then(async result=>{
   generation=result?.generation;
   if(disposed){if(generation)await window.satloot.call('native.detach',{id:profileId,generation,requestId}).catch(()=>{});return;}
   if(result?.stale||typeof generation!=='string'||!generation)throw Error('环境已切换，显示连接已失效，请重新连接显示');
   await update();
  }).catch(e=>{clearTimeout(connectionTimer);if(!disposed){setStatus('error');setError(displayError(e));}});
  return()=>{disposed=true;scheduleRef.current=null;clearInterval(healthTimer);clearTimeout(connectionTimer);clearTimeout(resizeTimer);observer.disconnect();window.removeEventListener('resize',schedule);window.removeEventListener('focus',reconcile);window.removeEventListener('scroll',schedule,true);document.removeEventListener('visibilitychange',reconcile);window.satloot.call('native.detach',{id:profileId,generation,requestId}).catch(()=>{});};
 },[profileId,retry]);
 useEffect(()=>{scheduleRef.current?.();},[suspended]);
 return <div ref={area} className="native-browser-surface" data-state={status} aria-label={engineName+' 浏览区域'}>
  {status==='private'&&<p>正在处理敏感内容，完成后恢复网页显示。</p>}
  {status==='connecting'&&<p>正在连接 {engineName}…</p>}
  {error&&<div role="alert"><strong>原生窗口暂时无法显示</strong><p>{error}</p><button onClick={()=>setRetry(r=>r+1)}>重新连接显示</button></div>}
 </div>;
}
