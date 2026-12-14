import React,{useEffect,useRef,useState} from 'react';
import {Plus,Puzzle,RefreshCw} from 'lucide-react';
import {displayError} from './display-error.js';
import {visibleManagedExtensions,visibleNativeExtensions} from './extension-catalog.js';

// A profile switch gets its own request lifetime, so a late directory response
// cannot replace the selected environment's list or install-button state.
export default function ExtensionsPanel(props){
 return <ProfileExtensionsPanel key={props.profile.id} {...props}/>;
}
function ProfileExtensionsPanel({profile,working,act,setModal,onNativeManage}){
 const [changing,setChanging]=useState(''),[message,setMessage]=useState('');
 const [catalog,setCatalog]=useState({nativeExtensions:[],managedExtensions:null,loaded:false,loading:true,complete:false,error:''});
 const alive=useRef(true),catalogRequest=useRef(0);
 async function refreshCatalog(){
  const request=++catalogRequest.current;
  setCatalog(value=>({...value,loading:true,error:''}));
  try{
   const result=await window.satloot.call('extensions.catalog',{id:profile.id});
   if(!result||!Array.isArray(result.nativeExtensions))throw Error('扩展列表暂时无法读取，请刷新重试。');
   if(alive.current&&request===catalogRequest.current)setCatalog({nativeExtensions:visibleNativeExtensions(result.nativeExtensions),managedExtensions:Array.isArray(result.managedExtensions)?result.managedExtensions:null,managedSource:result.managedSource,loaded:true,loading:false,complete:result.complete===true,error:''});
  }catch(error){if(alive.current&&request===catalogRequest.current)setCatalog(value=>({...value,loading:false,complete:false,error:displayError(error)}));}
 }
 useEffect(()=>{
  alive.current=true;refreshCatalog();
  return()=>{alive.current=false;catalogRequest.current++;};
 },[]);
 useEffect(()=>{
  const refresh=()=>{if(document.visibilityState!=='hidden')refreshCatalog();};
  window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
  return()=>{window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};
 },[]);
 async function toggle(ext,enabled){
  setChanging(ext.id);setMessage('正在保存扩展设置…');
  try{await act('extensions.toggle',{id:profile.id,extensionId:ext.id,enabled});if(alive.current)setMessage(`${ext.name}的${enabled?'启用':'关闭'}设置已保存，下次打开环境时生效。`);}
  catch{if(alive.current)setMessage('更改未全部完成，请查看上方提示。');}finally{if(alive.current)setChanging('');}
 }
 const managed=visibleManagedExtensions(catalog.managedExtensions||profile.extensions||[]);
 const nativeProviders=new Set(catalog.nativeExtensions.map(extension=>extension.provider));
 const unlockWallets=['metamask','unisat'].map(provider=>managed.find(extension=>extension.provider===provider&&extension.installed!==false)||catalog.nativeExtensions.find(extension=>extension.provider===provider)).filter(Boolean);
 const walletInstallPending=!catalog.loaded||catalog.loading||!!catalog.error||!catalog.complete;
 const unavailable=working||!!changing||profile.status==='busy';
 const manual=profile.status==='running'&&(profile.runtimeRole==='manual'||profile.view?.runtime?.sharedView===true);
 async function manage(input={}){
  if(!manual||unavailable)return;
  setMessage('');
  try{await act('extensions.manage',{id:profile.id,...input});if(alive.current)onNativeManage?.();}
  catch(error){if(alive.current)setMessage('浏览器扩展页暂时未打开：'+displayError(error));}
 }
 const nativeState=extension=>!extension.available?'暂时无法确认':extension.registered===false?'文件已保留，启用状态待确认':({enabled:'已启用',disabled:'已关闭',unknown:'启用状态待确认'})[extension.status]||'启用状态待确认';
 const nativeManageLabel=extension=>!extension.available?'暂时无法管理':profile.status==='stopped'?'打开环境后管理':profile.status==='busy'?'等待环境准备完成':!manual?'等待浏览器显示就绪':'在浏览器中管理';
 const managedState=extension=>extension.stateRequest?'等待下次打开时应用':catalog.managedSource==='live-browser'||!manual?(extension.enabled?'已启用':'已关闭'):'状态见浏览器扩展页';
 return <section className="panel">
  <div className="panel-heading"><h2>{profile.name} 的扩展</h2><div className="button-row">
   {[['metamask','官方小狐狸'],['binance','币安钱包'],['unisat','UniSat']].filter(([provider])=>!managed.some(e=>e.provider===provider)&&!nativeProviders.has(provider)).map(([provider,name])=><button key={provider} disabled={unavailable||walletInstallPending||profile.status!=='stopped'} onClick={()=>act(provider+'.install',{id:profile.id},name+'已安装').catch(()=>{})}><Plus size={16}/>安装{name}</button>)}
   <button disabled={unavailable||catalog.loading} onClick={refreshCatalog}><RefreshCw size={15}/>{catalog.loading?'正在读取…':'刷新扩展列表'}</button>
   {profile.template!=='claude'&&!managed.some(e=>e.component==='satloot-x-panel')&&<button disabled={unavailable||profile.status!=='stopped'} onClick={()=>act('xPanel.install',{id:profile.id},'X 面板已准备，下次打开环境时安装并启用').then(refreshCatalog).catch(()=>{})}><Plus size={16}/>安装 X 运营面板</button>}
   <button disabled={unavailable||profile.status!=='stopped'} onClick={()=>act('extensions.install',{id:profile.id},'扩展已安装，确认后可启用').catch(()=>{})}><Plus size={16}/>安装其他扩展</button>
  </div></div>
  <p className="muted">运行中的环境直接使用浏览器自带的扩展开关。禁用或删除后不会在重开环境、切换 AI 时自动恢复。点击管理时暂停 AI，完成后可继续。</p>
  {manual&&<button disabled={unavailable} onClick={()=>manage()}>打开浏览器扩展管理</button>}
  {message&&<p className="extension-progress" role="status">{message}</p>}
  {managed.map(e=><div className="recipe-row" key={e.id}><Puzzle size={24}/><div><h3>{e.name}</h3><p>v{e.version} · {managedState(e)}</p></div>{manual?<button disabled={unavailable} onClick={()=>manage({extensionId:e.id})}>在浏览器中管理</button>:<label className="check"><input type="checkbox" aria-label={'启用 '+e.name} checked={e.enabled} disabled={unavailable||profile.status==='running'} onChange={event=>toggle(e,event.target.checked)}/>{changing===e.id?'正在更改…':profile.status==='running'?'等待浏览器显示就绪':'启用'}</label>}</div>)}
  <div aria-busy={catalog.loading}>
   <div className="panel-heading"><h3>浏览器中已有的扩展</h3></div>
   <p className="muted">这里显示此环境保留的扩展。仅保留文件的扩展会标明“启用状态待确认”，请到浏览器扩展页核对；运行期间的实际状态以浏览器扩展页为准。{profile.status==='stopped'?'打开环境后即可管理。':profile.status==='running'&&!manual?'浏览器显示就绪后可直接管理扩展。':''}</p>
   {catalog.loading&&<p className="extension-progress" role="status">正在读取此环境的扩展，完成前暂缓安装钱包，避免重复。</p>}
   {catalog.error&&<p className="extension-progress" role="alert">{catalog.error} 请点击“刷新扩展列表”重试。</p>}
   {catalog.loaded&&!catalog.loading&&!catalog.error&&!catalog.complete&&<p className="extension-progress" role="status">部分扩展暂时无法确认。请刷新重试，也可以在浏览器扩展页查看；确认前暂缓安装钱包，避免重复。</p>}
   {catalog.nativeExtensions.map(e=><div className="recipe-row" key={e.id}><Puzzle size={24}/><div><h3>{e.name}</h3><p>v{e.version||'未知'} · {catalog.error?'读取未完成，请刷新':nativeState(e)}</p></div><button disabled={unavailable||catalog.loading||!!catalog.error||!manual||!e.available} onClick={()=>manage({chromeId:e.chromeId})}>{nativeManageLabel(e)}</button></div>)}
   {catalog.loaded&&!catalog.loading&&!catalog.error&&catalog.complete&&!catalog.nativeExtensions.length&&<p className="empty-line">没有找到浏览器中已有的扩展。{!managed.length?'可以选择你信任的扩展目录，安装后再确认启用。':''}</p>}
  </div>
  {unlockWallets.map(wallet=>{const native=wallet.storage==='chrome-native',unconfirmed=native&&(walletInstallPending||!wallet.available||!wallet.registered||!wallet.enabled||wallet.status!=='enabled');return <div className="metamask-callout" key={wallet.provider}><span>{wallet.provider==='metamask'?'MetaMask 小狐狸':'UniSat 比特币钱包'}</span><p>{unconfirmed?'请先在浏览器扩展页确认此钱包已启用，再设置自动解锁。':'密码仅在本机加密保存，供这个环境自动解锁使用。'}</p><button className="primary" disabled={unavailable||unconfirmed} onClick={()=>setModal({type:wallet.provider,profileId:profile.id})}>设置自动解锁</button></div>;})}
  <div className="tip"><p>钱包首次创建、导入和连接在浏览器右上角的扩展菜单中完成。删除或禁用钱包后，已打开的网站可能仍保留旧的连接入口；处理完未提交内容后刷新该网页即可重新检测。</p></div>
 </section>;
}
