import React,{useEffect,useState} from 'react';
import {displayError} from './display-error.js';

// Read the same local handoff record shown in the project and AI panels.
// Releasing a browser lease must not erase the user's last actual result.
export default function EnvironmentTaskProgress({profileId,compact=false}){
 const [row,setRow]=useState(null),[error,setError]=useState('');
 useEffect(()=>{
  let active=true,sequence=0;
  async function load(){const own=++sequence;try{const r=await window.satloot.call('workspace.handoff.list',{});if(r?.ok===false)throw Error(r.error);const latest=(r.handoffs||[]).filter(h=>h.profileId===profileId).sort((a,b)=>Date.parse(b.updatedAt||b.createdAt)-Date.parse(a.updatedAt||a.createdAt))[0];if(active&&own===sequence){setRow(latest||null);setError('');}}catch(e){if(active&&own===sequence)setError(displayError(e));}}
  load();const unsubscribe=window.satloot.onUpdate?.(load);return()=>{active=false;unsubscribe?.();};
 },[profileId]);
 if(!row&&!error)return null;
 return <details className="environment-task-progress" open={compact?undefined:true}><summary>{row?.taskTitle||'任务进度'} · {row?.status==='needs_user'?'等待你处理':row?.status==='review'?'结果待核对':row?.status==='failed'?'尚未完成':'最近进度'}</summary>{row&&<><small>最近更新：{new Date(row.updatedAt||row.createdAt).toLocaleString('zh-CN')}</small><p>{row.result||'已保存任务，执行结果尚未回报。'}</p>{row.nextAction&&<p><strong>接下来：</strong>{row.nextAction}</p>}</>}{error&&<p role="alert">{error}</p>}</details>;
}
