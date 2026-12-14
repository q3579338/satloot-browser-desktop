export const handoffStates={grok_queued:'排队中',grok_running:'执行中',running:'进行中',prepared:'已准备 · 尚未发送',open_requested:'等待在 Codex 发送',dispatching:'正在派发',sent:'已接收 · 等待回报',dispatch_uncertain:'发送结果待核对',needs_user:'需要你处理',review:'已回报 · 待核对',failed:'执行未完成'};
export const clientName=row=>row?.client==='grok'?'Grok Build':row?.client==='workbuddy'?'WorkBuddy':'Codex';
export const freshActivity=row=>row?.client==='codex'&&row.activity&&(row.activity.activeCount>0||Date.parse(row.activity.at)>(Date.parse(row.reportedAt)||0));
export const executionState=row=>freshActivity(row)?({working:'执行中',queued:'排队中',ready:'进行中 · 等待下一步',released:'本轮浏览器操作已释放',needs_user:'需要你处理',attention:'本次操作待核对',interrupted:'本轮尚未恢复'}[row.activity.state]||'执行状态待核对'):handoffStates[row?.status]||'已记录';
export const pendingHandoff=row=>['grok_queued','grok_running','running','dispatching','sent','dispatch_uncertain','open_requested'].includes(row?.status)||!!(freshActivity(row)&&['working','ready','queued'].includes(row.activity.state));
export const codexComposerPending=row=>row?.client==='codex'&&['prepared','open_requested'].includes(row.status);
export function previousReportedHandoff(rows,current){
 if(!current)return null;
 return rows.filter(row=>row.id!==current.id&&row.taskId===current.taskId&&row.projectId===current.projectId&&row.profileId===current.profileId&&row.taskRevision===current.taskRevision&&row.result&&row.reportedAt)
  .sort((a,b)=>(Date.parse(b.reportedAt)||0)-(Date.parse(a.reportedAt)||0))[0]||null;
}
export const orderedHandoffs=rows=>[...rows].sort((a,b)=>(Date.parse(b.createdAt||b.updatedAt)||0)-(Date.parse(a.createdAt||a.updatedAt)||0)||(Date.parse(b.updatedAt)||0)-(Date.parse(a.updatedAt)||0));
export function handoffPreview(row,budget=280){
 const latest=[...(row?.history||[])].reverse().find(e=>e.result||e.text);
 const fallback={grok_queued:'任务已接收，等待轮到执行。',grok_running:'正在执行，等待下一条回报。',open_requested:'已准备 Codex 对话，请在原对话中发送后继续。',sent:'执行端已接收，尚未返回结果。',dispatch_uncertain:'请先核对上次派发结果，避免重复发送。'};
 const value=freshActivity(row)?row.activity.label:row?.result||row?.grokMessage||latest?.result||latest?.text||fallback[row?.status]||'执行情况尚未回报。';
 const limit=Math.max(40,Math.min(280,budget)),points=Array.from(value);return points.length>limit?points.slice(0,limit).join('')+'…':value;
}
