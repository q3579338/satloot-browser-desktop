import React,{useState} from 'react';
import {Copy,X} from 'lucide-react';
import './profile-clone.css';

const size = bytes => bytes >= 1024**3 ? (bytes/1024**3).toFixed(2)+' GB' : (bytes/1024**2).toFixed(1)+' MB';
export default function ProfileCloneDialog({profile,progress,act,onClose,onCreated}) {
 const [name,setName]=useState((profile.name.slice(0,73)+' · 完整副本').slice(0,80));
 const [working,setWorking]=useState(false),[error,setError]=useState('');
 const submit=async event=>{event.preventDefault();if(working)return;setError('');setWorking(true);try{
   const result=await act('profile.clone',{id:profile.id,name,closeSource:true},'完整副本已创建，原环境资料保留');
   onCreated(result);
 }catch(error){setError(error.message);}finally{setWorking(false);}};
 const running=profile.status==='running';
 return <div className="modal-backdrop"><section className="modal profile-clone-dialog" role="dialog" aria-modal="true" aria-label="完整复制环境">
  <div className="modal-header"><h2><Copy size={22}/> 完整复制环境</h2><button aria-label="关闭完整复制" disabled={working} onClick={onClose}><X size={21}/></button></div>
  <form onSubmit={submit}><div className="modal-body">
   <p>复制自 <strong>{profile.name}</strong>。原环境保留，副本使用独立目录，可以分别执行任务。</p>
   <label className="copy-name">副本名称<input required maxLength={80} disabled={working} value={name} onChange={event=>setName(event.target.value)}/></label>
   <ul className="copy-contents"><li>网站登录数据、已保存的密码、收藏、历史和标签页</li><li>扩展、钱包数据、本机加密凭据和自动填写设置</li><li>原来的指纹、语言、时区、代理和项目关联</li></ul>
   <p>两个环境中的同一账号和钱包仍是同一份身份与资产。任务、待确认请求和自动启动安排不会重复复制。</p>
   <p className="muted">网站会话过期或要求设备验证时，仍可能需要重新登录。复制过程中会校验副本，密码不会显示出来。</p>
   {running&&<p className="copy-close-note">开始后会先正常保存并关闭原环境。存在未结束的任务或下载时，会提示你先处理。</p>}
   {working&&<div className="copy-progress" role="status" aria-live="polite"><strong>{progress?.label||'正在准备完整复制'}</strong>
    {Number.isFinite(progress?.totalBytes)&&<><progress aria-label="环境复制进度" max={progress.totalBytes||1} value={progress.totalBytes?Math.min(progress.bytes,progress.totalBytes):0}/><span>{size(progress.bytes||0)} / {size(progress.totalBytes)} · {progress.files||0} / {progress.totalFiles||0} 个文件</span></>}
   </div>}
   {error&&<div className="alert" role="alert">{error}</div>}
  </div><div className="modal-footer"><button type="button" disabled={working} onClick={onClose}>取消</button><button className="primary" disabled={working||!name.trim()}>{working?'正在完整复制…':running?'保存并关闭后复制':'创建完整副本'}</button></div></form>
 </section></div>;
}
