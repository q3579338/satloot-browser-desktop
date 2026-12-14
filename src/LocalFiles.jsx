import React,{useState} from 'react';
import {Upload,FolderOpen,X} from 'lucide-react';
export default function LocalFiles({profile,compact=false}){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const pending=profile.uploadRequests||[];
 async function choose(request){setBusy(true);setError('');setMessage('');try{
  const r=await window.satloot.call('files.choose',{id:profile.id,requestId:request?.id,multiple:request?.multiple!==false});
  if(r.canceled)return;
  setMessage(request?r.message:`已加入此环境上传区：${r.files.map(f=>f.name).join('、')}。可以让 Codex 使用这些文件，尚未上传到网站。`);
 }catch(e){setError(e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}finally{setBusy(false);}}
 async function cancel(r){try{await window.satloot.call('files.cancel',{id:profile.id,requestId:r.id});}catch(e){setError(e.message);}}
 return <div className={'local-files '+(compact?'compact':'')}>
  <div className="local-files-actions"><button title="选择本机文件，加入此环境的上传区" disabled={busy} onClick={()=>choose()}><Upload size={14}/>{busy?'正在处理文件…':compact?'添加文件':'添加本机文件'}</button><button onClick={()=>window.satloot.call('files.folder',{id:profile.id}).catch(e=>setError(e.message))}><FolderOpen size={14}/>上传区</button>{!compact&&<span>选择的文件只用于这个环境</span>}</div>
  {pending.map(r=><div className="upload-request" key={r.id}><span>“{r.title}”正在等待{r.multiple?'文件':'一个文件'}</span><button className="primary" disabled={busy} onClick={()=>choose(r)}>选择并交给网页</button><button aria-label="取消文件选择" disabled={busy} onClick={()=>cancel(r)}><X size={14}/></button></div>)}
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </div>;
}
