import React,{useEffect,useState} from 'react';
import {displayError} from './display-error.js';
export default function WorkBuddyDispatchSettings(){
 const [configured,setConfigured]=useState(false),[token,setToken]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{let alive=true;window.satloot.call('workbuddy.dispatchStatus').then(s=>{if(alive)setConfigured(s.configured===true);}).catch(()=>{});return()=>{alive=false;};},[]);
 async function save(event){event.preventDefault();setBusy(true);setMessage('');try{await window.satloot.call('workbuddy.dispatchConfigure',{accessToken:token});setToken('');setConfigured(true);setMessage('派发凭据已在本机加密保存。发送时仍会核对授权和本机助理在线状态。');}catch(e){setMessage(displayError(e));}finally{setBusy(false);}}
 return <details className="connection-settings"><summary>自动派发授权 · {configured?'已保存，发送时核对':'尚未配置'}</summary><small>需要 WorkBuddy 开放平台中已审核启用的应用及本机助理读写权限。发送经官方服务转交本机助理；不等于纯本地通信。普通登录或工具连接不能代替此授权。</small><form onSubmit={save}><label className="field"><span>开放平台访问令牌</span><input aria-label="WorkBuddy 开放平台访问令牌" type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} required minLength={16} maxLength={16384}/></label><small>仅保存在本机加密凭据中，不回显。令牌到期后需要更新；无需在聊天里发送应用密钥。</small><button disabled={busy} type="submit">{busy?'正在保存…':'保存派发凭据'}</button></form>{message&&<p role="status">{message}</p>}</details>;
}
