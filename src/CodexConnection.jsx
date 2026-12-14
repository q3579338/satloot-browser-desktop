import React,{useEffect,useRef,useState} from 'react';
import {Link2,Settings2,RefreshCw,Terminal,MessagesSquare} from 'lucide-react';
import WorkBuddyDispatchSettings from './WorkBuddyDispatchSettings.jsx';
import './connection-panel.css';
function ClientConnection({client='codex'}){
 const label=client==='workbuddy'?'WorkBuddy':'Codex';
 const Icon=client==='workbuddy'?MessagesSquare:Terminal;
 const [state,setState]=useState(null),[busy,setBusy]=useState(false),[reading,setReading]=useState(false),[error,setError]=useState('');
 const refreshRef=useRef(null);
 useEffect(()=>{
  let alive=true,timer,inFlight=false;
  const read=async()=>{
   if(!alive||inFlight)return;
   clearTimeout(timer);inFlight=true;setReading(true);
   try{const next=await window.satloot.call(client+'.status');if(alive){setState(next);setError('');}}
   catch{if(alive)setError('暂时无法读取连接状态，请刷新重试。');}
   finally{inFlight=false;if(alive){setReading(false);timer=setTimeout(read,5000);}}
  };
  refreshRef.current=read;read();
  return()=>{alive=false;clearTimeout(timer);refreshRef.current=null;};
 },[client]);
 async function connect(){setBusy(true);setError('');try{await window.satloot.call(client+'.connect');await refreshRef.current?.();}catch(e){setError(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}finally{setBusy(false);}}
 const phase=error?'error':busy?'waiting':state?.phase||'loading';
 const text=error?'查询失败':busy?'正在配置':phase==='connected'?'已连接':phase==='waiting'?'配置等待':phase==='loading'?'正在查询':'未配置';
 const lastCall=state?.lastCallAt?new Date(state.lastCallAt):null;
 const feedback=lastCall&&!Number.isNaN(lastCall.getTime())?'最近调用 '+lastCall.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})+(state.lastCallOk===false?' · 调用未成功':state.lastCallOk===true?' · 调用成功':''):null;
 return <section className="scp-client" aria-label={label+' 工具连接'}>
  <div className="scp-row">
   <Icon className="scp-client-icon" size={15}/><strong>{label}</strong>
   <span className={'scp-status scp-'+phase} role="status"><i/>{text}</span>
   <button className="scp-icon-button" aria-label={'刷新 '+label+' 连接状态'} title="刷新连接状态" disabled={reading||busy} onClick={()=>refreshRef.current?.()}><RefreshCw size={12}/></button>
  </div>
  {feedback&&<small className="scp-feedback">{feedback}</small>}
  <details className="scp-settings">
   <summary aria-label={label+' 连接设置'} title={label+' 连接设置'}><Settings2 size={13}/><span>连接设置</span></summary>
   <div className="scp-settings-body">
    <small>{client==='workbuddy'?'保存到本机 WorkBuddy 用户级工具配置，保留其他服务；不启动 AI 任务。':'仅保存本机工具配置，不启动 AI 任务。'}</small>
    {phase==='waiting'&&<small>配置已保存。回到 {label}，重新连接工具或新开对话，调用一次浏览器工具后确认连接。</small>}
    {phase==='connected'&&<small>已通过工具握手确认连接。此连接不自动派发任务。</small>}
    <button disabled={busy||!state} onClick={connect}><Link2 size={13}/>{busy?'正在配置…':(state?.configured?'重新配置 ':'连接本机 ')+label}</button>
   </div>
  </details>
  {error&&<p className="scp-error" role="alert">{error}</p>}
 </section>;
}
export default function CodexConnection(){
 return <div className="scp-panel"><div className="scp-heading">工具连接</div><ClientConnection/><ClientConnection client="workbuddy"/><div className="scp-dispatch"><WorkBuddyDispatchSettings/></div></div>;
}
