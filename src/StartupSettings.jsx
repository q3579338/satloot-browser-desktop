import React,{useCallback,useEffect,useId,useMemo,useState} from 'react';
import {Settings2,Star} from 'lucide-react';
import {displayError} from './display-error.js';
import './StartupSettings.css';

const empty=()=>({mode:'manager',mainProfileId:'',profileIds:[]});
const defaultApi=(action,input={})=>window.satloot.call(action,input);
const noop=()=>{};
const modes=[['main','打开主环境'],['all','打开全部环境'],['selected','打开勾选的环境'],['manager','只打开管理页']];
function clean(value){return {mode:value?.mode||'manager',mainProfileId:value?.mainProfileId||'',profileIds:Array.isArray(value?.profileIds)?[...value.profileIds]:[]};}

export default function StartupSettings({profiles=[],api=defaultApi,onSaved=noop}){
 const titleId=useId(),radioName=useId();
 const [form,setForm]=useState(empty),[saved,setSaved]=useState(empty),[loaded,setLoaded]=useState(false),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const available=useMemo(()=>profiles.filter(p=>p&&!p.archived&&!p.archivedAt&&!p.deleted&&!p.deletedAt&&!['archived','deleted'].includes(p.status)),[profiles]);
 const availableKey=available.map(p=>p.id).join(',');
 const load=useCallback(async()=>{
  setLoading(true);setError('');
  try{const value=clean(await api('startup.get'));setForm(value);setSaved(value);setLoaded(true);}catch(error){setError(displayError(error));}finally{setLoading(false);}
 },[api]);
 useEffect(()=>{let current=true;setLoading(true);setError('');
  Promise.resolve().then(()=>api('startup.get')).then(result=>{if(current){const value=clean(result);setForm(value);setSaved(value);setLoaded(true);}}).catch(error=>{if(current)setError(displayError(error));}).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[api]);
 useEffect(()=>{
  if(!loaded)return;
  const ids=new Set(available.map(p=>p.id));
  setForm(value=>{const next={...value,mainProfileId:ids.has(value.mainProfileId)?value.mainProfileId:'',profileIds:value.profileIds.filter(id=>ids.has(id))};return JSON.stringify(value)===JSON.stringify(next)?value:next;});
 },[availableKey,loaded]);
 const change=patch=>{setForm(value=>({...value,...patch}));setError('');setNotice('');};
 const chooseMain=id=>{setForm(value=>({...value,mainProfileId:id,mode:id&&value.mode==='manager'?'main':value.mode}));setError('');setNotice('');};
 const toggle=id=>{setForm(value=>({...value,profileIds:value.profileIds.includes(id)?value.profileIds.filter(item=>item!==id):[...value.profileIds,id]}));setError('');setNotice('');};
 const dirty=JSON.stringify(form)!==JSON.stringify(saved);
 const invalid=form.mode==='main'&&!form.mainProfileId?'请选择一个主环境。':form.mode==='selected'&&!form.profileIds.length?'请勾选至少一个环境。':'';
 async function submit(event){
  event.preventDefault();if(invalid){setError(invalid);return;}setSaving(true);setError('');setNotice('');
  try{const value=clean(await api('startup.save',form));setForm(value);setSaved(value);setNotice('已保存，下次打开 SATLOOT 时生效。');onSaved(value);}catch(error){setError(displayError(error));}finally{setSaving(false);}
 }
 const main=available.find(p=>p.id===form.mainProfileId),selectedMain=form.mode==='all'||form.mode==='main'||form.mode==='selected'&&form.profileIds.includes(form.mainProfileId);
 const summary=form.mode==='manager'?'启动后停留在环境管理页。':form.mode==='main'?main?'启动后打开「'+main.name+'」。':'先选择一个主环境。':form.mode==='all'?'启动后打开环境库中的全部 '+available.length+' 个环境。':'启动后打开勾选的 '+form.profileIds.length+' 个环境。';
 return <section className="startup-settings" aria-labelledby={titleId} aria-busy={loading||saving}>
  <div className="startup-settings-heading"><h2 id={titleId}><Settings2 size={18}/>启动设置</h2><span>{loading?'正在读取…':'保存后，下次打开时生效'}</span></div>
  <form onSubmit={submit}>
   <fieldset disabled={loading||saving||!loaded}>
    <div className="startup-main-row"><label><span><Star size={15}/>主环境</span><select value={form.mainProfileId} onChange={event=>chooseMain(event.target.value)} aria-label="主环境"><option value="">暂不设置</option>{available.map(profile=><option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label><p>选好主环境后，默认启动它；选择全部或多个环境时，优先显示其中的主环境。</p></div>
    <div className="startup-mode-options" role="radiogroup" aria-label="打开 SATLOOT 时">
     {modes.map(([value,label])=><label key={value} className={form.mode===value?'is-selected':''}><input type="radio" name={radioName} value={value} checked={form.mode===value} onChange={()=>change({mode:value})}/><span>{label}</span></label>)}
    </div>
    {form.mode==='selected'&&<div className="startup-profile-picker"><div className="startup-picker-heading"><span>已勾选 {form.profileIds.length} 个</span><div><button type="button" disabled={!available.length} onClick={()=>change({profileIds:available.map(p=>p.id)})}>全选</button><button type="button" disabled={!form.profileIds.length} onClick={()=>change({profileIds:[]})}>取消勾选</button></div></div><div className="startup-profile-options">{available.map(profile=><label key={profile.id}><input type="checkbox" checked={form.profileIds.includes(profile.id)} onChange={()=>toggle(profile.id)}/><span>{profile.name}</span>{profile.id===form.mainProfileId&&<small>主环境</small>}</label>)}</div></div>}
   </fieldset>
   {!available.length&&<p className="startup-settings-hint">还没有可启动的环境，新建后就能在这里选择。</p>}
   {loaded&&<p className="startup-settings-summary">{summary}{main&&selectedMain&&['all','selected'].includes(form.mode)?'优先显示「'+main.name+'」。':''}</p>}
   <div className="startup-settings-footer"><button className="primary" type="submit" disabled={loading||saving||!loaded||!dirty||!!invalid}>{saving?'正在保存…':'保存启动设置'}</button>{invalid&&loaded&&<span className="startup-settings-hint">{invalid}</span>}{!invalid&&dirty&&!saving&&<span className="startup-settings-hint">有尚未保存的修改</span>}{!loaded&&!loading&&<button type="button" onClick={load}>重新读取</button>}</div>
   {notice&&<p className="startup-settings-success" role="status">{notice}</p>}{error&&<p className="startup-settings-error" role="alert">{error}</p>}
  </form>
 </section>;
}
