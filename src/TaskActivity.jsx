import React from 'react';
const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'尚无记录';
const names={start_task:'开始任务',resume_task:'恢复原任务',inspect:'读取页面',navigate:'打开页面',bind_tab:'绑定页面',act:'页面操作',batch:'一组页面操作',wait_for:'等待页面',dialog:'页面提示',upload:'任务文件',close_tab:'整理标签',release:'释放操作'};
export default function TaskActivity({row,expanded=false}){
 const a=row?.activity;
 if(!a){if(!row?.result)return row?.progressError?<p role="alert">{row.progressError}</p>:null;const text=Array.from(row.result),preview=text.slice(0,180).join('');return <div className="pwh-task-activity" aria-label="最新阶段回报"><small>最近进展 · {date(row.reportedAt)}</small><p>{preview}{text.length>180?'…':''}</p>{text.length>180&&<details><summary>查看完整阶段回报</summary><p>{row.result}</p></details>}{row.nextAction&&<p className="pwh-stage-next"><strong>下一步：</strong>{row.nextAction}</p>}{row.progressError&&<p role="alert">{row.progressError}</p>}</div>;}
 const recentReport=row.result&&Date.parse(row.reportedAt)>=(Date.parse(a.runStartedAt)||Date.parse(a.at));
 const reportPreview=Array.from(row.result||'').slice(0,180).join(''),hasMore=Array.from(row.result||'').length>180;
 return <div className="pwh-task-activity" aria-label="当前浏览器操作">
  <p>{a.activeCount>0&&<span className="pwh-activity-dot" aria-label="操作进行中"/>}<strong>{a.label}</strong></p>
  <small>最近操作：{date(a.at)}{a.code&&<> · {a.code}</>}</small>
  {row.progressError&&<p role="alert">{row.progressError}</p>}
  {recentReport?<div className="pwh-stage-report"><small>最近进展 · {date(row.reportedAt)}</small><p>{reportPreview}{hasMore?'…':''}</p>{hasMore&&<details><summary>查看完整阶段回报</summary><p>{row.result}</p></details>}{row.nextAction&&<p className="pwh-stage-next"><strong>下一步：</strong>{row.nextAction}</p>}</div>:row.result&&<details><summary>上次阶段回报 · {date(row.reportedAt)}</summary><p>{row.result}</p>{row.nextAction&&<p>当时的下一步：{row.nextAction}</p>}</details>}
  {expanded&&a.events?.length>0&&<details className="pwh-live-history"><summary>最近操作记录 · {a.events.length}</summary><ol>{a.events.map((e,i)=><li key={i}>{date(e.at)} · {names[e.method]||'浏览器操作'} · {e.phase==='started'?'开始':e.ok?'已返回':'需要核对'}{e.code&&<> · {e.code}</>}</li>)}</ol></details>}
 </div>;
}
