import React,{useEffect,useRef,useState} from 'react';
import {displayError} from './display-error.js';
import GrokTaskProgress,{GrokProgressCard} from './GrokTaskProgress.jsx';
import {HandoffConversationRoute} from './ProjectConversationSelector.jsx';
import TaskActivity from './TaskActivity.jsx';
import {clientName,handoffStates as states,handoffPreview,orderedHandoffs,pendingHandoff,codexComposerPending,previousReportedHandoff,executionState,freshActivity} from './handoff-presentation.js';
import './workspace-handoff.css';
const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'尚无回报';
function ProgressDialog({title,onClose,children}){
 const dialog=useRef(null);
 useEffect(()=>{const node=dialog.current;node.showModal();return()=>{if(node.open)node.close();};},[]);
 return <dialog ref={dialog} className="pw-dialog pwh-progress-dialog" aria-label="任务执行进度" onCancel={e=>{e.preventDefault();onClose();}}><div className="pw-dialog-heading"><div><h2>任务执行进度</h2><p>{title}</p></div><button type="button" className="pw-button" aria-label="关闭进度" onClick={onClose}>关闭</button></div><div className="pwh-progress-body">{children}</div></dialog>;
}
export default function WorkspaceHandoffHistory({taskId,standalone=false,onDispatch,localProgress}){
 const [rows,setRows]=useState([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[expanded,setExpanded]=useState(false),alive=useRef(true),reload=useRef(()=>{});
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{let active=true,sequence=0;setRows([]);setLoading(true);setError('');
  const load=async()=>{const current=++sequence;try{const r=await window.satloot.call('workspace.handoff.list',taskId?{taskId}:{});if(r?.ok===false)throw Error(r.error);if(active&&sequence===current){setRows(orderedHandoffs(r.handoffs||[]));setError('');setLoading(false);}}catch(e){if(active&&sequence===current){setError(displayError(e));setLoading(false);}}};
  reload.current=load;load();const unsubscribe=window.satloot.onUpdate?.(load),timer=setInterval(()=>{if(document.visibilityState==='visible')load();},5000);return()=>{active=false;clearInterval(timer);unsubscribe?.();};
 },[taskId]);
 async function run(fn){setBusy(true);setError('');setMessage('');try{await fn();}catch(e){if(alive.current)setError(displayError(e));}finally{if(alive.current)setBusy(false);}}
 async function checked(action,input){const r=await window.satloot.call(action,input);if(r?.ok===false)throw Error(r.error);return r;}
 async function open(row){await run(async()=>{if(row.threadId&&codexComposerPending(row)){const r=await checked('workspace.handoff.historyDetail',{handoffId:row.id});await navigator.clipboard.writeText(r.handoff.prompt);}await checked('workspace.handoff.open',{handoffId:row.id});setMessage(codexComposerPending(row)?row.threadId?'任务说明已复制，请在所选项目会话粘贴并发送。':'已重新打开这次交接的 Codex 输入框，请点击发送后执行；没有重新派发任务。':'已请求打开已关联的项目会话。');});}
 async function environment(handoffId){await run(()=>checked('workspace.handoff.environment',{handoffId}));}
 async function copy(handoffId){await run(async()=>{const r=await checked('workspace.handoff.historyDetail',{handoffId});await navigator.clipboard.writeText(JSON.stringify(r.handoff,null,2));setMessage('任务与完整进度已复制，可在原 Codex 对话继续。');});}
 async function copyPrompt(handoffId){await run(async()=>{const r=await checked('workspace.handoff.historyDetail',{handoffId});if(!r.handoff?.prompt)throw Error('交接说明暂时无法读取，请重试。');await navigator.clipboard.writeText(r.handoff.prompt);setMessage('交接说明已复制，可粘贴到当前 Codex 对话发送。');});}
 async function continueInCodex(handoffId){await run(async()=>{const r=await checked('workspace.handoff.continueCodex',{handoffId});await checked('workspace.handoff.open',{handoffId:r.handoff.id});setMessage('已准备带历史记录的后续任务，请在 Codex 中发送。');});}
 const current=rows.find(r=>r.status!=='prepared')||rows[0];
 const previous=codexComposerPending(current)?previousReportedHandoff(rows,current):null;
 const localAt=Date.parse(localProgress?.createdAt)||0;
 const executionAt=Math.max(Date.parse(current?.reportedAt)||0,Date.parse(current?.activity?.at)||0,Date.parse(current?.updatedAt)||0);
 const newerLocal=!!localAt&&localAt>=executionAt;
 // A saved blocker never pauses an actual active/queued/attention handoff.
 // Only older terminal reports may be folded; original buttons remain usable.
 const attentionActivity=['needs_user','attention','interrupted','paused','human_paused'].includes(current?.activity?.state);
 const foldOldReport=newerLocal&&['review','failed'].includes(current?.status)&&!pendingHandoff(current)&&!freshActivity(current)&&!attentionActivity;
 useEffect(()=>{setMessage('');},[current?.id]);
 const content=<>
  {!rows.length&&<p className="muted">{loading?'正在读取派发记录…':'还没有本机派发记录。'}</p>}
  {rows.map(row=><div className="pwh-history-row" key={row.id}><div><strong>{clientName(row)} · {executionState(row)}</strong><span>{row.profileName}</span></div>{row.conversationTitle&&<p>执行会话：{row.conversationTitle}</p>}{standalone&&<h3>{row.taskTitle}</h3>}<TaskActivity row={row} expanded={expanded}/>{row.client==='grok'?(expanded?<GrokTaskProgress handoff={row}/>:<GrokProgressCard handoff={row}/>):<>{row.result?(!freshActivity(row)&&<p>{row.result}</p>):<p>{row.client!=='codex'?'尚未收到执行结果；已接收不代表已完成。':'任务说明已留档，执行情况以 Codex 对话和回报为准。'}</p>}{row.dispatchError&&<p role="status">{row.dispatchError}</p>}{row.nextAction&&!freshActivity(row)&&<p><strong>下一步：</strong>{row.nextAction}</p>}{row.evidence&&<details><summary>结果依据</summary><p>{row.evidence}</p></details>}{row.history?.length>0&&<details><summary>进度记录 · {row.history.length}</summary>{row.history.map((event,index)=><p key={index}>{date(event.at)} · {states[event.status]||event.status}<br/>{event.result||event.text}{event.nextAction&&<><br/>下一步：{event.nextAction}</>}</p>)}</details>}</>}{row.client==='codex'&&row.projectId&&<HandoffConversationRoute handoff={row} onChanged={()=>setMessage('执行会话已更新，原有进度保留。')}/>}
   <div className="button-row"><button type="button" disabled={busy} className="pw-button" onClick={()=>environment(row.id)}>打开环境 {row.profileName}</button>{row.client==='grok'&&['grok_queued','grok_running'].includes(row.status)&&<button type="button" disabled={busy} className="pw-button" onClick={()=>run(()=>checked('grok.cancel',{handoffId:row.id}))}>停止 Grok 任务</button>}<button type="button" disabled={busy} className="pw-button" onClick={()=>copy(row.id)}>复制记录给 Codex</button>{row.client!=='codex'&&!pendingHandoff(row)&&<button type="button" disabled={busy} className="pw-button" onClick={()=>continueInCodex(row.id)}>交给 Codex 续做</button>}{row.client==='codex'&&(row.threadId||codexComposerPending(row))&&<button type="button" disabled={busy} className="pw-button" onClick={()=>open(row)}>{row.threadId?'回到 Codex 对话':'打开 Codex 并发送'}</button>}{codexComposerPending(row)&&<button type="button" disabled={busy} className="pw-button" onClick={()=>copyPrompt(row.id)}>复制交接说明</button>}</div>{row.client==='codex'&&!row.threadId&&<small>{codexComposerPending(row)?'当前仅准备了输入框，需要在 Codex 点击发送才会执行。':'这次记录尚未关联原 Codex 对话，可复制完整进度到原对话继续。'}</small>}<small>派发：{date(row.createdAt)} · 最近更新：{date(row.updatedAt)} · 本机留档</small></div>)}
 </>;
 const feedback=<>{message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}</>;
 if(standalone)return <section className="panel"><h2>任务记录 · {rows.length}</h2>{content}{feedback}</section>;
 return <section className="pwh-execution-summary" aria-label="任务派发与进度">
  {current?.conversationTitle&&<p className="pwh-execution-destination">执行会话：<strong>{current.conversationTitle}</strong></p>}
  {current?<>
   {localProgress&&<p className="pwh-local-priority-note">{foldOldReport?'本机待补记录较新，下面保留较早的执行回报。':localAt&&executionAt>localAt?'这条本机记录之后还有执行更新，请结合下方回报核对。':'本机记录已保存；原会话的执行、排队或暂停状态仍显示在下方。'}</p>}
   <div className="pwh-execution-heading"><strong>{foldOldReport?`${clientName(current)} · 较早的执行回报`:`${clientName(current)} · ${executionState(current)}`}</strong><span>环境：{current.profileName}</span></div>
   <div className="pwh-entry-actions pwh-primary-actions">
    <button type="button" className="pw-button pw-primary" disabled={busy} onClick={()=>setExpanded(true)}>查看进度</button>
    {current.client==='codex'&&(current.threadId||codexComposerPending(current))&&<button type="button" className="pw-button" disabled={busy} onClick={()=>open(current)}>{current.threadId?'回到 Codex 对话':'打开 Codex 并发送'}</button>}
    {executionState(current)==='需要你处理'&&<button type="button" className="pw-button" disabled={busy} onClick={()=>environment(current.id)}>打开环境处理</button>}
   </div>
   {foldOldReport?<details className="pwh-old-terminal"><summary>查看上次执行回报 · {date(current.reportedAt||current.updatedAt)}</summary><TaskActivity row={current}/></details>:<TaskActivity row={current}/>}
   {codexComposerPending(current)&&<p>这次交接尚未发送给 Codex。打开输入框后点发送即可继续原任务。</p>}
   <div className="pwh-progress-footer"><small>{current.reportedAt?'最近回报':'最近更新'}：{date(current.reportedAt||current.updatedAt)}</small><button type="button" disabled={loading} onClick={()=>reload.current()}>刷新进度</button></div>
   <details className="pwh-history-hint"><summary>环境与后续操作</summary><div className="pwh-entry-actions">
    <button type="button" className="pw-button" disabled={busy} onClick={()=>environment(current.id)}>打开环境 {current.profileName}</button>
    {codexComposerPending(current)&&<button type="button" className="pw-button" disabled={busy} onClick={()=>copyPrompt(current.id)}>复制交接说明</button>}
    {onDispatch&&<button type="button" className="pw-button" disabled={busy||pendingHandoff(current)} title={pendingHandoff(current)?'当前已有任务进行中，请先查看进度':''} onClick={onDispatch}>安排后续任务</button>}
   </div></details>
   {previous&&<div className="pwh-previous-result" aria-label="上次执行进度"><strong>上次执行 · {states[previous.status]||'已记录'}</strong><p>{handoffPreview(previous)}</p>{previous.nextAction&&<p><strong>下一步：</strong>{previous.nextAction}</p>}{previous.client==='codex'&&previous.threadId&&<button type="button" className="pw-button" disabled={busy} onClick={()=>open(previous)}>回到上次 Codex 对话</button>}<small>实际回报：{date(previous.reportedAt)}</small></div>}
   <details className="pwh-history-hint"><summary>派发记录 · {rows.length}</summary><button type="button" className="pw-button" onClick={()=>setExpanded(true)}>查看全部执行记录</button></details>
  </>:<><p className="pw-muted">{loading?'正在读取派发状态…':error?'派发记录暂时无法读取，请先重试。':'这项任务尚未派发。'}</p>{onDispatch&&<button type="button" className="pw-button pw-primary" disabled={loading||!!error} onClick={onDispatch}>派发任务</button>}</>}
  {feedback}{expanded&&<ProgressDialog title={current?.taskTitle} onClose={()=>setExpanded(false)}>{content}{feedback}</ProgressDialog>}
 </section>;
}
