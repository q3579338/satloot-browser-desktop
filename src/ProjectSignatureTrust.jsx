import React,{useEffect,useState} from 'react';
import {displayError} from './display-error.js';
export default function ProjectSignatureTrust({projectId}){
 const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{let alive=true;setState(null);setError('');window.satloot.call('workspace.signatureTrust.get',{projectId}).then(r=>{if(alive)setState(r);}).catch(e=>{if(alive)setError(displayError(e));});return()=>{alive=false;};},[projectId]);
 async function change(event){
  if(!event.nativeEvent.isTrusted||busy||!state)return;
  const trusted=event.target.checked;setBusy(true);setError('');
  try{setState(await window.satloot.call('workspace.signatureTrust.set',{projectId,trusted}));}
  catch(e){setError(displayError(e));}finally{setBusy(false);}
 }
 return <section className="pw-card pw-signature-trust"><h3>签名设置</h3><label className="check"><input type="checkbox" aria-label="信任此项目的签名" checked={state?.trusted===true} disabled={!state||busy} onChange={change}/>信任此项目的签名</label><p className="pw-muted">开启后自动确认此项目的签名，包括可能带有资产授权的签名。转账仍按原额度规则处理。</p><small>{busy?'正在保存…':state?.trusted?'已启用 · 仅在本机对此项目生效':state?'未启用 · 仅自动确认可核实的登录及既有授权范围':'正在读取本机设置…'}</small>{error&&<p role="alert" className="pw-error">{error}</p>}</section>;
}
