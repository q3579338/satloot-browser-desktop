import React,{useEffect,useState} from 'react';
import {Workflow,RefreshCw,FolderOpen,ShieldCheck,Clock,Monitor,Check} from 'lucide-react';
import './ai-control.css';
import WorkspaceHandoffHistory from './WorkspaceHandoffHistory.jsx';
const api=(action,input={})=>window.satloot.call(action,input);
const label={active:'使用中',suspended:'可恢复',released:'已释放',queued:'排队等待',ready:'已轮到，等待 Codex 恢复',waiting_confirmation:'等待本人确认',completed:'已完成',cancelled:'已取消'};
const methodName={tabs:'查看标签',tasks:'查找任务',start_task:'开始任务',resume_task:'恢复任务',bind_tab:'绑定标签',navigate:'打开网页',inspect:'读取页面',act:'操作控件',batch:'批量填写',wait_for:'等待结果',files:'查看上传文件',upload:'上传文件',downloads:'查看下载',screenshot:'按需截图',dialog:'处理弹窗',release:'释放占用',metrics:'查看记录'};
const errorName={TAB_BUSY:'标签被占用',TAB_CLOSED:'标签已关闭',STALE_OBSERVATION:'页面已变化',PAGE_CHANGED:'已停止后续动作',LOGIN_EXPIRED:'需要重新登录',ACCOUNT_MISMATCH:'账号待核对',NO_CONFIRMATION:'尚未确认成功',BUSINESS_ERROR:'网站返回错误',UPLOAD_HTTP_ERROR:'上传服务报错',UPLOAD_NETWORK_ERROR:'上传连接失败',AUTHORIZATION_REQUIRED:'等待你允许',LOCAL_FILE_APPROVAL_REQUIRED:'文件尚未允许',RETRY_BLOCKED:'已停止重复尝试',ELEMENT_DISABLED:'控件暂不可用',ELEMENT_OBSCURED:'控件被遮挡',CONNECTION_FAILED:'本机连接失败',TASK_STOPPED:'任务已停止',LEASE_EXPIRED:'需要恢复任务'};
export default function AIControl({data,onBrowse,onError}){
 const [rules,setRules]=useState(null);
 useEffect(()=>{api('execution.rules').then(setRules).catch(()=>{});},[]);
 const [info,setInfo]=useState({profiles:[]}),[selected,setSelected]=useState(''),[working,setWorking]=useState(false);
 const refresh=()=>api('ai.status').then(setInfo).catch(e=>onError(e.message));
 useEffect(()=>{refresh();const t=setInterval(refresh,2500);return()=>clearInterval(t);},[]);
 async function action(name,input){setWorking(true);try{await api(name,input);await refresh();}catch(e){onError(e.message);}finally{setWorking(false);}}
 const p=info.profiles.find(p=>p.profileId===(selected||data.profiles[0]?.id)),profile=data.profiles.find(x=>x.id===p?.profileId);
 return <div className="ai-control"><WorkspaceHandoffHistory standalone/>{rules?.items&&<section className="panel"><h2>统一操作规则</h2><p className="muted">版本 {rules.version} · 每次工具连接与任务交接都会提供给执行客户端</p><details><summary>查看操作规范</summary><ol>{rules.items.map((item,index)=><li key={index} style={{marginBottom:10,lineHeight:1.8}}>{item}</li>)}</ol></details></section>}
  <section className="panel"><div className="panel-heading"><h2><Workflow size={20}/>AI 本机控制</h2><button onClick={refresh}><RefreshCw size={15}/>刷新</button></div>
   <div className="ai-summary"><span className="status online"><ShieldCheck size={14}/>后台 · 静音 · 不接管桌面</span><span className="status">任务和页面关系加密保存在本机</span></div>
   <label className="field"><span>浏览器环境</span><select value={selected||data.profiles[0]?.id||''} onChange={e=>setSelected(e.target.value)}>{data.profiles.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   {p&&<><div className="button-row"><button disabled={working} onClick={()=>onBrowse(profile)}><Monitor size={15}/>查看环境</button><button disabled={working} onClick={()=>action('ai.inbox',{profileId:p.profileId})}><FolderOpen size={15}/>上传文件夹</button></div><p className="muted">把需要上传的文件放进此环境的 Transfers/Inbox。AI 可以选用这些文件，浏览器不会弹出电脑的文件选择窗口。</p></>}
  </section>
  {p?.pendingApprovals?.map(a=><section className="panel ai-approval" key={a.id}><h3>需要你允许本次操作</h3><p>{a.name}</p>{a.reason&&<p>{a.reason}</p>}{a.walletSummary&&<div className="muted" style={{overflowWrap:"anywhere"}}><p>来源：{a.walletSummary.origin} · 链 ID：{a.walletSummary.chainId||'未识别'}</p><p>账户：{a.walletSummary.from||'连接请求'}</p>{(a.walletSummary.to||a.walletSummary.spender)&&<p>目标：{a.walletSummary.spender||a.walletSummary.to}</p>}<p>金额 / 授权：{a.walletSummary.unlimited?'无限额度':a.walletSummary.usd!==undefined?a.walletSummary.usd+' USD 等值':'需在钱包核对'}{a.walletSummary.maximumFeeUsd!==undefined?' · 最大网络费用 '+a.walletSummary.maximumFeeUsd+' USD':''}</p></div>}<button className="primary" disabled={working} onClick={()=>action('ai.approve',{profileId:p.profileId,approvalId:a.id})}><Check size={16}/>允许本次</button><p className="muted">只适用于当前任务、当前页面和这一个动作。</p></section>)}
  <section className="panel"><div className="panel-heading"><h2>任务与标签</h2><span className={'status '+(p?.running?'online':'')}>{p?.running?'浏览器已连接':'浏览器未运行'}</span></div>
   {!p?.tasks?.length&&<p className="empty-line">还没有 AI 任务。告诉 Codex 目标，它会在所选环境开始任务。</p>}
   {p?.tasks?.map(t=><article className="ai-task" key={t.id}><div className="ai-task-head"><h3>{t.name}</h3><span className={'status '+(t.status==='active'?'online':t.status==='suspended'?'ai-paused':'')}>{label[t.status]||t.status}{t.status==='queued'&&t.queuePosition?' · 第 '+t.queuePosition+' 位':''}</span></div><p>{t.projectId} · {t.pageIds?.length?'关联 '+t.pageIds.length+' 个标签':'标签 '+(t.pageId?.slice(0,8)||'待分配')}</p>{t.checkpoint&&<><p className="ai-url">{t.checkpoint.title||t.checkpoint.url}</p><p className="muted">登录状态：{({authenticated:'已核对账号',login_required:'需要重新登录',unknown:'尚未核对'})[t.checkpoint.login]||'尚未核对'}{t.checkpoint.accountHint?' · '+t.checkpoint.accountHint:''}</p></>}<div className="ai-task-foot"><code>{t.id}</code>{['active','queued','ready','waiting_confirmation'].includes(t.status)&&<button disabled={working} onClick={()=>action(t.kind==='recipe'?'recipe.stop':'ai.release',{profileId:p.profileId,taskId:t.id})}>{t.kind==='recipe'?'停止本流程':t.status==='queued'?'取消排队':t.status==='ready'?'取消本任务':'释放本任务'}</button>}</div></article>)}
  </section>
  <section className="panel"><h2>钱包确认规则</h2><p>主网转账超过 5 U、授权超过 100 U 或无限授权时，需要本人确认。已核实的测试网操作可自动处理；网络、金额或请求内容未知时先核实。</p><p className="muted">已轮到的任务由 Codex 恢复后继续，不自动重放之前的动作。</p></section>
  <section className="panel"><h2><Clock size={20}/>调用记录</h2><div className="ai-metrics">{[['工具调用',p?.metrics?.calls],['失败 / 阻塞',p?.metrics?.failures],['截图',p?.metrics?.screenshots],['需你处理',p?.metrics?.humanInterventions]].map(([k,v])=><div key={k}><strong>{v||0}</strong><span>{k}</span></div>)}</div>
   <div className="ai-event-list">{p?.events?.slice().reverse().slice(0,12).map((e,i)=><div key={i}><span className={'ai-result '+(e.ok?'good':'bad')}>{e.ok?'已返回':errorName[e.code]||'未完成'}</span><span>{methodName[e.method]||'浏览器操作'}</span><time>{e.durationMs} ms</time></div>)}</div><p className="muted">记录导航、读页、操作和等待的实际耗时。不会保存页面正文、表单内容或密码。</p>
  </section>
 </div>;
}
