import React,{useCallback,useEffect,useId,useRef,useState} from 'react';
import {displayError} from './display-error.js';
import WorkspaceHandoffHistory from './WorkspaceHandoffHistory.jsx';
import './workspace-task-progress.css';

const labels={needs_user:'待你补充',waiting_external:'等待官方 / 外部条件',review:'待核对'};
const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'尚未记录';
const failedClearly=code=>/^(?:INVALID_ARGUMENT|TASK_PROGRESS_|HANDOFF_LIMIT|HANDOFF_STORAGE)/.test(code||'');
const splitResult=value=>{
 const text=String(value||''),mark='\n\n卡点 / 待补：\n';
 if(text.startsWith('已完成到哪里：\n')&&text.includes(mark)){const at=text.indexOf(mark);return{completed:text.slice('已完成到哪里：\n'.length,at),blocker:text.slice(at+mark.length),structured:true};}
 return{completed:text,blocker:'',structured:false};
};
const resultText=form=>form.blocker.trim()?`已完成到哪里：\n${form.completed.trim()}\n\n卡点 / 待补：\n${form.blocker.trim()}`:form.completed.trim();
async function checked(action,input){const result=await window.satloot.call(action,input);if(result?.ok===false)throw Object.assign(Error(result.error||'操作未完成'),{code:result.code});return result;}
function RecordBody({record}){
 const parts=splitResult(record.result);
 return <><div className="wlp-fact"><h4>{parts.structured?'已完成到哪里':'已记录的进展与卡点'}</h4><p>{parts.completed||'这次记录没有补充已完成事项。'}</p></div>{parts.structured&&<div className="wlp-fact wlp-blocker"><h4>卡点 / 需要补什么</h4><p>{parts.blocker}</p></div>}<div className="wlp-fact wlp-next"><h4>具体下一步</h4><p>{record.nextAction||'这条记录尚未写明下一步，请核对后补充。'}</p></div>{record.evidence&&<details className="wlp-evidence"><summary>查看记录依据</summary><p>{record.evidence}</p></details>}</>;
}
export default function WorkspaceTaskProgress({task,onDispatch}){
 const [latest,setLatest]=useState(task.localProgress||null),[context,setContext]=useState(null),[history,setHistory]=useState([]),[pagination,setPagination]=useState(null);
 const [loading,setLoading]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[editor,setEditor]=useState(false),[busy,setBusy]=useState(false),[form,setForm]=useState(null),[draftContext,setDraftContext]=useState(null);
 const [conversations,setConversations]=useState([]),[conversationError,setConversationError]=useState(''),[conflict,setConflict]=useState(false),[reviewed,setReviewed]=useState(false),[reviewContext,setReviewContext]=useState(null),[uncertain,setUncertain]=useState(false);
 const alive=useRef(true),sequence=useRef(0),request=useRef(null),cardRef=useRef(null),visible=useRef(false),dirty=useRef(true),titleId=useId();
 const scope={projectId:task.projectId,taskId:task.id};
 const load=useCallback(async(offset=0)=>{
  const current=++sequence.current;dirty.current=false;setLoading(true);
  try{const result=await checked('workspace.handoff.listProgress',{projectId:task.projectId,taskId:task.id,limit:20,offset});if(alive.current&&current===sequence.current){setLatest(result.localProgress||null);setContext(result.context);setPagination(result.pagination);setHistory(old=>offset?[...new Map([...old,...result.history].map(row=>[row.id,row])).values()]:result.history||[]);setError('');}return result;}
  catch(e){if(alive.current&&current===sequence.current){dirty.current=true;setError(displayError(e));}throw e;}
  finally{if(alive.current&&current===sequence.current)setLoading(false);}
 },[task.id,task.projectId]);
 useEffect(()=>{alive.current=true;visible.current=false;dirty.current=true;setLatest(task.localProgress||null);setContext(null);setHistory([]);setEditor(false);setError('');setNotice('');request.current=null;let timer;
  const schedule=()=>{clearTimeout(timer);timer=setTimeout(()=>{if(visible.current&&dirty.current)load().catch(()=>{});},150);};
  const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{visible.current=entries.some(entry=>entry.isIntersecting);if(visible.current&&dirty.current)schedule();},{threshold:0}):null;
  if(observer&&cardRef.current)observer.observe(cardRef.current);else{visible.current=true;schedule();}
  const unsubscribe=window.satloot.onUpdate?.(()=>{dirty.current=true;if(visible.current)schedule();});
  return()=>{alive.current=false;++sequence.current;clearTimeout(timer);observer?.disconnect();unsubscribe?.();};
 },[task.id,task.projectId,load]);
 async function begin(){
  if(busy)return;
  if(uncertain&&request.current&&form){setEditor(true);setNotice('上次保存结果待核对，已保留原填写与同一次请求。');return;}
  setBusy(true);setNotice('');setError('');
  try{const result=await load();if(!alive.current)return;const row=result.localProgress,parts=splitResult(row?.result);setForm({status:row?.status||'needs_user',completed:parts.completed,blocker:parts.blocker,nextAction:row?.nextAction||'',evidence:row?.evidence||'',threadId:row?.threadId||''});setDraftContext(result.context);request.current=null;setConflict(false);setReviewed(false);setReviewContext(null);setUncertain(false);setConversations([]);setConversationError('');setEditor(true);
   checked('workspace.handoff.conversations',{projectId:task.projectId}).then(r=>{if(alive.current)setConversations(r.conversations||[]);}).catch(()=>{if(alive.current)setConversationError('会话列表暂未读到，可先选择“不关联会话”保存记录。');});
  }catch{}finally{if(alive.current)setBusy(false);}
 }
 function change(key,value){setForm(old=>({...old,[key]:value}));if(!uncertain)request.current=null;setNotice('');}
 async function save(event){
  event.preventDefault();if(busy||!form||!draftContext||conflict&&!reviewed)return;
  const text=resultText(form);if(!text||text.length>6000){setError(!text?'请写下已完成事项或当前卡点。':'进展与卡点合计不能超过 6000 字，请保留主要内容。');return;}
  const basis=conflict?reviewContext:draftContext;
  const payload={...scope,...(form.threadId?{threadId:form.threadId}:{}),status:form.status,result:text,nextAction:form.nextAction.trim(),evidence:form.evidence.trim(),expectedSourceKey:basis.sourceKey,expectedLastSyncedAt:basis.lastSyncedAt,expectedTaskRevision:basis.taskRevision,expectedProgressRevision:basis.progressRevision};
  const fingerprint=JSON.stringify(payload);
  if(uncertain&&request.current?.fingerprint!==fingerprint){setError('上次保存结果尚未确认。先读取本机记录核对，再决定是否修改并重新保存。');return;}
  if(!request.current)request.current={key:crypto.randomUUID(),fingerprint};
  setBusy(true);setError('');setNotice('');
  try{const result=await checked('workspace.handoff.recordProgress',{...payload,idempotencyKey:request.current.key});if(!alive.current)return;setLatest(result.localProgress);setEditor(false);setUncertain(false);request.current=null;setNotice(result.duplicate?'这条本机记录已经保存，没有重复新增。':'已保存到本机，任务没有被派发或恢复。');await load().catch(()=>{});}
  catch(e){if(!alive.current)return;setError(displayError(e));if(failedClearly(e.code)){request.current=null;setUncertain(false);setConflict(/TASK_PROGRESS_(?:SOURCE|CACHE|CONFLICT)/.test(e.code||''));setReviewed(false);setReviewContext(null);}else setUncertain(true);}
  finally{if(alive.current)setBusy(false);}
 }
 async function reviewLatest(){setBusy(true);try{const result=await load();if(alive.current){setReviewContext(result.context);setReviewed(false);setNotice('最新本机记录已显示在上方，填写内容已保留。');}}catch{}finally{if(alive.current)setBusy(false);}}
 async function openConversation(){
  if(busy||!latest?.threadId||!context)return;setBusy(true);setError('');setNotice('');
  try{await checked('workspace.handoff.openProgressConversation',{...scope,recordId:latest.id,expectedSourceKey:context.sourceKey});if(alive.current)setNotice('已请求打开已登记的原 Codex 会话，未发送消息或恢复任务。');}catch(e){if(alive.current)setError(displayError(e));}finally{if(alive.current)setBusy(false);}
 }
 return <>
  <section ref={cardRef} className={`wlp-card${!latest&&!editor?' wlp-card-empty':''}`} aria-labelledby={titleId}>
   <div className="wlp-heading"><div><h3 id={titleId}>{latest||editor?'本机进度记录':loading?'正在读取本机记录…':'本机记录'}</h3>{latest&&<span className={`wlp-status wlp-${latest.status}`}>{labels[latest.status]||'待核对'}</span>}</div><button type="button" className="pw-button" disabled={busy} onClick={begin}>{busy&&!editor?'正在读取…':'记录待补'}</button></div>
   {latest&&<><RecordBody record={latest}/><p className="wlp-time">记录时间：{date(latest.createdAt)}</p>{latest.basis?.lastSyncedAt&&<p className="wlp-basis">依据上次已读取的工作台记录：{date(latest.basis.lastSyncedAt)}{latest.basis.stale?' · 依据记录待刷新':''}</p>}{latest.threadId&&<div className="wlp-conversation"><p>原会话：{latest.conversationTitle||'已登记的 Codex 会话'}</p><button type="button" className="pw-button" disabled={busy||!context} onClick={openConversation}>回到原 Codex 会话</button></div>}</>}
   {(latest||editor)&&<p className="wlp-local-note">本机保存 · 未发布到网站。记录时间不代表再次登录或检查；保存记录不会派发或恢复任务。</p>}
   {error&&<p role="alert" className="wlp-error">{error}</p>}{notice&&<p role="status" className="wlp-notice">{notice}</p>}
   {(latest||error)&&<div className="wlp-footer"><button type="button" className="wlp-text-button" disabled={busy||loading} onClick={()=>load().catch(()=>{})}>重新读取记录</button>{history.length>0&&<details className="wlp-history"><summary>查看本机记录历史 · {pagination?.total??history.length}</summary>{history.map(row=><article key={row.id}><strong>{labels[row.status]||'待核对'}</strong><p className="wlp-time">记录时间：{date(row.createdAt)}</p><RecordBody record={row}/>{row.conversationTitle&&<small>关联会话：{row.conversationTitle}</small>}</article>)}{pagination?.nextOffset!=null&&<button type="button" className="pw-button" disabled={loading} onClick={()=>load(pagination.nextOffset).catch(()=>{})}>读取更早记录</button>}</details>}</div>}
   {editor&&form&&<form className="wlp-editor" aria-label="记录待补事项" onSubmit={save}>
    <label>当前需要什么<select aria-label="当前需要什么" value={form.status} disabled={busy} onChange={e=>change('status',e.target.value)}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <label>已完成到哪里<textarea aria-label="已完成到哪里" value={form.completed} maxLength={6000} rows={4} disabled={busy} onChange={e=>change('completed',e.target.value)} placeholder="写已确认的进展；实际观测时间可以写在正文中。"/></label>
    <label>卡点 / 需要补什么<textarea aria-label="卡点 / 需要补什么" value={form.blocker} maxLength={5800} rows={4} disabled={busy} onChange={e=>change('blocker',e.target.value)} placeholder="例如需要本人补充什么，或正在等待哪个外部条件。"/></label>
    <label>具体下一步<textarea aria-label="具体下一步" value={form.nextAction} maxLength={3000} rows={3} disabled={busy} onChange={e=>change('nextAction',e.target.value)}/></label>
    <label>记录依据（可选）<textarea aria-label="记录依据（可选）" value={form.evidence} maxLength={5000} rows={3} disabled={busy} onChange={e=>change('evidence',e.target.value)}/></label>
    <label>关联原 Codex 会话（可选）<select aria-label="关联原 Codex 会话（可选）" value={form.threadId} disabled={busy} onChange={e=>change('threadId',e.target.value)}><option value="">不关联会话 · 只记录</option>{form.threadId&&!conversations.some(row=>row.threadId===form.threadId)&&<option value={form.threadId}>此前关联的会话（保存时会核对）</option>}{conversations.map(row=><option key={row.threadId} value={row.threadId}>{row.title}</option>)}</select></label>{conversationError&&<p className="wlp-basis">{conversationError}</p>}
    {conflict&&<div className="wlp-conflict"><p>记录或依据已变化，填写内容已保留。先核对最新记录，再决定是否保存。</p><button type="button" className="pw-button" disabled={busy} onClick={reviewLatest}>读取最新记录并保留填写</button>{reviewContext&&<label className="wlp-review"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>我已核对上方最新记录，保留本次填写内容保存</label>}</div>}
    {uncertain&&<p className="wlp-conflict">保存结果暂未确认，填写和本次请求已保留。可先重新读取记录核对；重试相同内容不会自动重复新增。</p>}
    <div className="wlp-editor-actions"><button type="button" className="pw-button" disabled={busy} onClick={()=>{setEditor(false);if(!uncertain)request.current=null;}}>收起填写</button><button type="submit" className="pw-button pw-primary" disabled={busy||conflict&&!reviewed}>{busy?'正在保存…':uncertain?'重试保存相同内容':'保存到本机'}</button></div>
   </form>}
  </section>
  <WorkspaceHandoffHistory taskId={task.id} localProgress={latest} onDispatch={onDispatch}/>
 </>;
}
