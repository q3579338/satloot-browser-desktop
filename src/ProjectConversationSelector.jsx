import React,{useEffect,useState} from 'react';
import {displayError} from './display-error.js';
export default function ProjectConversationSelector({projectId,value,onChange,disabled=false,existingOnly=false}){
 const [rows,setRows]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[title,setTitle]=useState(''),[link,setLink]=useState(''),[makeDefault,setDefault]=useState(true);
 async function load(){const r=await window.satloot.call('workspace.handoff.conversations',{projectId});if(r?.ok===false)throw Error(r.error);return r.conversations||[];}
 useEffect(()=>{let active=true;load().then(r=>{if(active)setRows(r);}).catch(e=>{if(active)setError(displayError(e));});return()=>{active=false;};},[projectId]);
 async function save(){setBusy(true);setError('');try{
  const threadId=link.trim().replace(/^codex:\/\/threads\//i,'');
  if(!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(threadId))throw Error('请填写 Codex 会话编号或 codex://threads/ 开头的会话链接。');
  const r=await window.satloot.call('workspace.handoff.setConversation',{projectId,threadId,title:title.trim(),makeDefault});if(r?.ok===false)throw Error(r.error);
  setRows(await load());onChange('thread:'+threadId);setLink('');setTitle('');
 }catch(e){setError(displayError(e));}finally{setBusy(false);}}
 return <div className="pw-field pwh-conversation-selector"><label>任务执行会话<select aria-label="任务执行会话" value={value} disabled={disabled||busy} onChange={e=>onChange(e.target.value)}>
  {existingOnly?<option value="">选择此项目的会话</option>:<><option value="project">沿用任务会话 / 项目默认</option><option value="new">为这个任务单开会话</option></>}
  {rows.map(row=><option key={row.threadId} value={'thread:'+row.threadId}>{row.title}{row.makeDefault?' · 项目默认':''}</option>)}
 </select></label><small>同一项目可共用一个会话，也可按任务分开；进度留在任务记录中。浏览器开发会话不接收这些任务。</small>
 <details><summary>添加项目会话 / 设置默认</summary><label>会话名称<input aria-label="会话名称" value={title} onChange={e=>setTitle(e.target.value)} maxLength={150} disabled={disabled||busy}/></label><label>Codex 会话链接或编号<input aria-label="Codex 会话链接或编号" value={link} onChange={e=>setLink(e.target.value)} disabled={disabled||busy} placeholder="codex://threads/…"/></label><label><input type="checkbox" checked={makeDefault} onChange={e=>setDefault(e.target.checked)} disabled={disabled||busy}/>设为此项目默认会话</label><button type="button" className="pw-button" disabled={disabled||busy||!link.trim()||!title.trim()} onClick={save}>保存会话</button></details>
 {error&&<p role="alert">{error}</p>}</div>;
}
export function HandoffConversationRoute({handoff,onChanged}){
 const [choice,setChoice]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[expanded,setExpanded]=useState(false);
 async function route(){setBusy(true);setError('');try{const r=await window.satloot.call('workspace.handoff.route',{handoffId:handoff.id,threadId:choice.slice(7)});if(r?.ok===false)throw Error(r.error);onChanged?.();}catch(e){setError(displayError(e));}finally{setBusy(false);}}
 return <details onToggle={e=>setExpanded(e.currentTarget.open)}><summary>更换执行会话</summary>{expanded&&<><ProjectConversationSelector projectId={handoff.projectId} value={choice} onChange={setChoice} disabled={busy} existingOnly/><button type="button" className="pw-button" disabled={busy||!choice.startsWith('thread:')} onClick={route}>关联此会话，保留进度</button>{error&&<p role="alert">{error}</p>}</>}</details>;
}
