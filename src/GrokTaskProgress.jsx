import React,{useEffect,useState} from 'react';
import {displayError} from './display-error.js';

export const grokActive = status => ['grok_queued','grok_running'].includes(status);
const labels={prepared:'任务已留档',grok_queued:'等待执行名额',grok_running:'后台执行中',review:'结果已返回 · 待核对',needs_user:'需要你处理',failed:'执行未完成'};
const time = value => value ? new Date(value).toLocaleTimeString('zh-CN',{hour12:false}) : '尚无记录';

export function GrokProgressCard({handoff,onStop,busy=false}){
 const [now,setNow]=useState(Date.now());
 const active=grokActive(handoff.status),history=handoff.history||[],latest=[...history].reverse().find(event=>event.text||event.result);
 useEffect(()=>{if(!active)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[active]);
 const elapsed=Math.max(0,Math.floor((now-Date.parse(handoff.createdAt||handoff.updatedAt||new Date(now).toISOString()))/1000));
 const quiet=active&&now-Date.parse(handoff.updatedAt)>45000;
 return <section className="pwh-live" aria-label="Grok Build 执行进度">
  <div className="pwh-live-heading"><strong>Grok Build · {labels[handoff.status]||'已记录'}</strong>{active&&<span>任务计时 {Math.floor(elapsed/60)} 分 {elapsed%60} 秒</span>}</div>
  <p className="pwh-live-current" role="status">{handoff.result||latest?.text||(handoff.status==='grok_queued'?'任务已接收，等待可用执行名额；当前最多同时执行 3 个会话。':'等待 Grok 返回执行消息。')}</p>
  <small>最近消息：{time(handoff.updatedAt)} · {handoff.profileName||'选定环境'} · 本机加密留档</small>
  {quiet&&<p className="pwh-live-wait">{handoff.status==='grok_queued'?'仍在等待可用执行名额；当前最多同时执行 3 个会话。此计时不代表任务进度。':'暂时没有新的执行消息，仍在等待 Grok 响应；此计时不代表任务进度。'}</p>}
  {handoff.grokMessage&&<div className="pwh-live-message"><strong>Grok 执行说明</strong><p>{handoff.grokMessage}</p></div>}
  {handoff.nextAction&&<p>下一步：{handoff.nextAction}</p>}
  {handoff.evidence&&<details><summary>结果依据</summary><p>{handoff.evidence}</p></details>}
  {!!history.length&&<details open className="pwh-live-history"><summary>操作与回报记录 · {history.length}</summary><ol>{history.map((event,index)=><li key={index}><small>{time(event.at)}</small><p>{event.result||event.text||labels[event.status]||event.status}</p>{event.nextAction&&<p>下一步：{event.nextAction}</p>}</li>)}</ol></details>}
  {active&&onStop&&<button type="button" className="pw-button" disabled={busy} onClick={onStop}>{busy?'正在请求停止…':'停止 Grok 任务'}</button>}
  <small>关闭此窗口后任务仍可在后台执行，可从任务卡的“查看进度”或「AI 控制 → 任务记录」返回。接收任务与工具返回均不代表任务已完成。</small>
 </section>;
}

export default function GrokTaskProgress({handoff:initial}){
 const [handoff,setHandoff]=useState(initial),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let active=true,loading=false,again=false,timer,latest=initial;
  const load=async()=>{
   if(!active)return;if(loading){again=true;return;}loading=true;clearTimeout(timer);
   try{const result=await window.satloot.call('workspace.handoff.historyDetail',{handoffId:initial.id});if(result?.ok===false)throw Error(result.error);if(active&&result?.handoff){latest=result.handoff;setHandoff(latest);setError('');}}
   catch(e){if(active)setError(displayError(e));}
   finally{loading=false;if(active){if(again){again=false;load();}else if(grokActive(latest.status))timer=setTimeout(load,3000);}}
  };
  const unsubscribe=window.satloot.onUpdate?.(load);load();
  return()=>{active=false;clearTimeout(timer);unsubscribe?.();};
 },[initial.id]);
 async function stop(){setBusy(true);setError('');try{const r=await window.satloot.call('grok.cancel',{handoffId:initial.id});if(r?.ok===false)throw Error(r.error);const result=await window.satloot.call('workspace.handoff.historyDetail',{handoffId:initial.id});if(result?.ok===false)throw Error(result.error);if(result?.handoff)setHandoff(result.handoff);}catch(e){setError(displayError(e));}finally{setBusy(false);}}
 return <><GrokProgressCard handoff={handoff} onStop={stop} busy={busy}/>{error&&<p role="alert">进度暂时无法读取：{error}。请勿重复派发。</p>}</>;
}
