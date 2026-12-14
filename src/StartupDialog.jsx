import React,{useEffect,useRef} from 'react';
import {X} from 'lucide-react';
import StartupSettings from './StartupSettings.jsx';

export default function StartupDialog({profiles,api,onSaved,onClose}){
 const ref=useRef(null);
 useEffect(()=>{const dialog=ref.current;dialog.showModal();return()=>{if(dialog.open)dialog.close();};},[]);
 return <dialog ref={ref} className="startup-dialog" aria-label="主环境与启动设置" onCancel={event=>{event.preventDefault();onClose();}}>
  <button className="startup-dialog-close" aria-label="关闭启动设置" onClick={onClose}><X size={20}/></button>
  <StartupSettings profiles={profiles} api={api} onSaved={onSaved}/>
 </dialog>;
}
